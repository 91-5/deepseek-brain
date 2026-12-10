import { describe, it, expect } from 'vitest'
import {
  composerWaitStep,
  CF_TITLE_RE,
  CF_GRACE_MS,
  HYDRATION_GRACE_MS,
  COMPOSER_WAIT_TOTAL_CAP_MS,
} from '../src/transports/composer-wait.js'

const BASE = { now: 100_000, startedAt: 100_000, deadline: 145_000, title: 'Grok', readyState: 'complete', hasComposer: false, cfExtended: false, hydrationExtended: false }

describe('composerWaitStep (DSB-20261210-001)', () => {
  it('命中 composer 即完成——即使超预算、即使 title 是挑战页', () => {
    const r = composerWaitStep({ ...BASE, hasComposer: true, title: 'Just a moment' })
    expect(r.done).toBe(true)
    expect(r.reason).toBe('composer-found')
    expect(r.deadline).toBe(BASE.deadline)
  })

  it('CF 挑战：预算顺延到 now+90s（原预算更小）', () => {
    const r = composerWaitStep({ ...BASE, title: '请稍候…' })
    expect(r.done).toBe(false)
    expect(r.reason).toBe('cf-challenge-extend')
    expect(r.deadline).toBe(BASE.now + CF_GRACE_MS)
    expect(r.hydrationExtended).toBe(false)
  })

  it('CF 挑战：不缩短调用方更长的既有预算', () => {
    const r = composerWaitStep({ ...BASE, deadline: BASE.now + 120_000, title: 'Just a moment' })
    expect(r.deadline).toBe(BASE.now + 120_000)
  })

  it('CF 挑战：顺延量受总上限约束（GRACE ≤ CAP 不变量）', () => {
    const r = composerWaitStep({ ...BASE, deadline: BASE.now + 10_000, title: 'Verify you are human' })
    expect(r.deadline).toBe(BASE.now + CF_GRACE_MS)
    expect(CF_GRACE_MS).toBeLessThanOrEqual(COMPOSER_WAIT_TOTAL_CAP_MS)
  })

  it('未到预算且非挑战：继续安静轮询，deadline 不变', () => {
    const r = composerWaitStep({ ...BASE })
    expect(r.done).toBe(false)
    expect(r.reason).toBe('keep-polling')
    expect(r.deadline).toBe(BASE.deadline)
  })

  it('到点无 composer + 文档完整 + 标题正常：一次性水合顺延', () => {
    const r = composerWaitStep({ ...BASE, now: 146_000 })
    expect(r.done).toBe(false)
    expect(r.reason).toBe('hydration-extend')
    expect(r.deadline).toBe(146_000 + HYDRATION_GRACE_MS)
    expect(r.hydrationExtended).toBe(true)
  })

  it('水合顺延已用过：到点即超时，不再顺延', () => {
    const r = composerWaitStep({ ...BASE, now: 146_000, hydrationExtended: true })
    expect(r.done).toBe(false)
    expect(r.reason).toBe('timeout')
    expect(r.deadline).toBe(BASE.deadline)
  })

  it('文档仍在加载（readyState≠complete）：不顺延，判超时', () => {
    const r = composerWaitStep({ ...BASE, now: 146_000, readyState: 'loading' })
    expect(r.reason).toBe('timeout')
  })

  it('标题为空（导航中间态）：不顺延，判超时', () => {
    const r = composerWaitStep({ ...BASE, now: 146_000, title: '' })
    expect(r.reason).toBe('timeout')
  })

  it('水合顺延量受总上限约束（GRACE ≤ CAP 不变量）', () => {
    const r = composerWaitStep({ ...BASE, now: 146_000, deadline: 146_000 })
    expect(r.deadline).toBe(146_000 + HYDRATION_GRACE_MS)
    expect(HYDRATION_GRACE_MS).toBeLessThanOrEqual(COMPOSER_WAIT_TOTAL_CAP_MS)
  })

  it('CF 正则覆盖中英文挑战形态', () => {
    expect(CF_TITLE_RE.test('请稍候…')).toBe(true)
    expect(CF_TITLE_RE.test('Just a moment...')).toBe(true)
    expect(CF_TITLE_RE.test('Verify you are human')).toBe(true)
    expect(CF_TITLE_RE.test('Grok')).toBe(false)
    expect(CF_TITLE_RE.test('ChatGPT - New chat')).toBe(false)
  })

  // ── R1 评审 B1/C2 回归组：CF 持续态必须有界 ──────────────────────────

  it('CF 持续态：有界终止——deadline 永不越过 startedAt+CAP 硬墙，最终走 timeout 分支', () => {
    const wall = BASE.startedAt + COMPOSER_WAIT_TOTAL_CAP_MS
    let s = { ...BASE, title: '请稍候…', cfExtended: false }
    let r = composerWaitStep(s)
    let polls = 0
    while (r.reason !== 'timeout') {
      expect(r.deadline).toBeLessThanOrEqual(wall)
      polls++
      expect(polls).toBeLessThan(200) // 200 拍 = 400s ≫ CAP，防死循环回归
      s = { ...s, now: s.now + 2000, deadline: r.deadline, cfExtended: r.cfExtended, hydrationExtended: r.hydrationExtended }
      r = composerWaitStep(s)
    }
    expect(r.reason).toBe('timeout')
    expect(s.now).toBeLessThanOrEqual(wall)
  })

  it('CF 晚到（预算已尽才出现）：仍一次性顺延，但被 startedAt+CAP 硬墙封顶', () => {
    const r = composerWaitStep({ ...BASE, now: BASE.startedAt + 140_000, deadline: BASE.startedAt + 45_000, title: 'Just a moment' })
    expect(r.reason).toBe('cf-challenge-extend')
    expect(r.deadline).toBe(BASE.startedAt + COMPOSER_WAIT_TOTAL_CAP_MS)
    expect(r.cfExtended).toBe(true)
  })

  it('CF 已顺延过且预算尽：直接 timeout——水合分支不得接住 CF 态', () => {
    const r = composerWaitStep({ ...BASE, now: 200_000, deadline: 190_000, cfExtended: true, title: '请稍候…' })
    expect(r.reason).toBe('timeout')
  })

  it('CF 顺延窗口内（cfExtended=true 且未到 deadline）：继续安静轮询，标志保持', () => {
    const r = composerWaitStep({ ...BASE, cfExtended: true, title: '请稍候…' })
    expect(r.reason).toBe('keep-polling')
    expect(r.cfExtended).toBe(true)
    expect(r.deadline).toBe(BASE.deadline)
  })
})
