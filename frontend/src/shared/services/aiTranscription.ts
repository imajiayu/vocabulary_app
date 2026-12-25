/**
 * AI 语音转文字 — 经 Flask /api/ai/transcribe 代理到上游 STT 供应商
 *
 * 后端单次同步请求上游 OpenAI 兼容 /audio/transcriptions，音频体积上限由上游决定
 * （OpenAI ~25MB）。供应商切换仅需改后端，前端零改动。
 */

import { post } from '@/shared/api/client'
import { speakingLogger } from '@/shared/utils/logger'
import { resolveSttModel } from './aiModelPrefs'

export interface AiTranscriptionResult {
  text: string
  confidence: number
}

async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = reader.result as string
      resolve(dataUrl.split(',')[1])
    }
    reader.onerror = () => reject(new Error('读取音频文件失败'))
    reader.readAsDataURL(file)
  })
}

/**
 * 转录音频文件
 * @param audioFile 音频文件（推荐 webm/opus 格式）
 * @param durationSeconds 音频时长（秒），用于后端选择同步/异步模式
 */
export async function transcribeWithAi(
  audioFile: File,
  durationSeconds: number
): Promise<AiTranscriptionResult> {
  const base64 = await fileToBase64(audioFile)

  speakingLogger.log('AI 转录开始:', {
    mimeType: audioFile.type,
    durationSeconds,
    fileSizeKB: Math.round(audioFile.size / 1024),
  })

  // 走 client.post：统一鉴权 + envelope 解包，错误转 ApiError
  const data = await post<AiTranscriptionResult>('/api/ai/transcribe', {
    audio_base64: base64,
    mime_type: audioFile.type,
    language_code: 'en',
    duration_sec: durationSeconds,
    model: await resolveSttModel(),
  })

  speakingLogger.log('AI 转录完成:', {
    textLength: data.text.length,
    confidence: data.confidence.toFixed(3),
  })
  return data
}
