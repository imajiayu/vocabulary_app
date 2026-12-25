/**
 * 这次回车是不是在确认输入法候选，而不是提交。配合 keydown 使用：
 * keyup 时组合已经结束，分不出来。
 * Chrome 在组合期间 isComposing 为 true；Safari 先发 compositionend 再发 keydown，只剩 keyCode 229 可认。
 */
export function isImeEnter(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229
}
