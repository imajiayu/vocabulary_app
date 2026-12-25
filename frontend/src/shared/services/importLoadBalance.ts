import { api } from '@/shared/api'
import type { ImportLoadBalanceParams } from '@/shared/api/words'
import { createDefaultSourceSettings } from '@/shared/api/settings-supabase'
import type { UserSettings } from '@/shared/types'

/** 新词首次排期用的负荷参数：当天到期数 + 未来每日负荷，按该来源的学习设置取上限 */
export async function getImportLoadBalanceParams(
  source: string,
  settings?: UserSettings
): Promise<ImportLoadBalanceParams> {
  const { sourceSettings } = settings ?? await api.settings.getSettings()
  const { dailyReviewLimit, maxPrepDays } = {
    ...createDefaultSourceSettings().learning,
    ...sourceSettings[source]?.learning
  }

  const [todayDue, futureLoads] = await Promise.all([
    api.words.getTodayDueCountDirect(source),
    api.words.getDailyReviewLoadsDirect(source, maxPrepDays)
  ])
  return { dailyLimit: dailyReviewLimit, loadsWithToday: [todayDue, ...futureLoads] }
}
