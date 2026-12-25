import { describe, test, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import type { TopicGroup } from '@/shared/types'

// useSpeakingData 只在 loadTopics/CRUD 里碰 api，本文件只测搜索派生逻辑，整体 mock 掉
vi.mock('@/shared/api', () => ({ api: { speaking: {} } }))

import { useSpeakingData } from '../useSpeakingData'

function makeTopics(): TopicGroup[] {
  return [
    {
      id: 1,
      part: 1,
      title: 'Hometown',
      questions: [
        { id: 11, question_text: 'Where is your hometown?' },
        { id: 12, question_text: 'Do you like the weather there?' }
      ]
    },
    {
      id: 2,
      part: 1,
      title: 'Weather',
      questions: [
        { id: 21, question_text: 'What is your favourite season?' },
        { id: 22, question_text: 'Does rain affect your mood?' }
      ]
    },
    {
      id: 3,
      part: 2,
      title: 'Describe a book you enjoyed',
      questions: [{ id: 31, question_text: 'You should say why you read it.' }]
    }
  ].map(topic => ({
    ...topic,
    questions: topic.questions.map(q => ({ ...q, topic_id: topic.id, topic_title: topic.title, part: topic.part }))
  }))
}

function setup() {
  const data = useSpeakingData()
  data.topics.value = makeTopics()
  return data
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('搜索过滤语义', () => {
  test('无关键词时两个 Part 恒显示，全部 topic 在列', () => {
    const d = setup()
    expect(d.isSearching.value).toBe(false)
    expect(d.partGroups.value.map(g => g.number)).toEqual([1, 2])
    expect(d.partGroups.value[0].topics.map(t => t.id)).toEqual([1, 2])
  })

  test('title 命中 → 整块保留，含全部 questions', () => {
    const d = setup()
    d.searchQuery.value = 'weather'
    const part1 = d.partGroups.value.find(g => g.number === 1)!
    const weather = part1.topics.find(t => t.id === 2)!
    expect(weather.questions.map(q => q.id)).toEqual([21, 22])
  })

  test('title 不命中、部分 question 命中 → 只列命中的 question', () => {
    const d = setup()
    d.searchQuery.value = 'weather'
    const hometown = d.partGroups.value[0].topics.find(t => t.id === 1)!
    expect(hometown.questions.map(q => q.id)).toEqual([12])
  })

  test('都不命中的 topic 被丢弃', () => {
    const d = setup()
    d.searchQuery.value = 'rain'
    expect(d.partGroups.value.flatMap(g => g.topics).map(t => t.id)).toEqual([2])
  })

  test('无命中的 Part 整块隐藏', () => {
    const d = setup()
    d.searchQuery.value = 'weather'
    expect(d.partGroups.value.map(g => g.number)).toEqual([1])
  })

  test('大小写与首尾空白不敏感', () => {
    const d = setup()
    d.searchQuery.value = '  HOMETOWN  '
    expect(d.partGroups.value.flatMap(g => g.topics).map(t => t.id)).toEqual([1])
  })

  test('过滤不修改原始 topics（CRUD / expandToQuestion 依赖全量数据）', () => {
    const d = setup()
    d.searchQuery.value = 'weather'
    void d.partGroups.value
    expect(d.topics.value).toHaveLength(3)
    expect(d.topics.value[0].questions).toHaveLength(2)
  })

  test('计数映射给出未过滤的总数', () => {
    const d = setup()
    d.searchQuery.value = 'weather'
    expect(d.partTopicTotals.value).toEqual({ 1: 2, 2: 1 })
    expect(d.topicQuestionTotals.value[1]).toBe(2)
  })
})

describe('展开态隔离', () => {
  test('搜索期 togglePart/toggleTopic 改道，不污染用户展开态', () => {
    const d = setup()
    d.togglePart(1) // 用户手动展开 Part 1
    expect([...d.expandedParts.value]).toEqual([1])

    d.searchQuery.value = 'weather'
    d.togglePart(1) // 搜索期折叠
    d.toggleTopic(2)

    expect([...d.searchCollapsedParts.value]).toEqual([1])
    expect([...d.searchCollapsedTopics.value]).toEqual([2])
    // 原展开态原封不动
    expect([...d.expandedParts.value]).toEqual([1])
    expect([...d.expandedTopics.value]).toEqual([])
  })

  test('换关键词后搜索期折叠意图重置', async () => {
    const d = setup()
    d.searchQuery.value = 'weather'
    d.toggleTopic(2)
    expect(d.searchCollapsedTopics.value.size).toBe(1)

    d.searchQuery.value = 'hometown'
    await Promise.resolve() // watch 是异步 flush
    expect(d.searchCollapsedTopics.value.size).toBe(0)
  })

  test('清空搜索后回到非搜索模式，toggle 重新作用于原展开态', () => {
    const d = setup()
    d.searchQuery.value = 'weather'
    d.togglePart(2)
    d.searchQuery.value = ''

    expect(d.isSearching.value).toBe(false)
    d.togglePart(2)
    expect([...d.expandedParts.value]).toEqual([2])
  })

  test('clearData 一并清空搜索状态', () => {
    const d = setup()
    d.searchQuery.value = 'weather'
    d.togglePart(1)
    d.clearData()

    expect(d.searchQuery.value).toBe('')
    expect(d.searchCollapsedParts.value.size).toBe(0)
    expect(d.searchCollapsedTopics.value.size).toBe(0)
    expect(d.topics.value).toEqual([])
  })
})
