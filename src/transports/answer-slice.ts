/**
 * 回复增量切片起点决策（纯函数，无 I/O，DSB-20261214-001）。
 *
 * 背景：dom-web 的 generateImpl 每轮从「最后一个助手节点」取文本，按基线决定
 * 本轮该 yield 哪一段。原逻辑在 count === baseline.count 时一律从
 * baseline.lastText.length 起切，隐含「旧文本是单调追加前缀」假设。豆包实测
 * 反例：同一 receive_message 节点被**新的短答整体替换**（长答 300 字 → 短答
 * 50 字），lastText 不再以基线为前缀，startAt > lastText.length → available
 * 为负 → 整段回复被吞成空串（API 200 但 answer=""）。
 *
 * 规则：
 * - 新节点（count > baselineCount）→ 整段新内容，起点 0；
 * - 同节点且 lastText 以 baselineText 开头（真·流式追加）→ 从旧长度继续；
 * - 其余（节点内容被替换/前缀改写）→ 整段都是新内容，起点 0。
 */
export function answerSliceStart(
  baselineCount: number,
  count: number,
  baselineText: string,
  lastText: string,
): number {
  if (count > baselineCount) return 0
  if (!lastText.startsWith(baselineText)) return 0
  return baselineText.length
}
