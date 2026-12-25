// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, enableAutoUnmount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { Question, SpeakingRecord } from '@/shared/types'
import { FakeSpeechRecognition } from '@/shared/services/__tests__/fakeSpeechRecognition'

const speaking = vi.hoisted(() => ({
  getRecordsDirect: vi.fn(),
  getAiFeedback: vi.fn(),
  createRecord: vi.fn(),
  deleteRecordDirect: vi.fn(),
}))
const transcribeAudio = vi.hoisted(() => vi.fn())
const confirm = vi.hoisted(() => vi.fn())

vi.mock('@/shared/api', () => ({ api: { speaking } }))
vi.mock('@/shared/services/transcription', () => ({ transcribeAudio }))
vi.mock('@/shared/composables/useConfirm', () => ({ useConfirm: () => ({ confirm }) }))

import QuestionPractice from '../QuestionPractice.vue'
import { spyToast } from '@/shared/testing/spyToast'

class FakeStream {
  track = { stopped: false, stop() { this.stopped = true } }
  getTracks() { return [this.track] }
}

class FakeMediaRecorder {
  static isTypeSupported = () => true
  state = 'inactive'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  start() { this.state = 'recording' }
  stop() {
    this.state = 'inactive'
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(['audio']) })
      this.onstop?.()
    })
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const Q1: Question = { id: 1, question_text: 'Where is your hometown?', topic_id: 10, topic_title: 'Hometown', part: 1 }
const Q2: Question = { id: 2, question_text: 'Do you like rain?', topic_id: 20, topic_title: 'Weather', part: 1 }

const feedback = (text: string, score = 6.5) => ({ chineseFeedback: text, improvedEnglish: `Better: ${text}`, score })
const savedRecord = (id: number, questionId: number, answer: string): SpeakingRecord => ({
  id,
  question_id: questionId,
  user_answer: answer,
  audio_file: 'https://example.com/a.m4a',
  ai_feedback: '已入库点评',
  score: 6,
  created_at: '2026-12-01T00:00:00Z',
})

let toast: ReturnType<typeof spyToast>
const getUserMedia = vi.fn()

enableAutoUnmount(afterEach)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  vi.resetAllMocks()
  toast = spyToast()
  setActivePinia(createPinia())
  FakeSpeechRecognition.instances = []
  vi.stubGlobal('SpeechRecognition', FakeSpeechRecognition)
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder)
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  getUserMedia.mockImplementation(async () => new FakeStream())
  speaking.getRecordsDirect.mockResolvedValue({ records: [], total: 0 })
  speaking.getAiFeedback.mockResolvedValue(feedback('不错'))
  speaking.createRecord.mockImplementation(async (payload) => savedRecord(100, payload.question_id, payload.user_answer))
  transcribeAudio.mockResolvedValue({ text: 'Transcribed by AI.', success: true })
  confirm.mockResolvedValue(true)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** 推进到所有已排队的 promise 与短定时器都执行完 */
async function settle() {
  await flushPromises()
  await vi.advanceTimersByTimeAsync(10)
  await flushPromises()
}

async function mountPractice(question = Q1) {
  const wrapper = mount(QuestionPractice, {
    props: { selectQuestion: question },
    global: { stubs: { AudioPlayer: true, transition: true } },
  })
  await settle()
  return wrapper
}

function button(wrapper: VueWrapper, label: string) {
  return wrapper.findAll('button').find(b => b.text().includes(label))
}

async function click(wrapper: VueWrapper, label: string) {
  const target = button(wrapper, label)
  if (!target) throw new Error(`找不到按钮「${label}」，当前按钮：${wrapper.findAll('button').map(b => b.text())}`)
  await target.trigger('click')
  await settle()
}

/** 录一段实时识别的回答；不等分析完成时可配合 deferred 使用 */
async function record(wrapper: VueWrapper, answer: string) {
  await click(wrapper, '开始录音')
  FakeSpeechRecognition.latest.emitResults([[answer, true]])
  await click(wrapper, '完成')
}

