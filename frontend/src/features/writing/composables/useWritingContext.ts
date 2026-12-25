/**
 * 写作练习 Context
 * 使用 Provide/Inject 在组件树中共享状态
 */
import { provide, inject, type InjectionKey, type Ref, type ComputedRef } from 'vue'
import type {
  WritingFolder,
  WritingPrompt,
  WritingSession,
  WritingPageState,
  CreatePromptPayload,
  UpdateSessionPayload,
} from '@/shared/types/writing'
import type { ChatMessage as AiChatMessage } from '@/shared/services/ai'
import { useWritingData } from './useWritingData'
import type { DraftField, RestoredDraft } from './useWritingDrafts'
import { useConfirm } from '@/shared/composables/useConfirm'
import { useToast } from '@/shared/composables/useToast'

/**
 * Writing Context 接口
 */
export interface WritingContext {
  // 状态（只读）
  loading: Ref<boolean>
  sessionChecking: Ref<boolean>
  folders: Ref<WritingFolder[]>
  prompts: Ref<WritingPrompt[]>
  selectedPrompt: Ref<WritingPrompt | null>
  currentSession: Ref<WritingSession | null>
  promptSessions: Ref<WritingSession[]>
  allSessions: Ref<Map<number, WritingSession[]>>
  pageState: ComputedRef<WritingPageState>
  submittingSessions: Ref<Set<number>>
  elapsedBySession: Map<number, number>
  notesDrafts: Ref<Map<number, string>>
  expandedFolders: Ref<Set<number>>

  // 计算属性
  promptsByFolder: ComputedRef<Map<number | null, WritingPrompt[]>>

  // 文件夹操作
  createFolder: (name: string) => Promise<WritingFolder>
  updateFolder: (id: number, name: string) => Promise<WritingFolder>
  deleteFolder: (id: number) => Promise<void>
  toggleFolder: (id: number) => void

  // 题目操作
  createPrompt: (payload: CreatePromptPayload) => Promise<WritingPrompt>
  updatePrompt: (id: number, payload: Partial<WritingPrompt>) => Promise<WritingPrompt>
  updatePromptNotes: (promptId: number, notes: string) => Promise<WritingPrompt>
  deletePrompt: (id: number) => Promise<void>
  movePrompt: (id: number, folderId: number | null) => Promise<void>
  selectPrompt: (prompt: WritingPrompt | null) => Promise<void>

  // 会话操作
  selectSession: (sessionId: number) => Promise<void>
  deleteSession: (sessionId: number) => Promise<void>
  startSession: () => Promise<void>
  updateSession: (id: number, payload: UpdateSessionPayload) => Promise<void>

  // 草稿自动保存
  editDraft: (field: DraftField, text: string) => void
  restoreDraft: (session: WritingSession, field: DraftField) => RestoredDraft
  flushDrafts: () => Promise<void>

  // 内容操作
  saveOutline: (text: string) => Promise<void>
  startRevision: () => void
  submitDraft: (content: string) => Promise<void>
  submitFinal: (content: string, timeSpent: number) => Promise<void>
  handleOutlineAsk: (
    outline: string,
    question: string,
    history: AiChatMessage[],
    selectedText?: string,
    signal?: AbortSignal
  ) => AsyncGenerator<string>
  handleOutlineEdit: (
    outline: string,
    selectedText: string,
    instruction: string
  ) => Promise<{ reply: string; modified: string }>
  handleEssayAsk: (
    essayContext: string,
    question: string,
    history: AiChatMessage[],
    selectedText?: string,
    signal?: AbortSignal
  ) => AsyncGenerator<string>
  handleEssayEdit: (
    essayContext: string,
    selectedText: string,
    instruction: string
  ) => Promise<string>

  // 数据加载
  loadData: () => Promise<void>
}

/**
 * 创建 Writing Context 的参数
 */
export interface CreateWritingContextOptions {
  /** Task 1 题目图表未能送达模型时的提示回调，由页面层接到 toast */
  onImageSkipped?: (reason: string) => void
}

const WRITING_CONTEXT_KEY: InjectionKey<WritingContext> = Symbol('writing-context')

