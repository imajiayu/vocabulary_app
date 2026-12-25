/**
 * Web Speech API 语音识别服务
 *
 * 使用浏览器原生的 SpeechRecognition API 进行实时语音转文字
 *
 * 浏览器支持:
 * - Chrome (桌面/Android): 完整支持
 * - Edge: 完整支持
 * - Safari (macOS/iOS): 支持（需要 webkit 前缀）
 * - Firefox: 不支持
 *
 * 限制:
 * - 需要 HTTPS（localhost 除外）
 * - Chrome/Edge 需要网络连接（音频发送到 Google 服务器处理）
 * - 中国大陆可能无法使用（依赖 Google 服务）
 */

import { ref } from 'vue'
import { speakingLogger } from '@/shared/utils/logger'

// Web Speech API 类型声明（部分浏览器需要 webkit 前缀）
interface SpeechRecognitionEvent extends Event {
  results: SpeechRecognitionResultList
  resultIndex: number
}

interface SpeechRecognitionResultList {
  length: number
  item(index: number): SpeechRecognitionResult
  [index: number]: SpeechRecognitionResult
}

interface SpeechRecognitionResult {
  isFinal: boolean
  length: number
  item(index: number): SpeechRecognitionAlternative
  [index: number]: SpeechRecognitionAlternative
}

interface SpeechRecognitionAlternative {
  transcript: string
  confidence: number
}

interface SpeechRecognitionErrorEvent extends Event {
  error: string
  message?: string
}

interface SpeechRecognition extends EventTarget {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  onstart: ((this: SpeechRecognition, ev: Event) => void) | null
  onend: ((this: SpeechRecognition, ev: Event) => void) | null
  onerror: ((this: SpeechRecognition, ev: SpeechRecognitionErrorEvent) => void) | null
  onresult: ((this: SpeechRecognition, ev: SpeechRecognitionEvent) => void) | null
  start(): void
  stop(): void
  abort(): void
}

interface SpeechRecognitionConstructor {
  new(): SpeechRecognition
}

// 扩展 Window 接口
declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor
    webkitSpeechRecognition?: SpeechRecognitionConstructor
  }
}

export interface WebSpeechConfig {
  /** 识别语言，默认英语 */
  lang: string
  /** 是否返回临时结果 */
  interimResults: boolean
  /** 是否持续识别（不会在一句话后自动停止） */
  continuous: boolean
  /** 最大备选结果数 */
  maxAlternatives: number
}

const defaultConfig: WebSpeechConfig = {
  lang: 'en-US',
  interimResults: true,
  continuous: true,
  maxAlternatives: 1
}

/**
 * 检查浏览器是否支持 Web Speech API
 */
export function isWebSpeechSupported(): boolean {
  return 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window
}

/** 出现这些错误后重启也没用，直接放弃实时识别 */
const FATAL_ERRORS: Record<string, string> = {
  'network': '无法连接语音识别服务',
  'not-allowed': '浏览器拒绝了语音识别',
  'service-not-allowed': '浏览器拒绝了语音识别',
  'audio-capture': '语音识别无法捕获音频',
  'language-not-supported': '语音识别不支持当前语言',
}

/** 连续这么多次重启都没识别到任何内容就放弃 */
const MAX_EMPTY_RESTARTS = 3

/** stop() 等浏览器补发最终结果的上限 */
const STOP_TIMEOUT_MS = 1500