describe('分析失败', () => {
  it('点评接口报错后可以重新分析，沿用同一段录音和文本', async () => {
    const wrapper = await mountPractice()
    speaking.getAiFeedback.mockRejectedValueOnce(new Error('上游返回 502'))

    await record(wrapper, 'I come from Suzhou.')

    expect(wrapper.text()).toContain('上游返回 502')
    expect(wrapper.text()).toContain('I come from Suzhou.')

    await click(wrapper, '重新分析')
    expect(speaking.getAiFeedback).toHaveBeenLastCalledWith(Q1.question_text, 'I come from Suzhou.', 'Hometown', 1)
    expect(transcribeAudio).not.toHaveBeenCalled()

    await click(wrapper, '保存记录')
    const payload = speaking.createRecord.mock.calls[0][0]
    expect(payload).toMatchObject({ question_id: 1, user_answer: 'I come from Suzhou.', score: 6.5 })
    expect(payload.audio_file.size).toBeGreaterThan(0)
  })

  it.each([
    ['0 分', { chineseFeedback: '点评', improvedEnglish: '', score: 0 }],
    ['空点评', { chineseFeedback: '', improvedEnglish: '', score: 6 }],
  ])('返回%s也当作失败，不进入完成状态', async (_label, result) => {
    const wrapper = await mountPractice()
    speaking.getAiFeedback.mockResolvedValueOnce(result)

    await record(wrapper, 'I come from Suzhou.')

    expect(button(wrapper, '保存记录')).toBeUndefined()
    expect(button(wrapper, '重新分析')).toBeDefined()
  })

  it('AI 转录失败后重新分析会重传同一个录音文件', async () => {
    const wrapper = await mountPractice()
    await click(wrapper, 'AI 转录')
    transcribeAudio.mockResolvedValueOnce({ text: '', success: false, error: 'STT 上游超时' })

    await click(wrapper, '开始录音')
    await click(wrapper, '完成')
    expect(wrapper.text()).toContain('STT 上游超时')

    await click(wrapper, '重新分析')
    expect(transcribeAudio).toHaveBeenCalledTimes(2)
    expect(transcribeAudio.mock.calls[1][0]).toBe(transcribeAudio.mock.calls[0][0])
    expect(speaking.getAiFeedback).toHaveBeenCalledWith(Q1.question_text, 'Transcribed by AI.', 'Hometown', 1)
    expect(button(wrapper, '保存记录')).toBeDefined()
  })

  it('重录时麦克风打不开，不丢掉上一段还没保存的录音', async () => {
    const wrapper = await mountPractice()
    await record(wrapper, 'First take.')
    getUserMedia.mockRejectedValueOnce(new Error('NotFoundError'))

    await click(wrapper, '重试')

    expect(toast.error).toHaveBeenCalled()
    await click(wrapper, '保存记录')
    expect(speaking.createRecord.mock.calls[0][0]).toMatchObject({ user_answer: 'First take.' })
  })
})

describe('保存', () => {
  it('点评里出现「生成」二字也能保存', async () => {
    const wrapper = await mountPractice()
    speaking.getAiFeedback.mockResolvedValueOnce(feedback('句子像是临场生成的，很自然'))

    await record(wrapper, 'I come from Suzhou.')
    await click(wrapper, '保存记录')

    expect(speaking.createRecord).toHaveBeenCalledTimes(1)
  })

  it('保存失败时提示并保留记录，切走再回来仍能用同一个文件重试', async () => {
    const wrapper = await mountPractice()
    speaking.createRecord.mockRejectedValueOnce(new Error('上传音频失败'))

    await record(wrapper, 'I come from Suzhou.')
    await click(wrapper, '保存记录')

    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('I come from Suzhou.')
    expect(wrapper.text()).toContain('保存失败')

    await wrapper.setProps({ selectQuestion: Q2 })
    await settle()
    expect(wrapper.text()).not.toContain('I come from Suzhou.')
    await wrapper.setProps({ selectQuestion: Q1 })
    await settle()

    await click(wrapper, '重试保存')
    expect(speaking.createRecord).toHaveBeenCalledTimes(2)
    expect(speaking.createRecord.mock.calls[1][0]).toEqual(speaking.createRecord.mock.calls[0][0])
    expect(speaking.createRecord.mock.calls[1][0].audio_file).toBe(speaking.createRecord.mock.calls[0][0].audio_file)
    expect(wrapper.text()).not.toContain('保存失败')
    expect(wrapper.findAll('.record-item')).toHaveLength(1)
  })

  it('删除保存失败的记录要先确认，且不去删数据库', async () => {
    const wrapper = await mountPractice()
    speaking.createRecord.mockRejectedValueOnce(new Error('上传音频失败'))
    await record(wrapper, 'I come from Suzhou.')
    await click(wrapper, '保存记录')

    confirm.mockResolvedValueOnce(false)
    await wrapper.find('.delete-btn').trigger('click')
    await settle()
    expect(wrapper.text()).toContain('I come from Suzhou.')

    await wrapper.find('.delete-btn').trigger('click')
    await settle()
    expect(wrapper.text()).not.toContain('I come from Suzhou.')
    expect(speaking.deleteRecordDirect).not.toHaveBeenCalled()
  })

  it('有录音还没入库时，刷新页面会被拦下', async () => {
    const isBlocked = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    const wrapper = await mountPractice()
    expect(isBlocked()).toBe(false)

    await record(wrapper, 'I come from Suzhou.')
    expect(isBlocked()).toBe(true)

    speaking.createRecord.mockRejectedValueOnce(new Error('上传音频失败'))
    await click(wrapper, '保存记录')
    expect(isBlocked()).toBe(true)

    await click(wrapper, '重试保存')
    expect(isBlocked()).toBe(false)
  })
})

