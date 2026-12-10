import { describe, it, expect } from 'vitest'
import { SITES } from '../src/sites.js'

describe('doubao selector registry (DSB-20261210-001)', () => {
  it('assistantSelector 必须限定 receive_message——裸 message_text_content 会抓到用户回显', () => {
    expect(SITES.doubao.assistantSelector).toBe(
      '[data-testid="receive_message"] [data-testid="message_text_content"]',
    )
  })

  it('doneScript 同样限定 receive_message（防用户回显误判完成）', () => {
    expect(SITES.doubao.doneScript).toContain('[data-testid="receive_message"] [data-testid="message_text_content"]')
    expect(SITES.doubao.doneScript).not.toContain('querySelectorAll(\'[data-testid="message_text_content"]\')')
  })

  it('composer 双形态兼容保持（chat_input_input 新 + chat-input 旧）', () => {
    expect(SITES.doubao.composerSelector).toContain('chat_input_input')
    expect(SITES.doubao.composerSelector).toContain('chat-input')
    expect(SITES.doubao.sendSelector).toBe('[data-testid="chat_input_send_button"]')
  })
})
