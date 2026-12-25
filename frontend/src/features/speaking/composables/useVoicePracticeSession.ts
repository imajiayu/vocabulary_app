import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import type { Question, SpeakingRecord } from '@/shared/types'
import { api } from '@/shared/api'
import { transcribeAudio } from '@/shared/services/transcription'
import { useWebSpeechRecognition } from '@/shared/services/webSpeechRecognition'
import { useToast } from '@/shared/composables/useToast'
import { speakingLogger } from '@/shared/utils/logger'
import { useAudioRecording } from './useAudioRecording'
import { useSpeakingPendingRecordsStore } from '../stores/pendingRecords'

type State = 'IDLE' | 'RECORDING' | 'ANALYZING' | 'COMPLETED' | 'ERROR'

type Event =
  | 'START_PRACTICE'
  | 'STOP_RECORDING'
  | 'CANCEL_RECORDING'
  | 'ANALYSIS_SUCCESS'
  | 'ANALYSIS_ERROR'
  | 'RETRY_ANALYSIS'
  | 'SUBMIT'
  | 'RESTART'
  | 'ERROR'

interface StateContext {
  /** 分析到哪一步就填到哪一步：user_answer 为空表示还没转录成功 */
  record: Partial<SpeakingRecord>
  recordingSeconds: number
  /** 实时识别中断前的文字，只用于展示；转录成功后以 record.user_answer 为准 */
  partialText: string
  error?: string
}

const TRANSITIONS: Record<State, Partial<Record<Event, State>>> = {
  IDLE: {
    START_PRACTICE: 'RECORDING'
  },
  RECORDING: {
    STOP_RECORDING: 'ANALYZING',
    CANCEL_RECORDING: 'IDLE',
    ERROR: 'ERROR'
  },
  ANALYZING: {
    ANALYSIS_SUCCESS: 'COMPLETED',
    ANALYSIS_ERROR: 'ERROR'
  },
  COMPLETED: {
    SUBMIT: 'IDLE',
    RESTART: 'RECORDING'
  },
  ERROR: {
    RETRY_ANALYSIS: 'ANALYZING',
    RESTART: 'RECORDING'
  }
}

const createContext = (): StateContext => ({ record: {}, recordingSeconds: 0, partialText: '' })

export interface VoicePracticeSessionOptions {
  question: () => Question | null
  /** 当前会话在记录列表里的展示内容，null 表示没有进行中的会话 */
  onTemporaryRecord: (record: Partial<SpeakingRecord> | null) => void
}

/**
 * 一次口语练习的流程：录音 → 转录 → AI 点评 → 提交保存。
 *
 * 录音和文字只在用户主动放弃（取消、重录、切题、离开）时才清掉。分析失败停在 ERROR，
 * 已有成果都留在 context 里，重新分析时从失败的那一步接着走。
 */
