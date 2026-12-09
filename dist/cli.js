#!/usr/bin/env node
/**
 * CLI 入口。
 *
 * 首行 shebang 是硬要求：tsc 不会自动加 shebang，也不会设执行位。
 * 丢了它，装好的包用 npx 跑会报 SyntaxError: invalid character '#'。
 * 仅用 ESM import——项目是 "type": "module"，CJS 的导入语法会直接崩。
 *
 * 多站统一（DSB-20261209-013）：--site 选站点，transport 由 index.ts 的
 * createBridgeFor 按 site.transport 分派——deepseek 走 deepseek-web.ts
 * （原路径原行为），grok/chatgpt/doubao 走 dom-web.ts。登录等待逻辑对四站
 * 统一为「容错轮询」：ui_changed 不再立即退出（冷 profile 下 SPA 水合可能
 * 慢 10s+，grok 实测；grok/chatgpt 还有匿名通道，没输入框≠要登录），
 * 30 分钟超时兜底；deepseek 的 selectors.json 提示改为一次性日志保留可诊断性。
 */
import { parseArgs, helpText, cliOptionsToEnv } from './cli-args.js';
import { loadConfig } from './config.js';
import { getSite } from './sites.js';
import { createBridgeFor, startShim, serveOnly } from './index.js';
import { detectChrome, chromeNotFoundMessage, chromeCandidates } from './transports/chrome-detect.js';
import { profileSeeded } from './transports/lazy-start.js';
/** 登录轮询节奏：3 秒是「用户切窗口登录」的合理粒度：再密只是白烧 CPU。 */
const POLL_INTERVAL_MS = 3000;
/** 等多久放弃。首登要输密码、过 2FA，30 分钟足够；到点仍没登录就退出，
 *  而不是继续占着端口假装还活着。 */
const LOGIN_TIMEOUT_MS = 30 * 60_000;
function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}
/**
 * 配置合成次序：config 默认 → 站点默认 → 显式 flag。
 * 站点默认（端口/profileDir）在显式 flag 之前——用户 --port 8795 必须能覆盖站点的 8792。
 * deepseek 站点的 profileDir 默认值（.chrome-profile）与站点表一致，显式 --profile 仍可覆盖。
 */
