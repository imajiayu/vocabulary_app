// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { createFakeUserConfig, createGate } from '@/shared/composables/__tests__/fakeUserConfig'
import type { UserSettings } from '@/shared/types'

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof createFakeUserConfig> }))
vi.mock('@/shared/config/supabase', () => ({ get supabase() { return db.current.supabase } }))
vi.mock('@/shared/composables/useAuth', () => ({ getCurrentUserId: () => 'u1' }))
vi.mock('@/shared/composables/useConfirm', () => ({ useConfirm: () => ({ confirm: async () => true }) }))

import SettingsPage from '../SettingsPage.vue'
import { useSettings } from '@/shared/composables/useSettings'
import { createDefaultSettings } from '@/shared/api/settings-supabase'
import { spyToast } from '@/shared/testing/spyToast'

const toast = spyToast()
const { settings, clearCache } = useSettings()
const learning = () => settings.value!.sourceSettings.UK.learning
const saved = () => db.current.state.config as unknown as UserSettings

const WheelSelector = defineComponent({ props: ['modelValue'], emits: ['update:modelValue'], template: '<i />' })
let wrapper: VueWrapper
const openPage = async () => {
  wrapper = mount(SettingsPage, { global: { stubs: { WheelSelector } } })
  await flushPromises()
}
const button = (text: string, within = '') =>
  wrapper.findAll(`${within} button`).find(b => b.text().includes(text))!
const saveBar = () => wrapper.find('.save-bar')

beforeEach(() => {
  db.current = createFakeUserConfig()
  // 只配乌克兰语来源，避开仅英语才有的关系统计请求
  db.current.state.config = {
    sourceSettings: { UK: { learning: {
      dailyReviewLimit: 120, dailySpellLimit: 80, maxPrepDays: 60, lapseQueueSize: 35, defaultShuffle: false, lowEfExtraCount: 30,
    }, accent: 'us' } },
    management: { wordsLoadBatchSize: 500, definitionFetchThreads: 5 },
    sources: { customSources: { UK: 'uk' }, sourceOrder: ['UK'] },
  }
  clearCache()
  Object.values(toast).forEach(fn => fn.mockClear())
})
afterEach(() => wrapper.unmount())

describe('离开设置页', () => {
  it('未保存的修改被还原并提示', async () => {
    await openPage()
    learning().maxPrepDays = 30
    wrapper.unmount()
    expect(learning().maxPrepDays).toBe(60)
    expect(toast.info).toHaveBeenCalledWith('未保存的修改已放弃')
  })

  it('没有修改时不提示', async () => {
    await openPage()
    wrapper.unmount()
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('保存途中离开：已提交的保留，途中新改的还原', async () => {
    await openPage()
    const gate = createGate()
    db.current.state.writeGate = gate.promise
    learning().dailyReviewLimit = 200
    await flushPromises()
    await button('保存设置').trigger('click')
    await flushPromises()
    learning().dailySpellLimit = 10
    wrapper.unmount()
    expect(learning().dailyReviewLimit).toBe(200)

    gate.open()
    await flushPromises()
    expect(learning()).toMatchObject({ dailyReviewLimit: 200, dailySpellLimit: 80 })
    expect(saved().sourceSettings.UK.learning).toMatchObject({ dailyReviewLimit: 200, dailySpellLimit: 80 })
  })
})

describe('保存', () => {
  it('保存期间的新改动仍标为未保存', async () => {
    await openPage()
    const gate = createGate()
    db.current.state.writeGate = gate.promise
    learning().dailyReviewLimit = 200
    await flushPromises()
    await button('保存设置').trigger('click')
    learning().dailySpellLimit = 10
    gate.open()
    await flushPromises()
    expect(saved().sourceSettings.UK.learning.dailySpellLimit).toBe(80)
    expect(learning().dailySpellLimit).toBe(10)
    expect(saveBar().exists()).toBe(true)

    await button('保存设置').trigger('click')
    await flushPromises()
    expect(saved().sourceSettings.UK.learning.dailySpellLimit).toBe(10)
    expect(saveBar().exists()).toBe(false)
  })

  it('自动保存项全程不出现保存栏', async () => {
    await openPage()
    await button('通用').trigger('click')
    const seen: boolean[] = []
    const gate = createGate()
    db.current.state.writeGate = gate.promise
    await wrapper.find('.source-input').setValue('Law')
    await wrapper.find('.source-input').trigger('keydown.enter')
    seen.push(saveBar().exists())
    gate.open()
    await flushPromises()
    seen.push(saveBar().exists())
    expect(seen).toEqual([false, false])
    expect(saved().sources.sourceOrder).toEqual(['UK', 'Law'])
  })
})

describe('恢复默认', () => {
  const defaults = createDefaultSettings()

  it('学习设置取系统默认值，保留这张卡片上没有的「打乱」和错题队列大小', async () => {
    await openPage()
    learning().defaultShuffle = false
    await button('恢复默认', '#section-learning').trigger('click')
    await flushPromises()
    expect(learning()).toEqual({ ...defaults.sourceSettings.IELTS.learning, defaultShuffle: false, lapseQueueSize: 35 })
  })

  it('错题队列只重置自己的大小', async () => {
    await openPage()
    await button('恢复默认', '#section-lapse').trigger('click')
    await flushPromises()
    expect(learning()).toMatchObject({ lapseQueueSize: 20, dailyReviewLimit: 120 })
  })

  it('快捷键与管理设置取系统默认值，保存后保存栏消失', async () => {
    db.current.state.config!.hotkeys = {
      ...defaults.hotkeys,
      reviewInitial: { ...defaults.hotkeys.reviewInitial, remembered: 'a', notRemembered: 'b' },
    }
    await openPage()
    await button('通用').trigger('click')
    await button('恢复默认', '#section-hotkeys').trigger('click')
    await flushPromises()
    await button('恢复默认', '#section-management').trigger('click')
    await flushPromises()
    expect(settings.value!.hotkeys).toEqual(defaults.hotkeys)
    expect(settings.value!.management.definitionFetchThreads).toBe(3)

    await button('保存设置').trigger('click')
    await flushPromises()
    expect(saveBar().exists()).toBe(false)
    // 重置得到的是副本，后续编辑不会污染常量
    settings.value!.hotkeys.reviewInitial.remembered = 'x'
    expect(createDefaultSettings().hotkeys).toEqual(defaults.hotkeys)
  })
})

describe('新增来源', () => {
  it('名称超过 20 个字符时拒绝并说明原因', async () => {
    await openPage()
    await button('通用').trigger('click')
    const input = wrapper.find('.source-input')
    expect(input.attributes('maxlength')).toBe('20')
    await input.setValue('a'.repeat(21))
    await input.trigger('keydown.enter')
    await flushPromises()
    expect(db.current.state.writes).toBe(0)
    expect(wrapper.text()).toContain('来源名称不能超过 20 个字符')
  })
})
