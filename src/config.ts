export interface BrowserConfig {
  debugPort: number
  profileDir: string
  headless: boolean
  /** 显式 Chrome 可执行文件（--chrome-path / CHROME_PATH）。不设则自动探测。 */
  executablePath?: string
}
export interface LogConfig { level: string; dir: string }
export interface AppConfig {
  port: number
  thinking: boolean
  timeoutMs: number
  thinkingTimeoutMs: number
  sendClickSettleMs: number
  maxFormatRetries: number
  compactTokenThreshold: number
  toolResultMaxChars: number
  browser: BrowserConfig
  log: LogConfig
}
const DEFAULTS: AppConfig = {
  port: 8790,
  thinking: true,
  // sir 2026-12-08 指令：大脑深度思考常超 4 分钟，等待调长到 10 分钟（覆盖旧 dp 默认 4min/5min）
  timeoutMs: 600000,
  thinkingTimeoutMs: 600000,
  sendClickSettleMs: 8000,
  maxFormatRetries: 2,
  compactTokenThreshold: 40000,
  toolResultMaxChars: 4000,
  browser: { debugPort: 9222, profileDir: '.chrome-profile', headless: false },
  log: { level: 'info', dir: 'logs' },
}
function num(v: string | undefined, d: number): number {
  const n = Number(v); return v !== undefined && Number.isFinite(n) && n > 0 ? n : d
}
export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  return {
    ...DEFAULTS,
    // LOG_LEVEL 之前只被 CLI 写、没人读——log.level 恒为 'info'，--verbose 形同虚设
    log: { ...DEFAULTS.log, level: env.LOG_LEVEL || DEFAULTS.log.level },
    port: num(env.PORT, DEFAULTS.port),
    thinking: env.THINKING ? env.THINKING === 'true' : DEFAULTS.thinking,
    timeoutMs: num(env.TIMEOUT_MS, DEFAULTS.timeoutMs),
    thinkingTimeoutMs: num(env.THINKING_TIMEOUT_MS, DEFAULTS.thinkingTimeoutMs),
    sendClickSettleMs: num(env.SEND_SETTLE_MS, DEFAULTS.sendClickSettleMs),
    maxFormatRetries: num(env.MAX_FORMAT_RETRIES, DEFAULTS.maxFormatRetries),
    compactTokenThreshold: num(env.COMPACT_THRESHOLD, DEFAULTS.compactTokenThreshold),
    toolResultMaxChars: num(env.TOOL_RESULT_MAX_CHARS, DEFAULTS.toolResultMaxChars),
    // 空串等同于「没给」：探测时 CHROME_PATH='' 会被 existsSync 否掉，用户看到的却是 null 而非候选列表
    browser: {
      ...DEFAULTS.browser,
      executablePath: env.CHROME_PATH ? env.CHROME_PATH : undefined,
    },
  }
}