function applyFlags(o) {
    const site = getSite(o.site);
    const env = cliOptionsToEnv(o);
    const config = loadConfig(env);
    config.browser.profileDir = site.profileDir;
    if (o.profile)
        config.browser.profileDir = o.profile;
    // 端口优先级：--port flag > PORT env > 站点默认。
    // dp 时代 start-shim.cmd 承诺「PORT env 覆盖默认」——site 默认不能无条件
    // 盖掉 env（webchat 原版在这里丢了 env 腿），三腿各归其位。
    if (o.port !== undefined)
        config.port = o.port;
    else if (env.PORT === undefined)
        config.port = site.port;
    if (o.headless)
        config.browser.headless = true;
    return config;
}
/** 启动 Chrome 并轮询到登录完成。返回是否成功。 */
async function waitForLogin(bridge, site) {
    console.log(`[brain] 首次运行：请在弹出的 Chrome 窗口里登录 ${site.loginHint}`);
    console.log('[brain] 等待登录完成…（登录态会持久化到 profile，之后重启无需再登录）');
    await bridge.start();
    const deadline = Date.now() + LOGIN_TIMEOUT_MS;
    let cfHintShown = false;
    let uiHintShown = false;
    while (Date.now() < deadline) {
        const h = await bridge.health();
        if (h.loggedIn)
            return true;
        if (h.status === 'bridge_idle' && h.error?.includes('cloudflare') && !cfHintShown) {
            cfHintShown = true;
            console.log('[brain] Cloudflare 人机验证拦截中：请在弹出的 Chrome 窗口里点击验证，登录页面随后会出现。');
        }
        if (h.status === 'ui_changed') {
            // 多站统一（原 dp 行为：ui_changed 立即退出）。不退的原因：冷 profile 下
            // SPA 水合可能慢 10s+（grok 实测），且 grok/chatgpt 有匿名聊天通道——
            // 「没有输入框」可能只是页面还没就绪。继续轮询，LOGIN_TIMEOUT_MS 兜底；
            // deepseek 的 selectors.json 诊断提示保留为一次性日志。
            if (!uiHintShown) {
                uiHintShown = true;
                if (site.transport === 'deepseek-web') {
                    console.error('[brain] ui_changed：页面没有输入框也没有登录提示。若是冷启动请稍候；持续出现则检查 selectors.json / 裸标签 textarea 判据。');
                }
                else {
                    console.error(`[brain] ui_changed：${site.id} 页面暂无输入框（SPA 水合中或需登录），继续等待…`);
                }
            }
            await sleep(POLL_INTERVAL_MS);
            continue;
        }
        await sleep(POLL_INTERVAL_MS);
    }
    console.error(`[brain] 等待登录超时（${LOGIN_TIMEOUT_MS / 60_000} 分钟），退出。`);
    return false;
}
async function main() {
    let opts;
    try {
        opts = parseArgs(process.argv.slice(2));
    }
    catch (e) {
        console.error(`[brain] 参数错误: ${e.message}`);
        console.error('运行 deepseek-brain --help 查看用法');
        process.exit(1);
    }
    if (opts.help) {
        console.log(helpText());
        process.exit(0);
    }
    let site;
    try {
        site = getSite(opts.site);
    }
    catch (e) {
        console.error(`[brain] ${e.message}`);
        process.exit(1);
    }
    console.log(`[brain] site: ${site.id} (port ${site.port})`);
    // 早失败：探测不到浏览器就立刻退出，不等第一次请求。
    // 懒启动 + 无浏览器 = 用户等到超时才知道自己没有 Chrome。
    //
    // 显式值（--chrome-path）也要过同一套校验，**不能零校验直通**：此前显式值
    // 被直接信任、跳过了探测，于是不存在的路径能一路打过 `[brain] browser: <ghost>`
    // 通过早检查，直到 bridge 启动阶段才炸——「CLI 说存在、bridge 说不存在」的
    // 两套真相。现在两者共享 detectChrome 这一个判据来源，显式值只是提高优先级，
    // 不降低校验强度。
    const chrome = detectChrome(opts.chromePath ? { ...process.env, CHROME_PATH: opts.chromePath } : process.env);
    if (!chrome) {
        console.error(chromeNotFoundMessage(chromeCandidates(process.env, process.platform)));
        process.exit(1);
    }
    console.log(`[brain] browser: ${chrome}`);
    const config = applyFlags(opts);
    if (opts.command === 'login') {
        // 只登录，不监听端口。
        const bridge = createBridgeFor(config, site);
        const ok = await waitForLogin(bridge, site);
        await bridge.stop();
        if (!ok)
            process.exit(1);
        console.log(`[brain] 登录成功。profile 已持久化，现在可以运行 deepseek-brain --site ${site.id} 启动服务。`);
        process.exit(0);
    }
    // serve：先判断能不能跳过登录等待。
    //
    // 懒启动：profile 播种过（有 Cookies）说明以前登录过 → 不必阻塞等待，
    // Chrome 推迟到首个 generate() 请求再拉起。端口可以立刻开。
    // 未播种 → 维持阻塞登录流程（必须先把 Chrome 拉起来登录）。
    const seeded = profileSeeded(config.browser.profileDir);
    if (!seeded) {
        console.log('[brain] 未检测到登录态，需要先登录。');
        const bridge = createBridgeFor(config, site);
        const ok = await waitForLogin(bridge, site);
        await bridge.stop();
        if (!ok)
            process.exit(1);
    }
    else {
        console.log('[brain] profile 已播种，跳过登录等待；Chrome 将在首个请求时启动。');
    }
    process.env.SITE = site.id;
    await startShim(process.env, config, site);
}
main().catch(e => { console.error('[brain] fatal:', e); process.exit(1); });
// serveOnly 在 index.ts 导出，供 serve 路径复用。
// 这里显式引用一次，避免它在构建时被摇掉（也不让 lint 报未使用）。
void serveOnly;
