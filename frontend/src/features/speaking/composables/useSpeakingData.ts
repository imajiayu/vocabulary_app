import { ref, computed, watch } from 'vue'
import type { Question, TopicGroup, PartGroup } from '@/shared/types'
import { api } from '@/shared/api'
import { normalizeForSearch } from '@/shared/utils/text'
import { speakingLogger } from '@/shared/utils/logger'
import { useSpeakingPracticeTimesStore } from '../stores/speakingPracticeTimes'

export function useSpeakingData() {
  // 各主题「上次练习时间」跨模块共享（Pinia，供侧边栏 TopicItem 渲染）
  const practiceTimes = useSpeakingPracticeTimesStore()

  // State
  const loading = ref(false)
  const topics = ref<TopicGroup[]>([])
  const selectedQuestion = ref<Question | null>(null)
  const expandedParts = ref(new Set<number>())
  const expandedTopics = ref(new Set<number>())

  // Search state
  const searchQuery = ref('')
  // 搜索期用户手动折叠的项。语义是「已折叠」（与 expandedParts/expandedTopics 的「已展开」相反），
  // 与常规展开态完全隔离，清空搜索后自动回落到用户原有的展开态。
  const searchCollapsedParts = ref(new Set<number>())
  const searchCollapsedTopics = ref(new Set<number>())

  const normalizedQuery = computed(() => normalizeForSearch(searchQuery.value))
  const isSearching = computed(() => normalizedQuery.value.length > 0)

  // query 恒来自 normalizedQuery（已 trim），故两侧统一走 normalizeForSearch 不改变匹配结果
  function hit(text: string, query: string): boolean {
    return normalizeForSearch(text).includes(query)
  }

  /**
   * 搜索语义：
   * - topic.title 命中 → 整块保留（含全部 questions）
   * - title 不命中但有 question 命中 → 保留 topic，questions 只列命中的
   * - 都不命中 → 丢弃
   *
   * 只做派生，绝不修改 topics —— CRUD 与 expandToQuestion 仍读写全量数据。
   */
  const filteredTopics = computed((): TopicGroup[] => {
    const query = normalizedQuery.value
    if (!query) return topics.value

    const result: TopicGroup[] = []
    for (const topic of topics.value) {
      if (hit(topic.title, query)) {
        result.push(topic)
        continue
      }
      const hits = (topic.questions ?? []).filter(q => hit(q.question_text, query))
      if (hits.length > 0) {
        result.push({ ...topic, questions: hits })
      }
    }
    return result
  })

  // Computed
  const partGroups = computed((): PartGroup[] => {
    const groups = [1, 2].map(number => ({
      number,
      topics: filteredTopics.value
        .filter(t => t.part === number)
        .sort((a, b) => a.id - b.id)
    }))
    // 搜索时隐藏无命中的 Part；非搜索时两个 Part 恒显示（承载「添加主题」按钮）
    return isSearching.value ? groups.filter(g => g.topics.length > 0) : groups
  })

  // 未过滤的原始计数，供搜索时展示「命中 / 全部」
  const partTopicTotals = computed((): Record<number, number> => {
    const acc: Record<number, number> = { 1: 0, 2: 0 }
    for (const topic of topics.value) {
      acc[topic.part] = (acc[topic.part] ?? 0) + 1
    }
    return acc
  })

  const topicQuestionTotals = computed((): Record<number, number> => {
    const acc: Record<number, number> = {}
    for (const topic of topics.value) {
      acc[topic.id] = topic.questions?.length ?? 0
    }
    return acc
  })

  // 关键词一变，搜索期折叠意图作废（新结果集不该继承上一次的折叠）
  watch(normalizedQuery, () => {
    searchCollapsedParts.value.clear()
    searchCollapsedTopics.value.clear()
  })

  // Load topics from API (使用 Supabase 直接查询)
  async function loadTopics() {
    loading.value = true
    try {
      // 题库与「各主题上次练习时间」并行加载，练习时间失败不阻断题库
      const [data, lastPracticed] = await Promise.all([
        api.speaking.getTopicsDirect(),
        api.speaking.getTopicLastPracticedDirect().catch(err => {
          speakingLogger.error('加载练习时间失败:', err)
          return {} as Record<number, string>
        })
      ])
      if (Array.isArray(data)) {
        topics.value = JSON.parse(JSON.stringify(data))
      } else {
        speakingLogger.error('API返回的数据格式不正确:', data)
        topics.value = []
      }
      practiceTimes.setAll(lastPracticed)
    } catch (e) {
      speakingLogger.error('加载目录失败:', e)
      topics.value = []
    } finally {
      loading.value = false
    }
  }

  // Clear all data
  function clearData() {
    topics.value = []
    expandedParts.value.clear()
    expandedTopics.value.clear()
    selectedQuestion.value = null
    practiceTimes.clear()
    searchQuery.value = ''
    searchCollapsedParts.value.clear()
    searchCollapsedTopics.value.clear()
  }

  // Toggle part expansion（搜索期改道到 searchCollapsedParts，不污染用户手动展开态）
  function togglePart(partNumber: number) {
    const set = isSearching.value ? searchCollapsedParts.value : expandedParts.value
    set.has(partNumber) ? set.delete(partNumber) : set.add(partNumber)
  }

  // Toggle topic expansion（同上）
  function toggleTopic(topicId: number) {
    const set = isSearching.value ? searchCollapsedTopics.value : expandedTopics.value
    set.has(topicId) ? set.delete(topicId) : set.add(topicId)
  }

  // Select a question
  function selectQuestion(question: Question | null) {
    selectedQuestion.value = question
  }

  // Expand to show selected question
  function expandToQuestion(questionId: number | undefined) {
    if (!questionId || topics.value.length === 0) return

    for (const topic of topics.value) {
      const question = topic.questions?.find(q => q.id === questionId)
      if (question) {
        expandedParts.value.add(topic.part)
        expandedTopics.value.add(topic.id)
        return topic
      }
    }
    return null
  }

  // Add topic (使用 Supabase 直接写入)
  async function addTopic(partNumber: number, title: string) {
    loading.value = true
    try {
      const newTopic = await api.speaking.createTopicDirect({ part: partNumber, title })
      topics.value = [...topics.value, { ...newTopic }]
      expandedTopics.value.add(newTopic.id)
      return newTopic
    } catch (e) {
      speakingLogger.error('添加主题失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  // Edit topic (使用 Supabase 直接写入)
  async function editTopic(topicId: number, newTitle: string) {
    loading.value = true
    try {
      const updatedTopic = await api.speaking.updateTopicDirect(topicId, { title: newTitle })
      // 保留原有 questions，因为 Direct 方法不返回嵌套数据
      const originalTopic = topics.value.find(t => t.id === topicId)
      topics.value = topics.value.map(topic =>
        topic.id === topicId ? { ...updatedTopic, questions: originalTopic?.questions || [] } : topic
      )
      return updatedTopic
    } catch (e) {
      speakingLogger.error('编辑主题失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  // Delete topic (使用 Supabase 直接写入，依赖 DB 级联删除)
  async function deleteTopic(topicId: number) {
    loading.value = true
    try {
      const topicToDelete = topics.value.find(t => t.id === topicId)
      const shouldClearSelection = topicToDelete?.questions?.some(
        q => q.id === selectedQuestion.value?.id
      )

      await api.speaking.deleteTopicDirect(topicId)
      topics.value = topics.value.filter(t => t.id !== topicId)
      expandedTopics.value = new Set(
        [...expandedTopics.value].filter(id => id !== topicId)
      )

      if (shouldClearSelection) {
        selectedQuestion.value = null
        return { clearedSelection: true }
      }
      return { clearedSelection: false }
    } catch (e) {
      speakingLogger.error('删除主题失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  // Add question (使用 Supabase 直接写入)
  async function addQuestion(topicId: number, questionText: string) {
    loading.value = true
    try {
      const newQuestion = await api.speaking.createQuestionDirect({
        topic_id: topicId,
        question_text: questionText
      })
      const index = topics.value.findIndex(t => t.id === topicId)
      if (index !== -1) {
        topics.value[index] = {
          ...topics.value[index],
          questions: [...topics.value[index].questions, newQuestion]
        }
        topics.value = [...topics.value]
        expandedTopics.value.add(topicId)
      }
      return newQuestion
    } catch (e) {
      speakingLogger.error('添加问题失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  // Edit question (使用 Supabase 直接写入)
  async function editQuestion(questionId: number, newText: string) {
    loading.value = true
    try {
      const updatedQuestion = await api.speaking.updateQuestionDirect(questionId, {
        question_text: newText
      })
      topics.value = topics.value.map(topic => {
        if (topic.questions.some(q => q.id === questionId)) {
          return {
            ...topic,
            questions: topic.questions.map(q =>
              q.id === questionId ? updatedQuestion : q
            )
          }
        }
        return topic
      })
      return updatedQuestion
    } catch (e) {
      speakingLogger.error('编辑问题失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  // Delete question (使用 Supabase 直接写入，依赖 DB 级联删除)
  async function deleteQuestion(questionId: number) {
    loading.value = true
    try {
      await api.speaking.deleteQuestionDirect(questionId)
      topics.value = topics.value.map(topic => ({
        ...topic,
        questions: topic.questions.filter(q => q.id !== questionId)
      }))

      const shouldClearSelection = selectedQuestion.value?.id === questionId
      if (shouldClearSelection) {
        selectedQuestion.value = null
        return { clearedSelection: true }
      }
      return { clearedSelection: false }
    } catch (e) {
      speakingLogger.error('删除问题失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  // Clear all questions (直接使用 Supabase)
  async function clearAllQuestions() {
    loading.value = true
    try {
      await api.speaking.clearAllData()
      clearData()
    } catch (e) {
      speakingLogger.error('清除题目失败:', e)
      throw e
    } finally {
      loading.value = false
    }
  }

  return {
    // State
    loading,
    topics,
    selectedQuestion,
    expandedParts,
    expandedTopics,
    partGroups,

    // Search
    searchQuery,
    isSearching,
    searchCollapsedParts,
    searchCollapsedTopics,
    partTopicTotals,
    topicQuestionTotals,

    // Actions
    loadTopics,
    clearData,
    togglePart,
    toggleTopic,
    selectQuestion,
    expandToQuestion,
    addTopic,
    editTopic,
    deleteTopic,
    addQuestion,
    editQuestion,
    deleteQuestion,
    clearAllQuestions
  }
}
