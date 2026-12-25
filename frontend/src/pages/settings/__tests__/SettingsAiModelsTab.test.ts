// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { createFakeUserConfig, createGate } from '@/shared/composables/__tests__/fakeUserConfig'

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof createFakeUserConfig> }))
vi.mock('@/shared/config/supabase', () => ({ get supabase() { return db.current.supabase } }))
vi.mock('@/shared/composables/useAuth', () => ({ getCurrentUserId: () => 'u1' }))

import SettingsAiModelsTab from '../SettingsAiModelsTab.vue'
import CustomSelect from '@/shared/components/CustomSelect.vue'
import { useSettings } from '@/shared/composables/useSettings'
import { resolveModelForCaller } from '@/shared/services/aiModelPrefs'
import { AI_CALLERS, listCallers } from '@/shared/constants/ai-callers'
import { spyToast } from '@/shared/testing/spyToast'

const toast = spyToast()
const { settings, loadSettings, clearCache } = useSettings()
const [callerA, callerB] = listCallers()

const Select = defineComponent({ props: ['modelValue', 'options'], emits: ['update:modelValue'], template: '<i />' })
let wrapper: VueWrapper
const mountTab = () => {
  wrapper = mount(SettingsAiModelsTab, { global: { stubs: { CustomSelect: Select } } })
}
const selectOf = (caller: typeof callerA) =>
  wrapper.findAll('.setting-row--ai')
    .find(row => row.find('.setting-label').text() === AI_CALLERS[caller].label)!
    .findComponent(CustomSelect)
const choose = (caller: typeof callerA, model: string) => {
  selectOf(caller).vm.$emit('update:modelValue', model)
  return flushPromises()
}
const settle = async (ms = 300) => {
  await vi.advanceTimersByTimeAsync(ms)
  await flushPromises()
}

beforeEach(() => {
  vi.useFakeTimers()
  db.current = createFakeUserConfig()
  db.current.state.config = { aiModels: { [callerA]: 'model-a', [callerB]: 'model-b' }, aiSttModel: 'stt-x' }
  clearCache()
  toast.error.mockClear()
})
afterEach(() => {
  wrapper.unmount()
  vi.useRealTimers()
})

describe('SettingsAiModelsTab', () => {
  it('选回默认后数据库、下拉框和实际调用都用默认模型，其它项不变', async () => {
    await loadSettings()
    mountTab()
    await choose(callerA, '')
    await settle()
    expect(db.current.state.config!.aiModels).toEqual({ [callerB]: 'model-b' })
    expect(selectOf(callerA).props('modelValue')).toBe('')
    expect(selectOf(callerB).props('modelValue')).toBe('model-b')
    expect(await resolveModelForCaller(callerA)).toBe(AI_CALLERS[callerA].defaultModel)
  })

  it('前一次保存返回时，不会冲掉去抖窗口里的新选择', async () => {
    await loadSettings()
    mountTab()
    const gate = createGate()
    db.current.state.writeGate = gate.promise
    await choose(callerA, 'model-a2')
    await settle()
    await choose(callerB, 'model-b2')
    gate.open()
    await flushPromises()
    expect(selectOf(callerB).props('modelValue')).toBe('model-b2')
    await settle()
    expect(db.current.state.config!.aiModels).toEqual({ [callerA]: 'model-a2', [callerB]: 'model-b2' })
  })

  it('保存失败时提示并还原选择', async () => {
    await loadSettings()
    mountTab()
    db.current.state.failNextWrite = true
    await choose(callerA, 'model-a2')
    await settle()
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(selectOf(callerA).props('modelValue')).toBe('model-a')
  })

  it('设置加载完成前的操作不落库，避免清掉其它模型配置', async () => {
    mountTab()
    await choose(callerA, 'model-a2')
    await loadSettings()
    await settle()
    expect(db.current.state.writes).toBe(0)
    expect(settings.value!.aiModels).toEqual({ [callerA]: 'model-a', [callerB]: 'model-b' })
    expect(selectOf(callerA).props('modelValue')).toBe('model-a')
  })

  it('去抖期间离开页面，改动仍会保存', async () => {
    await loadSettings()
    mountTab()
    await choose(callerA, 'model-a2')
    wrapper.unmount()
    await flushPromises()
    expect(db.current.state.config!.aiModels).toMatchObject({ [callerA]: 'model-a2' })
  })
})
