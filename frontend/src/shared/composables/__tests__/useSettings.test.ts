import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createFakeUserConfig, createGate } from './fakeUserConfig'
import type { UserSettings } from '@/shared/types'

const db = vi.hoisted(() => ({ current: null as unknown as ReturnType<typeof createFakeUserConfig> }))
vi.mock('@/shared/config/supabase', () => ({ get supabase() { return db.current.supabase } }))
vi.mock('@/shared/composables/useAuth', () => ({ getCurrentUserId: () => 'u1' }))

import { useSettings } from '../useSettings'
import { SettingsSupabaseApi } from '@/shared/api/settings-supabase'

const { settings, loadSettings, updateSettings, updateSourceSettings, clearCache } = useSettings()
const saved = () => db.current.state.config as unknown as UserSettings
const flush = () => new Promise(r => setTimeout(r))

beforeEach(async () => {
  db.current = createFakeUserConfig()
  clearCache()
  db.current.state.config = {
    sourceSettings: { IELTS: { learning: { maxPrepDays: 90, dailyReviewLimit: 300, defaultShuffle: true }, accent: 'us' } },
    audio: { autoPlayOnWordChange: true, autoPlayAfterAnswer: true },
    sources: { customSources: { IELTS: 'en' }, sourceOrder: ['IELTS'] },
    aiModels: { vocab_assist: 'claude-opus-4-7', ai_review: 'gpt-x' },
  }
  await loadSettings()
})

describe('并发保存', () => {
  it('改期还没跑完时保存另一项，两项都保留', async () => {
    const gate = createGate()
    db.current.state.invokeGate = gate.promise
    const old = JSON.parse(JSON.stringify(settings.value!.sourceSettings))
    const learning = { ...settings.value!.sourceSettings.IELTS.learning, maxPrepDays: 45 }
    const first = updateSettings({ sourceSettings: { IELTS: { learning } } }, old)
    await flush()
    const second = updateSettings({ audio: { autoPlayOnWordChange: false, autoPlayAfterAnswer: true } })
    await flush()
    gate.open()
    await Promise.all([first, second])

    expect(db.current.state.invocations).toEqual([
      { name: 'adjust-max-prep-days', body: { maxPrepDays: 45, source: 'IELTS' } },
    ])
    expect(saved().sourceSettings.IELTS.learning.maxPrepDays).toBe(45)
    expect(saved().audio.autoPlayOnWordChange).toBe(false)
    expect(settings.value!.audio.autoPlayOnWordChange).toBe(false)
  })

  it('一次保存失败不影响后面的保存', async () => {
    db.current.state.failNextWrite = true
    const first = updateSourceSettings('IELTS', { accent: 'uk' })
    const second = updateSettings({ aiSttModel: 'whisper' })
    await expect(first).rejects.toThrow('保存设置失败')
    await second
    expect(saved().aiSttModel).toBe('whisper')
  })

  it('保存期间又改了同一项，旧请求的结果不覆盖新输入', async () => {
    const gate = createGate()
    db.current.state.writeGate = gate.promise
    settings.value!.audio.autoPlayOnWordChange = false
    const save = updateSettings({ audio: settings.value!.audio })
    await flush()
    settings.value!.audio.autoPlayAfterAnswer = false
    gate.open()
    await save
    expect(saved().audio).toEqual({ autoPlayOnWordChange: false, autoPlayAfterAnswer: true })
    expect(settings.value!.audio).toEqual({ autoPlayOnWordChange: false, autoPlayAfterAnswer: false })
  })

  it('排队等待期间又改了同一项，也不会被覆盖', async () => {
    const gate = createGate()
    db.current.state.writeGate = gate.promise
    const blocking = updateSourceSettings('IELTS', { accent: 'uk' })
    settings.value!.audio.autoPlayOnWordChange = false
    const save = updateSettings({ audio: settings.value!.audio })
    settings.value!.audio.autoPlayAfterAnswer = false
    gate.open()
    await Promise.all([blocking, save])
    expect(saved().audio).toEqual({ autoPlayOnWordChange: false, autoPlayAfterAnswer: true })
    expect(settings.value!.audio).toEqual({ autoPlayOnWordChange: false, autoPlayAfterAnswer: false })
  })

  it('连点两次开关，内存与数据库都停在最后一次', async () => {
    await Promise.all([false, true].map(defaultShuffle =>
      updateSourceSettings('IELTS', { learning: { defaultShuffle } })))
    expect(saved().sourceSettings.IELTS.learning.defaultShuffle).toBe(true)
    expect(settings.value!.sourceSettings.IELTS.learning.defaultShuffle).toBe(true)
  })

  it('连点两次开关且都保存失败，退回数据库里的值，而不是中间值', async () => {
    const write = vi.spyOn(SettingsSupabaseApi, 'updateSettings').mockRejectedValue(new Error('network'))
    await Promise.allSettled([false, true].map(defaultShuffle =>
      updateSourceSettings('IELTS', { learning: { defaultShuffle } })))
    expect(settings.value!.sourceSettings.IELTS.learning.defaultShuffle).toBe(true)

    await Promise.allSettled([false, true, false].map(defaultShuffle =>
      updateSourceSettings('IELTS', { learning: { defaultShuffle } })))
    expect(settings.value!.sourceSettings.IELTS.learning.defaultShuffle).toBe(true)
    write.mockRestore()
  })

  it('连点两次，先成功后失败，停在已保存的那次', async () => {
    const first = updateSourceSettings('IELTS', { accent: 'uk' })
    const second = updateSourceSettings('IELTS', { accent: 'us' })
    await first
    db.current.state.failNextWrite = true
    await expect(second).rejects.toThrow()
    expect(saved().sourceSettings.IELTS.accent).toBe('uk')
    expect(settings.value!.sourceSettings.IELTS.accent).toBe('uk')
  })

  it('保存失败时撤销内存里的改动', async () => {
    db.current.state.failNextWrite = true
    await expect(updateSettings({ aiModels: {}, aiTtsModel: 'tts-1' })).rejects.toThrow()
    expect(settings.value!.aiModels).toEqual({ vocab_assist: 'claude-opus-4-7', ai_review: 'gpt-x' })
    expect(settings.value!.aiTtsModel).toBeUndefined()
  })

  it('读取途中提交的更新，不会被读回来的旧配置冲掉', async () => {
    const refresh = loadSettings({ force: true })
    const save = updateSourceSettings('IELTS', { accent: 'uk' })
    expect((await refresh).sourceSettings.IELTS.accent).toBe('uk')
    await save
    expect(settings.value!.sourceSettings.IELTS.accent).toBe('uk')
  })

  it('强制刷新排在未完成的写入之后，不会读到旧配置', async () => {
    const gate = createGate()
    db.current.state.writeGate = gate.promise
    const save = updateSourceSettings('IELTS', { accent: 'uk' })
    const refresh = loadSettings({ force: true })
    await flush()
    gate.open()
    await save
    expect((await refresh).sourceSettings.IELTS.accent).toBe('uk')
  })
})

