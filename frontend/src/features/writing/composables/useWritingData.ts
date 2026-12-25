/**
 * 写作练习数据管理
 * V3: 合并 versions 到 session，新增大纲阶段
 */
import { ref, shallowRef, computed } from 'vue'
import type {
  WritingFolder,
  WritingPrompt,
  WritingSession,
  WritingPageState,
  CreatePromptPayload,
  UpdateSessionPayload
} from '@/shared/types/writing'
import { TASK_TIME_LIMITS, promptHasFigure } from '@/shared/types/writing'
import { WritingApi } from '@/shared/api/writing'
import {
  getParagraphFeedback,
  getFinalScores,
  streamOutlineQuestion,
  editOutlineText,
  streamWritingQuestion,
  editWritingText,
  type WritingImageOptions
} from '@/shared/services/writing-ai'
import type { ChatMessage as AiChatMessage } from '@/shared/services/ai'
import { logger } from '@/shared/utils/logger'
import { useExpandableSet } from '@/shared/composables/useExpandableSet'
import { useWritingDrafts, type DraftField } from './useWritingDrafts'

const writingLogger = logger.create('Writing')

export interface UseWritingDataOptions {
  /**
   * 题目图表未能送达模型时的通知钩子，由 UI 层注入。
   * 数据层只负责把降级原因传出去，不直接碰 toast（与本文件其余错误处理保持同一分层）。
   */
  onImageSkipped?: (reason: string) => void
}

