import { describe, it, expect } from 'vitest'
import { answerSliceStart } from '../src/transports/answer-slice.js'

describe('answerSliceStart (DSB-20261214-001)', () => {
  it('新节点：从 0 起切（整段新回复）', () => {
    expect(answerSliceStart(1, 2, '旧答案很长很长', '新答案')).toBe(0)
  })

  it('同节点单调追加：从旧文本长度继续（只 yield 新增尾巴）', () => {
    expect(answerSliceStart(1, 1, '前半段', '前半段后半段')).toBe(3)
  })

  it('同节点被更短的新答替换：从 0 起切（原 bug：旧长度 > 新长度 → 空答案）', () => {
    expect(answerSliceStart(1, 1, '这是一个三百字的长答案'.repeat(30), '短答 UPG-05-DOUBAO')).toBe(0)
  })

  it('同节点前缀被改写（非替换、非追加）：从 0 起切', () => {
    expect(answerSliceStart(1, 1, '旧的前缀内容', '新的前缀内容')).toBe(0)
  })

  it('基线为空：起点 0', () => {
    expect(answerSliceStart(0, 0, '', '第一次回答')).toBe(0)
  })

  it('新答恰好以旧答开头但更长：仍从旧长度继续（真流式场景）', () => {
    expect(answerSliceStart(2, 2, 'UPG', 'UPG-09-DOUBAO')).toBe(3)
  })
})