describe('切题与离开', () => {
  it('上一题的点评晚到时不会混进下一题', async () => {
    const wrapper = await mountPractice()
    const late = deferred<ReturnType<typeof feedback>>()
    const own = deferred<ReturnType<typeof feedback>>()
    speaking.getAiFeedback.mockReturnValueOnce(late.promise).mockReturnValueOnce(own.promise)

    await record(wrapper, 'Answer one.')
    await wrapper.setProps({ selectQuestion: Q2 })
    await settle()
    await record(wrapper, 'Answer two.')

    late.resolve(feedback('第一题的点评', 5))
    await settle()
    expect(wrapper.text()).not.toContain('第一题的点评')
    expect(button(wrapper, '保存记录')).toBeUndefined()

    own.resolve(feedback('第二题的点评', 7))
    await settle()
    await click(wrapper, '保存记录')
    expect(speaking.createRecord.mock.calls[0][0]).toMatchObject({
      question_id: 2,
      user_answer: 'Answer two.',
      ai_feedback: '第二题的点评\n---\nBetter: 第二题的点评',
      score: 7,
    })
  })

  it('授权弹窗还没点时离开页面，之后拿到的麦克风立即关闭', async () => {
    const wrapper = await mountPractice()
    const pending = deferred<FakeStream>()
    getUserMedia.mockReturnValueOnce(pending.promise)
    await click(wrapper, '开始录音')

    wrapper.unmount()
    const stream = new FakeStream()
    pending.resolve(stream)
    await settle()

    expect(stream.track.stopped).toBe(true)
  })

  it('授权弹窗还没点时可以取消，随后开始的新录音不受影响', async () => {
    const wrapper = await mountPractice()
    const pending = deferred<FakeStream>()
    getUserMedia.mockReturnValueOnce(pending.promise)
    await click(wrapper, '开始录音')
    await click(wrapper, '取消')
    expect(button(wrapper, '开始录音')).toBeDefined()

    await click(wrapper, '开始录音')
    const stale = new FakeStream()
    pending.resolve(stale)
    await settle()
    expect(stale.track.stopped).toBe(true)

    FakeSpeechRecognition.latest.emitResults([['Second try.', true]])
    await click(wrapper, '完成')
    expect(speaking.getAiFeedback).toHaveBeenCalledWith(Q1.question_text, 'Second try.', 'Hometown', 1)
  })

  it('历史记录加载失败时说明原因并可重试，而不是显示成没有录音', async () => {
    speaking.getRecordsDirect.mockRejectedValueOnce(new Error('network'))
    const wrapper = await mountPractice()
    expect(wrapper.text()).toContain('录音历史加载失败')

    speaking.getRecordsDirect.mockResolvedValueOnce({ records: [savedRecord(7, 1, '以前的回答')], total: 1 })
    await click(wrapper, '重试')
    expect(wrapper.text()).not.toContain('录音历史加载失败')
    expect(wrapper.text()).toContain('以前的回答')
  })

  it('旧题的历史记录晚到时不覆盖新题的列表', async () => {
    const slow = deferred<{ records: SpeakingRecord[], total: number }>()
    speaking.getRecordsDirect.mockImplementation((id: number) =>
      id === 1 ? slow.promise : Promise.resolve({ records: [savedRecord(2, 2, 'Record of Q2')], total: 1 })
    )
    const wrapper = await mountPractice()
    await wrapper.setProps({ selectQuestion: Q2 })
    await settle()

    slow.resolve({ records: [savedRecord(1, 1, 'Record of Q1')], total: 1 })
    await settle()

    expect(wrapper.text()).toContain('Record of Q2')
    expect(wrapper.text()).not.toContain('Record of Q1')
  })

  it('当前题被改了文字时，录音和笔记不受影响，点评用新题目', async () => {
    const wrapper = await mountPractice()
    await wrapper.find('textarea').setValue('my notes')
    await click(wrapper, '开始录音')
    FakeSpeechRecognition.latest.emitResults([['Still recording.', true]])

    await wrapper.setProps({ selectQuestion: { ...Q1, question_text: 'What is your hometown like?' } })
    await settle()
    expect(wrapper.find('textarea').element.value).toBe('my notes')

    await click(wrapper, '完成')
    expect(speaking.getAiFeedback).toHaveBeenCalledWith('What is your hometown like?', 'Still recording.', 'Hometown', 1)
  })
})

