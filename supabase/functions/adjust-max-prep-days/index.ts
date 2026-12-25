/**
 * Supabase Edge Function: adjust-max-prep-days
 *
 * 当 maxPrepDays 设置变小时，调整超出范围的单词复习时间
 * 移植自 backend/database/vocabulary/word_review.py:230-289
 */

import { handleOptions } from '../_shared/cors.ts'
import { json } from '../_shared/response.ts'
import { authenticateUser, createServiceClient } from '../_shared/auth.ts'

interface AdjustRequest {
  maxPrepDays: number
  source: string
}

interface AdjustResponse {
  success: boolean
  affected: {
    interval: number
    next_review: number
    spell_next_review: number
  }
}

Deno.serve(async (req) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return handleOptions()
  }

  try {
    const auth = await authenticateUser(req)
    if (auth instanceof Response) return auth
    const userId = auth.user.id

    // 解析请求体
    const body: AdjustRequest = await req.json()
    const { maxPrepDays, source } = body

    if (!Number.isInteger(maxPrepDays) || maxPrepDays < 1 || maxPrepDays > 365) {
      return json({ success: false, error: 'maxPrepDays 必须是 1-365 之间的整数' }, 400)
    }

    if (!source || typeof source !== 'string') {
      return json({ success: false, error: 'source 不能为空' }, 400)
    }

    // Service role 客户端（绕过 RLS，执行批量更新）
    const supabase = createServiceClient()

    // 计算最大日期
    const today = new Date()
    const maxDate = new Date(today)
    maxDate.setDate(maxDate.getDate() + maxPrepDays)
    const maxDateStr = maxDate.toISOString().split('T')[0]

    // interval 与 next_review 各自独立收敛：interval 大只说明上次排得远，不代表现在离到期远。
    // 若随 interval 一起改 next_review，已到期的词会被推迟到 maxPrepDays 天后，且原日期无法恢复。

    // 1. 收敛 interval（仅指定 source）
    const { data: intervalData, error: intervalError } = await supabase
      .from('words')
      .update({ interval: maxPrepDays })
      .eq('user_id', userId)
      .eq('source', source)
      .eq('stop_review', 0)
      .gt('interval', maxPrepDays)
      .select('id')

    if (intervalError) {
      throw new Error(`调整 interval 失败: ${intervalError.message}`)
    }
    const affectedInterval = intervalData?.length || 0

    // 2. 收敛 next_review
    const { data: nextReviewData, error: nextReviewError } = await supabase
      .from('words')
      .update({ next_review: maxDateStr })
      .eq('user_id', userId)
      .eq('source', source)
      .eq('stop_review', 0)
      .not('next_review', 'is', null)
      .gt('next_review', maxDateStr)
      .select('id')

    if (nextReviewError) {
      throw new Error(`调整 next_review 失败: ${nextReviewError.message}`)
    }
    const affectedNextReview = nextReviewData?.length || 0

    // 3. 收敛 spell_next_review
    const { data: spellData, error: spellError } = await supabase
      .from('words')
      .update({ spell_next_review: maxDateStr })
      .eq('user_id', userId)
      .eq('source', source)
      .eq('stop_spell', 0)
      .not('spell_next_review', 'is', null)
      .gt('spell_next_review', maxDateStr)
      .select('id')

    if (spellError) {
      throw new Error(`调整 spell_next_review 失败: ${spellError.message}`)
    }
    const affectedSpellNextReview = spellData?.length || 0

    const response: AdjustResponse = {
      success: true,
      affected: {
        interval: affectedInterval,
        next_review: affectedNextReview,
        spell_next_review: affectedSpellNextReview
      }
    }

    return json(response)

  } catch (error) {
    console.error('Error in adjust-max-prep-days:', error)
    return json({ success: false, error: error.message || '服务器错误' }, 500)
  }
})
