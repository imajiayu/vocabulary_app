/**
 * Supabase Edge Function: delete-source
 *
 * 级联删除指定 source 及其所有关联数据
 * 移植自 backend/api/settings.py:67-114
 */

import { handleOptions } from '../_shared/cors.ts'
import { json } from '../_shared/response.ts'
import { authenticateUser, createServiceClient } from '../_shared/auth.ts'

interface DeleteSourceRequest {
  sourceName: string
}

interface DeleteSourceResponse {
  success: boolean
  message: string
  deleted_words: number
  deleted_progress: number
  remaining_sources: Record<string, string>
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
    const body: DeleteSourceRequest = await req.json()
    const { sourceName } = body

    if (!sourceName || typeof sourceName !== 'string') {
      return json({ success: false, error: 'sourceName 不能为空' }, 400)
    }

    // Service role 客户端（绕过 RLS，执行级联删除）
    const supabase = createServiceClient()

    // 1. 获取当前用户配置
    const { data: configData, error: configError } = await supabase
      .from('user_config')
      .select('config')
      .eq('user_id', userId)
      .maybeSingle()

    if (configError) {
      throw new Error(`获取用户配置失败: ${configError.message}`)
    }

    const config = configData?.config || {}
    const customSources: Record<string, string> = config?.sources?.customSources || { IELTS: 'en' }

    // 验证：至少保留 1 个 source
    if (Object.keys(customSources).length <= 1) {
      return json({ success: false, error: '至少需要保留1个source' }, 400)
    }

    // 验证：source 存在
    if (!(sourceName in customSources)) {
      return json({ success: false, error: `source '${sourceName}' 不存在` }, 404)
    }

    // 操作顺序：先删数据，最后才从 config 摘除 source。
    // 数据删除经 delete_source_cascade PG 函数获得事务原子性（words 连带级联 + current_progress
    // 同进同退，消除中途失败的孤儿窗口）；config 摘除仍放在数据删除成功之后：
    // 即便 config 更新失败，source 仍在 UI 可见 → 可安全重试（删除幂等，重试只再删 0 行），
    // 绝不产生"UI 不可见的孤儿数据 + 404 无法重试"。

    // 2. 事务化删除该 source 的 words（连带 relations/log 级联）+ current_progress
    const { data: cascadeData, error: cascadeError } = await supabase
      .rpc('delete_source_cascade', { p_user_id: userId, p_source: sourceName })

    if (cascadeError) {
      throw new Error(`删除数据失败: ${cascadeError.message}`)
    }
    // TABLE 返回函数 → 数组单行
    const cascadeRow = Array.isArray(cascadeData) ? cascadeData[0] : cascadeData
    const deletedWordsCount = cascadeRow?.deleted_words ?? 0
    const deletedProgressCount = cascadeRow?.deleted_progress ?? 0

    // 3. 数据删除成功后，最后从 user_config 摘除该 source
    const { [sourceName]: _, ...remainingSources } = customSources
    const { [sourceName]: _s, ...remainingSourceSettings } = config.sourceSettings || {}
    const updatedConfig = {
      ...config,
      sourceSettings: remainingSourceSettings,
      sources: {
        ...config.sources,
        customSources: remainingSources,
        sourceOrder: (config.sources?.sourceOrder || Object.keys(customSources))
          .filter((s: string) => s !== sourceName)
      }
    }

    const { error: updateError } = await supabase
      .from('user_config')
      .update({ config: updatedConfig })
      .eq('user_id', userId)

    if (updateError) {
      throw new Error(`更新配置失败: ${updateError.message}`)
    }

    const response: DeleteSourceResponse = {
      success: true,
      message: `成功删除 source '${sourceName}'`,
      deleted_words: deletedWordsCount,
      deleted_progress: deletedProgressCount,
      remaining_sources: remainingSources
    }

    return json(response)

  } catch (error) {
    console.error('Error in delete-source:', error)
    return json({ success: false, error: error.message || '服务器错误' }, 500)
  }
})
