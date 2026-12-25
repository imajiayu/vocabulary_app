import { provide, inject, computed, type InjectionKey, type Ref, type ComputedRef } from 'vue'
import type { Question, TopicGroup } from '@/shared/types'
import { useSpeakingData } from './useSpeakingData'
import { useConfirm } from '@/shared/composables/useConfirm'
import { useToast } from '@/shared/composables/useToast'

/**
 * Speaking Context 接口
 * 提供给深层组件的状态和操作函数
 */
export interface SpeakingContext {
  // 状态 (只读)
  loading: Ref<boolean>
  expandedParts: Ref<Set<number>>
  expandedTopics: Ref<Set<number>>
  selectedQuestionId: ComputedRef<number | null>

  // 搜索（子组件用于高亮、展开覆盖、「命中 / 全部」计数）
  searchQuery: Ref<string>
  isSearching: ComputedRef<boolean>
  searchCollapsedParts: Ref<Set<number>>
  searchCollapsedTopics: Ref<Set<number>>
  partTopicTotals: ComputedRef<Record<number, number>>
  topicQuestionTotals: ComputedRef<Record<number, number>>

  // Part 操作
  togglePart: (partNumber: number) => void

  // Topic 操作
  toggleTopic: (topicId: number) => void
  addTopic: (partNumber: number, title: string) => Promise<TopicGroup>
  editTopic: (topicId: number, title: string) => Promise<TopicGroup>
  deleteTopic: (topicId: number) => Promise<void>

  // Question 操作
  addQuestion: (topicId: number, text: string) => Promise<Question>
  editQuestion: (questionId: number, text: string) => Promise<Question>
  deleteQuestion: (questionId: number) => Promise<void>
  selectQuestion: (question: Question) => void

  // 需要向外部通知的回调
  onQuestionSelected?: (question: Question | null) => void
}

/**
 * 创建 Speaking Context 的参数
 */
export interface CreateSpeakingContextOptions {
  /** 当前选中题由外部（HomePage）持有，这里只读，不留副本 */
  selectedQuestionId: () => number | undefined
  onQuestionSelected?: (question: Question | null) => void
  /** 题目内容变了（题目改字、所属主题改名），由持有当前题的一方按 id 换成新对象 */
  onQuestionsUpdated?: (questions: Question[]) => void
}

const SPEAKING_CONTEXT_KEY: InjectionKey<SpeakingContext> = Symbol('speaking-context')

/**
 * 创建并提供 Speaking Context
 * 在 SpeakingSidebar 中调用，整合 useSpeakingData 并提供给子组件
 */
export function createSpeakingContext(options: CreateSpeakingContextOptions) {
  const data = useSpeakingData()
  const { confirm } = useConfirm()
  const toast = useToast()

  const selectedQuestionId = computed(() => options.selectedQuestionId() ?? null)

  /** 写操作失败时提示并继续抛出，由输入框决定保留草稿 */
  async function withErrorToast<T>(label: string, action: () => Promise<T>): Promise<T> {
    try {
      return await action()
    } catch (error) {
      toast.error(`${label}失败，请检查网络后重试`)
      throw error
    }
  }

  async function handleDeleteTopic(topicId: number) {
    if (!(await confirm({ message: '确定要删除此主题及其所有问题吗？', danger: true }))) return
    const topic = data.topics.value.find(t => t.id === topicId)
    try {
      await withErrorToast('删除主题', () => data.deleteTopic(topicId))
    } catch {
      return // 已提示
    }
    if (topic?.questions.some(q => q.id === selectedQuestionId.value)) {
      options.onQuestionSelected?.(null)
    }
  }

  async function handleDeleteQuestion(questionId: number) {
    if (!(await confirm({ message: '确定要删除此问题吗？', danger: true }))) return
    try {
      await withErrorToast('删除问题', () => data.deleteQuestion(questionId))
    } catch {
      return // 已提示
    }
    if (selectedQuestionId.value === questionId) {
      options.onQuestionSelected?.(null)
    }
  }

  // 包装编辑操作，把新内容同步给练习区
  async function handleEditTopic(topicId: number, title: string) {
    const topic = await withErrorToast('编辑主题', () => data.editTopic(topicId, title))
    options.onQuestionsUpdated?.(topic.questions)
    return topic
  }

  async function handleEditQuestion(questionId: number, text: string) {
    const question = await withErrorToast('编辑问题', () => data.editQuestion(questionId, text))
    options.onQuestionsUpdated?.([question])
    return question
  }

  // 再次点击已选中的题 = 取消选中
  function handleSelectQuestion(question: Question) {
    options.onQuestionSelected?.(selectedQuestionId.value === question.id ? null : question)
  }

  const context: SpeakingContext = {
    // 状态
    loading: data.loading,
    expandedParts: data.expandedParts,
    expandedTopics: data.expandedTopics,
    selectedQuestionId,

    // 搜索
    searchQuery: data.searchQuery,
    isSearching: data.isSearching,
    searchCollapsedParts: data.searchCollapsedParts,
    searchCollapsedTopics: data.searchCollapsedTopics,
    partTopicTotals: data.partTopicTotals,
    topicQuestionTotals: data.topicQuestionTotals,

    // Part 操作
    togglePart: data.togglePart,

    // Topic 操作
    toggleTopic: data.toggleTopic,
    addTopic: (partNumber, title) => withErrorToast('添加主题', () => data.addTopic(partNumber, title)),
    editTopic: handleEditTopic,
    deleteTopic: handleDeleteTopic,

    // Question 操作
    addQuestion: (topicId, text) => withErrorToast('添加问题', () => data.addQuestion(topicId, text)),
    editQuestion: handleEditQuestion,
    deleteQuestion: handleDeleteQuestion,
    selectQuestion: handleSelectQuestion,

    onQuestionSelected: options.onQuestionSelected
  }

  provide(SPEAKING_CONTEXT_KEY, context)

  // 返回 data 以便 SpeakingSidebar 使用其他方法
  return {
    context,
    data
  }
}

/**
 * 在子组件中注入 Speaking Context
 * @returns Speaking Context 对象
 * @throws Error 如果在 SpeakingSidebar 外部使用
 */
export function useSpeakingContext(): SpeakingContext {
  const context = inject(SPEAKING_CONTEXT_KEY)
  if (!context) {
    throw new Error('useSpeakingContext must be used within SpeakingSidebar')
  }
  return context
}
