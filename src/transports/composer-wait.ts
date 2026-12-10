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
 * 一次页面状态，本函数只做纯决策。总等待上限 COMPOSER_WAIT_TOTAL_CAP_MS
 * 从「本轮采样时刻」起算，绝不缩短调用方给定的更长预算。
 */

/** CF 挑战页标题特征（与 judgeHealth 的 CF 判据同源，含英文站形态） */
export const CF_TITLE_RE = /请稍候|Just a moment|Verify you are human/i

/** 水合慢场景的一次性顺延量（grok 实测 ~75s，60s 覆盖绝大多数） */
export const HYDRATION_GRACE_MS = 60_000

/** CF 挑战场景的顺延量（静默挑战典型 30-90s 自过） */
export const CF_GRACE_MS = 90_000

/** 自适应延长的总上限（从采样时刻起算；interactive 挑战到点照常失败，
 *  失败消息含 title 供 judgeHealth/上层分类） */
export const COMPOSER_WAIT_TOTAL_CAP_MS = 150_000

export interface ComposerWaitState {
  now: number
  deadline: number
  title: string
  readyState: string
  hasComposer: boolean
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
  hydrationExtended: boolean
  reason: ComposerWaitReason
}

/** 顺延但不缩短调用方既有更长预算：newDeadline = max(deadline, min(want, now+CAP)) */
function extend(s: ComposerWaitState, want: number): number {
  return Math.max(s.deadline, Math.min(want, s.now + COMPOSER_WAIT_TOTAL_CAP_MS))
}

/** 单步决策：调用方每轮采样后调用，按 reason 决定继续等待/延长/失败 */
export function composerWaitStep(s: ComposerWaitState): ComposerWaitStep {
  if (s.hasComposer) {
    return { done: true, deadline: s.deadline, hydrationExtended: s.hydrationExtended, reason: 'composer-found' }
  }
  if (CF_TITLE_RE.test(s.title)) {
    return {
      done: false,
      deadline: extend(s, s.now + CF_GRACE_MS),
      hydrationExtended: s.hydrationExtended,
      reason: 'cf-challenge-extend',
    }
  }
  if (s.now < s.deadline) {
    return { done: false, deadline: s.deadline, hydrationExtended: s.hydrationExtended, reason: 'keep-polling' }
  }
  // 到点仍无 composer：文档完整加载且标题正常 = 水合慢，一次性顺延；
  // readyState 未完成或标题为空（导航中间态）不顺延，照常判超时。
  if (!s.hydrationExtended && s.readyState === 'complete' && s.title) {
    return {
      done: false,
      deadline: extend(s, s.now + HYDRATION_GRACE_MS),
      hydrationExtended: true,
      reason: 'hydration-extend',
    }
  }
  return { done: false, deadline: s.deadline, hydrationExtended: s.hydrationExtended, reason: 'timeout' }
}
