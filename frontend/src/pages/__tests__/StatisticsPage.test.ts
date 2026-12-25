// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { defineComponent } from 'vue'

const getStats = vi.hoisted(() => vi.fn())
vi.mock('@/shared/api', () => ({ api: { stats: { getStats } } }))
vi.mock('@/shared/composables/useSourceSelection', async () => {
  const { ref } = await import('vue')
  return {
    useSourceSelectionReadOnly: () => ({
      currentSource: ref('IELTS'), availableSources: ref(['IELTS', 'UK']), initializeFromData: async () => {},
    }),
  }
})

import StatisticsPage from '../StatisticsPage.vue'
import ChartGrid from '@/features/statistics/components/ChartGrid.vue'
import SwitchTab from '@/shared/components/controls/SwitchTab.vue'
import HeatMap from '@/shared/components/charts/HeatMap.vue'

const stats = {
  ef_dict: [], next_review_dict: {}, spell_next_review_dict: {}, elapse_time_dict: {}, spell_strength_dict: [],
  added_date_count_dict: {}, review_count_dict: {}, spell_heatmap_cells: [], ef_heatmap_cells: [],
  interval_dict: {}, accuracy_dict: {}, daily_activity: [], hourly_distribution: {},
}

let observers: { targets: Element[]; notify: () => void; active: boolean }[] = []
class FakeIntersectionObserver {
  private entry: (typeof observers)[number]
  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
    this.entry = { targets: [], active: true, notify: () => callback([{ isIntersecting: true }]) }
    observers.push(this.entry)
  }
  observe(el: Element) { this.entry.targets.push(el) }
  disconnect() { this.entry.active = false }
}

let wrapper: VueWrapper
const mountPage = async () => {
  wrapper = shallowMount(StatisticsPage, {
    global: {
      stubs: {
        PageLayout: defineComponent({ template: '<div><slot name="topbar-right" /><slot /></div>' }),
        LoadError: false,
      },
    },
  })
  await flushPromises()
}
const switchTo = async (source: string) => {
  const tab = wrapper.findComponent(SwitchTab)
  tab.vm.$emit('update:modelValue', source)
  tab.vm.$emit('change', source)
  await flushPromises()
}

beforeEach(() => {
  observers = []
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
  getStats.mockReset()
  getStats.mockResolvedValue(stats)
})
afterEach(() => {
  wrapper.unmount()
  vi.unstubAllGlobals()
})

describe('热力图懒加载', () => {
  it('图表渲染出来之后才开始观察，滚动到附近才渲染热力图', async () => {
    let finish!: (value: unknown) => void
    getStats.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await mountPage()
    expect(observers).toHaveLength(0)

    finish(stats)
    await flushPromises()
    expect(observers.filter(o => o.active)).toHaveLength(1)
    expect(wrapper.findComponent(HeatMap).exists()).toBe(false)

    observers[observers.length - 1].notify()
    await flushPromises()
    expect(wrapper.findAllComponents(HeatMap)).toHaveLength(2)
  })
})

describe('加载失败', () => {
  it('显示错误和重试，而不是空图表；重试成功后恢复', async () => {
    getStats.mockRejectedValue(new Error('network'))
    await mountPage()
    expect(wrapper.findComponent(ChartGrid).exists()).toBe(false)
    expect(wrapper.text()).toContain('network')

    getStats.mockResolvedValue(stats)
    await wrapper.get('.load-error__retry').trigger('click')
    await flushPromises()
    expect(wrapper.findComponent(ChartGrid).exists()).toBe(true)
    expect(wrapper.text()).not.toContain('network')
  })

  it('其它来源后台预加载失败不影响当前页，切过去时重新请求', async () => {
    getStats.mockImplementation(async ({ source }: { source: string }) => {
      if (source === 'UK') throw new Error('network')
      return stats
    })
    await mountPage()
    expect(wrapper.findComponent(ChartGrid).exists()).toBe(true)

    getStats.mockClear()
    getStats.mockResolvedValue(stats)
    await switchTo('UK')
    expect(getStats).toHaveBeenCalledTimes(1)
    expect(wrapper.findComponent(ChartGrid).exists()).toBe(true)
  })

  it('切到仍在预加载的来源时不重复请求', async () => {
    getStats.mockImplementation(({ source }: { source: string }) =>
      source === 'UK' ? new Promise(() => {}) : Promise.resolve(stats))
    await mountPage()
    getStats.mockClear()
    await switchTo('UK')
    expect(getStats).not.toHaveBeenCalled()
    expect(wrapper.findComponent(ChartGrid).exists()).toBe(false)
  })
})
