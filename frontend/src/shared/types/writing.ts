// types/writing.ts - IELTS 写作练习模块类型定义

// ============================================================================
// 数据库实体类型
// ============================================================================

/**
 * 文件夹 - 用于组织题目
 */
export interface WritingFolder {
  id: number
  user_id: string
  name: string
  sort_order: number
  created_at: string
}

/**
 * 写作题目
 */
export interface WritingPrompt {
  id: number
  user_id: string
  folder_id: number | null
  task_type: 1 | 2  // Task 1 或 Task 2
  prompt_text: string
  image_url: string | null  // Task 1 图表图片 URL
  notes: string | null  // 题目级别的笔记
  sort_order: number
  created_at: string
}

/**
 * 练习会话（V3：合并了原 writing_versions 的字段）
 */
export interface WritingSession {
  id: number
  user_id: string
  prompt_id: number | null
  prompt?: WritingPrompt  // 关联查询时填充
  time_limit: number      // 秒
  time_spent: number | null  // 实际用时（秒）
  status: WritingSessionStatus
  outline: string | null
  draft_content: string | null
  final_content: string | null
  feedback: ParagraphFeedback[] | null
  scores: WritingScores | null
  word_count: number | null
  created_at: string
  completed_at: string | null
}

export type WritingSessionStatus = 'outline' | 'writing' | 'feedback' | 'revision' | 'completed'

// ============================================================================
// AI 反馈类型
// ============================================================================

/**
 * 原文错误标注 — quote 是原文中逐字出现的子串，前端据此在原文里定位高亮
 */
export interface ParagraphIssue {
  quote: string    // 原文中有问题的片段（必须是原文精确子串）
  message: string  // 一句话说明：错误类别 + 怎么改
}

/**
 * 逐段反馈 — 每段对应 draft_content 按 \n\n 分割后的段落
 */
export interface ParagraphFeedback {
  improved: string  // 改进后的段落文本
  issues?: ParagraphIssue[]  // 原文错误标注（悬停/点击看说明）
  /**
   * @deprecated 旧版段末简评，UI 不再渲染，仅保留以兼容老 session 数据。
   */
  notes?: string
  /**
   * AI 是否实际做了改动。
   * 新数据由 LLM 提供；老数据可能缺失，UI 读取时兜底：字段缺失则按字符串相等比较原文推断。
   */
  changed?: boolean
}

/**
 * IELTS 四个评分维度（taskAchievement 在 Task 2 里对应 Task Response）
 */
export type WritingScoreDimension =
  | 'taskAchievement'
  | 'coherenceCohesion'
  | 'lexicalResource'
  | 'grammaticalRange'

/**
 * IELTS 评分，整体存进 writing_sessions.scores（JSONB）
 * overall 由前端按 IELTS 官方规则从四项计算（见 shared/services/writing-ai.ts 的 ieltsRoundOverall）。
 * LLM 不再返回 overall 字段。
 */
export interface WritingScores extends Record<WritingScoreDimension, number> {
  overall: number            // 总分（前端计算）
  /** 总结性建议；2026-12 之前评分的会话没有 */
  summary?: string
  /** 逐项点评；2026-12 之前评分的会话没有 */
  feedback?: Partial<Record<WritingScoreDimension, string>>
}

// ============================================================================
// API Payload 类型
// ============================================================================

export interface CreateFolderPayload {
  name: string
}

export interface UpdateFolderPayload {
  name?: string
  sort_order?: number
}

export interface CreatePromptPayload {
  folder_id?: number | null
  task_type: 1 | 2
  prompt_text: string
  image?: File  // 可选的图片文件
}

export interface UpdatePromptPayload {
  folder_id?: number | null
  prompt_text?: string
  image_url?: string | null
}

export interface CreateSessionPayload {
  prompt_id: number
  time_limit: number
}

export interface UpdateSessionPayload {
  time_spent?: number | null
  status?: WritingSessionStatus
  completed_at?: string | null
  outline?: string | null
  draft_content?: string | null
  final_content?: string | null
  feedback?: ParagraphFeedback[] | null
  scores?: WritingScores | null
  word_count?: number | null
}

// ============================================================================
// UI 状态类型
// ============================================================================

/**
 * 页面状态机
 * V3: outline → writing → feedback → revision → completed
 */
export type WritingPageState =
  | 'idle'           // 未选择题目，显示欢迎界面
  | 'prompt_selected' // 已选题目，显示"开始练习"按钮
  | 'outline'        // 大纲编辑阶段
  | 'writing'        // 写作中，显示编辑器+计时器
  | 'feedback'       // 逐段反馈阶段
  | 'revision'       // 修改中
  | 'completed'      // 已完成，显示评分

/**
 * 终稿问答消息
 */
export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  selectedText?: string  // 用户选中的文本
  timestamp: string
}

// ============================================================================
// 常量
// ============================================================================

/**
 * 任务类型时间限制（秒）
 */
export const TASK_TIME_LIMITS = {
  1: 20 * 60,  // Task 1: 20 分钟
  2: 40 * 60   // Task 2: 40 分钟
} as const

/**
 * 会话状态中文名
 */
export const SESSION_STATUS_LABELS: Record<WritingSessionStatus, string> = {
  outline: '大纲',
  writing: '写作中',
  feedback: '反馈',
  revision: '修改中',
  completed: '已完成'
} as const

/**
 * 评分维度中文名
 */
export const SCORE_DIMENSION_LABELS: Record<WritingScoreDimension, string> = {
  taskAchievement: '任务完成度',
  coherenceCohesion: '连贯与衔接',
  lexicalResource: '词汇资源',
  grammaticalRange: '语法范围与准确性'
}

// ============================================================================
// 派生判定
// ============================================================================

/**
 * 题目是否带图表 —— 只有 Task 1 是图表题，Task 2 是纯文字题。
 *
 * 三处消费点共用这一条判定：右栏是否出现「图表」tab（WritingWorkspace）、
 * 大纲阶段右栏是否分上下栏（OutlineEditor）、AI 请求是否附带图片
 * （useWritingData 的 promptImage）。这三处曾各写各的，旧版 PromptBar
 * 就漏掉了 task_type 那一半，只测 image_url —— 别再拆开写。
 *
 * 返回类型谓词而非 boolean：收窄后 image_url 是 string，调用方不必再 `|| ''`。
 */
export function promptHasFigure(
  prompt: WritingPrompt | null | undefined
): prompt is WritingPrompt & { image_url: string } {
  return prompt?.task_type === 1 && !!prompt?.image_url
}
