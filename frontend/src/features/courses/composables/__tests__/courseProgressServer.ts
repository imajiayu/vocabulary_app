import { vi } from 'vitest'

export type ProgressRow = Record<string, unknown>

/**
 * course_progress 表的内存替身：在 fetch 层模拟 PostgREST，让测试走真实的 supabase-js。
 * 网络失败时 postgrest-js 不抛异常而是返回 { data: null, error }，这一点只有真实客户端能覆盖。
 */
export function installProgressServer(initial: ProgressRow | null) {
  const server = {
    row: initial,
    /** 接下来 N 次读 / 写失败 */
    failReads: 0,
    failWrites: 0,
    /** 模拟令牌失效后以 anon 身份读：RLS 过滤成空结果，不报错 */
    hideRowOnRead: false,
    writeAttempts: 0,
  }

  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (!url.includes('/rest/v1/course_progress')) throw new Error(`未预期的请求: ${url}`)

    if ((init?.method ?? 'GET') === 'GET') {
      if (server.failReads > 0) {
        server.failReads--
        throw new TypeError('Failed to fetch')
      }
      return reply(server.row && !server.hideRowOnRead ? [{ progress: server.row }] : [])
    }

    server.writeAttempts++
    if (server.failWrites > 0) {
      server.failWrites--
      return reply({ message: 'JWT expired', code: 'PGRST301' }, 401)
    }
    const isUpsert = new Headers(init?.headers).get('Prefer')?.includes('resolution=merge-duplicates')
    if (server.row && !isUpsert) {
      return reply({ message: 'duplicate key value violates unique constraint', code: '23505' }, 409)
    }
    server.row = JSON.parse(String(init?.body)).progress
    return new Response(null, { status: 201 })
  })

  return server
}
