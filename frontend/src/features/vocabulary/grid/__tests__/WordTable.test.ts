// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import type { Word } from '@/shared/types'

const words = vi.hoisted(() => ({ updateWordDirect: vi.fn(), checkWordExistsDirect: vi.fn(async () => false) }))
const toast = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn() }))
vi.mock('@/shared/api', () => ({ api: { words } }))
vi.mock('@/shared/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('@/shared/utils/audio/ttsCacheCleanup', () => ({ deleteTtsCacheForWords: vi.fn() }))
vi.mock('@/shared/composables/useSettings', () => ({
  useSettings: () => ({ settings: ref({ sources: { customSources: { UKA: 'uk' } } }) }),
}))
let reachBottom: () => void
vi.stubGlobal('IntersectionObserver', class {
  constructor(callback: (entries: object[]) => void) { reachBottom = () => callback([{ isIntersecting: true }]) }
  observe() {}
  disconnect() {}
})

import WordTable from '../WordTable.vue'

const makeWord = (id: number, extra: Partial<Word> = {}) => ({
  id, word: `слово${id}`, source: 'UKA', ease_factor: 2.5, stop_review: 0, stop_spell: 0, lapse: 0,
  definition: {
    phonetic: { ipa: 'ˈslɔwɔ' }, definitions: ['词'],
    examples: [{ en: `<strong>слово${id}</strong> добре`, zh: '好' }],
  },
  ...extra,
}) as Word

let wrapper: VueWrapper<InstanceType<typeof WordTable>>
function mountTable(filteredWords: Word[]) {
  localStorage.clear()
  wrapper = mount(WordTable, { props: { filteredWords, allWords: filteredWords, filterKey: 'a' } })
}
const rows = () => wrapper.findAll('tbody tr')
const saveButton = () => wrapper.find('.save-btn')
const flush = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms))

/** 通过单元格弹窗改例句 */
async function editExamples(row: number, text: string) {
  await rows()[row].findAll('.cell-preview')[1].trigger('click')
  await wrapper.find('.cell-modal-textarea').setValue(text)
  await wrapper.find('.cell-modal .save-btn').trigger('click')
}

beforeEach(() => {
  vi.clearAllMocks()
  words.updateWordDirect.mockImplementation(async (id: number, patch: object) => ({ ...makeWord(id), ...patch }))
})
afterEach(() => wrapper.unmount())

describe('保存', () => {
  it('后台抓到释义时，没保存的单词改动保留，没动过的释义跟着更新', async () => {
    const updated = makeWord(1, { definition: { definitions: ['新释义'], examples: [] } })
    mountTable([makeWord(1)])
    const wordInput = rows()[0].find<HTMLInputElement>('input[type="text"]')
    await wordInput.setValue('слова1')
    wrapper.vm.syncWord(updated)
    await wrapper.setProps({ filteredWords: [updated], allWords: [updated] })

    expect(wordInput.element.value).toBe('слова1')
    expect(rows()[0].text()).toContain('新释义')
    await saveButton().trigger('click')
    await flush()
    expect(words.updateWordDirect).toHaveBeenCalledWith(1, { word: 'слова1' }, 'uk')
  })

  it('改例句不丢表格里没有展示的 IPA 音标，也不动没改过的释义', async () => {
    mountTable([makeWord(1)])
    await editExamples(0, 'нове слово1\n新词')
    await saveButton().trigger('click')
    await flush()

    expect(words.updateWordDirect.mock.lastCall![1]).toEqual({
      definition: {
        phonetic: { ipa: 'ˈslɔwɔ' },
        definitions: ['词'],
        examples: [{ en: 'нове <strong>слово1</strong>', zh: '新词' }],
      },
    })
  })

  it('编辑后换了筛选条件，仍按词的来源规范化', async () => {
    mountTable([makeWord(1)])
    await editExamples(0, 'нове слово1')
    await wrapper.setProps({ filteredWords: [], filterKey: 'b' })
    await saveButton().trigger('click')
    await flush()

    expect(words.updateWordDirect.mock.lastCall![2]).toBe('uk')
  })

  it('首次失败、重试成功的行不计入失败数', async () => {
    words.updateWordDirect.mockRejectedValueOnce(new Error('net'))
    mountTable([makeWord(1)])
    await editExamples(0, 'нове слово1')
    await saveButton().trigger('click')
    await flush(600) // concurrentMap 的重试间隔是 500ms

    expect(words.updateWordDirect).toHaveBeenCalledTimes(2)
    expect(toast.warning).not.toHaveBeenCalled()
  })
})

describe('列表位置与勾选', () => {
  const list = Array.from({ length: 250 }, (_, i) => makeWord(i + 1))

  it('单词增减不重置已渲染的行数和勾选；切换筛选条件才重置', async () => {
    mountTable(list)
    reachBottom()
    await nextTick()
    await rows()[0].find('.cell-checkbox').trigger('change')
    expect(rows()).toHaveLength(200)

    await wrapper.setProps({ filteredWords: list.slice(0, 249) })
    expect(rows()).toHaveLength(200)
    expect(wrapper.find('.selected-badge').text()).toContain('1')

    await wrapper.setProps({ filterKey: 'b' })
    expect(rows()).toHaveLength(100)
    expect(wrapper.find('.selected-badge').exists()).toBe(false)
  })

  it('被筛掉的行同时取消勾选，批量删除不会带上看不见的词', async () => {
    mountTable(list.slice(0, 3))
    await rows()[0].find('.cell-checkbox').trigger('change')
    await rows()[1].find('.cell-checkbox').trigger('change')

    await wrapper.setProps({ filteredWords: list.slice(1, 3) })

    expect(wrapper.find('.selected-badge').text()).toContain('1')
  })
})
