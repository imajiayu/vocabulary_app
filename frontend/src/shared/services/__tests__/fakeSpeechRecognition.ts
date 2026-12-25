/** 可编程的 SpeechRecognition 替身：测试自己决定何时出结果、报错、结束 */
export class FakeSpeechRecognition {
  static instances: FakeSpeechRecognition[] = []
  static get latest() {
    return FakeSpeechRecognition.instances[FakeSpeechRecognition.instances.length - 1]
  }

  lang = ''
  continuous = false
  interimResults = false
  maxAlternatives = 1
  onstart: (() => void) | null = null
  onend: (() => void) | null = null
  onerror: ((event: { error: string }) => void) | null = null
  onresult: ((event: { results: unknown }) => void) | null = null

  aborted = false
  /** stop() 之后浏览器才补发的最终结果 */
  resultsAfterStop: Array<[string, boolean]> | null = null

  constructor() {
    FakeSpeechRecognition.instances.push(this)
  }

  start() {
    this.onstart?.()
  }

  stop() {
    setTimeout(() => {
      if (this.resultsAfterStop) this.emitResults(this.resultsAfterStop)
      this.onend?.()
    })
  }

  abort() {
    this.aborted = true
    setTimeout(() => this.onend?.())
  }

  emitResults(results: Array<[text: string, isFinal: boolean]>) {
    this.onresult?.({
      results: results.map(([transcript, isFinal]) => Object.assign([{ transcript, confidence: 1 }], { isFinal })),
    })
  }

  /** 浏览器自行结束识别（可带错误码） */
  end(error?: string) {
    if (error) this.onerror?.({ error })
    this.onend?.()
  }
}
