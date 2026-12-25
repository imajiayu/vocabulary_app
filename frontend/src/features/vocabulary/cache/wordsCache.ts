/**
 * 单词管理页本地缓存（IndexedDB，每个账号一个库，逐词存储）
 *
 * 命中判断基于指纹 (count, max(updated_at))，编排见 useWordsSync。
 *
 * 不变性约束：
 * - 水位 syncedMaxUpdatedAt 单独存放，只在与远端对齐后推进。本地改词不推进它：
 *   否则一次本地写入就会让水位越过其它端尚未同步下来的变更，那些变更再也拉不到
 * - updated_at 由 words 表的 BEFORE UPDATE 触发器维护，words_relations 的写入不会冒泡，
 *   因此缓存不保证 related_words 的新鲜度，需要关联词的地方应直接查询
 * - IndexedDB 不可用（隐私模式、磁盘配额等）时所有操作静默退化为不缓存
 */
import type { Word } from '@/shared/types'
import { logger } from '@/shared/utils/logger'

const log = logger.create('wordsCache')

const DB_VERSION = 1
const WORDS_STORE = 'words'
const META_STORE = 'meta'
const WATERMARK_KEY = 'syncedMaxUpdatedAt'

export interface WordsFingerprint {
  count: number
  maxUpdatedAt: string | null
}

interface CachedWords {
  /** 按 id 排序，展示顺序由调用方决定 */
  words: Word[]
  syncedMaxUpdatedAt: string | null
}

export function computeFingerprint(words: Word[]): WordsFingerprint {
  let max: string | null = null
  for (const w of words) {
    if (max === null || w.updated_at > max) max = w.updated_at
  }
  return { count: words.length, maxUpdatedAt: max }
}

/**
 * 本地是否已覆盖远端：词数一致，且本地时间不落后于远端
 * （远端时间更小只会是最近更新的那个词被删掉了，不代表有变更没拉到）
 */
export function isInSync(local: WordsFingerprint, remote: WordsFingerprint): boolean {
  return local.count === remote.count && (local.maxUpdatedAt ?? '') >= (remote.maxUpdatedAt ?? '')
}

function openDb(userId: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(`words-cache.${userId}`, DB_VERSION)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(WORDS_STORE, { keyPath: 'id' })
      request.result.createObjectStore(META_STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function resultOf<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/**
 * 在单个事务里执行 run，事务提交后才返回；失败只记日志并返回 null
 *
 * 每次操作单独开关连接：同名库的打开请求由浏览器排队，读写按调用顺序执行；
 * 也不必处理连接被系统回收（移动端切后台）的情况。
 */
async function transact<T>(
  userId: string,
  mode: IDBTransactionMode,
  run: (words: IDBObjectStore, meta: IDBObjectStore) => Promise<T>
): Promise<T | null> {
  let db: IDBDatabase | undefined
  try {
    db = await openDb(userId)
    const tx = db.transaction([WORDS_STORE, META_STORE], mode)
    const committed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
    })
    const [value] = await Promise.all([
      run(tx.objectStore(WORDS_STORE), tx.objectStore(META_STORE)),
      committed,
    ])
    return value
  } catch (err) {
    log.warn('词库缓存读写失败，本次按无缓存处理', err)
    return null
  } finally {
    db?.close()
  }
}

/** 列表里的词是响应式代理（可能嵌套在普通对象里），IndexedDB 的结构化克隆会拒收 */
function toPlain(words: Word[]): Word[] {
  return JSON.parse(JSON.stringify(words))
}

/** 清掉旧版把整个词库塞进 localStorage 留下的条目 */
function dropLegacyCache(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('words.cache.')) localStorage.removeItem(key)
    }
    sessionStorage.removeItem('words.cache.skip-session')
  } catch {
    // 存储被浏览器禁用时也没有残留可清
  }
}

/** 读取缓存；从未完整保存过时返回 null */
export async function load(userId: string): Promise<CachedWords | null> {
  dropLegacyCache()
  const cached = await transact(userId, 'readonly', async (words, meta) => {
    const [watermark, rows] = await Promise.all([
      resultOf<string | null | undefined>(meta.get(WATERMARK_KEY)),
      resultOf<Word[]>(words.getAll()),
    ])
    return { watermark, rows }
  })
  if (!cached || cached.watermark === undefined) return null
  return { words: cached.rows, syncedMaxUpdatedAt: cached.watermark }
}

/** 用一份完整词库整体替换缓存。只能传完整数据，残缺词库会被当成全量使用 */
export async function save(
  userId: string,
  words: Word[],
  syncedMaxUpdatedAt: string | null
): Promise<void> {
  const rows = toPlain(words)
  await transact(userId, 'readwrite', async (store, meta) => {
    store.clear()
    for (const row of rows) store.put(row)
    meta.put(syncedMaxUpdatedAt, WATERMARK_KEY)
  })
}

/**
 * 写入变动的词；还没有完整缓存时跳过
 * @param syncedMaxUpdatedAt 只有增量同步对齐远端后才传，本地改词不传
 */
export async function upsertWords(
  userId: string,
  words: Word[],
  syncedMaxUpdatedAt?: string | null
): Promise<void> {
  if (words.length === 0) return
  const rows = toPlain(words)
  await transact(userId, 'readwrite', async (store, meta) => {
    if ((await resultOf(meta.get(WATERMARK_KEY))) === undefined) return
    for (const row of rows) store.put(row)
    if (syncedMaxUpdatedAt !== undefined) meta.put(syncedMaxUpdatedAt, WATERMARK_KEY)
  })
}

export async function deleteWords(userId: string, wordIds: number[]): Promise<void> {
  if (wordIds.length === 0) return
  await transact(userId, 'readwrite', async store => {
    for (const id of wordIds) store.delete(id)
  })
}
