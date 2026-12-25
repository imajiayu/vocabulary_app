import { ref, nextTick, type Ref } from 'vue'

/**
 * 行内编辑状态机：开关 + 草稿 + 输入框 ref + start/submit/cancel。
 *
 * 抽自 FolderItem / QuestionItem / TopicItem 三处逐字重复的"重命名"逻辑。三者此前各自实现：
 * 草稿从 prop 取、聚焦（重命名全选）、提交时 trim 并仅在"非空且有变更"时落库、取消复位。
 *
 * 草稿在 start() 时从 source() 取，故无需 watch(prop) 同步——每次进入编辑都重读最新值。
 * submit() 防 enter 与 blur 接连触发导致的二次提交。blur 绑定由模板决定（编辑机 @blur=submit），
 * composable 不强制；绑了 blur 的模板若有「取消」按钮，要用 @mousedown.prevent 避免点击时先失焦提交。
 */
export interface InlineEditOptions {
  /** 当前值来源（通常是 prop getter）；start/cancel 用它初始化/复位草稿 */
  source: () => string
  /**
   * 提交回调；仅当草稿 trim 后非空且与 source() 不同才调用。
   * 失败时自行提示用户并抛错：编辑框停在原处、草稿保留，可以直接重试
   */
  onSubmit: (value: string) => unknown
  /** 聚焦后是否全选（重命名场景常用 true） */
  selectOnFocus?: boolean
}

export interface InlineEditApi {
  isActive: Ref<boolean>
  draft: Ref<string>
  inputRef: Ref<HTMLInputElement | HTMLTextAreaElement | null>
  start: () => void
  submit: () => Promise<void>
  cancel: () => void
}

export function useInlineEdit(options: InlineEditOptions): InlineEditApi {
  const { source, onSubmit, selectOnFocus = true } = options

  const isActive = ref(false)
  const draft = ref('')
  const inputRef = ref<HTMLInputElement | HTMLTextAreaElement | null>(null)
  // 落库期间 isActive 仍为 true（输入框要留到成功为止），单靠它拦不住紧跟着的 blur
  let submitting = false

  function start() {
    draft.value = source()
    isActive.value = true
    nextTick(() => {
      inputRef.value?.focus()
      if (selectOnFocus) inputRef.value?.select()
    })
  }

  async function submit() {
    if (!isActive.value || submitting) return
    const value = draft.value.trim()
    if (value && value !== source()) {
      submitting = true
      try {
        await onSubmit(value)
      } catch {
        return
      } finally {
        submitting = false
      }
    }
    isActive.value = false
  }

  function cancel() {
    isActive.value = false
    draft.value = source()
  }

  return { isActive, draft, inputRef, start, submit, cancel }
}
