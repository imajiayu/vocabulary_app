/**
 * 内存版 user_config 表 + Edge Function，供设置相关测试 mock '@/shared/config/supabase'
 *
 * 读写都做 JSON 往返，与真实接口一样不会和调用方共享引用。
 */
export function createFakeUserConfig() {
  const state = {
    /** null 表示该用户还没有配置行 */
    config: null as Record<string, unknown> | null,
    /** Edge Function 调用记录 */
    invocations: [] as { name: string; body: Record<string, unknown> }[],
    writes: 0,
    failNextWrite: false,
    /** 设置后，写入 / Edge Function 会等它 resolve 才完成 */
    writeGate: null as Promise<void> | null,
    invokeGate: null as Promise<void> | null,
  }
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value))

  const supabase = {
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => state.config
            ? { data: { config: clone(state.config) }, error: null }
            : { data: null, error: { code: 'PGRST116', message: 'no rows' } },
          // getSourcesStats 直接 await 查询
          then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
        }),
      }),
      upsert: async (row: { config: Record<string, unknown> }) => {
        const config = clone(row.config)
        await state.writeGate
        if (state.failNextWrite) {
          state.failNextWrite = false
          return { error: { message: 'network' } }
        }
        state.config = config
        state.writes++
        return { error: null }
      },
    }),
    functions: {
      invoke: async (name: string, { body }: { body: Record<string, unknown> }) => {
        state.invocations.push({ name, body })
        await state.invokeGate
        return { data: { success: true }, error: null }
      },
    },
  }

  return { state, supabase }
}

/** 可手动放行的闸门 */
export function createGate() {
  let open!: () => void
  const promise = new Promise<void>(resolve => { open = resolve })
  return { promise, open }
}
