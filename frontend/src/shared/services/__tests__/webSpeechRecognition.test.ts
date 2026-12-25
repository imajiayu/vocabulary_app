// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useWebSpeechRecognition } from '../webSpeechRecognition'
import { FakeSpeechRecognition } from './fakeSpeechRecognition'

beforeEach(() => {
  vi.useFakeTimers()
  FakeSpeechRecognition.instances = []
  vi.stubGlobal('SpeechRecognition', FakeSpeechRecognition)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function setup() {
  const speech = useWebSpeechRecognition()
  speech.start()
  return speech
}

describe('停止识别', () => {
  it('等浏览器补发最终结果后再返回，最后一句不丢', async () => {
    const speech = setup()
    FakeSpeechRecognition.latest.emitResults([
      ['I grew up in a small town.', true],
      [' and that is why', false],
    ])
    FakeSpeechRecognition.latest.resultsAfterStop = [
      ['I grew up in a small town.', true],
      [' And that is why I love quiet places.', true],
    ]

    const result = speech.stop()
    await vi.runAllTimersAsync()

    expect(await result).toBe('I grew up in a small town. And that is why I love quiet places.')
  })

  it('最终结果没来时，临时文本也算数', async () => {
    const speech = setup()
    FakeSpeechRecognition.latest.emitResults([['First sentence.', true], [' second sentence', false]])

    const result = speech.stop()
    await vi.runAllTimersAsync()

    expect(await result).toBe('First sentence. second sentence')
  })

  it('浏览器一直不触发 end 时超时返回，迟到的结果不再改文本', async () => {
    const speech = setup()
    const instance = FakeSpeechRecognition.latest
    instance.stop = () => {}
    instance.emitResults([['Hello.', true]])

    const result = speech.stop()
    await vi.runAllTimersAsync()
    expect(await result).toBe('Hello.')

    instance.emitResults([['Hello. Late.', true]])
    expect(speech.getCurrentText()).toBe('Hello.')
  })
})

describe('识别意外结束', () => {
  it('停顿导致结束时自动续上，前后两段拼在一起', async () => {
    const speech = setup()
    FakeSpeechRecognition.latest.emitResults([['Before the pause.', true], [' unfinished', false]])
    FakeSpeechRecognition.latest.end('no-speech')

    expect(FakeSpeechRecognition.instances).toHaveLength(2)

    FakeSpeechRecognition.latest.emitResults([['After the pause.', true]])
    const result = speech.stop()
    await vi.runAllTimersAsync()

    expect(await result).toBe('Before the pause. unfinished After the pause.')
    expect(speech.error.value).toBeNull()
  })

  it('连续几次都没识别到内容就放弃，并给出原因', () => {
    const speech = setup()
    for (let i = 0; i < 20 && !speech.error.value; i++) {
      FakeSpeechRecognition.latest.end('no-speech')
    }

    expect(speech.error.value).toBeTruthy()
    expect(FakeSpeechRecognition.instances).toHaveLength(4)
  })

  it('只要中间识别到过内容，重启次数就重新计', () => {
    const speech = setup()
    for (let i = 0; i < 20; i++) {
      FakeSpeechRecognition.latest.emitResults([[`Sentence ${i}.`, true]])
      FakeSpeechRecognition.latest.end()
    }

    expect(speech.error.value).toBeNull()
    expect(speech.getCurrentText()).toContain('Sentence 0. Sentence 1.')
  })

  it.each(['network', 'not-allowed', 'audio-capture'])('%s 不重启，保留已识别文本并给出原因', (code) => {
    const speech = setup()
    FakeSpeechRecognition.latest.emitResults([['Keep this.', true]])
    FakeSpeechRecognition.latest.end(code)

    expect(FakeSpeechRecognition.instances).toHaveLength(1)
    expect(speech.error.value).toBeTruthy()
    expect(speech.getCurrentText()).toBe('Keep this.')
  })

  it('重启时 start 抛错则放弃，不再重试', () => {
    const speech = setup()
    const first = FakeSpeechRecognition.latest
    const start = vi.spyOn(FakeSpeechRecognition.prototype, 'start').mockImplementation(() => {
      throw new Error('NotAllowedError')
    })
    first.end('no-speech')
    start.mockRestore()

    expect(FakeSpeechRecognition.instances).toHaveLength(2)
    expect(speech.error.value).toBeTruthy()
  })
})

describe('中止', () => {
  it('还没触发 onstart 也要真正中止，且不会自动续上', async () => {
    const start = vi.spyOn(FakeSpeechRecognition.prototype, 'start').mockImplementation(() => {})
    const speech = setup()
    start.mockRestore()
    const instance = FakeSpeechRecognition.latest

    speech.abort()
    await vi.runAllTimersAsync()

    expect(instance.aborted).toBe(true)
    expect(FakeSpeechRecognition.instances).toHaveLength(1)
    expect(speech.getCurrentText()).toBe('')
  })

  it('中止会让正在等待的 stop 立即返回', async () => {
    const speech = setup()
    FakeSpeechRecognition.latest.stop = () => {}
    const result = speech.stop()

    speech.abort()

    expect(await result).toBe('')
  })
})

it('浏览器不支持时 start 返回 false 并给出原因', () => {
  vi.unstubAllGlobals()
  const speech = useWebSpeechRecognition()

  expect(speech.isSupported.value).toBe(false)
  expect(speech.start()).toBe(false)
  expect(speech.error.value).toBeTruthy()
})
