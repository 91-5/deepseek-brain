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
export type TransportKind = 'deepseek-web' | 'dom-web';
export interface SiteConfig {
    /** 站点 id：CLI --site 参数 / profile 目录后缀 / 日志前缀 */
    id: string;
    /** transport 分派键：deepseek-web = 深站专属 WebBridge；dom-web = 站点无关 DomBridge */
    transport: TransportKind;
    /** 对外暴露的 OpenAI model id（/v1/models 与响应体回显用） */
    modelId: string;
    /** 默认 shim 端口 */
    port: number;
    /**
     * CDP 调试端口（文档性字段）。消费关系：deepseek-web.ts 用
     * config.browser.debugPort（9222）拼 --remote-debugging-port；
     * dom-web.ts 走 puppeteer.launch 自管 CDP，**不消费**此字段——
     * 保留它是为了将来 dom 路径要 connect 外部 Chrome 时有现成的落点。
     */
    debugPort: number;
    /** profile 目录名（相对 cwd）；各站独立，登录态互不共享 */
    profileDir: string;
    /** 首页/新会话落点 */
    chatUrl: string;
    /** 输入区选择器。grok=tiptap contenteditable；doubao/chatgpt=ProseMirror contenteditable */
    composerSelector: string;
    /** 发送按钮选择器 */
    sendSelector: string;
    /** 生成中出现的「停止」按钮选择器；null = 站点没有可识别的停止按钮 */
    stopSelector: string | null;
    /** 助手回复消息选择器（可能多条，取最后一条的 innerText） */
    assistantSelector: string;
    /** 新开对话。fn 在页面上下文执行，返回 true 表示已触发；返回 false 走 fallback（goto home） */
    newChatScript: string;
    /**
     * 完成判据：在页面上下文执行，返回 true = 已生成完毕。
     * 规则：停止按钮消失/完成标记出现**之外**，还要求回复文本非空——
     * 与「文本连续两拍无增长」三者取与，防过早截断（见 dom-web.ts generate）
     */
    doneScript: string;
    /** 会话深链 URL 的正则（提取 chatSessionId 用）；不支持续接的站点给 null */
    sessionUrlRe: string | null;
    /** 由 chatSessionId 拼深链 URL；sessionUrlRe 为 null 时不用 */
    sessionUrlFor: ((id: string) => string) | null;
    /** 未登录态的正文特征（行首行尾锚定，login-state.ts 的教训） */
    loggedOutRe: string;
    /** 首登提示里告诉用户去哪个网址登录 */
    loginHint: string;
}
export declare const DEFAULT_SITE = "deepseek";
export declare const SITES: Record<string, SiteConfig>;
export declare function getSite(id: string | undefined): SiteConfig;
