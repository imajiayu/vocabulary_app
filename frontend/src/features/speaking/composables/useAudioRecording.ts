import { ref } from 'vue'
import { speakingLogger } from '@/shared/utils/logger'

export interface AudioRecordingContext {
  mediaRecorder: MediaRecorder | null
  audioChunks: Blob[]
  recordingTime: number
  recordingTimer: number | null
  audioDataTimer: number | null
  currentMimeType: string
}

export const useAudioRecording = () => {
  const context = ref<AudioRecordingContext>({
    mediaRecorder: null,
    audioChunks: [],
    recordingTime: 0,
    recordingTimer: null,
    audioDataTimer: null,
    currentMimeType: 'audio/mp4'
  })

  const isRecording = ref(false)

  // 每次开始或重置都加一。等待授权期间可能已经取消，recorder 的收尾事件也是异步的，
  // 两者回来时都要先确认自己仍是当前这段录音
  let sessionId = 0

  const getSupportedMimeType = (preferWebm = false): string => {
    // Google Cloud STT 不支持 mp4/AAC，优先使用 webm/opus
    if (preferWebm) {
      if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) return 'audio/webm;codecs=opus'
      if (MediaRecorder.isTypeSupported('audio/webm')) return 'audio/webm'
      if (MediaRecorder.isTypeSupported('audio/wav')) return 'audio/wav'
      if (MediaRecorder.isTypeSupported('audio/mp4')) return 'audio/mp4'
      return 'audio/webm'
    }
    if (MediaRecorder.isTypeSupported('audio/mp4')) return 'audio/mp4'
    if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) return 'audio/webm;codecs=opus'
    if (MediaRecorder.isTypeSupported('audio/webm')) return 'audio/webm'
    if (MediaRecorder.isTypeSupported('audio/wav')) return 'audio/wav'
    return 'audio/webm'
  }

  const getFileExtension = (mimeType: string): string => {
    if (mimeType.includes('wav')) return 'wav'
    if (mimeType.includes('mp4')) return 'm4a'
    if (mimeType.includes('webm')) return 'webm'
    return 'webm'
  }

  const startRecordingTimer = () => {
    context.value.recordingTimer = setInterval(() => {
      context.value.recordingTime++
    }, 1000) as unknown as number
  }

  const stopRecordingTimer = () => {
    if (context.value.recordingTimer !== null) {
      clearInterval(context.value.recordingTimer)
      context.value.recordingTimer = null
    }
  }

  const stopAudioDataTimer = () => {
    if (context.value.audioDataTimer !== null) {
      clearInterval(context.value.audioDataTimer)
      context.value.audioDataTimer = null
    }
  }

  /** 开始录音。等待授权期间被重置时静默返回，拿到的麦克风会立即释放 */
  const setupAudioRecording = async (
    onTick?: () => void,
    onRecordingStop?: () => void,
    preferWebm = false
  ): Promise<void> => {
    const session = ++sessionId
    let stream: MediaStream | null = null
    const releaseMicrophone = () => stream?.getTracks().forEach(track => track.stop())

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: 16000,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true
        }
      })
      if (session !== sessionId) {
        releaseMicrophone()
        return
      }

      const mimeType = getSupportedMimeType(preferWebm)
      context.value.currentMimeType = mimeType

      // MediaRecorder用于保存完整录音
      const recorder = new MediaRecorder(stream, {
        mimeType,
        audioBitsPerSecond: 16000
      })

      context.value.mediaRecorder = recorder
      context.value.audioChunks = []
      context.value.recordingTime = 0

      // 录音期间周期性回调（原为已废弃的 ScriptProcessorNode 实时 PCM 管线，
      // 但 PCM 数据被唯一调用方丢弃、仅当定时器用，故直接用 setInterval 250ms 替代，
      // 移除 AudioContext/ScriptProcessorNode 死管线。真正录音仍由 MediaRecorder 完成）
      if (onTick) {
        context.value.audioDataTimer = setInterval(onTick, 250) as unknown as number
      }

      recorder.ondataavailable = (e) => {
        if (session === sessionId && e.data.size > 0) {
          context.value.audioChunks.push(e.data)
        }
      }

      recorder.onstop = () => {
        releaseMicrophone()
        if (session !== sessionId) return
        stopRecordingTimer()
        stopAudioDataTimer()
        isRecording.value = false

        if (onRecordingStop) {
          onRecordingStop()
        }
      }

      // 开始录音，每1000ms生成一次MediaRecorder数据块
      recorder.start(1000)
      startRecordingTimer()
      isRecording.value = true
    } catch (error) {
      releaseMicrophone()
      speakingLogger.error('无法访问麦克风', error)
      throw new Error('无法访问麦克风，请检查权限')
    }
  }

  const stopRecording = () => {
    if (context.value.mediaRecorder && isRecording.value) {
      context.value.mediaRecorder.stop()
    }
  }

  const createAudioFile = (): File => {
    const mimeType = context.value.currentMimeType
    const extension = getFileExtension(mimeType)
    const audioBlob = new Blob(context.value.audioChunks, { type: mimeType })
    return new File([audioBlob], `recording-${Date.now()}.${extension}`, { type: mimeType })
  }

  const resetRecording = () => {
    sessionId++
    const recorder = context.value.mediaRecorder
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop()
    }
    context.value.mediaRecorder = null
    context.value.audioChunks = []
    context.value.recordingTime = 0
    context.value.currentMimeType = 'audio/mp4'
    stopRecordingTimer()
    stopAudioDataTimer()
    isRecording.value = false
  }

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }

  return {
    context,
    isRecording,
    setupAudioRecording,
    stopRecording,
    createAudioFile,
    resetRecording,
    formatTime
  }
}