export function useWritingData(options: UseWritingDataOptions = {}) {
  // ============================================================================
  // 状态
  // ============================================================================

  const loading = ref(false)
  const folders = shallowRef<WritingFolder[]>([])
  const prompts = shallowRef<WritingPrompt[]>([])
  const selectedPrompt = ref<WritingPrompt | null>(null)

  // 会话相关状态
  const currentSession = ref<WritingSession | null>(null)
  const promptSessions = ref<WritingSession[]>([])
  const sessionChecking = ref(false)
  /** 正在等 AI 结果的会话。放在这一层：切会话、切 tab 会卸载工作区，但提交仍在进行 */
  const submittingSessions = ref(new Set<number>())
  /** 各会话已写作的秒数，供工作区切走再切回时接着计 */
  const elapsedBySession = new Map<number, number>()
  /** 未保存的题目笔记（key 为题目 id）；存在即表示正在编辑 */
  const notesDrafts = ref(new Map<number, string>())

  /** 阶段完全由选中的题目和会话决定，不单独存一份 */
  const pageState = computed<WritingPageState>(() =>
    currentSession.value?.status ?? (selectedPrompt.value ? 'prompt_selected' : 'idle')
  )

  // 每个题目的会话列表（sidebar 初始化时加载）。
  // 用 shallowRef：所有更新均整体重新赋值 .value（见下方 new Map(...) 写法），从不原地 .set，
  // 故无需对 Map 内每个 WritingSession 做深度响应式代理，省开销。
  const allSessions = shallowRef<Map<number, WritingSession[]>>(new Map())

  // UI 状态
  const { set: expandedFolders, toggle: toggleFolder } = useExpandableSet<number>()

  // ============================================================================
  // 计算属性
  // ============================================================================

  /**
   * 按文件夹分组的题目
   */
  const promptsByFolder = computed(() => {
    const grouped: Map<number | null, WritingPrompt[]> = new Map()

    // 初始化文件夹分组
    grouped.set(null, [])  // 未分类
    for (const folder of folders.value) {
      grouped.set(folder.id, [])
    }

    // 分配题目
    for (const prompt of prompts.value) {
      const list = grouped.get(prompt.folder_id) || grouped.get(null)!
      list.push(prompt)
    }

    return grouped
  })

  // ============================================================================
  // 数据加载
  // ============================================================================

  /**
   * 加载文件夹和题目
   */
  async function loadData() {
    loading.value = true
    try {
      const [foldersData, promptsData, sessionsData] = await Promise.all([
        WritingApi.getFolders(),
        WritingApi.getPrompts(),
        WritingApi.getSessions()  // 加载所有会话
      ])
      folders.value = foldersData
      prompts.value = promptsData

      // 按 prompt_id 分组
      const sessionMap = new Map<number, WritingSession[]>()
      for (const session of sessionsData) {
        if (session.prompt_id == null) continue
        const list = sessionMap.get(session.prompt_id) || []
        list.push(session)
        sessionMap.set(session.prompt_id, list)
      }
      allSessions.value = sessionMap
    } catch (e) {
      writingLogger.error('加载数据失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  // ============================================================================
  // 文件夹操作
  // ============================================================================

  async function createFolder(name: string) {
    loading.value = true
    try {
      const folder = await WritingApi.createFolder({ name })
      folders.value = [...folders.value, folder]
      expandedFolders.value.add(folder.id)
      return folder
    } catch (e) {
      writingLogger.error('创建文件夹失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function updateFolder(id: number, name: string) {
    loading.value = true
    try {
      const folder = await WritingApi.updateFolder(id, name)
      folders.value = folders.value.map(f => f.id === id ? folder : f)
      return folder
    } catch (e) {
      writingLogger.error('更新文件夹失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function deleteFolder(id: number) {
    loading.value = true
    try {
      await WritingApi.deleteFolder(id)
      folders.value = folders.value.filter(f => f.id !== id)
      expandedFolders.value.delete(id)
      // 更新题目的 folder_id
      prompts.value = prompts.value.map(p =>
        p.folder_id === id ? { ...p, folder_id: null } : p
      )
    } catch (e) {
      writingLogger.error('删除文件夹失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  // toggleFolder 由 useExpandableSet 提供（见上方解构）

  // ============================================================================
  // 题目操作
  // ============================================================================

  async function createPrompt(payload: CreatePromptPayload) {
    loading.value = true
    try {
      const prompt = await WritingApi.createPrompt(payload)
      prompts.value = [...prompts.value, prompt]
      if (payload.folder_id) {
        expandedFolders.value.add(payload.folder_id)
      }
      return prompt
    } catch (e) {
      writingLogger.error('创建题目失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function updatePrompt(id: number, payload: Partial<WritingPrompt>) {
    loading.value = true
    try {
      const prompt = await WritingApi.updatePrompt(id, payload)
      prompts.value = prompts.value.map(p => p.id === id ? prompt : p)
      if (selectedPrompt.value?.id === id) {
        selectedPrompt.value = prompt
      }
      return prompt
    } catch (e) {
      writingLogger.error('更新题目失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function deletePrompt(id: number) {
    loading.value = true
    try {
      await WritingApi.deletePrompt(id)
      prompts.value = prompts.value.filter(p => p.id !== id)
      if (selectedPrompt.value?.id === id) {
        clearSelection()
      }
      allSessions.value.get(id)?.forEach(s => drafts.discard(s.id))
    } catch (e) {
      writingLogger.error('删除题目失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function movePrompt(id: number, folderId: number | null) {
    loading.value = true
    try {
      await WritingApi.movePrompt(id, folderId)
      prompts.value = prompts.value.map(p =>
        p.id === id ? { ...p, folder_id: folderId } : p
      )
    } catch (e) {
      writingLogger.error('移动题目失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function updatePromptNotes(promptId: number, notes: string) {
    loading.value = true
    try {
      const updated = await WritingApi.updatePromptNotes(promptId, notes)
      prompts.value = prompts.value.map(p => p.id === promptId ? updated : p)
      if (selectedPrompt.value?.id === promptId) {
        selectedPrompt.value = updated
      }
      return updated
    } catch (e) {
      writingLogger.error('更新笔记失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  /** 每次改变选中项都递增；异步加载返回时不是最新一次选择就丢弃 */
  let selectionSeq = 0

  function clearSelection() {
    selectionSeq++
    selectedPrompt.value = null
    currentSession.value = null
    promptSessions.value = []
    sessionChecking.value = false
  }

  async function selectPrompt(prompt: WritingPrompt | null) {
    clearSelection()
    if (!prompt) return

    // 立即更新选中状态，右侧显示 prompt_selected
    selectedPrompt.value = prompt
    const seq = selectionSeq

    // 加载该题目下的所有会话
    sessionChecking.value = true
    try {
      const sessions = await WritingApi.getSessions(prompt.id)
      if (seq !== selectionSeq) return
      promptSessions.value = sessions

      // 如果有未完成的会话，自动加载它
      const inProgressSession = sessions.find(s => s.status !== 'completed')
      if (inProgressSession) {
        const session = await WritingApi.getSession(inProgressSession.id)
        if (seq !== selectionSeq) return
        currentSession.value = session
      }
    } catch (e) {
      writingLogger.error('加载会话失败:', e)
    } finally {
      if (seq === selectionSeq) sessionChecking.value = false
    }
  }

  // ============================================================================
  // 会话操作
  // ============================================================================

  /**
   * 选中一个具体的会话
   */
  async function selectSession(sessionId: number) {
    const seq = ++selectionSeq
    sessionChecking.value = true
    try {
      // 刚切走就切回来时，上一次的保存可能还在路上；等它落库再读，否则会读到旧内容
      await sessionWrites.get(sessionId)?.catch(() => {})
      const session = await WritingApi.getSession(sessionId)
      if (!session || seq !== selectionSeq) return
      currentSession.value = session
      // 确保 selectedPrompt 和 promptSessions 也同步
      if (session.prompt_id != null) {
        const prompt = prompts.value.find(p => p.id === session.prompt_id)
        if (prompt) {
          selectedPrompt.value = prompt
        }
        promptSessions.value = allSessions.value.get(session.prompt_id) || []
      }
    } catch (e) {
      writingLogger.error('加载会话失败:', e)
      throw e
    } finally {
      if (seq === selectionSeq) sessionChecking.value = false
    }
  }

  /**
   * 删除会话
   */
  async function deleteSession(sessionId: number) {
    try {
      await WritingApi.deleteSession(sessionId)
      drafts.discard(sessionId)
      const others = (list: WritingSession[]) => list.filter(s => s.id !== sessionId)
      promptSessions.value = others(promptSessions.value)
      allSessions.value = new Map([...allSessions.value].map(([pid, list]) => [pid, others(list)]))
      // 如果删除的是当前会话，清除它
      if (currentSession.value?.id === sessionId) {
        currentSession.value = null
      }
    } catch (e) {
      writingLogger.error('删除会话失败:', e)
      throw e
    }
  }

  /**
   * 创建会话并进入大纲阶段
   */
  async function startSession() {
    const prompt = selectedPrompt.value
    if (!prompt) return

    const seq = selectionSeq
    loading.value = true
    try {
      const session = await WritingApi.createSession({
        prompt_id: prompt.id,
        time_limit: TASK_TIME_LIMITS[prompt.task_type]
      })
      const existing = allSessions.value.get(prompt.id) || []
      allSessions.value = new Map(allSessions.value).set(prompt.id, [session, ...existing])
      if (seq === selectionSeq) {
        currentSession.value = session
        promptSessions.value = [session, ...promptSessions.value]
      }
    } catch (e) {
      writingLogger.error('创建会话失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  /** 把已知的改动合进内存里该会话的各份副本；是否正在看它由 id 决定 */
  function mergeSession(id: number, patch: UpdateSessionPayload) {
    const merge = (s: WritingSession) => s.id === id ? { ...s, ...patch } : s
    if (currentSession.value?.id === id) currentSession.value = merge(currentSession.value)
    promptSessions.value = promptSessions.value.map(merge)
    allSessions.value = new Map([...allSessions.value].map(([pid, list]) => [pid, list.map(merge)]))
  }

  /** 每个会话最近一次写入 */
  const sessionWrites = new Map<number, Promise<void>>()

  /**
   * 更新会话的唯一入口。目标由调用方在发起时确定，写入期间切走也不会写错会话。
   *
   * 同一会话的写入按发起顺序串行：自动保存和提交会前后脚发出，并行时旧稿可能后到、盖掉提交的内容。
   * 只合并 payload 而不用回包整行替换：回包是写入那一刻的快照，其他字段可能已经更新过。
   */
  function updateSession(id: number, payload: UpdateSessionPayload): Promise<void> {
    const previous = sessionWrites.get(id) ?? Promise.resolve()
    const write = previous.catch(() => {}).then(async () => {
      await WritingApi.updateSession(id, payload)
      mergeSession(id, payload)
      drafts.settle(id, payload)
    })
    sessionWrites.set(id, write)
    return write
  }

  const drafts = useWritingDrafts(updateSession)

  /** 记录当前会话的一次编辑（自动保存） */
  function editDraft(field: DraftField, text: string) {
    const session = currentSession.value
    if (session) drafts.edit(session.id, field, text, session[field])
  }

  // ============================================================================
  // 内容操作（替代原版本操作）
  // ============================================================================

  /**
   * 保存大纲并进入写作阶段
   */
  async function saveOutline(text: string) {
    if (!currentSession.value) return
    await updateSession(currentSession.value.id, { outline: text, status: 'writing' })
  }

  /** 进入修改阶段。界面先切换；写库失败不影响继续修改，提交终稿时会直接写 completed */
  function startRevision() {
    if (!currentSession.value) return
    const { id } = currentSession.value
    mergeSession(id, { status: 'revision' })
    updateSession(id, { status: 'revision' }).catch(e => {
      writingLogger.error('更新会话状态失败:', e)
    })
  }

  /**
   * 构造传给 AI 的题目图表选项。
   * 只有 Task 1 有图表题；Task 2 是纯文字题，传图纯属浪费 token。
   */
  function promptImage(prompt: WritingPrompt | null): WritingImageOptions | undefined {
    if (!promptHasFigure(prompt)) return undefined
    return {
      imageUrl: prompt.image_url,
      onImageSkipped: (reason) => {
        writingLogger.warn('题目图表未参与本次 AI 调用:', reason)
        options.onImageSkipped?.(reason)
      }
    }
  }

  /** 标记会话处于提交中，直到 task 结束 */
  async function whileSubmitting(sessionId: number, task: () => Promise<void>) {
    submittingSessions.value.add(sessionId)
    try {
      await task()
    } finally {
      submittingSessions.value.delete(sessionId)
    }
  }

  /**
   * 提交初稿并触发 AI 逐段反馈
   */
  async function submitDraft(content: string) {
    const session = currentSession.value
    const prompt = selectedPrompt.value
    if (!session || !prompt) return

    await whileSubmitting(session.id, async () => {
      // 先存初稿内容，但不改 status——AI 失败时不会残留"feedback 状态但 feedback 为空"的卡死态
      await updateSession(session.id, {
        draft_content: content,
        word_count: WritingApi.countWords(content)
      })

      // 调用 AI 获取逐段反馈（带大纲，保持论点方向；Task 1 另带题目图表）
      const feedback = await getParagraphFeedback(
        prompt.prompt_text,
        content,
        prompt.task_type,
        session.outline,
        promptImage(prompt)
      )

      // AI 成功后才落 feedback + status，页面随之切到反馈
      await updateSession(session.id, { feedback, status: 'feedback' })
    })
  }

  /**
   * 提交终稿并触发 AI 评分
   */
  async function submitFinal(content: string, timeSpent: number) {
    const session = currentSession.value
    const prompt = selectedPrompt.value
    if (!session || !prompt) return

    await whileSubmitting(session.id, async () => {
      // 保存终稿
      await updateSession(session.id, {
        final_content: content,
        word_count: WritingApi.countWords(content)
      })

      // 获取最终评分
      const scores = await getFinalScores(
        prompt.prompt_text,
        content,
        prompt.task_type,
        promptImage(prompt)
      )

      // 保存评分、时间并完成会话（单次写入）
      await updateSession(session.id, {
        scores,
        status: 'completed',
        time_spent: timeSpent,
        completed_at: new Date().toISOString()
      })
    })
  }

  /**
   * 大纲问答（流式 + 多轮记忆，不修改大纲）
   * outline 由组件传入编辑框里的当前文本：库里的大纲要等自动保存，会落后
   */
  function handleOutlineAsk(
    outline: string,
    question: string,
    history: AiChatMessage[] = [],
    selectedText?: string,
    signal?: AbortSignal
  ): AsyncGenerator<string> {
    if (!selectedPrompt.value) {
      throw new Error('No selected prompt')
    }

    return streamOutlineQuestion(
      selectedPrompt.value.prompt_text,
      outline,
      question,
      history,
      selectedText,
      signal,
      promptImage(selectedPrompt.value)
    )
  }

  /**
   * 编辑大纲选中文本
   */
  async function handleOutlineEdit(
    outline: string,
    selectedText: string,
    instruction: string
  ): Promise<{ reply: string; modified: string }> {
    if (!selectedPrompt.value) {
      throw new Error('No selected prompt')
    }

    return editOutlineText(
      selectedPrompt.value.prompt_text,
      outline,
      selectedText,
      instruction,
      promptImage(selectedPrompt.value)
    )
  }

  /**
   * 正文问答（流式 + 多轮记忆）
   * essayContext 由组件传入（初稿/终稿的当前文本），题目与 Task 1 图表由本层补齐
   */
  function handleEssayAsk(
    essayContext: string,
    question: string,
    history: AiChatMessage[] = [],
    selectedText?: string,
    signal?: AbortSignal
  ): AsyncGenerator<string> {
    if (!selectedPrompt.value) {
      throw new Error('No selected prompt')
    }

    return streamWritingQuestion(
      selectedPrompt.value.prompt_text,
      essayContext,
      question,
      history,
      selectedText,
      signal,
      promptImage(selectedPrompt.value)
    )
  }

  /**
   * 编辑正文选中文本
   */
  async function handleEssayEdit(
    essayContext: string,
    selectedText: string,
    instruction: string
  ): Promise<string> {
    if (!selectedPrompt.value) {
      throw new Error('No selected prompt')
    }

    return editWritingText(
      selectedPrompt.value.prompt_text,
      essayContext,
      selectedText,
      instruction,
      promptImage(selectedPrompt.value)
    )
  }

  // ============================================================================
  // 返回
  // ============================================================================

  return {
    // 状态
    loading,
    sessionChecking,
    folders,
    prompts,
    selectedPrompt,
    currentSession,
    promptSessions,
    allSessions,
    pageState,
    submittingSessions,
    elapsedBySession,
    notesDrafts,
    expandedFolders,

    // 计算属性
    promptsByFolder,

    // 数据加载
    loadData,

    // 文件夹操作
    createFolder,
    updateFolder,
    deleteFolder,
    toggleFolder,

    // 题目操作
    createPrompt,
    updatePrompt,
    updatePromptNotes,
    deletePrompt,
    movePrompt,
    selectPrompt,

    // 会话操作
    selectSession,
    deleteSession,
    startSession,
    updateSession,

    // 草稿自动保存
    editDraft,
    restoreDraft: drafts.restore,
    flushDrafts: drafts.flush,

    // 内容操作
    saveOutline,
    startRevision,
    submitDraft,
    submitFinal,
    handleOutlineAsk,
    handleOutlineEdit,
    handleEssayAsk,
    handleEssayEdit
  }
}
