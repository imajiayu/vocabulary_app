import { WordsApi } from './words'
import { SpeakingApi } from './speaking'
import { WritingApi } from './writing'
import { StatsApi } from './stats'
import { ConfigApi } from './config'
import { SettingsSupabaseApi } from './settings-supabase'
import { RelationsApi } from './relations'
import { ProgressApi } from './progress'
import { VocabularyAssistanceApi } from './vocabulary-assistance'
import { AiCacheApi } from './ai-cache'
import { AiReviewApi } from './aiReview'

/** 统一的 API 入口；类型从各自的模块导入 */
export const api = {
  words: WordsApi,
  speaking: SpeakingApi,
  writing: WritingApi,
  stats: StatsApi,
  config: ConfigApi,
  settings: SettingsSupabaseApi,
  relations: RelationsApi,
  progress: ProgressApi,
  vocabularyAssistance: VocabularyAssistanceApi,
  aiCache: AiCacheApi,
  aiReview: AiReviewApi
} as const
