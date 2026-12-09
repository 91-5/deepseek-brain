import type { AppConfig } from '../config.js';
import type { SiteConfig } from '../sites.js';
import type { Transport } from '../core/types.js';
export interface DomBridge extends Transport {
    /** CLI login 流程用：立即拉起 Chrome 并打开聊天页（不等人请求） */
    start(): Promise<void>;
    /** 关闭 Chrome，释放 profile 锁 */
    stop(): Promise<void>;
}
export declare function createDomBridge(config: AppConfig, site: SiteConfig): DomBridge;