export function useVoicePracticeSession({ question, onTemporaryRecord }: VoicePracticeSessionOptions) {
  const toast = useToast()
  const pendingRecords = useSpeakingPendingRecordsStore()
  const audioRecording = useAudioRecording()
  const webSpeech = useWebSpeechRecognition({ lang: 'en-US' })

  const machine = ref<{ state: State, context: StateContext }>({ state: 'IDLE', context: createContext() })

  // 转录方式 — 本地状态，不持久化
  const selectedProvider = ref(webSpeech.isSupported.value ? 'web-speech' : 'ai-transcription')
  const useWebSpeech = computed(() => selectedProvider.value === 'web-speech')

  // 每次清空会话都加一。await 回来后编号变了，说明用户已经切题或重录，结果必须丢弃，
  // 否则会写进另一道题的记录
  let runId = 0
  const captureRun = () => {
    const id = runId
    return () => id === runId
  }

  const transition = (event: Event): boolean => {
    const nextState = TRANSITIONS[machine.value.state][event]
    if (!nextState) {
      speakingLogger.warn(`Invalid transition: ${machine.value.state} --${event}--> ?`)
      return false
    }
    machine.value.state = nextState
    return true
  }

  const clearSession = () => {
    runId++
    audioRecording.resetRecording()
    webSpeech.abort()
    machine.value.context = createContext()
  }

  // =========================
  // 列表里的实时展示
  // =========================
  const recordingView = (): Partial<SpeakingRecord> => {
    const text = useWebSpeech.value ? webSpeech.getCurrentText() : ''
    const interrupted = useWebSpeech.value && webSpeech.error.value !== null
    return {
      user_answer: text || (interrupted ? '录音中...' : '正在聆听...'),
      ai_feedback: interrupted ? '实时识别已中断，录音结束后将用 AI 转录整段录音' : '等待录音结束...'
    }
  }

  const publishRecord = () => {
    const { state, context } = machine.value
    const { record } = context
    switch (state) {
      case 'IDLE':
        onTemporaryRecord(null)
        break
      case 'RECORDING':
        onTemporaryRecord(recordingView())
        break
      case 'ANALYZING':
        onTemporaryRecord({ ...record, user_answer: record.user_answer || context.partialText || '正在转录语音...' })
        break
      case 'COMPLETED':
        onTemporaryRecord({ ...record })
        break
      case 'ERROR':
        onTemporaryRecord(record.audio_file
          ? {
              ...record,
              user_answer: record.user_answer || context.partialText || '转录失败，录音已保留',
              ai_feedback: `分析失败：${context.error}`
            }
          : null)
        break
    }
  }

  // =========================
  // 录音
  // =========================
  const startRecording = async (event: 'START_PRACTICE' | 'RESTART') => {
    const previous = { ...machine.value }
    if (!question() || !transition(event)) return

    clearSession()
    const isCurrent = captureRun()
    if (useWebSpeech.value) webSpeech.start()
    publishRecord()

    try {
      await audioRecording.setupAudioRecording(
        publishRecord,
        finishRecording,
        !useWebSpeech.value // AI 转录需要 webm 格式
      )
    } catch (error) {
      if (!isCurrent()) return
      const message = (error as Error).message
      toast.error(message)
      clearSession()
      if (previous.context.record.audio_file) {
        // 重录没录成，把上一段还没保存的录音放回去
        machine.value = previous
      } else {
        machine.value.context.error = message
        transition('ERROR')
      }
      publishRecord()
    }
  }

  const finishRecording = async () => {
    if (!transition('STOP_RECORDING')) return
    const isCurrent = captureRun()
    const { context } = machine.value
    context.record.question_id = question()!.id
    context.record.audio_file = audioRecording.createAudioFile()
    context.recordingSeconds = audioRecording.context.value.recordingTime

    if (useWebSpeech.value) {
      const text = await webSpeech.stop()
      if (!isCurrent()) return
      if (webSpeech.error.value === null) {
        context.record.user_answer = text
      } else {
        context.partialText = text
      }
    }
    await analyze()
  }

  // =========================
  // 分析
  // =========================
  const analyze = async () => {
    const isCurrent = captureRun()
    const { context } = machine.value
    const { record } = context
    const { question_text, topic_title, part } = question()!
    publishRecord()

    try {
      if (!record.user_answer) {
        const result = await transcribeAudio(record.audio_file as File, context.recordingSeconds)
        if (!isCurrent()) return
        if (!result.success) throw new Error(result.error || '未检测到语音')
        record.user_answer = result.text
        publishRecord()
      }

      const feedback = await api.speaking.getAiFeedback(question_text, record.user_answer, topic_title, part)
      if (!isCurrent()) return
      // 点评与优化版本用分隔符合并存入 ai_feedback
      const aiFeedback = [feedback.chineseFeedback, feedback.improvedEnglish].filter(Boolean).join('\n---\n')
      if (!aiFeedback || !feedback.score) throw new Error('AI 没有返回有效的点评')
      record.ai_feedback = aiFeedback
      record.score = feedback.score
      transition('ANALYSIS_SUCCESS')
    } catch (error) {
      if (!isCurrent()) return
      speakingLogger.error('处理错误:', error)
      context.error = error instanceof Error ? error.message : '处理失败'
      transition('ANALYSIS_ERROR')
    }
    publishRecord()
  }

  // =========================
  // 用户操作
  // =========================
  const startPractice = () => startRecording('START_PRACTICE')
  const restartPractice = () => startRecording('RESTART')

  const cancelRecording = () => {
    if (!transition('CANCEL_RECORDING')) return
    clearSession()
    publishRecord()
  }

  const retryAnalysis = () => {
    if (transition('RETRY_ANALYSIS')) analyze()
  }

  const submitPractice = async () => {
    const record = machine.value.context.record as SpeakingRecord
    if (!transition('SUBMIT')) return
    const topicId = question()!.topic_id
    clearSession()
    publishRecord()

    const saved = await pendingRecords.save({
      question_id: record.question_id,
      user_answer: record.user_answer,
      audio_file: record.audio_file as File,
      ai_feedback: record.ai_feedback,
      score: record.score
    }, topicId)
    if (!saved) toast.error('保存失败，录音已保留在该题的录音历史里，可点「重试保存」')
  }

  // =========================
  // 监听与清理
  // =========================
  // 按 id 而不是按对象：题目改字后会换成新对象，不能因此丢掉正在进行的录音
  watch(() => question()?.id, () => {
    machine.value.state = 'IDLE'
    clearSession()
    publishRecord()
  })

  watch([webSpeech.transcript, webSpeech.interimTranscript], () => {
    if (machine.value.state === 'RECORDING') publishRecord()
  })

  // 等录音真正开始后再判断：麦克风整个打不开时由录音那边报错，不重复提示
  watch(
    () => audioRecording.isRecording.value && useWebSpeech.value && webSpeech.error.value !== null,
    (interrupted) => {
      if (interrupted) toast.warning(`${webSpeech.error.value}，录音仍在继续，结束后将用 AI 转录整段录音`)
    }
  )

  // 还没提交的录音只在内存里
  const warnUnsavedRecording = (event: BeforeUnloadEvent) => {
    if (audioRecording.isRecording.value || machine.value.context.record.audio_file) event.preventDefault()
  }
  onMounted(() => window.addEventListener('beforeunload', warnUnsavedRecording))

  onUnmounted(() => {
    window.removeEventListener('beforeunload', warnUnsavedRecording)
    clearSession()
  })

  return {
    machine,
    selectedProvider,
    isRecording: audioRecording.isRecording,
    recordingTime: computed(() => machine.value.state === 'RECORDING'
      ? audioRecording.context.value.recordingTime
      : machine.value.context.recordingSeconds),
    formatTime: audioRecording.formatTime,
    startPractice,
    restartPractice,
    stopRecording: audioRecording.stopRecording,
    cancelRecording,
    retryAnalysis,
    submitPractice
  }
}
