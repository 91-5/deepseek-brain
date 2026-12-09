/**
 * 包根入口（`exports["."]` 指 dist/index.js，types 指 dist/index.d.ts）。
 *
 * 多站统一（DSB-20261209-013）：transport 按 site.transport 分派——
 *   deepseek → deepseek-web.ts（原路径，行为与单站时代完全一致）
 *   grok / chatgpt / doubao → dom-web.ts（站点无关 DomBridge，webchat-brain 并入）
 * startShim 第三参缺省时按 env.SITE 解析、再缺省 'deepseek'——
 * 旧调用方 `startShim(env, config)` 与 dp 的 start-shim.cmd（无 --site）行为不变。
 *
 * 此前本文件曾是「node dist/index.js 直接起服务」的入口，在模块顶层就调
 * main()，等于**只要有人 import 就被迫拉起 server 与 Chrome**——那让它没法当
 * 库入口。现在改为无副作用的再导出 + 显式 startShim()，启动能力收敛在
 * startShim()；bin（dist/cli.js）负责调用它。
 */
export { loadConfig, type AppConfig, type BrowserConfig, type LogConfig } from './config.js'
export type { OpenAIMessage, ToolCall, ToolSpec } from './types.js'
export { createHttpServer, setTransportGetter, setModelIdGetter } from './server/http.js'
export { createWebBridge } from './transports/deepseek-web.js'
export { createDomBridge, type DomBridge } from './transports/dom-web.js'
export { SITES, getSite, type SiteConfig, type TransportKind } from './sites.js'

import { loadConfig, type AppConfig } from './config.js'
import { getSite, type SiteConfig } from './sites.js'
import { createWebBridge, type WebBridge } from './transports/deepseek-web.js'
import { createDomBridge, type DomBridge } from './transports/dom-web.js'
import { createHttpServer, setTransportGetter, setModelIdGetter } from './server/http.js'

/**
 * 按站点分派 transport。两族桥共享 Transport 契约（start/stop/health/generate），
 * start/stop 是桥扩展（Transport 本身不含生命周期——懒启动是默认态）。
 * 分派只看 site.transport 这个声明字段，不做任何站点嗅探——显式优于猜测。
 * CLI 的 login 流程也要建桥，故导出复用（单一分派事实源）。
 */
export function createBridgeFor(config: AppConfig, site: SiteConfig): DomBridge | WebBridge {
  if (site.transport === 'dom-web') return createDomBridge(config, site)
  return createWebBridge(config)
}

/**
 * 启动 shim：按 site 拉起对应 transport 并在 127.0.0.1 上监听。
 *
 * 故意不做成顶层副作用——调用方（CLI）需要决定何时启动、以及是否要处理
 * 首次登录的阻塞等待（见 spec §6.1）。
 *
 * config 允许外部传入：CLI 已经把 flag 解析进 config（--site/--profile/
 * --headless/--chrome-path 都在里面），这里若 loadConfig(process.env) 等于把它们
 * 全丢掉、重新按 env 猜一遍。
 *
 * 懒启动：**不**在这里 start()。端口先开，Chrome 等首个 generate() 再说。
 * 强行探测 health() 会把 Chrome 立刻拉起来，懒启动就名存实亡了。
 * health 的真实状态由首个请求去揭示；登录态由 CLI 在调用前用文件判据把关。
 */
export async function startShim(
  env: Record<string, string | undefined> = process.env,
  config: AppConfig = loadConfig(env),
  site: SiteConfig = getSite(env.SITE),
): Promise<void> {
  const bridge = createBridgeFor(config, site)
  setTransportGetter(() => bridge)
  setModelIdGetter(() => site.modelId)
  console.log(`[${site.id}] shim starting (lazy: Chrome launches on first request)`)
  return startHttpServer(config, site)
}

/** 单独抽出「只监听」这一步，好让 CLI 在 login 子命令下能整个跳过它 */
export function startHttpServer(config: AppConfig, site?: SiteConfig): Promise<void> {
  const server = createHttpServer(config)
  const tag = site?.id ?? 'deepseek'
  return new Promise<void>(resolve => {
    server.listen(config.port, '127.0.0.1', () => {
      console.log(`[${tag}] shim listening on http://127.0.0.1:${config.port}/v1`)
      resolve()
    })
    const shutdown = async () => { server.close(); process.exit(0) }
    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)
  })
}

/** CLI 用的纯监听路径：复用同一个 createHttpServer，不另造一套 */
export function serveOnly(config: AppConfig, site?: SiteConfig): Promise<void> {
  return startHttpServer(config, site)
}
