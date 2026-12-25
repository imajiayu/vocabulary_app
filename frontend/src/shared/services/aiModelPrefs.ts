/**
 * AI 模型偏好 — 按 caller 解析用户配置的 model（文本/STT/TTS）
 *
 * 读取：
 *   - 文本：user_config.config.aiModels[caller]
 *   - STT： user_config.config.aiSttModel
 *   - TTS： user_config.config.aiTtsModel
 *
 * 缺省：
 *   - 文本：AI_CALLERS[caller].defaultModel
 *   - STT： AI_STT_DEFAULT
 *   - TTS： AI_TTS_DEFAULT
 *
 * 单一缓存口径：直接派生自 useSettings 的全局设置缓存（已去重/缓存），
 * 不再维护独立缓存。Settings 保存经 useSettings.updateSettings 已 patch 该缓存，自动生效。
 */

import {
  AI_CALLERS,
  AI_STT_DEFAULT,
  AI_TTS_DEFAULT,
  type AiCaller,
} from '@/shared/constants/ai-callers'
import { useSettings } from '@/shared/composables/useSettings'

interface AiPrefs {
  text: Record<string, string>
  stt: string
  tts: string
}

/** 从 useSettings 全局缓存派生 AI 模型偏好（loadSettings 已带去重+缓存，重复调用零网络） */
async function loadPrefs(): Promise<AiPrefs> {
  try {
    const settings = await useSettings().loadSettings()
    return {
      text: (settings.aiModels && typeof settings.aiModels === 'object') ? settings.aiModels : {},
      stt: (settings.aiSttModel ?? '').trim(),
      tts: (settings.aiTtsModel ?? '').trim(),
    }
  } catch {
    return { text: {}, stt: '', tts: '' }
  }
}

/** 文本 model — 优先级：user_config.aiModels[caller] > AI_CALLERS[caller].defaultModel */
export async function resolveModelForCaller(caller: AiCaller): Promise<string> {
  const prefs = await loadPrefs()
  const user = prefs.text[caller]?.trim()
  return user || AI_CALLERS[caller].defaultModel
}

/** STT model — 优先级：user_config.aiSttModel > AI_STT_DEFAULT */
export async function resolveSttModel(): Promise<string> {
  return (await loadPrefs()).stt || AI_STT_DEFAULT
}

/** TTS model — 优先级：user_config.aiTtsModel > AI_TTS_DEFAULT */
export async function resolveTtsModel(): Promise<string> {
  return (await loadPrefs()).tts || AI_TTS_DEFAULT
}