describe('实时识别', () => {
  it('点完成后浏览器才补发的最后一句会进入回答', async () => {
    const wrapper = await mountPractice()
    await click(wrapper, '开始录音')
    FakeSpeechRecognition.latest.emitResults([['I grew up in a small town.', true]])
    FakeSpeechRecognition.latest.resultsAfterStop = [
      ['I grew up in a small town.', true],
      [' And I love it.', true],
    ]

    await click(wrapper, '完成')

    expect(speaking.getAiFeedback.mock.calls[0][1]).toBe('I grew up in a small town. And I love it.')
    expect(transcribeAudio).not.toHaveBeenCalled()
  })

  it('中途断开时给出提示、保留已识别文字，结束后改用 AI 转录整段录音', async () => {
    const wrapper = await mountPractice()
    await click(wrapper, '开始录音')
    FakeSpeechRecognition.latest.emitResults([['The first half.', true]])
    FakeSpeechRecognition.latest.end('network')
    await vi.advanceTimersByTimeAsync(300)

    expect(toast.warning).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.is-temporary').text()).toContain('The first half.')

    transcribeAudio.mockResolvedValueOnce({ text: 'The first half. The second half.', success: true })
    await click(wrapper, '完成')

    expect(speaking.getAiFeedback.mock.calls[0][1]).toBe('The first half. The second half.')
  })

  it('断开后 AI 转录也失败时，已识别的文字仍然看得到，可以重新分析', async () => {
    const wrapper = await mountPractice()
    await click(wrapper, '开始录音')
    FakeSpeechRecognition.latest.emitResults([['The first half.', true]])
    FakeSpeechRecognition.latest.end('network')
    transcribeAudio.mockResolvedValueOnce({ text: '', success: false, error: 'STT 不可用' })

    await click(wrapper, '完成')

    expect(wrapper.text()).toContain('The first half.')
    expect(wrapper.text()).toContain('STT 不可用')
    expect(speaking.getAiFeedback).not.toHaveBeenCalled()

    await click(wrapper, '重新分析')
    expect(speaking.getAiFeedback.mock.calls[0][1]).toBe('Transcribed by AI.')
  })

  it('一个字都没识别出来时改用 AI 转录', async () => {
    const wrapper = await mountPractice()
    await click(wrapper, '开始录音')
    await click(wrapper, '完成')

    expect(transcribeAudio).toHaveBeenCalledTimes(1)
    expect(speaking.getAiFeedback.mock.calls[0][1]).toBe('Transcribed by AI.')
  })

  it('浏览器不支持时默认就用 AI 转录', async () => {
    vi.stubGlobal('SpeechRecognition', undefined)
    Reflect.deleteProperty(window, 'SpeechRecognition')
    const wrapper = await mountPractice()

    expect(wrapper.find('.switch-tab.active').text()).toBe('AI 转录')
    await click(wrapper, '开始录音')
    await click(wrapper, '完成')
    expect(speaking.getAiFeedback.mock.calls[0][1]).toBe('Transcribed by AI.')
  })
})
