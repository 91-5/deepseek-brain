/**
 * Composer 等待自适应决策（纯函数，无 I/O，可单测）。
 *
 * 背景（DSB-20261210-001，2026-12-10 观察器定量的实测）：
 * - grok.com 冷启动后前端水合 ~75s 才渲染输入框，固定 45s 预算注定 502；
 * - Cloudflare 静默挑战通常 30-90s 自过，期间重复导航（newchat-failed →
 *   openHome 再 goto）会延长挑战——等待失败后重导航是反效果；
 * - 因此等待必须「感知挑战/水合」并自适应延长，而不是到点即失败。
 *
 * 决策与页面状态采样分离：调用方（dom-web.ts waitForComposer）每轮采样
 * 一次页面状态，本函数只做纯决策。
 *
 * 有界性（R1 评审 B1 修复，2026-12-10）：总上限 COMPOSER_WAIT_TOTAL_CAP_MS
 * 是从等待起点 startedAt 起算的**硬墙**——任何顺延都不得把 deadline 推过
 * startedAt + CAP；CF 与水合各只有**一次性**顺延标志（cfExtended /
 * hydrationExtended）。持久 CF 挑战页下等待必然在有界时间内走 timeout
 * 分支（回归用例：tests/composer-wait.test.ts「CF 持续态」组）。
 */
/** CF 挑战页标题特征（与 judgeHealth 的 CF 判据同源，含英文站形态） */
export declare const CF_TITLE_RE: RegExp;
/** 水合慢场景的一次性顺延量（grok 实测 ~75s，60s 覆盖绝大多数） */
export declare const HYDRATION_GRACE_MS = 60000;
/** CF 挑战场景的一次性顺延量（静默挑战典型 30-90s 自过） */
export declare const CF_GRACE_MS = 90000;
/** 自适应延长的总上限硬墙（startedAt + CAP；任何顺延不得越过该时刻） */
export declare const COMPOSER_WAIT_TOTAL_CAP_MS = 150000;
export interface ComposerWaitState {
    now: number;
    /** 本轮等待的起点（调用方进入 waitForComposer 的时刻）；硬墙 = startedAt + CAP */
    startedAt: number;
    deadline: number;
    title: string;
    readyState: string;
    hasComposer: boolean;
    /** CF 顺延是否已用过（一次性，防持久挑战页无限顺延——R1 评审 B1） */
    cfExtended: boolean;
    /** 水合顺延是否已用过（一次性，防死等） */
    hydrationExtended: boolean;
}
export type ComposerWaitReason = 'composer-found' | 'keep-polling' | 'cf-challenge-extend' | 'hydration-extend' | 'timeout';
export interface ComposerWaitStep {
    done: boolean;
    deadline: number;
    cfExtended: boolean;
    hydrationExtended: boolean;
    reason: ComposerWaitReason;
}
/** 单步决策：调用方每轮采样后调用，按 reason 决定继续等待/延长/失败 */
export declare function composerWaitStep(s: ComposerWaitState): ComposerWaitStep;
