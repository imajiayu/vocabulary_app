/** supabase-js 的内存替身：只实现 Edge Functions 用到的查询链 */

export const state = {
  /** token → 用户 id */
  users: {},
  /** 表名 → 行数组 */
  tables: {},
  /** 表名 → 查询该表时返回的错误 */
  errors: {},
}

class Query {
  constructor(table) {
    this.table = table
    this.filters = []
    this.run = (rows) => rows
  }

  where(predicate) { this.filters.push(predicate); return this }
  eq(col, value) { return this.where((r) => r[col] === value) }
  gt(col, value) { return this.where((r) => r[col] != null && r[col] > value) }
  lte(col, value) { return this.where((r) => r[col] != null && r[col] <= value) }
  not(col, _is, value) { return this.where((r) => (r[col] ?? null) !== value) }
  select() { return this }

  update(patch) {
    this.run = (rows) => rows.map((r) => Object.assign(r, patch))
    return this
  }

  insert(row) {
    this.run = () => { state.tables[this.table].push(row); return [row] }
    return this
  }

  maybeSingle() { this.one = true; return this }
  single() { this.one = this.required = true; return this }

  then(resolve) {
    const error = state.errors[this.table]
    if (error) return resolve({ data: null, error })
    const rows = this.run((state.tables[this.table] ??= []).filter((r) => this.filters.every((f) => f(r))))
    if (!this.one) return resolve({ data: rows, error: null })
    if (this.required && !rows.length) return resolve({ data: null, error: { code: 'PGRST116', message: 'no rows' } })
    return resolve({ data: rows[0] ?? null, error: null })
  }
}

export function createClient(_url, _key, options) {
  const token = options?.global?.headers?.Authorization?.replace('Bearer ', '')
  return {
    from: (table) => new Query(table),
    auth: {
      getUser: async () => (state.users[token]
        ? { data: { user: { id: state.users[token] } }, error: null }
        : { data: { user: null }, error: { message: 'invalid token' } }),
    },
  }
}
