// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { createFakeUserConfig } from '@/shared/composables/__tests__/fakeUserConfig'
import type { UserSettings } from '@/shared/types'

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof createFakeUserConfig> }))
vi.mock('@/shared/config/supabase', () => ({ get supabase() { return db.current.supabase } }))
vi.mock('@/shared/composables/useAuth', () => ({ getCurrentUserId: () => 'u1' }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))

import WordIndex from '../WordIndex.vue'
import IOSSwitch from '@/shared/components/controls/IOSSwitch.vue'
import { useSettings } from '@/shared/composables/useSettings'
import { spyToast } from '@/shared/testing/spyToast'

const toast = spyToast()
let wrapper: VueWrapper
const shuffleSwitch = () => wrapper.findComponent(IOSSwitch)
const selectSource = async (name: string) => {
  await wrapper.findAll('.rail-tab, .source-chip').find(el => el.text().includes(name))!.trigger('click')
  await flushPromises()
}

beforeEach(async () => {
  sessionStorage.clear()
  db.current = createFakeUserConfig()
  db.current.state.config = {
    sourceSettings: {
      IELTS: { learning: { defaultShuffle: true }, accent: 'us' },
      UK: { learning: { defaultShuffle: false }, accent: 'us' },
    },
    sources: { customSources: { IELTS: 'en', UK: 'uk' }, sourceOrder: ['IELTS', 'UK'] },
  }
  useSettings().clearCache()
  toast.error.mockClear()
  wrapper = shallowMount(WordIndex, {})
  await flushPromises()
})
afterEach(() => wrapper.unmount())

describe('打乱开关', () => {
  it('切换来源后显示该来源自己的值', async () => {
    expect(shuffleSwitch().props('modelValue')).toBe(true)
    await selectSource('UK')
    expect(shuffleSwitch().props('modelValue')).toBe(false)
    await selectSource('IELTS')
    expect(shuffleSwitch().props('modelValue')).toBe(true)
  })

  it('点击写入当前来源，不影响其它来源', async () => {
    await selectSource('UK')
    shuffleSwitch().vm.$emit('update:modelValue', true)
    await flushPromises()
    expect(shuffleSwitch().props('modelValue')).toBe(true)
    const { sourceSettings } = db.current.state.config as unknown as UserSettings
    expect(sourceSettings.UK.learning.defaultShuffle).toBe(true)
    expect(sourceSettings.IELTS.learning.defaultShuffle).toBe(true)
  })

  it('保存失败时回到原值并提示', async () => {
    db.current.state.failNextWrite = true
    shuffleSwitch().vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(shuffleSwitch().props('modelValue')).toBe(true)
    expect(toast.error).toHaveBeenCalledTimes(1)
  })
})
