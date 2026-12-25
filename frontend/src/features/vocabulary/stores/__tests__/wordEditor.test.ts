import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import type { Word } from '@/shared/types'

const words = vi.hoisted(() => ({
  updateWordDirect: vi.fn(),
  deleteWordDirect: vi.fn(),
  getRelatedWordsDirect: vi.fn(),
  checkWordExistsDirect: vi.fn(),
  fetchDefinition: vi.fn(),
  fetchDefinitionByTextDirect: vi.fn(),
  createWordDirect: vi.fn(),
  getTodayDueCountDirect: vi.fn(),
  getDailyReviewLoadsDirect: vi.fn(),
  getDailySpellLoadsDirect: vi.fn(),
}))
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }))

vi.mock('@/shared/api', () => ({
  api: { words, settings: { getSettings: async () => ({ sourceSettings: {} }) } },
}))
vi.mock('@/shared/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('@/shared/utils/audio/ttsCacheCleanup', () => ({ deleteTtsCacheForWord: vi.fn() }))
vi.mock('@/shared/composables/useSettings', () => ({
  useSettings: () => ({ settings: ref({}), loadSettings: async () => ({ sourceSettings: {} }) }),
}))
vi.mock('../review', () => ({
  useReviewStore: () => ({ reviewLoadsCache: null, spellLoadsCache: null }),
}))

import { useWordEditorStore } from '../wordEditor'

const OLD = '2026-12-01T00:00:00Z'
const NEW = '2026-12-02T00:00:00Z'

function makeWord(id: number, extra: Partial<Word> = {}): Word {
  return {
    id, word: `word${id}`, definition: { definitions: ['旧释义'] }, ease_factor: 2.5,
    stop_review: 0, stop_spell: 0, date_added: '2026-11-01', repetition: 3, interval: 6,
    next_review: '2026-12-30', lapse: 0, spell_strength: 3, spell_next_review: null, source: 'IELTS',
    related_words: [{ id: 99, word: 'rel', relation_type: 'synonym', confidence: 1 }],
    last_review: null, last_spell: null, remember_count: 0, forget_count: 0, avg_elapsed_time: 0,
    updated_at: OLD, ...extra,
  }
}

/** 服务端返回行：updated_at 前进，且不带 related_words（updateWordDirect 的真实返回形状） */
const rowOf = (word: Word, patch: object): Word =>
  ({ ...word, ...patch, related_words: undefined, updated_at: NEW })

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
  words.getRelatedWordsDirect.mockResolvedValue([])
  words.checkWordExistsDirect.mockResolvedValue(false)
  words.getDailyReviewLoadsDirect.mockResolvedValue(Array(45).fill(0))
  words.getDailySpellLoadsDirect.mockResolvedValue(Array(45).fill(0))
  words.getTodayDueCountDirect.mockResolvedValue(0)
  words.deleteWordDirect.mockResolvedValue(undefined)
  words.updateWordDirect.mockImplementation(async (id: number, patch: object) => rowOf(makeWord(id), patch))
})

describe('写入回执', () => {
  it('成功后通知带新 updated_at 的完整行，保留关联词', async () => {
    const store = useWordEditorStore()
    const onUpdated = vi.fn()
    store.open(makeWord(1))
    store.onWordUpdated(onUpdated)

    store.markMastered()
    expect(onUpdated.mock.lastCall![0]).toMatchObject({ stop_review: 1 })
    await flush()

    expect(onUpdated.mock.lastCall![0]).toMatchObject({ stop_review: 1, updated_at: NEW })
    expect(onUpdated.mock.lastCall![0].related_words).toHaveLength(1)
    expect(store.currentWord).toMatchObject({ stop_review: 1, updated_at: NEW })
  })

  it('失败时弹窗和列表都退回原值并提示', async () => {
    words.updateWordDirect.mockRejectedValue(new Error('net'))
    const store = useWordEditorStore()
    const onUpdated = vi.fn()
    store.open(makeWord(1))
    store.onWordUpdated(onUpdated)

    store.markSpellMastered()
    await flush()

    expect(onUpdated.mock.lastCall![0]).toMatchObject({ stop_spell: 0, updated_at: OLD })
    expect(store.currentWord).toMatchObject({ stop_spell: 0 })
    expect(toast.error).toHaveBeenCalledTimes(1)
  })

  it('弹窗已关闭时，回执仍然送达列表', async () => {
    const request = deferred<Word>()
    words.updateWordDirect.mockReturnValue(request.promise)
    const store = useWordEditorStore()
    const onUpdated = vi.fn()
    store.open(makeWord(1))
    store.onWordUpdated(onUpdated)

    store.markMastered()
    store.close()
    request.reject(new Error('net'))
    await flush()

    expect(onUpdated.mock.lastCall![0]).toMatchObject({ id: 1, stop_review: 0 })
    expect(store.isOpen).toBe(false)
  })

  it('较早的回执不覆盖对同一词的后续操作', async () => {
    const first = deferred<Word>()
    const second = deferred<Word>()
    words.updateWordDirect.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const store = useWordEditorStore()
    const onUpdated = vi.fn()
    store.open(makeWord(1))
    store.onWordUpdated(onUpdated)

    store.markMastered()
    store.markSpellMastered()
    store.close()
    first.reject(new Error('net'))
    await flush()
    expect(onUpdated.mock.lastCall![0]).toMatchObject({ stop_review: 0, stop_spell: 1 })

    second.resolve(rowOf(makeWord(1), { stop_spell: 1 }))
    await flush()
    expect(onUpdated.mock.lastCall![0]).toMatchObject({ stop_review: 0, stop_spell: 1, updated_at: NEW })
  })

  it('同一字段连续两次写入都失败时退回数据库里的值', async () => {
    const first = deferred<Word>()
    const second = deferred<Word>()
    words.updateWordDirect.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const store = useWordEditorStore()
    store.open(makeWord(1))

    store.markSpellMastered()
    store.restoreSpell()
    first.reject(new Error('net'))
    second.reject(new Error('net'))
    await flush()

    expect(store.currentWord).toMatchObject({ stop_spell: 0 })
  })
})