/**
 * 创建并提供 Writing Context
 * 在 HomePage 中调用，供 WritingSidebar 和 WritingPage 共享
 */
export function createWritingContext(options: CreateWritingContextOptions = {}) {
  const data = useWritingData({ onImageSkipped: options.onImageSkipped })
  const { confirm } = useConfirm()
  const toast = useToast()

  /** 用于点一下就执行、没有输入要保留的操作：失败时提示即可（data 层已记日志） */
  async function withErrorToast(label: string, action: () => Promise<void>) {
    try {
      await action()
    } catch {
      toast.error(`${label}失败，请检查网络后重试`)
    }
  }

  // 包装删除操作，添加确认
  async function handleDeleteFolder(id: number) {
    if (!(await confirm('删除文件夹？文件夹内的题目将移至"未分类"。'))) return
    await withErrorToast('删除文件夹', () => data.deleteFolder(id))
  }

  async function handleDeletePrompt(id: number) {
    if (!(await confirm({ message: '确定要删除此题目吗？相关的练习记录也会被删除。', danger: true }))) return
    await withErrorToast('删除题目', () => data.deletePrompt(id))
  }

  async function handleDeleteSession(sessionId: number) {
    if (!(await confirm({ message: '确定要删除此练习记录吗？', danger: true }))) return
    await withErrorToast('删除练习记录', () => data.deleteSession(sessionId))
  }

  // 包装选中操作
  async function handleSelectPrompt(prompt: WritingPrompt | null) {
    // 有 session 的题目：不走 selectPrompt（由 PromptItem 内部展开 session 列表）
    if (prompt && (data.allSessions.value.get(prompt.id) || []).length > 0) return

    // 无 session 的题目：再点一次取消选中
    const isToggleOff = data.selectedPrompt.value?.id === prompt?.id
    await data.selectPrompt(isToggleOff ? null : prompt)
  }

  const context: WritingContext = {
    // 状态
    loading: data.loading,
    sessionChecking: data.sessionChecking,
    folders: data.folders,
    prompts: data.prompts,
    selectedPrompt: data.selectedPrompt,
    currentSession: data.currentSession,
    promptSessions: data.promptSessions,
    allSessions: data.allSessions,
    pageState: data.pageState,
    submittingSessions: data.submittingSessions,
    elapsedBySession: data.elapsedBySession,
    notesDrafts: data.notesDrafts,
    expandedFolders: data.expandedFolders,

    // 计算属性
    promptsByFolder: data.promptsByFolder,

    // 文件夹操作
    createFolder: data.createFolder,
    updateFolder: data.updateFolder,
    deleteFolder: handleDeleteFolder,
    toggleFolder: data.toggleFolder,

    // 题目操作
    createPrompt: data.createPrompt,
    updatePrompt: data.updatePrompt,
    updatePromptNotes: data.updatePromptNotes,
    deletePrompt: handleDeletePrompt,
    movePrompt: data.movePrompt,
    selectPrompt: handleSelectPrompt,

    // 会话操作
    selectSession: (sessionId) => withErrorToast('打开练习', () => data.selectSession(sessionId)),
    deleteSession: handleDeleteSession,
    startSession: () => withErrorToast('开始练习', data.startSession),
    updateSession: data.updateSession,

    // 草稿自动保存
    editDraft: data.editDraft,
    restoreDraft: data.restoreDraft,
    flushDrafts: data.flushDrafts,

    // 内容操作
    saveOutline: data.saveOutline,
    startRevision: data.startRevision,
    submitDraft: data.submitDraft,
    submitFinal: data.submitFinal,
    handleOutlineAsk: data.handleOutlineAsk,
    handleOutlineEdit: data.handleOutlineEdit,
    handleEssayAsk: data.handleEssayAsk,
    handleEssayEdit: data.handleEssayEdit,

    // 数据加载
    loadData: data.loadData
  }

  provide(WRITING_CONTEXT_KEY, context)

  return context
}

/**
 * 在子组件中注入 Writing Context
 */
export function useWritingContext(): WritingContext {
  const context = inject(WRITING_CONTEXT_KEY)
  if (!context) {
    throw new Error('useWritingContext must be used within HomePage')
  }
  return context
}
