// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { fetchAiTtsUrl } = vi.hoisted(() => ({ fetchAiTtsUrl: vi.fn() }))
vi.mock('../audioSources', () => ({
  buildYoudaoUrl: (word: string) => `youdao:${word}`,
  fetchAiTtsUrl,
}))

import { playWordAudio, stopWordAudio } from '../audioPlayer'
import { getCacheKey, preloadCache, ttsCache } from '../audioCache'

/** play() 挂起直到 startPlaying()；挂起期间 pause() 会像浏览器一样以 AbortError 拒绝 */
class FakeAudio extends EventTarget {
  static created: FakeAudio[] = []
  currentTime = 0
  duration = 1
  playing = false
  onended: (() => void) | null = null
  private pending: { resolve: () => void; reject: (reason: unknown) => void } | null = null

  constructor(public src = '') {
    super()
    FakeAudio.created.push(this)
  }
  play() {
    return new Promise<void>((resolve, reject) => { this.pending = { resolve, reject } })
  }
  startPlaying() {
    this.playing = true
    this.pending?.resolve()
    this.pending = null
  }
  pause() {
    this.playing = false
    this.pending?.reject(new DOMException('interrupted by pause()', 'AbortError'))
    this.pending = null
  }
}

const flush = () => new Promise(resolve => setTimeout(resolve))

describe('stopWordAudio', () => {
  beforeEach(() => {
    vi.stubGlobal('Audio', FakeAudio)
    FakeAudio.created = []
    preloadCache.clear()
    ttsCache.clear()
    fetchAiTtsUrl.mockReset()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('取 TTS 地址期间停止，取到后不再播放', async () => {
    let respond!: (url: string) => void
    fetchAiTtsUrl.mockReturnValue(new Promise(resolve => { respond = resolve }))
    void playWordAudio('слово', 'us', 'uk-UA')
    stopWordAudio()
    respond('tts:слово')
    await flush()
    expect(FakeAudio.created).toHaveLength(0)
  })

  it('预加载音频起播前停止，不重播，也不丢弃完好的缓存', async () => {
    const cached = new FakeAudio('youdao:apple') as unknown as HTMLAudioElement
    const key = getCacheKey('apple', 'us')
    preloadCache.set(key, cached)
    void playWordAudio('apple')
    stopWordAudio()
    await flush()
    expect(FakeAudio.created).toHaveLength(1)
    expect(preloadCache.get(key)).toBe(cached)
  })

  it('起播前停止，不会误判为有道失败而改播 AI 发音', async () => {
    void playWordAudio('apple', 'us', undefined, undefined, { lang: 'en-US', source: 'IELTS' })
    stopWordAudio()
    await flush()
    expect(fetchAiTtsUrl).not.toHaveBeenCalled()
  })

  it('停止之后仍可正常播放新的单词', async () => {
    stopWordAudio()
    const playing = playWordAudio('apple')
    FakeAudio.created[0].startPlaying()
    await playing
    expect(FakeAudio.created[0].playing).toBe(true)
  })
})

describe('playWordAudio 的失败回退', () => {
  beforeEach(() => {
    vi.stubGlobal('Audio', FakeAudio)
    FakeAudio.created = []
    preloadCache.clear()
    ttsCache.clear()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('缓存的音频已损坏时，删除缓存并重新取一次', async () => {
    const cached = new FakeAudio('youdao:apple')
    cached.play = () => Promise.reject(new DOMException('decode', 'NotSupportedError'))
    const key = getCacheKey('apple', 'us')
    preloadCache.set(key, cached as unknown as HTMLAudioElement)
    void playWordAudio('apple')
    await flush()
    expect(preloadCache.has(key)).toBe(false)
    expect(FakeAudio.created).toHaveLength(2)
  })
})
