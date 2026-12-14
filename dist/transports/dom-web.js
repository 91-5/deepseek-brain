/**
 * 通用 DOM transport：webchat-brain 的心脏。
 *
 * 与 deepseek-web.ts 的根本差异：dp 走「XHR 探针 + SSE 解析」抓内部 API，
 * 那是 DeepSeek 一家的事；本 transport 走**纯 DOM 轮询**——输入、发送、
 * 抓回复、判完成全部通过页面可见元素，任何站点只要在 sites.ts 里配好
 * 选择器就能跑。代价是没有 token 级流式（轮询 500ms 出增量），对 subagent
 * 用途完全够用。
 *
 * 会话连续性（planner 的 delta 语义依赖它）：
 * - 进程内：page 一直开着，网页会话自然连续；
 * - 进程重启：generate 完成后把会话 URL 存为 chatSessionId（dp 同名语义），
 *   planner 落盘后下次由 resume() goto 回去。URL 就是会话 id——三站通用。
 */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { resolveChromeExecutable, chromeNotFoundMessage, chromeCandidates } from './chrome-detect.js';
import { DEFAULT_SESSIONS_FILE, loadSessionSnapshot, } from '../core/session/store.js';
import { composerWaitStep } from './composer-wait.js';
import { answerSliceStart } from './answer-slice.js';
const POLL_INTERVAL_MS = 500;
/** done 为真后仍要求文本连续两拍无增长，防「停止按钮刚消失、尾部还在补渲染」的早截断 */
const SETTLE_POLLS = 2;
export function createDomBridge(config, site) {
    let browser = null;
    let page = null;
    let launching = null;
    let conversationUrl = null;
    let generating = false;
    let cancelRequested = false;
    let lastError = null;
    /** B2（评审 OC-20261207-003）：快照回灌 resume 每进程只试一次——
     *  resetSession/compaction 开的新对话不能再触发重连旧会话 */
    let resumeTried = false;
    /** N7：并发请求串行化——同一 composer 同一回复流，并发只会互相踩 */
    let genTail = Promise.resolve();
    function debugLog(msg) {
        if (config.log.level === 'debug')
            console.log(`[${site.id}] ${msg}`);
    }
    async function dumpDom(reason) {
        try {
            if (!page)
                return;
            const dir = path.resolve(config.log.dir);
            fs.mkdirSync(dir, { recursive: true });
            const file = path.join(dir, `dom-${site.id}-${Date.now()}.html`);
            const html = await page.content();
            fs.writeFileSync(file, html);
            console.log(`[${site.id}] dom dumped (${reason}) -> ${file}`);
        }
        catch { /* dump 失败不影响主流程 */ }
    }
    async function launch() {
        if (browser)
            return;
        if (launching)
            return launching;
        launching = (async () => {
            const exe = resolveChromeExecutable(config.browser.executablePath, process.env);
            if (!exe)
                throw new Error(chromeNotFoundMessage(chromeCandidates(process.env, process.platform)));
            const profileDir = path.resolve(config.browser.profileDir);
            fs.mkdirSync(profileDir, { recursive: true });
            console.log(`[${site.id}] launching Chrome: ${exe}`);
            console.log(`[${site.id}] profile: ${profileDir}`);
            browser = await puppeteer.launch({
                executablePath: exe,
                headless: config.browser.headless,
                userDataDir: profileDir,
                // Cloudflare 会嗅探自动化特征：去掉 puppeteer 默认的 --enable-automation、
                // 关掉 navigator.webdriver，配合真实窗口（非 headless）通常可过验证
                ignoreDefaultArgs: ['--enable-automation', '--disable-popup-blocking'],
                args: [
                    '--no-first-run',
                    '--no-default-browser-check',
                    '--disable-session-crashed-bubble',
                    '--disable-blink-features=AutomationControlled',
                    '--start-maximized',
                ],
                defaultViewport: null,
            });
            browser.on('targetcreated', async (t) => {
                // 每个新 document 都抹掉 webdriver 标记（CF 在 challenge 前后都会查）
                try {
                    const p = await t.page();
                    if (p)
                        await p.evaluateOnNewDocument(() => {
                            Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
                        });
                }
                catch { /* 非 page target 忽略 */ }
            });
            browser.on('disconnected', () => {
                browser = null;
                page = null;
                launching = null;
                lastError = 'browser disconnected';
            });
        })();
        try {
            await launching;
        }
        catch (e) {
            launching = null;
            browser = null;
            lastError = e instanceof Error ? e.message : String(e);
            throw e;
        }
        launching = null;
    }
    /** 循环等 composer：冷启动水合 + CF 偶发重验都会吞掉固定预算（DSB-20261210-001：
     *  grok 冷启水合实测 ~75s > 45s 固定预算 → 首发 502）。采样 2s 一次，决策抽在
     *  composer-wait.ts（纯函数可单测）：CF 挑战/慢水合各一次性顺延，总上限是从
     *  等待起点起算的硬墙 startedAt+150s（R1 评审 B1：持久 CF 挑战页必须有界，
     *  否则会永久堵死 genTail 串行队列），延长窗口内只安静轮询——**绝不重导航**，
     *  避免在挑战会话上反复 goto 拉长挑战。 */
    async function waitForComposer(budgetMs) {
        if (!page)
            throw new Error('page not ready');
        const startedAt = Date.now();
        let deadline = startedAt + budgetMs;
        let cfExtended = false;
        let hydrationExtended = false;
        let lastTitle = '';
        for (;;) {
            const state = await page.evaluate((sel) => ({
                hasComposer: !!document.querySelector(sel),
                title: document.title,
                readyState: document.readyState,
            }), site.composerSelector).catch(() => ({ hasComposer: false, title: '', readyState: 'loading' }));
            lastTitle = state.title;
            const step = composerWaitStep({
                now: Date.now(),
                startedAt,
                deadline,
                title: state.title,
                readyState: state.readyState,
                hasComposer: state.hasComposer,
                cfExtended,
                hydrationExtended,
            });
            if (step.done)
                return;
            if (step.reason === 'cf-challenge-extend')
                debugLog('composer wait extended: cloudflare challenge in progress');
            if (step.reason === 'hydration-extend')
                debugLog('composer wait extended: slow hydration, no challenge');
            cfExtended = step.cfExtended;
            hydrationExtended = step.hydrationExtended;
            deadline = step.deadline;
            if (step.reason === 'timeout') {
                // R1 评审 AD1：报实际等待时长而非原始 budgetMs——自适应顺延后两者可能差数倍
                throw new Error(`composer not ready within ${Date.now() - startedAt}ms (title: ${lastTitle})`);
            }
            await new Promise(r => setTimeout(r, 2000));
        }
    }
    async function openHome() {
        if (!browser)
            throw new Error('browser not launched');
        const pages = await browser.pages();
        page = pages.find(p => p.url().includes(new URL(site.chatUrl).hostname)) ?? await browser.newPage();
        conversationUrl = null;
        await page.goto(site.chatUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
        // 不在这里假设登录态：首登页面只有登录入口，冷启动水合要 10s+。
        // 有 composer = 可用（grok/chatgpt 匿名通道也算），没有由 health 分类。
        await waitForComposer(45000);
    }
    /** 登录态判据：输入框在 = 已登录；正文出现整行登录入口 = 未登录；
     *  Cloudflare 验证页 = bridge_idle（CLI 继续轮询，等用户在窗口里点过验证）；
     *  其余 = 改版 */
    async function judgeHealth() {
        if (!browser || !page)
            return { status: 'bridge_idle', loggedIn: false, error: lastError ?? undefined };
        try {
            const state = await page.evaluate((composerSel, loggedOutRe) => {
                const hasInput = !!document.querySelector(composerSel);
                const body = document.body.innerText || '';
                const cf = /请稍候|正在进行安全验证|Just a moment|Verify you are human/i.test(document.title + body);
                return { hasInput, loggedOut: new RegExp(loggedOutRe).test(body), cf };
            }, site.composerSelector, site.loggedOutRe);
            if (state.hasInput)
                return { status: 'ok', loggedIn: true };
            if (state.cf)
                return { status: 'bridge_idle', loggedIn: false, error: 'cloudflare challenge — 请在弹出的 Chrome 窗口完成人机验证' };
            if (state.loggedOut)
                return { status: 'login_required', loggedIn: false };
            return { status: 'ui_changed', loggedIn: false };
        }
        catch (e) {
            return { status: 'error', loggedIn: false, error: e instanceof Error ? e.message : String(e) };
        }
    }
    async function newChat() {
        if (!page)
            return;
        try {
            const triggered = await page.evaluate(script => {
                // eslint-disable-next-line no-eval
                return new Function(`return (${script})`)();
            }, site.newChatScript);
            if (!triggered)
                await page.goto(site.chatUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await waitForComposer(20000);
            conversationUrl = null;
            debugLog('new chat opened');
        }
        catch (e) {
            debugLog(`newChat failed: ${e instanceof Error ? e.message : e}`);
            await dumpDom('newchat-failed');
            await openHome();
        }
    }
    async function resume() {
        if (!page || !conversationUrl)
            return false;
        try {
            await page.goto(conversationUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await waitForComposer(30000);
            debugLog(`resumed conversation ${conversationUrl}`);
            return true;
        }
        catch {
            debugLog('resume navigation failed, falling back to home');
            conversationUrl = null;
            await openHome();
            return false;
        }
    }
    /** 输入区注入：textarea/input 走 native setter，contenteditable 走 execCommand */
    async function typePrompt(text) {
        if (!page)
            throw new Error('page not ready');
        await waitForComposer(15000);
        const kind = await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (!el)
                return 'none';
            return (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) ? 'value' : 'editable';
        }, site.composerSelector);
        if (kind === 'none')
            throw new Error(`composer not found: ${site.composerSelector}`);
        if (kind === 'value') {
            await page.evaluate((sel, v) => {
                const el = document.querySelector(sel);
                const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, v);
                el.dispatchEvent(new Event('input', { bubbles: true }));
            }, site.composerSelector, text);
        }
        else {
            const handle = await page.$(site.composerSelector);
            if (!handle)
                throw new Error('composer handle lost');
            await handle.click();
            await page.evaluate((sel) => {
                const el = document.querySelector(sel);
                el?.focus();
                // 清掉残留草稿，保证 prompt 与发送内容一致
                document.execCommand('selectAll', false);
                document.execCommand('delete', false);
            }, site.composerSelector);
            await page.keyboard.sendCharacter(text);
        }
    }
    /** 附件 best-effort：找到第一个 file input 就塞，找不到不阻塞文本通道 */
    async function uploadImages(images) {
        if (!page || !images.length)
            return;
        const input = await page.$('input[type="file"]');
        if (!input) {
            debugLog(`no file input found, dropping ${images.length} image(s)`);
            return;
        }
        await input.uploadFile(...images);
        debugLog(`uploaded ${images.length} image(s)`);
    }
    async function clickSend() {
        if (!page)
            throw new Error('page not ready');
        const sent = await page.evaluate((sel) => {
            const btn = document.querySelector(sel);
            if (btn && !btn.disabled) {
                btn.click();
                return true;
            }
            return false;
        }, site.sendSelector);
        if (!sent) {
            // 兜底：聚焦输入区按回车（Grok/ChatGPT 均支持）
            const handle = await page.$(site.composerSelector);
            if (!handle)
                throw new Error('send failed: no button and no composer');
            await handle.click();
            await page.keyboard.press('Enter');
        }
    }
    /** 页面导航会毁掉执行上下文（grok 发送后跳 /chat/<id>）——这类错误等导航稳定后重试 */
    async function evalSafe(fn) {
        let lastErr;
        for (let i = 0; i < 6; i++) {
            try {
                return await fn();
            }
            catch (e) {
                lastErr = e;
                const msg = String(e);
                if (/Execution context was destroyed|Cannot find context|Target closed/.test(msg)) {
                    await new Promise(r => setTimeout(r, 1000));
                    continue;
                }
                throw e;
            }
        }
        throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    }
    async function isDone() {
        if (!page)
            return false;
        return evalSafe(() => page.evaluate(script => new Function(`return (${script})`)(), site.doneScript));
    }
    async function readAssistantState() {
        if (!page)
            return { count: 0, lastText: '' };
        return evalSafe(() => page.evaluate((sel) => {
            const msgs = document.querySelectorAll(sel);
            const count = msgs.length;
            const lastText = count ? (msgs[count - 1].innerText || '') : '';
            return { count, lastText };
        }, site.assistantSelector));
    }
    /**
     * B2：进程重启后从 .sessions.json 回灌会话 URL（dp 的 resume 语义镜像）。
     * 恰好一条可续接深链 → goto 回去；多条 → 开新对话避免上下文混串（dp 同款取舍）；
     * 零条或导航失败 → 开新对话。planner 的 sentCount 依赖网页会话仍持有历史，
     * 这条链路接上后 supportsResume:true 才是实话。
     */
    async function tryResumeFromSnapshot() {
        if (!page)
            return false;
        const snap = loadSessionSnapshot(path.resolve(DEFAULT_SESSIONS_FILE));
        const host = new URL(site.chatUrl).hostname;
        const urls = [...new Set(Object.values(snap)
                .map(r => r.chatSessionId)
                .filter((u) => !!u && /^https?:\/\//.test(u))
                .filter(u => { try {
                return new URL(u).hostname === host;
            }
            catch {
                return false;
            } }))];
        if (urls.length === 0)
            return false;
        if (urls.length > 1) {
            console.log(`[${site.id}] ${urls.length} resumable sessions; opening fresh chat to avoid context mixing`);
            return false;
        }
        const url = urls[0];
        try {
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await waitForComposer(30000);
            conversationUrl = url;
            console.log(`[${site.id}] resumed conversation from snapshot: ${url}`);
            return true;
        }
        catch (e) {
            debugLog(`resume failed: ${e instanceof Error ? e.message : e}`);
            await dumpDom('resume-failed');
            return false;
        }
    }
    async function* generateImpl(req) {
        await launch();
        if (!page || page.isClosed()) {
            await openHome();
            resumeTried = false;
        }
        if (cancelRequested)
            cancelRequested = false;
        const timeoutMs = req.timeoutMs ?? config.timeoutMs;
        // B2：每进程首次 generate 时，若内存无会话锚点，先尝试从落盘快照回灌
        if (!conversationUrl && !resumeTried) {
            resumeTried = true;
            await tryResumeFromSnapshot();
        }
        // 无会话锚点 → 干净的新对话（N4：开完校验 assistant 区确实空了，
        // 防 composer 本就在而「新对话」实际没切过去、旧上下文混进来）
        if (!conversationUrl && page) {
            const triggered = await page.evaluate(script => new Function(`return (${script})`)(), site.newChatScript);
            if (!triggered)
                await page.goto(site.chatUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await waitForComposer(30000);
            const state = await readAssistantState();
            if (state.count > 0) {
                debugLog(`new-chat sanity check: ${state.count} assistant nodes still present, re-navigating home`);
                await page.goto(site.chatUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
                await waitForComposer(30000);
            }
        }
        if (!page)
            throw new Error('page not ready');
        /**
         * B1：发送前快照 assistant 节点数与末条文本作为**基线**。
         * 发送后到新回复节点渲染前（2–6 拍），lastText === 基线文本——这段窗口里
         * 旧回复绝不能 yield，isDone 也绝不能算数（doneScript 对旧节点会误判真）。
         */
        const baseline = await readAssistantState();
        let sawNew = false;
        let emittedInNode = 0;
        let lastSliceStart = null;
        await typePrompt(req.prompt);
        await uploadImages(req.images ?? []);
        await clickSend();
        debugLog('prompt sent');
        // 发送后静默期（dp 同款 config.sendClickSettleMs）：让站点先把新回复节点挂上
        await new Promise(r => setTimeout(r, config.sendClickSettleMs));
        const deadline = Date.now() + timeoutMs;
        let settleCount = 0;
        let lastLen = -1;
        let done = false;
        while (Date.now() < deadline) {
            if (cancelRequested) {
                cancelRequested = false;
                throw new Error('cancelled');
            }
            await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
            const { count, lastText } = await readAssistantState();
            // 新回复信号：节点数超基线（新节点）或末节点文本偏离基线（原节点被流式填充）
            if (count > baseline.count || lastText !== baseline.lastText)
                sawNew = true;
            if (sawNew && count > 0) {
                // 增量切片起点（DSB-20261214-001）：抽为纯函数 answerSliceStart——
                // 同节点被**新的短答整体替换**时（lastText 不再以 baselineText 为前缀）
                // 必须从 0 重切；原逻辑一律从 baseline 长度起切，available 变负 →
                // 整段回复被吞成空串（豆包长答后紧跟短答实测复现）。
                // 切片起点切换时重置已吐字数，避免用旧口径跳过新答开头。
                const startAt = answerSliceStart(baseline.count, count, baseline.lastText, lastText);
                if (lastSliceStart !== null && startAt !== lastSliceStart)
                    emittedInNode = 0;
                lastSliceStart = startAt;
                const available = lastText.length - startAt;
                if (available > emittedInNode) {
                    yield { content: lastText.slice(startAt + emittedInNode) };
                    emittedInNode = available;
                }
            }
            if (lastText.length === lastLen && lastText.length > 0)
                settleCount++;
            else
                settleCount = 0;
            lastLen = lastText.length;
            if (sawNew && await isDone() && settleCount >= SETTLE_POLLS) {
                done = true;
                break;
            }
        }
        if (!done) {
            await dumpDom('generate-timeout');
            throw new Error(`generate timed out after ${timeoutMs}ms`);
        }
        // 生成完成后记录会话 URL（进程重启后的 resume 锚点）
        const url = page.url();
        if (/\/(chat|c|uc)\//.test(url))
            conversationUrl = url;
        debugLog(`generate done (${emittedInNode} chars), url=${conversationUrl ?? '(unchanged)'}`);
    }
    async function* generate(req) {
        // N7：串行化——排队等前一轮生成结束；消费者中途断开也保证锁释放
        const prev = genTail;
        let release;
        genTail = new Promise(r => { release = r; });
        await prev;
        generating = true;
        try {
            yield* generateImpl(req);
        }
        finally {
            generating = false;
            release();
        }
    }
    async function cancel() {
        if (!generating || !page) {
            cancelRequested = false;
            return;
        }
        cancelRequested = true;
        try {
            const clicked = await page.evaluate((sel) => {
                if (!sel)
                    return false;
                const btn = document.querySelector(sel);
                if (btn) {
                    btn.click();
                    return true;
                }
                return false;
            }, site.stopSelector);
            if (!clicked && page)
                await page.reload({ waitUntil: 'domcontentloaded' });
        }
        catch { /* cancel 尽力而为 */ }
    }
    async function start() {
        await launch();
        if (!page || page.isClosed())
            await openHome();
    }
    async function stop() {
        const b = browser;
        browser = null;
        page = null;
        launching = null;
        if (b) {
            try {
                await b.close();
            }
            catch { /* 已断开则忽略 */ }
        }
    }
    return {
        generate,
        newChat,
        start,
        stop,
        health: judgeHealth,
        lastChatSessionId: () => conversationUrl,
        resetSession: () => { conversationUrl = null; void newChat(); },
        cancel,
        getCapabilities: () => ({
            supportsThinking: false,
            supportsResume: true,
            // 与 compactTokenThreshold(40000) 同口径：planner 注释明确 maxContextTokens
            // 只是能力信息、不参与 compaction，但对齐可避免「宣称比阈值小」的误导（N3）
            maxContextTokens: 40000,
        }),
    };
}