describe('局部更新', () => {
  it('只改 learning 的一个字段，内存与数据库都保留其余字段', async () => {
    await updateSourceSettings('IELTS', { learning: { defaultShuffle: false } })
    for (const config of [settings.value!, saved()]) {
      expect(config.sourceSettings.IELTS.learning).toMatchObject({
        maxPrepDays: 90, dailyReviewLimit: 300, defaultShuffle: false,
      })
      expect(config.sourceSettings.IELTS.accent).toBe('us')
    }
  })

  it('内存里未保存的修改不会跟着别的字段进数据库', async () => {
    settings.value!.sourceSettings.IELTS.learning.maxPrepDays = 30
    await updateSourceSettings('IELTS', { learning: { defaultShuffle: false } })
    expect(saved().sourceSettings.IELTS.learning).toMatchObject({ maxPrepDays: 90, defaultShuffle: false })
  })

  it('aiModels 缺键即恢复默认，其它配置不受影响', async () => {
    await updateSettings({ aiModels: { ai_review: 'gpt-x' } })
    expect(saved().aiModels).toEqual({ ai_review: 'gpt-x' })
    expect(settings.value!.aiModels).toEqual({ ai_review: 'gpt-x' })

    await updateSourceSettings('IELTS', { accent: 'uk' })
    expect(saved().aiModels).toEqual({ ai_review: 'gpt-x' })
  })
})

describe('默认配置', () => {
  it.each([null, {}])('库里是 %j 时返回独立的默认值，修改它不影响下次读取', async config => {
    db.current.state.config = config
    const first = await SettingsSupabaseApi.getSettings()
    first.hotkeys.reviewInitial.remembered = 'x'
    first.audio.autoPlayOnWordChange = false
    first.sourceSettings.IELTS.learning.maxPrepDays = 1
    const second = await SettingsSupabaseApi.getSettings()
    expect(second.hotkeys.reviewInitial.remembered).not.toBe('x')
    expect(second.audio.autoPlayOnWordChange).toBe(true)
    expect(second.sourceSettings.IELTS.learning.maxPrepDays).toBe(90)
  })

  it('默认快捷键与复习卡按钮位置一致：没记住在左，记住了在右', async () => {
    db.current.state.config = null
    const { hotkeys } = await SettingsSupabaseApi.getSettings()
    expect(hotkeys.reviewInitial).toMatchObject({ notRemembered: 'ArrowLeft', remembered: 'ArrowRight' })
  })
})
