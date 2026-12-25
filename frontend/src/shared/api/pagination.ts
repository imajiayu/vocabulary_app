/**
 * Supabase 分页查询工具
 *
 * 封装 PostgREST 1000 行限制的 while + range + break 循环，
 * 消除 words.ts / stats.ts / speaking.ts 中的重复分页代码。
 */

const DEFAULT_PAGE_SIZE = 1000
const IN_CHUNK_SIZE = 200
const IN_CHUNK_CONCURRENCY = 4

/**
 * 通用 Supabase 分页获取
 *
 * @param buildQuery 接收 (from, to) 范围参数，返回 Supabase query 的 Promise
 * @param pageSize 每页大小，默认 1000
 * @returns 所有行合并后的数组
 *
 * @example
 * const rows = await paginateSupabase<{ id: number }>((from, to) =>
 *   supabase.from('words').select('id').eq('user_id', userId).range(from, to)
 * )
 */
export async function paginateSupabase<T>(
  buildQuery: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
  pageSize = DEFAULT_PAGE_SIZE,
  context?: string
): Promise<T[]> {
  const allRows: T[] = []
  let offset = 0
  while (true) {
    const { data, error } = await buildQuery(offset, offset + pageSize - 1)
    if (error) {
      const msg = context ? `${context}: ${error.message}` : error.message
      throw new Error(msg)
    }
    if (!data || data.length === 0) break
    allRows.push(...(data as T[]))
    if (data.length < pageSize) break
    offset += pageSize
  }
  return allRows
}

/**
 * 把 .in() 的长列表拆成小组、限并发执行后按原顺序合并
 *
 * PostgREST 的过滤条件全部编码在 URL 里，几千个 id 会超过网关的 URL 长度上限。
 * 任何一组失败即整体抛错。
 */
export async function queryInChunks<K, T>(
  keys: K[],
  query: (chunk: K[]) => Promise<T[]>,
  chunkSize = IN_CHUNK_SIZE
): Promise<T[]> {
  const chunks: K[][] = []
  for (let i = 0; i < keys.length; i += chunkSize) {
    chunks.push(keys.slice(i, i + chunkSize))
  }

  const results: T[][] = []
  for (let i = 0; i < chunks.length; i += IN_CHUNK_CONCURRENCY) {
    results.push(...await Promise.all(chunks.slice(i, i + IN_CHUNK_CONCURRENCY).map(query)))
  }
  return results.flat()
}
