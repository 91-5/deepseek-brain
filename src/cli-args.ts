/** CLI 解析结果。默认值是「能跑起来」的保守值（spec §6）。
 *  headless 关——那是「默认开会功能失败」而非风险规避。 */
export interface CliOptions {
  /** 站点 id：deepseek / grok / chatgpt / doubao（决定端口、profile、transport 全套） */
  site: string
  /** 未显式给 --port 时为 undefined：端口跟随站点默认（8790/8792/8793/8794） */
  port?: number
  profile?: string
  chromePath?: string
  /** 透传给上层；本版本只解析不实现 headless 行为 */
  headless: boolean
  verbose: boolean
  command: 'serve' | 'login'
  help: boolean
}

export const DEFAULT_SITE = 'deepseek'

export function helpText(): string {
  return `deepseek-brain v0.3.0 —— 四脑统一：把网页版 AI（DeepSeek / Grok / 豆包 / ChatGPT）包装成 OpenAI 兼容接口

用法：
  deepseek-brain [serve]        启动默认站点（deepseek，8790）的 shim 并监听
  deepseek-brain --site grok    启动指定站点的 shim（默认端口随站点）
  deepseek-brain --site chatgpt login    只走登录流程，登录成功后退出
  deepseek-brain --help         显示本帮助

站点（--site）：
  deepseek  https://chat.deepseek.com（端口 8790）—— 工程主力脑（默认）
  grok      https://grok.com（端口 8792）—— 搜索脑
  chatgpt   https://chatgpt.com（端口 8793）—— 第二意见脑
  doubao    https://www.doubao.com（端口 8794）—— 中文/多模态脑（只用「新对话」，禁「新工作任务」）

选项：
  --site <id>           站点（默认 ${DEFAULT_SITE}）
  --port <n>            监听端口（默认随站点）
  --profile <dir>       Chrome profile 目录（默认随站点）
  --chrome-path <exe>   指定 Chrome 可执行文件，跳过自动探测
  --headless            无头模式，默认关闭；很多站点会当场拒绝服务
  --verbose             打开调试日志

首次运行需要在弹出的 Chrome 里手动登录对应站点（登录态会持久化到该站独立
profile），启动会阻塞等待登录完成后才开始监听端口。

注意：自动化网页版可能违反对应站点服务条款，账号风险自担。`
}

/** 需要取值的 flag 集合（报错时展示的名字） */
const VALUE_FLAGS = new Set(['--port', '--profile', '--chrome-path'])

/**
 * 解析命令行参数。坏值一律抛错而不是悄悄降级：
 * 静默 NaN 会一路传到 server.listen()，用户看到的是网络层报错，
 * 排查方向完全跑偏；在这里抛错能指名道姓说哪个 flag 写错了。
 *
 * 未知 flag 忽略（向前兼容），但未知子命令抛错——否则 `deepseek-brain logout`
 * 会被当成 serve 默默起一个服务，用户以为退出了其实没退。
 */
export function parseArgs(argv: string[]): CliOptions {
  const o: CliOptions = {
    site: DEFAULT_SITE,
    headless: false,
    verbose: false,
    command: 'serve',
    help: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === 'login') { o.command = 'login'; continue }
    if (a === 'serve') { o.command = 'serve'; continue }
    if (a === '--help' || a === '-h') { o.help = true; continue }
    if (a === '--headless') { o.headless = true; continue }
    if (a === '--verbose') { o.verbose = true; continue }
    if (a === '--site') {
      const raw = argv[++i]
      if (raw === undefined) throw new Error('--site 需要一个值')
      if (!/^[a-z][a-z0-9-]*$/.test(raw)) throw new Error(`--site 非法: "${raw}"`)
      o.site = raw
      continue
    }
    if (a === '--port' || a === '--profile' || a === '--chrome-path') {
      const raw = argv[++i]
      if (raw === undefined) throw new Error(`${a} 需要一个值`)
      if (a === '--port') o.port = parsePort(raw)
      else if (a === '--profile') o.profile = raw
      else o.chromePath = raw
      continue
    }
    if (a.startsWith('-')) continue // 未知 flag：忽略
    throw new Error(`unknown command: ${a}（只支持 serve / login）`)
  }
  return o
}

/** 端口必须是 1..65535 的整数。用 Number() 会把 '0x10' 解析成 16、把 '' 变成 0 */
function parsePort(raw: string): number {
  if (!/^\d+$/.test(raw)) throw new Error(`--port 需要一个整数端口，收到 "${raw}"`)
  const n = Number(raw)
  if (n < 1 || n > 65535) throw new Error(`--port 超出范围 1-65535，收到 "${raw}"`)
  return n
}

/**
 * flag → env 覆盖表。flag 优先于 env：命令行是更近的一层意图。
 *
 * 单独抽成纯函数是为了可测：cli.ts 在模块顶层就 main()，没法 import 它来测映射。
 * 返回新对象，不改传入的 base。
 */
export function cliOptionsToEnv(
  o: CliOptions,
  base: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const env = { ...base }
  env.SITE = o.site
  if (o.port !== undefined) env.PORT = String(o.port)
  if (o.verbose) env.LOG_LEVEL = 'debug'
  // --chrome-path 必须落进 env：早失败探测与 bridge 真正的启动都读它。
  // 只在 CLI 里拿来看一眼等于用户指定的浏览器被无声忽略。
  if (o.chromePath) env.CHROME_PATH = o.chromePath
  return env
}
