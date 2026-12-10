/**
 * 站点注册表：deepseek-brain 多站统一（DSB-20261209-013）
 *
 * 原架构把「DeepSeek 专属知识」埋在 deepseek-web.ts 的实现里（单站硬编码）；
 * 本卡把 webchat-brain 的多站架构并进来：transport 按站点分派——
 *   deepseek → deepseek-web.ts（原路径原样保留，716 行深站逻辑零风险）
 *   grok / chatgpt / doubao → dom-web.ts（站点无关的通用管道，差异全在配置表）
 * 加新站 = 加一个 SiteConfig 条目 + transport 字段选管道。
 *
 * 选择器纪律：优先 data-testid（字节系/Grok 全套稳定），其次 aria/语义属性，
 * 裸标签只做登录态判据的兜底。所有选择器都可能在站点改版后失效——失效时
 * dom-web 的行为是 dumpDom + 抛 ui_changed，修这里即可。
 */

export type TransportKind = 'deepseek-web' | 'dom-web'

export interface SiteConfig {
  /** 站点 id：CLI --site 参数 / profile 目录后缀 / 日志前缀 */
  id: string
  /** transport 分派键：deepseek-web = 深站专属 WebBridge；dom-web = 站点无关 DomBridge */
  transport: TransportKind
  /** 对外暴露的 OpenAI model id（/v1/models 与响应体回显用） */
  modelId: string
  /** 默认 shim 端口 */
  port: number
  /**
   * CDP 调试端口（文档性字段）。消费关系：deepseek-web.ts 用
   * config.browser.debugPort（9222）拼 --remote-debugging-port；
   * dom-web.ts 走 puppeteer.launch 自管 CDP，**不消费**此字段——
   * 保留它是为了将来 dom 路径要 connect 外部 Chrome 时有现成的落点。
   */
  debugPort: number
  /** profile 目录名（相对 cwd）；各站独立，登录态互不共享 */
  profileDir: string
  /** 首页/新会话落点 */
  chatUrl: string
  /** 输入区选择器。grok=tiptap contenteditable；doubao/chatgpt=ProseMirror contenteditable */
  composerSelector: string
  /** 发送按钮选择器 */
  sendSelector: string
  /** 生成中出现的「停止」按钮选择器；null = 站点没有可识别的停止按钮 */
  stopSelector: string | null
  /** 助手回复消息选择器（可能多条，取最后一条的 innerText） */
  assistantSelector: string
  /** 新开对话。fn 在页面上下文执行，返回 true 表示已触发；返回 false 走 fallback（goto home） */
  newChatScript: string
  /**
   * 完成判据：在页面上下文执行，返回 true = 已生成完毕。
   * 规则：停止按钮消失/完成标记出现**之外**，还要求回复文本非空——
   * 与「文本连续两拍无增长」三者取与，防过早截断（见 dom-web.ts generate）
   */
  doneScript: string
  /** 会话深链 URL 的正则（提取 chatSessionId 用）；不支持续接的站点给 null */
  sessionUrlRe: string | null
  /** 由 chatSessionId 拼深链 URL；sessionUrlRe 为 null 时不用 */
  sessionUrlFor: ((id: string) => string) | null
  /** 未登录态的正文特征（行首行尾锚定，login-state.ts 的教训） */
  loggedOutRe: string
  /** 首登提示里告诉用户去哪个网址登录 */
  loginHint: string
}

export const DEFAULT_SITE = 'deepseek'