describe('保存编辑', () => {
  it('失败时列表退回原释义，弹窗回到编辑态并保留草稿', async () => {
    words.updateWordDirect.mockRejectedValue(new Error('net'))
    const store = useWordEditorStore()
    const onUpdated = vi.fn()
    const onClose = vi.fn()
    store.open(makeWord(1), true)
    store.onWordUpdated(onUpdated)
    store.onClose(onClose)
    store.currentWord = { ...store.currentWord!, definition: { definitions: ['我写的'] } }

    await store.save()
    await flush()

    expect(onUpdated.mock.lastCall![0].definition).toEqual({ definitions: ['旧释义'] })
    expect(store.isEditing).toBe(true)
    expect(store.currentWord!.definition).toEqual({ definitions: ['我写的'] })
    expect(toast.error).toHaveBeenCalledTimes(1)

    store.close()
    expect(onClose.mock.lastCall![0].definition).toEqual({ definitions: ['旧释义'] })
  })

  it('同时改了单词和释义时不自动重抓，只改单词才重抓', async () => {
    words.fetchDefinition.mockResolvedValue({ ...makeWord(1), definition: { definitions: ['抓取的'] } })
    const store = useWordEditorStore()

    store.open(makeWord(1), true)
    store.currentWord = { ...store.currentWord!, word: 'receive', definition: { definitions: ['我写的'] } }
    await flush()
    await store.save() // 第一次点击只做重复检测
    await store.save()
    await flush()
    expect(words.fetchDefinition).not.toHaveBeenCalled()
    expect(store.currentWord!.definition).toEqual({ definitions: ['我写的'] })

    store.startEdit()
    store.currentWord = { ...store.currentWord!, word: 'received' }
    await flush()
    await store.save()
    await store.save()
    await flush()
    expect(words.fetchDefinition).toHaveBeenCalledTimes(1)
    expect(store.currentWord!.definition).toEqual({ definitions: ['抓取的'] })
  })
})

describe('异步到达的释义', () => {
  const bold = { definitions: ['抓取的'], examples: [{ en: 'a <strong>word1</strong>', zh: '' }] }
  const plain = { definitions: ['抓取的'], examples: [{ en: 'a word1', zh: '' }] }

  it('编辑中：用户改过的释义保留，取消编辑后看到新释义', () => {
    const store = useWordEditorStore()
    store.open(makeWord(1), true)
    store.currentWord = { ...store.currentWord!, definition: { definitions: ['正在输入'] } }

    store.updateCurrentWord({ ...makeWord(1), definition: bold })
    expect(store.currentWord!.definition).toEqual({ definitions: ['正在输入'] })

    store.cancelEdit()
    expect(store.currentWord!.definition).toEqual(bold)
  })

  it('编辑中：没动过释义时填入不带加粗标签的新内容，已改的单词文本保留', () => {
    const store = useWordEditorStore()
    store.open(makeWord(1), true)
    store.currentWord = { ...store.currentWord!, word: 'typing' }

    store.updateCurrentWord({ ...makeWord(1), definition: bold })
    expect(store.currentWord).toMatchObject({ word: 'typing', definition: plain })
  })
})

