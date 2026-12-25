/**
 * 内存版 IndexedDB，只实现 wordsCache 用到的部分
 *
 * 保留了会影响正确性的语义：put 时立即做结构化克隆（响应式代理会被拒收）、
 * 同一个库的事务按创建顺序逐个执行、没有待处理请求后自动提交。
 */
interface StoreData { keyPath?: string; rows: Map<unknown, unknown> }
interface Database { stores: Map<string, StoreData>; lastTx: Promise<void> }
interface FakeRequest { result?: unknown; onsuccess?: () => void; onupgradeneeded?: () => void }

const nextTask = () => new Promise<void>(resolve => setTimeout(resolve))

function createTransaction(database: Database) {
  const tx: { oncomplete?: () => void; onabort?: () => void } = {}
  const started = database.lastTx
  let pending = 0
  let finish!: () => void
  database.lastTx = new Promise<void>(resolve => { finish = resolve })

  const track = (run: () => unknown): FakeRequest => {
    const req: FakeRequest = {}
    pending++
    void started.then(async () => {
      req.result = run()
      req.onsuccess?.()
      pending--
      await commitWhenIdle()
    })
    return req
  }
  const commitWhenIdle = async () => {
    // 等一个宏任务：请求回调触发的微任务仍可在同一事务里继续发请求
    await nextTask()
    if (pending > 0) return
    tx.oncomplete?.()
    finish()
  }
  void started.then(commitWhenIdle)

  return Object.assign(tx, {
    objectStore: (name: string) => {
      const { keyPath, rows } = database.stores.get(name)!
      return {
        get: (key: unknown) => track(() => structuredClone(rows.get(key))),
        getAll: () => track(() => [...rows.entries()]
          .sort(([a], [b]) => (a as number) - (b as number))
          .map(([, value]) => structuredClone(value))),
        put: (value: unknown, key?: unknown) => {
          const cloned = structuredClone(value)
          return track(() => {
            rows.set(keyPath ? (cloned as Record<string, unknown>)[keyPath] : key, cloned)
          })
        },
        delete: (key: unknown) => track(() => { rows.delete(key) }),
        clear: () => track(() => { rows.clear() }),
      }
    },
  })
}

export function createFakeIndexedDb() {
  const databases = new Map<string, Database>()

  return {
    open: (name: string): FakeRequest => {
      const isNew = !databases.has(name)
      const database = databases.get(name) ?? { stores: new Map(), lastTx: Promise.resolve() }
      databases.set(name, database)

      const req: FakeRequest = {
        result: {
          createObjectStore: (store: string, options?: { keyPath: string }) => {
            database.stores.set(store, { keyPath: options?.keyPath, rows: new Map() })
          },
          transaction: () => createTransaction(database),
          close: () => {},
        },
      }
      queueMicrotask(() => {
        if (isNew) req.onupgradeneeded?.()
        req.onsuccess?.()
      })
      return req
    },
  }
}
