/**
 * 练习题评分算法
 */

import type { RubricItem } from '../types/lesson'
import { normalizeWordText } from '@/shared/config/sourceLanguage'

// ── Levenshtein 距离（填空题区分「差一个字母」与完全答错） ──

function levenshtein(a: string, b: string): number {
  const m = a.length, n = b.length
  const dp: number[][] = []
  for (let i = 0; i <= m; i++) {
    dp[i] = [i]
    for (let j = 1; j <= n; j++) {
      dp[i][j] = i === 0 ? j : 0
    }
  }
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1])
    }
  }
  return dp[m][n]
}

// ── HTML 剥离 ──
// JSON 课时里 quiz.answer / fill-blank.answer / explanation 可能含 <span class="term"...>
// 比较、匹配前必须剥到纯文本；显示侧应改走 v-html(wrap(...))。
export function stripHtml(s: string): string {
  return s.replace(/<[^>]*>/g, '').trim()
}

// ── 文本归一化 ──

/** NFC、小写、撇号统一（' ’ → ʼ）。课时 JSON 用 ASCII 撇号，手机键盘常输入弯撇号，须归一后再比较 */
const normalizeText = (s: string) => normalizeWordText(s, 'uk')

function normalize(s: string): string {
  return normalizeText(s)
    .replace(/[.,;:!?，。；：！？、（）()\[\]【】{}"“”—\-–…]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// ── Rubric 批改结果 ──

export type GradeStatus = 'perfect' | 'acceptable' | 'error' | 'missing'

export interface GradeItemResult {
  en: string
  ideal: string
  note: string
  status: GradeStatus
  acceptText?: string
  errorText?: string
}

export interface GradeResult {
  score: number
  total: number
  results: GradeItemResult[]
}

// ── Rubric 批改 ──

/**
 * 按整词查找片段（两侧参数都须先 normalize）。
 * 乌语变格常常只在词尾加字母，子串匹配会把 актора 当成命中 актор。
 */
function containsPhrase(text: string, phrase: string): boolean {
  if (!phrase) return false
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<![\\p{Script=Cyrillic}ʼ])${escaped}(?![\\p{Script=Cyrillic}ʼ])`, 'u').test(text)
}

export function gradeWithRubric(userText: string, rubric: RubricItem[]): GradeResult {
  const normUser = normalize(userText)
  const results: GradeItemResult[] = []
  const totalPoints = rubric.length
  let score = 0

  for (const item of rubric) {
    const entry: GradeItemResult = {
      en: item.en,
      ideal: item.ideal,
      note: item.note || '',
      status: 'missing'
    }

    // 检查常见错误
    if (item.wrong?.length) {
      for (const w of item.wrong) {
        if (containsPhrase(normUser, normalize(w))) {
          entry.status = 'error'
          entry.errorText = w
          break
        }
      }
    }

    // 检查理想翻译
    const ideals = item.ideal.split('/').map(s => normalize(s.trim())).filter(Boolean)
    for (const ideal of ideals) {
      if (containsPhrase(normUser, ideal)) {
        entry.status = 'perfect'
        score += 1
        break
      }
    }

    // 可接受的翻译
    if (entry.status !== 'perfect' && item.accept?.length) {
      for (const a of item.accept) {
        const acceptNorms = a.split('/').map(s => normalize(s.trim()))
        if (acceptNorms.some(an => containsPhrase(normUser, an))) {
          entry.status = 'acceptable'
          entry.acceptText = a
          score += 0.7
          break
        }
      }
    }

    // 英文原文作为部分分（仅 missing 适用；error 命中时原内层守卫必跳过，故整块对 error 无作用）
    if (entry.status === 'missing') {
      const enNorm = normalize(item.en)
      if (enNorm.length > 3 && containsPhrase(normUser, enNorm)) {
        entry.status = 'acceptable'
        entry.acceptText = item.en + '（原文）'
        score += 0.3
      }
    }

    results.push(entry)
  }

  return { score, total: totalPoints, results }
}

// ── 填空题判题 ──

export type FillBlankStatus = 'correct' | 'close' | 'wrong'

function normalizeAnswer(s: string): string {
  return normalizeText(stripHtml(s))
    .replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '')
    .replace(/\s+/g, ' ')
}

/**
 * 必须与答案（或 accept 中的写法）一致才算正确。乌语的性、数、格往往只差词尾一个字母，
 * 因此长词只差一个字母单独归为 close 供界面提示，不能当拼写误差放行。
 */
export function gradeFillBlank(userVal: string, answer: string, acceptList: string[] = []): FillBlankStatus {
  const accepted = [answer, ...acceptList].map(normalizeAnswer)
  const user = normalizeAnswer(userVal)

  if (accepted.includes(user)) return 'correct'
  if (user.length > 4 && accepted.some(a => a.length > 4 && levenshtein(user, a) <= 1)) return 'close'
  return 'wrong'
}
