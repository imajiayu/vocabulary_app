/**
 * 写作模块集成测试用的内存后端：代替 WritingApi（Supabase）和 writing-ai（LLM）。
 * 不要在这里 import 任何业务模块 —— vi.mock 的工厂会加载本文件，反向依赖会死锁。
 */
import { vi } from 'vitest'
import type {
  ParagraphFeedback,
  UpdateSessionPayload,
  WritingFolder,
  WritingPrompt,
  WritingScores,
  WritingSession,
} from '@/shared/types/writing'

export interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: Error) => void
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

export const db = {
  folders: [] as WritingFolder[],
  prompts: [] as WritingPrompt[],
  sessions: [] as WritingSession[],
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))

export function addFolder(id: number, name: string) {
  db.folders.push({ id, user_id: 'u', name, sort_order: 0, created_at: '2026-12-01T00:00:00Z' })
}

export function addPrompt(id: number, patch: Partial<WritingPrompt> = {}) {
  db.prompts.push({
    id, user_id: 'u', folder_id: null, task_type: 2, prompt_text: `题目${id}`,
    image_url: null, notes: null, sort_order: 0, created_at: '2026-12-01T00:00:00Z', ...patch,
  })
}

export function addSession(id: number, promptId: number, patch: Partial<WritingSession> = {}) {
  db.sessions.push({
    id, user_id: 'u', prompt_id: promptId, time_limit: 2400, time_spent: null, status: 'writing',
    outline: null, draft_content: null, final_content: null, feedback: null, scores: null,
    word_count: null, created_at: `2026-12-01T00:00:${String(id).padStart(2, '0')}Z`,
    completed_at: null, ...patch,
  })
}

export const session = (id: number) => db.sessions.find(s => s.id === id)!

function patchRow<T extends { id: number }>(rows: T[], id: number, patch: object): T {
  const index = rows.findIndex(r => r.id === id)
  if (index === -1) throw new Error('0 rows')
  rows[index] = { ...rows[index], ...patch }
  return clone(rows[index])
}

/** 未打桩的原始实现：测试里要「先卡住再真的写」时用 */
export const real = {
  getFolders: async () => clone(db.folders),
  getPrompts: async () => clone(db.prompts),
  getSessions: async (promptId?: number) =>
    clone(db.sessions.filter(s => promptId === undefined || s.prompt_id === promptId)).reverse(),
  getSession: async (id: number) => clone(db.sessions.find(s => s.id === id) ?? null),
  createSession: async ({ prompt_id }: { prompt_id: number }) => {
    const id = Math.max(0, ...db.sessions.map(s => s.id)) + 1
    addSession(id, prompt_id, { status: 'outline' })
    return clone(session(id))
  },
  updateSession: async (id: number, payload: UpdateSessionPayload) => patchRow(db.sessions, id, payload),
  deleteSession: async (id: number) => { db.sessions = db.sessions.filter(s => s.id !== id) },
  createFolder: async ({ name }: { name: string }) => {
    const id = Math.max(0, ...db.folders.map(f => f.id)) + 1
    addFolder(id, name)
    return clone(db.folders[db.folders.length - 1])
  },
  updateFolder: async (id: number, name: string) => patchRow(db.folders, id, { name }),
  deleteFolder: async (id: number) => { db.folders = db.folders.filter(f => f.id !== id) },
  createPrompt: async (payload: Partial<WritingPrompt>) => {
    const id = Math.max(0, ...db.prompts.map(p => p.id)) + 1
    addPrompt(id, { prompt_text: payload.prompt_text, folder_id: payload.folder_id ?? null })
    return clone(db.prompts[db.prompts.length - 1])
  },
  updatePrompt: async (id: number, payload: Partial<WritingPrompt>) => patchRow(db.prompts, id, payload),
  updatePromptNotes: async (id: number, notes: string) => patchRow(db.prompts, id, { notes }),
  deletePrompt: async (id: number) => {
    db.prompts = db.prompts.filter(p => p.id !== id)
    db.sessions = db.sessions.filter(s => s.prompt_id !== id)
  },
  movePrompt: async (id: number, folderId: number | null) => { patchRow(db.prompts, id, { folder_id: folderId }) },
  countWords: (text: string) => text.trim().split(/\s+/).length,
}

export const api = {
  getFolders: vi.fn(real.getFolders),
  getPrompts: vi.fn(real.getPrompts),
  getSessions: vi.fn(real.getSessions),
  getSession: vi.fn(real.getSession),
  createSession: vi.fn(real.createSession),
  updateSession: vi.fn(real.updateSession),
  deleteSession: vi.fn(real.deleteSession),
  createFolder: vi.fn(real.createFolder),
  updateFolder: vi.fn(real.updateFolder),
  deleteFolder: vi.fn(real.deleteFolder),
  createPrompt: vi.fn(real.createPrompt),
  updatePrompt: vi.fn(real.updatePrompt),
  updatePromptNotes: vi.fn(real.updatePromptNotes),
  deletePrompt: vi.fn(real.deletePrompt),
  movePrompt: vi.fn(real.movePrompt),
  countWords: real.countWords,
}

export const FEEDBACK: ParagraphFeedback[] = [
  { improved: 'Improved first paragraph.', issues: [], changed: true },
  { improved: 'Improved second paragraph.', issues: [], changed: true },
]

export const SCORES: WritingScores = {
  taskAchievement: 6,
  coherenceCohesion: 6.5,
  lexicalResource: 6,
  grammaticalRange: 6,
  overall: 6,
  summary: '多练论证展开',
  feedback: {
    taskAchievement: '立场清楚但展开不足',
    coherenceCohesion: '衔接自然',
    lexicalResource: '用词偏口语',
    grammaticalRange: '从句较少',
  },
}

async function* noStream(): AsyncGenerator<string> { yield '好的' }

export const ai = {
  getParagraphFeedback: vi.fn(async () => clone(FEEDBACK)),
  getFinalScores: vi.fn(async () => clone(SCORES)),
  streamOutlineQuestion: vi.fn((..._args: unknown[]) => noStream()),
  editOutlineText: vi.fn(async (..._args: unknown[]) => ({ reply: '改好了', modified: 'EDITED' })),
  streamWritingQuestion: vi.fn((..._args: unknown[]) => noStream()),
  editWritingText: vi.fn(async (..._args: unknown[]) => 'EDITED'),
}

export function resetBackend() {
  db.folders = []
  db.prompts = []
  db.sessions = []
  for (const mock of [...Object.values(api), ...Object.values(ai)]) {
    if ('mockReset' in mock) mock.mockReset() // vitest 3：mockReset 回到 vi.fn 的原始实现
  }
}