export const SITES: Record<string, SiteConfig> = {
  deepseek: {
    id: 'deepseek',
    transport: 'deepseek-web',
    modelId: 'deepseek-web-brain',
    port: 8790,
    debugPort: 9222,
    profileDir: '.chrome-profile',
    chatUrl: 'https://chat.deepseek.com/',
    // ── 以下 dom-only 字段对 deepseek-web 路径【不生效】（deepseek-web.ts 有自己的
    //    selectors.json + login-state.ts + SSE 完成判据），填真实值只为类型完备，
    //    万一未来有人误把 deepseek 路由到 dom-web，行为也有据可查 ──
    composerSelector: 'textarea', // login-state.ts CHAT_INPUT_SELECTOR
    sendSelector: 'div.ds-button--primary.ds-button--filled.ds-button--circle[role="button"]', // selectors.json send
    stopSelector: null,
    assistantSelector: '.ds-markdown--block', // 深站 markdown 回复块（best-effort，未走 dom-web 实测）
    newChatScript: `(() => { return false })()`, // 深站新对话走 deepseek-web.ts 的 NEW_CHAT_FALLBACKS
    doneScript: `(() => false)()`, // 深站完成判据走 SSE（bucketSSE），非 DOM 轮询
    sessionUrlRe: null,
    sessionUrlFor: null,
    // login-state.ts looksLoggedOut 的正则，原样搬来（行首行尾锚定，防命中正文「登录」字样）
    loggedOutRe: '(^|\\n)\\s*(Log in|登录|登录 DeepSeek|Sign in)\\s*(\\n|$)',
    loginHint: 'https://chat.deepseek.com（DeepSeek 账号登录）',
  },
  grok: {
    id: 'grok',
    transport: 'dom-web',
    modelId: 'grok-web-brain',
    port: 8792,
    debugPort: 9223,
    profileDir: '.chrome-profile-grok',
    chatUrl: 'https://grok.com/',
    // grok composer 是 tiptap contenteditable；裸 textarea 会命中隐藏的自动伸缩镜像（aria-hidden 高度0），词全打进镜像里
    composerSelector: '[data-testid="chat-input"] [contenteditable="true"]',
    sendSelector: 'button[aria-label="发送"], button[aria-label="Send"]',
    stopSelector: 'button[aria-label="停止"], button[aria-label="Stop"]',
    // 答案只在 data-response-markdown 容器里：assistant-message 整块还含 "Grok" 标题、
    // 搜索状态（trace-slot: 正在搜索网络/5 个来源）等 UI 噪声
    assistantSelector: '[data-testid="assistant-message"] [data-response-markdown="true"]',
    // 私密聊天入口不存在时静默跳过：transport 不依赖私密模式也能工作
    newChatScript: `(() => {
      const b = document.querySelector('button[aria-label="新建聊天"], button[aria-label="New chat"]');
      if (b) { b.click(); return true; }
      return false;
    })()`,
    doneScript: `(() => {
      const blocks = document.querySelectorAll('[data-testid="assistant-message"] [data-response-markdown="true"]');
      if (!blocks.length) return false;
      const last = blocks[blocks.length - 1];
      const hasText = (last.innerText || '').trim().length > 0;
      const stop = document.querySelector('button[aria-label="停止"], button[aria-label="Stop"]');
      return hasText && !stop;
    })()`,
    sessionUrlRe: null,
    sessionUrlFor: null,
    loggedOutRe: '(^|\\n)\\s*(登录|Log in|Sign up|注册)\\s*(\\n|$)',
    loginHint: 'https://grok.com（X 账号登录；不登录也能用匿名通道）',
  },
  doubao: {
    id: 'doubao',
    transport: 'dom-web',
    modelId: 'doubao-web-brain',
    port: 8794,
    debugPort: 9224,
    profileDir: '.chrome-profile-doubao',
    chatUrl: 'https://www.doubao.com/',
    // 2026-12-09 改版实测（DSB-20261209-013 CDP 活体诊断）：composer 容器 testid
    // chat-input → chat_input_input（外层容器 chat_input，ProseMirror tiptap 不变）。
    // 新旧两种形态都收进选择器——对话页/落地页可能并存两种结构。
    // 发送键 chat_input_send_button（aria=发送）实测未变；发送中态
    // chat_input_send_button_running 未实测（12-07 曾实测有效，dom-web 另有
    // SETTLE_POLLS=2 稳定窗兜底）。
    composerSelector: '[data-testid="chat_input_input"] [contenteditable="true"], [data-testid="chat-input"] [contenteditable="true"]',
    sendSelector: '[data-testid="chat_input_send_button"]',
    stopSelector: '[data-testid="chat_input_send_button_running"]',
    // DSB-20261210-001：assistantSelector/doneScript 必须限定 receive_message——
    // 裸 message_text_content 会命中用户消息（send_message 分支），长 prompt 下
    // 文档序最后的命中节点是用户回显 → API 返回 prompt 原文（AD1 复现）。
    // CDP 活体确认（2026-12-10）：用户消息 = message_content←send_message 分支，
    // assistant 回复 = message_content←receive_message 分支；message_content 不区分角色。
    assistantSelector: '[data-testid="receive_message"] [data-testid="message_text_content"]',
    // sir 铁律（2026-12-07）：豆包只用「新对话」（免费），禁用「新工作任务」（付费）
    newChatScript: `(() => {
      const b = document.querySelector('[data-testid="create_conversation_button"]');
      if (b) { b.click(); return true; }
      return false;
    })()`,
    doneScript: `(() => {
      const msgs = document.querySelectorAll('[data-testid="receive_message"] [data-testid="message_text_content"]');
      if (!msgs.length) return false;
      const last = msgs[msgs.length - 1];
      const hasText = (last.innerText || '').trim().length > 0;
      const stop = document.querySelector('[data-testid="chat_input_send_button_running"]');
      return hasText && !stop;
    })()`,
    sessionUrlRe: null,
    sessionUrlFor: null,
    loggedOutRe: '(^|\\n)\\s*(登录|扫码登录|手机号登录)\\s*(\\n|$)',
    loginHint: 'https://www.doubao.com（抖音扫码或手机号登录）',
  },
  chatgpt: {
    id: 'chatgpt',
    transport: 'dom-web',
    modelId: 'gpt-web-brain',
    port: 8793,
    debugPort: 9225,
    profileDir: '.chrome-profile-chatgpt',
    chatUrl: 'https://chatgpt.com/',
    // 2026-12-09 octane 改版实测（DSB-20261209-013 诊断）：三种形态——
    // ① 登录后 = form[data-chatgpt-composer] 里的 ProseMirror contenteditable
    //   （aria-label="询问 ChatGPT"，全页唯一 contenteditable div）；
    // ② 老版宽窗口 = #prompt-textarea；③ 未登录落地页/窄窗口 = textarea[id*="composer"]
    composerSelector: 'form[data-chatgpt-composer] div[contenteditable="true"], #prompt-textarea, textarea[id*="composer"]',
    // 发送键：octane 版是 form 内 type="submit"（locale 无关首选）；老版 testid/aria-label 兜底。
    // 注意主按钮三态（sir 目视）：框空=语音按钮（aria 非「发送」）、有文本=发送箭头、生成中=停止态——
    // transport 先插文本再点发送，天然命中箭头态
    sendSelector: 'form[data-chatgpt-composer] button[type="submit"], [data-testid="send-button"], button[aria-label*="发送"], button[aria-label*="Send prompt"]',
    stopSelector: '[data-testid="stop-button"], button[aria-label*="停止"], button[aria-label*="Stop"]',
    // octane 改版后老标记 data-message-author-role/data-testid 全部消失；
    // assistant 回复 = div[data-markdown-text-style="assistant-message"]（外层内容包裹，
    // 内嵌 div[data-dil-response][data-dil-message-id]，1:1 对应每条回复，文档序=时间序）
    assistantSelector: '[data-markdown-text-style="assistant-message"], [data-dil-response]',
    newChatScript: `(() => {
      const b = document.querySelector('button[aria-label*="新聊天"], button[aria-label*="New chat"], [data-testid="create-new-chat"]');
      if (b) { b.click(); return true; }
      return false;
    })()`,
    doneScript: `(() => {
      const msgs = document.querySelectorAll('[data-markdown-text-style="assistant-message"], [data-dil-response]');
      if (!msgs.length) return false;
      const last = msgs[msgs.length - 1];
      const hasText = (last.innerText || '').trim().length > 0;
      // 生成中主按钮变停止态（黑=思考中，蓝=完成）；aria/testid 双保险
      const stop = document.querySelector('[data-testid="stop-button"], button[aria-label*="停止"], button[aria-label*="Stop"]');
      return hasText && !stop;
    })()`,
    // chatgpt.com/c/<uuid>（登录）/uc/<uuid>（匿名）
    sessionUrlRe: null,
    sessionUrlFor: null,
    loggedOutRe: '(^|\\n)\\s*(登录|Log in|免费注册|Sign up)\\s*(\\n|$)',
    loginHint: 'https://chatgpt.com（OpenAI 账号登录；不登录也能用匿名通道）',
  },
}

export function getSite(id: string | undefined): SiteConfig {
  const key = (id ?? process.env.SITE ?? DEFAULT_SITE).toLowerCase()
  const site = SITES[key]
  if (!site) {
    throw new Error(`unknown site: ${key}（可选: ${Object.keys(SITES).join(' / ')}）`)
  }
  return site
}
