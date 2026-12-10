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
export const CF_TITLE_RE = /请稍候|Just a moment|Verify you are human/i

/** 水合慢场景的一次性顺延量（grok 实测 ~75s，60s 覆盖绝大多数） */
export const HYDRATION_GRACE_MS = 60_000

/** CF 挑战场景的一次性顺延量（静默挑战典型 30-90s 自过） */
export const CF_GRACE_MS = 90_000

/** 自适应延长的总上限硬墙（startedAt + CAP；任何顺延不得越过该时刻） */
export const COMPOSER_WAIT_TOTAL_CAP_MS = 150_000

export interface ComposerWaitState {
  now: number
  /** 本轮等待的起点（调用方进入 waitForComposer 的时刻）；硬墙 = startedAt + CAP */
  startedAt: number
  deadline: number
  title: string
  readyState: string
  hasComposer: boolean
  /** CF 顺延是否已用过（一次性，防持久挑战页无限顺延——R1 评审 B1） */
  cfExtended: boolean
  /** 水合顺延是否已用过（一次性，防死等） */
  hydrationExtended: boolean
}

export type ComposerWaitReason =
  | 'composer-found'
  | 'keep-polling'
  | 'cf-challenge-extend'
  | 'hydration-extend'
  | 'timeout'

export interface ComposerWaitStep {
  done: boolean
  deadline: number
  cfExtended: boolean
  hydrationExtended: boolean
  reason: ComposerWaitReason
}

/** 顺延但绝不越过硬墙、也不缩短调用方既有更长预算：
 *  newDeadline = max(deadline, min(want, startedAt + CAP)) */
function extend(s: ComposerWaitState, want: number): number {
  return Math.max(s.deadline, Math.min(want, s.startedAt + COMPOSER_WAIT_TOTAL_CAP_MS))
}

/** 单步决策：调用方每轮采样后调用，按 reason 决定继续等待/延长/失败 */
export function composerWaitStep(s: ComposerWaitState): ComposerWaitStep {
  if (s.hasComposer) {
    return { done: true, deadline: s.deadline, cfExtended: s.cfExtended, hydrationExtended: s.hydrationExtended, reason: 'composer-found' }
  }
  const cf = CF_TITLE_RE.test(s.title)
  // CF 挑战：一次性顺延（cfExtended 标志防持久挑战页把 deadline 无限重推——B1）。
  // 硬墙封顶：即使 CF 晚到（预算已尽后才出现），顺延也不得越过 startedAt + CAP。
  if (cf && !s.cfExtended) {
    return {
      done: false,
      deadline: extend(s, s.now + CF_GRACE_MS),
      cfExtended: true,
      hydrationExtended: s.hydrationExtended,
      reason: 'cf-challenge-extend',
    }
  }
  if (s.now < s.deadline) {
    return { done: false, deadline: s.deadline, cfExtended: s.cfExtended, hydrationExtended: s.hydrationExtended, reason: 'keep-polling' }
  }
  // 到点仍无 composer：文档完整加载、标题正常（非 CF 态——CF 已在上面分支处理）
  // = 水合慢，一次性顺延；readyState 未完成或标题为空（导航中间态/采样失败）
  // 不顺延，照常判超时。
  if (!s.hydrationExtended && !cf && s.readyState === 'complete' && s.title) {
    return {
      done: false,
      deadline: extend(s, s.now + HYDRATION_GRACE_MS),
      cfExtended: s.cfExtended,
      hydrationExtended: true,
      reason: 'hydration-extend',
    }
  }
  return { done: false, deadline: s.deadline, cfExtended: s.cfExtended, hydrationExtended: s.hydrationExtended, reason: 'timeout' }
}