function joinText(...parts: string[]): string {
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

/**
 * Web Speech API 语音识别 composable
 *
 * 浏览器会在长停顿后自行结束识别，这里自动续上并把各轮文本拼起来。
 * 续不上时 error 非空，表示从那以后说的话都没有文字，调用方应改用完整录音转录。
 */
export function useWebSpeechRecognition(config: Partial<WebSpeechConfig> = {}) {
  const mergedConfig = { ...defaultConfig, ...config }

  const transcript = ref('')
  const interimTranscript = ref('')
  const error = ref<string | null>(null)
  const isSupported = ref(isWebSpeechSupported())

  // 当前这一轮的实例；已被换掉的实例仍会触发事件，处理函数靠比对它来忽略
  let recognition: SpeechRecognition | null = null
  // 之前各轮的文本。每轮的 event.results 都从零开始
  let committedText = ''
  let emptyRestarts = 0
  // 非空表示 stop() 正在等识别结束
  let settleStop: (() => void) | null = null

  /** 启动一轮识别 */
  function launch(): boolean {
    const SpeechRecognitionClass = (window.SpeechRecognition || window.webkitSpeechRecognition)!
    const instance = new SpeechRecognitionClass()
    instance.lang = mergedConfig.lang
    instance.interimResults = mergedConfig.interimResults
    instance.continuous = mergedConfig.continuous
    instance.maxAlternatives = mergedConfig.maxAlternatives

    let errorCode = ''

    instance.onstart = () => {
      speakingLogger.log('Web Speech API: 开始识别')
    }

    instance.onresult = (event) => {
      if (recognition !== instance) return

      const finals: string[] = []
      const interims: string[] = []
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i]
        const target = result.isFinal ? finals : interims
        target.push(result[0].transcript)
      }

      emptyRestarts = 0
      transcript.value = joinText(committedText, ...finals)
      interimTranscript.value = joinText(...interims)
    }

    instance.onerror = (event) => {
      speakingLogger.warn('Web Speech API 错误:', event.error)
      errorCode = event.error
    }

    instance.onend = () => {
      if (recognition === instance) handleEnd(errorCode)
    }

    recognition = instance
    try {
      instance.start()
      return true
    } catch (e) {
      speakingLogger.error('启动语音识别失败:', e)
      recognition = null
      error.value = '启动语音识别失败'
      return false
    }
  }

  function handleEnd(errorCode: string) {
    recognition = null
    // 没等到定稿的临时文本也要留下
    committedText = getCurrentText()
    transcript.value = committedText
    interimTranscript.value = ''

    if (errorCode in FATAL_ERRORS) {
      error.value = FATAL_ERRORS[errorCode]
    } else if (!settleStop) {
      if (emptyRestarts < MAX_EMPTY_RESTARTS) {
        emptyRestarts++
        launch()
      } else {
        error.value = '长时间没有识别到语音'
      }
    }
    settleStop?.()
  }

  /**
   * 开始语音识别；返回 false 时原因在 error 里
   */
  function start(): boolean {
    abort()
    emptyRestarts = 0
    if (!isSupported.value) {
      error.value = '当前浏览器不支持语音识别'
      return false
    }
    return launch()
  }

  /**
   * 停止识别并返回完整文本。
   * 最后一句的最终结果要等浏览器处理完才会到，因此是异步的。
   */
  function stop(): Promise<string> {
    const instance = recognition
    if (!instance) return Promise.resolve(getCurrentText())

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        recognition = null
        instance.abort()
        settleStop?.()
      }, STOP_TIMEOUT_MS)
      settleStop = () => {
        clearTimeout(timer)
        settleStop = null
        resolve(getCurrentText())
      }
      instance.stop()
    })
  }

  /**
   * 中止识别并清空文本（不等待最终结果）
   */
  function abort() {
    const instance = recognition
    recognition = null
    instance?.abort()

    committedText = ''
    transcript.value = ''
    interimTranscript.value = ''
    error.value = null
    settleStop?.()
  }

  /**
   * 获取当前识别的完整文本（包含临时结果）
   */
  function getCurrentText(): string {
    return joinText(transcript.value, interimTranscript.value)
  }

  return {
    // 状态
    isSupported,
    transcript,
    interimTranscript,
    /** 实时识别放弃的原因；null 表示仍在正常识别或已正常结束 */
    error,

    // 方法
    start,
    stop,
    abort,
    getCurrentText
  }
}