describe('先落库再更新界面的操作', () => {
  it('设为忘记失败时不触发队列副作用，也不改单词', async () => {
    words.updateWordDirect.mockRejectedValue(new Error('net'))
    const store = useWordEditorStore()
    const onForgot = vi.fn()
    store.open(makeWord(1))
    store.onWordForgot(onForgot)

    expect(await store.markForgot()).toBe(false)

    expect(onForgot).not.toHaveBeenCalled()
    expect(store.currentWord).toMatchObject({ lapse: 0, repetition: 3 })
    expect(toast.error).toHaveBeenCalledTimes(1)
  })

  it('设为忘记期间关掉弹窗，成功后仍通知队列', async () => {
    const request = deferred<Word>()
    words.updateWordDirect.mockReturnValue(request.promise)
    const store = useWordEditorStore()
    const calls: string[] = []
    store.open(makeWord(1))
    store.onWordForgot((_id, word) => calls.push(`forgot:${word.lapse}`))
    store.onWordUpdated(word => calls.push(`updated:${word.lapse}`))

    const done = store.markForgot()
    await flush()
    store.close()
    const patch = words.updateWordDirect.mock.lastCall![1]
    request.resolve(rowOf(makeWord(1), patch))
    await done

    // 队列收尾要用旧 ease_factor 算变化量，必须先于通用的更新通知
    expect(calls).toEqual(['forgot:1', 'updated:1'])
  })

  it('删除失败时弹窗保持打开，列表不动', async () => {
    words.deleteWordDirect.mockRejectedValue(new Error('net'))
    const store = useWordEditorStore()
    const onDeleted = vi.fn()
    store.open(makeWord(1))
    store.onWordDeleted(onDeleted)

    expect(await store.deleteWord()).toBe(false)

    expect(onDeleted).not.toHaveBeenCalled()
    expect(store.isOpen).toBe(true)
    expect(toast.error).toHaveBeenCalledTimes(1)
  })

  it('删除成功后关闭弹窗，且不把已删的词交给 onClose', async () => {
    const store = useWordEditorStore()
    const onDeleted = vi.fn()
    const onClose = vi.fn()
    store.open(makeWord(1))
    store.onWordDeleted(onDeleted)
    store.onClose(onClose)

    expect(await store.deleteWord()).toBe(true)

    expect(onDeleted).toHaveBeenCalledWith(1)
    expect(onClose).toHaveBeenCalledWith(undefined)
    expect(store.isOpen).toBe(false)
  })
})

describe('新建单词', () => {
  const ctx = { source: 'IELTS', lang: 'en' as const }

  it('等待抓取期间手写的释义不被抓取结果替换，只补齐空缺', async () => {
    const request = deferred<object>()
    words.fetchDefinitionByTextDirect.mockReturnValue(request.promise)
    const store = useWordEditorStore()
    store.openForCreate(ctx, 'abandon')

    const done = store.fetchDefinitionForCreate()
    store.currentWord = { ...store.currentWord!, definition: { definitions: ['我写的'] } }
    request.resolve({ definitions: ['抓取的'], phonetic: { us: 'əˈbændən' } })
    await done

    expect(store.currentWord!.definition).toMatchObject({
      definitions: ['我写的'], phonetic: { us: 'əˈbændən' },
    })
  })

  it('创建失败时给出提示', async () => {
    words.createWordDirect.mockRejectedValue(new Error('net'))
    const store = useWordEditorStore()
    store.openForCreate(ctx, 'abandon', '放弃')

    await store.save() // 第一次点击只做重复检测
    expect(await store.save()).toBe(false)

    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(store.isEditing).toBe(true)
  })

  it('请求期间关掉弹窗再打开别的词，新词仍通知列表但不顶掉正在看的词', async () => {
    const request = deferred<Word>()
    words.createWordDirect.mockReturnValue(request.promise)
    const store = useWordEditorStore()
    const onUpdated = vi.fn()
    store.openForCreate(ctx, 'abandon', '放弃')
    store.onWordUpdated(onUpdated)
    await store.save()

    const done = store.save()
    await flush()
    store.close()
    store.open(makeWord(2))
    request.resolve(makeWord(1))
    await done

    expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }))
    expect(store.currentWord!.id).toBe(2)
  })
})

it('先打开的词的关联词晚到时，不显示在后打开的词上', async () => {
  const slow = deferred<unknown>()
  words.getRelatedWordsDirect.mockImplementation((id: number) =>
    id === 1 ? slow.promise : Promise.resolve([{ id: 20, word: 'rel2' }]))
  const store = useWordEditorStore()

  store.open(makeWord(1))
  store.close()
  store.open(makeWord(2))
  await flush()
  slow.resolve([{ id: 10, word: 'rel1' }])
  await flush()

  expect(store.relatedWords).toEqual([{ id: 20, word: 'rel2' }])
})
