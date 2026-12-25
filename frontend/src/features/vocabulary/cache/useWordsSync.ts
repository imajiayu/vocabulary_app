/**
 * 单词管理页的词库数据源：内存列表 + 本地缓存 + 远端同步
 *
 * - 有缓存：立即渲染，后台比对指纹，按差异选择 不动 / 增量 / 全量重拉
 * - 无缓存：分页全量加载，首页到达即可交互，全部到齐才落缓存
 * - 列表的增删改统一走 upsertWords / removeWords，内存与缓存同时更新
 */
import { onScopeDispose, ref, toRaw } from 'vue'
import { api } from '@/shared/api'
import type { Word } from '@/shared/types'
import { getCurrentUserId } from '@/shared/composables/useAuth'
import { useToast } from '@/shared/composables/useToast'
import { concurrentMap } from '@/shared/utils/concurrent'
import { logger } from '@/shared/utils/logger'
import * as wordsCache from './wordsCache'
import type { WordsFingerprint } from './wordsCache'

const log = logger.create('WordsSync')

// PostgREST 单次最多返回 1000 行，取满以减少请求数
const PAGE_SIZE = 1000
const PAGE_CONCURRENCY = 4
const PAGE_RETRY = { retries: 2, retryDelay: 500 }

// 服务端 ORDER BY word 用 PG default collation；前端用 locale-aware Collator 与之对齐
// （JS 默认 < 比较按 UTF-16 code unit，对 Cyrillic / 带变音字符与 PG 行为不一致）
const wordCollator = new Intl.Collator(undefined, { sensitivity: 'variant' })
const compareWords = (a: Word, b: Word) => wordCollator.compare(a.word, b.word)

type Pages = (Word[] | undefined)[]
type LocalEdit = { kind: 'upsert'; word: Word } | { kind: 'delete' }

const flatten = (pages: Pages): Word[] => pages.flatMap(p => p ?? [])

export function useWordsSync() {
  const toast = useToast()

  const words = ref<Word[]>([])
  /** 首批数据（缓存或首页）尚未到达 */
  const isLoading = ref(true)
  const isLoadingMore = ref(false)
  /** 列表还不是完整词库；加载失败时保持 true，查重等逻辑据此改走远端 */
  const hasMoreWords = ref(true)
  const totalWords = ref(0)
  /** 加载或同步失败的说明，非空时页面提供重试入口 */
  const loadError = ref<string | null>(null)

  let disposed = false
  onScopeDispose(() => { disposed = true })

  // 未登录时 getCurrentUserId 抛错，按无缓存处理
  const userId = (() => {
    try { return getCurrentUserId() } catch { return null }
  })()

  // ── 列表读写 ──────────────────────────────────────────────

  let indexById: Map<number, number> | null = null
  const indexOf = (id: number): number => {
    indexById ??= new Map(toRaw(words.value).map((w, i) => [w.id, i]))
    return indexById.get(id) ?? -1
  }
  const getWord = (id: number): Word | undefined => words.value[indexOf(id)]

  const setWords = (list: Word[]) => {
    words.value = list
    indexById = null
  }

  /**
   * 远端数据在途期间的本地改动，落地前回放，避免远端快照覆盖用户刚做的修改。
   * null 表示当前没有在途的加载或同步
   */
  let localEdits: Map<number, LocalEdit> | null = null

  /** 更新列表中的词，列表里没有的加到最前面 */
  const upsertWords = (updated: Word[]) => {
    const added: Word[] = []
    for (const w of updated) {
      const index = indexOf(w.id)
      if (index === -1) added.push(w)
      else words.value[index] = w
      localEdits?.set(w.id, { kind: 'upsert', word: w })
    }
    if (added.length > 0) setWords([...added, ...toRaw(words.value)])
    if (userId) void wordsCache.upsertWords(userId, updated)
  }

  const removeWords = (ids: number[]) => {
    const removed = new Set(ids)
    setWords(toRaw(words.value).filter(w => !removed.has(w.id)))
    for (const id of ids) localEdits?.set(id, { kind: 'delete' })
    if (userId) void wordsCache.deleteWords(userId, ids)
  }

  /** 把本地改动应用到远端快照上；分页期间数据位移可能让同一个词出现两次，一并去重 */
  const withLocalEdits = (snapshot: Word[]): Word[] => {
    const merged = new Map(snapshot.map(w => [w.id, w]))
    const added: Word[] = []
    for (const [id, edit] of localEdits ?? []) {
      if (edit.kind === 'delete') merged.delete(id)
      else if (merged.has(id)) merged.set(id, edit.word)
      else added.push(edit.word)
    }
    return [...added, ...merged.values()]
  }

  // ── 远端加载 ──────────────────────────────────────────────

  /**
   * 补齐 pages 里缺的页，返回是否全部到齐
   * concurrentMap 重试耗尽后只留空位、不抛错，所以以空位判断失败
   */
  const fillPages = async (pages: Pages, onPage?: () => void): Promise<boolean> => {
    if (!pages[0]) {
      const [first] = await concurrentMap(
        [0], offset => api.words.getWordsPaginatedDirect(PAGE_SIZE, offset), 1, PAGE_RETRY,
      )
      if (!first || disposed) return false
      totalWords.value = first.total ?? first.words.length
      pages[0] = first.words
      pages.length = Math.max(1, Math.ceil(totalWords.value / PAGE_SIZE))
      onPage?.()
    }
    const missing = [...pages.keys()].filter(i => !pages[i])
    await concurrentMap(missing, async i => {
      if (disposed) return
      pages[i] = (await api.words.getWordsPaginatedDirect(PAGE_SIZE, i * PAGE_SIZE)).words
      onPage?.()
    }, PAGE_CONCURRENCY, PAGE_RETRY)
    return missing.every(i => pages[i])
  }

  const fail = (message: string) => {
    loadError.value = message
    toast.error(message)
  }

  // 首次加载的进度，失败后保留：重试只补缺页，已到达的页不重新下载
  const firstLoadPages: Pages = []
  let firstLoadRemote: WordsFingerprint | null = null

  const loadLibrary = async () => {
    localEdits ??= new Map()
    loadError.value = null
    isLoadingMore.value = true

    // 指纹必须先于首页取得：反过来的话，两次请求之间的远端变更会落在水位之前，永远同步不到
    if (firstLoadPages.length === 0) {
      firstLoadRemote = await api.words.getWordsFingerprintDirect().catch(error => {
        log.warn('获取词库指纹失败，本次不写缓存', error)
        return null
      })
      if (disposed) return
    }

    // 边到边展示时只取连续的已到页，避免后面的页先到、列表中间再插入内容
    let shown = 0
    const showReadyPages = () => {
      const gap = [...firstLoadPages].findIndex(p => !p)
      const ready = gap === -1 ? firstLoadPages.length : gap
      if (ready <= shown || disposed) return
      shown = ready
      setWords(withLocalEdits(flatten(firstLoadPages.slice(0, ready))))
      isLoading.value = false
    }
    const complete = await fillPages(firstLoadPages, showReadyPages)
    if (disposed) return

    setWords(withLocalEdits(flatten(firstLoadPages)))
    isLoading.value = false
    isLoadingMore.value = false
    if (!complete) {
      fail(words.value.length > 0 ? '部分单词加载失败，当前列表不完整' : '单词加载失败')
      return
    }

    hasMoreWords.value = false
    localEdits = null
    if (userId && firstLoadRemote) {
      await wordsCache.save(userId, toRaw(words.value), firstLoadRemote.maxUpdatedAt)
    }
  }

  /** 增量同步，返回是否已与远端对齐 */
  const syncIncrementally = async (cacheOwner: string, since: string, remote: WordsFingerprint) => {
    const changed = await api.words.getWordsSinceDirect(since)
    if (disposed) return true

    // 用户在同步期间改过或删掉的词以本地为准
    const incoming = changed.filter(w => !localEdits?.has(w.id))
    const current = toRaw(words.value)
    const merged = new Map(current.map(w => [w.id, w]))
    for (const w of incoming) merged.set(w.id, w)
    const list = [...merged.values()]
    if (list.length > current.length) list.sort(compareWords)

    // 远端删过词时增量发现不了，词数会对不上
    if (!wordsCache.isInSync(wordsCache.computeFingerprint(list), remote)) return false

    setWords(list)
    await wordsCache.upsertWords(cacheOwner, incoming, remote.maxUpdatedAt)
    return true
  }

  /**
   * 后台比对缓存与远端，有差异才拉取
   * @param watermark 上次与远端对齐时的水位，不能用本地词的 max(updated_at) 代替
   */
  const reconcile = async (cacheOwner: string, watermark: string | null) => {
    const local: WordsFingerprint = { count: words.value.length, maxUpdatedAt: watermark }
    localEdits = new Map()
    loadError.value = null
    try {
      const remote = await api.words.getWordsFingerprintDirect()
      if (disposed || wordsCache.isInSync(local, remote)) return

      // 远端词数变少时增量查不到删了哪些，直接全量
      if (watermark && remote.count >= local.count) {
        try {
          if (await syncIncrementally(cacheOwner, watermark, remote)) return
        } catch (error) {
          log.warn('增量同步失败，改为全量重拉', error)
        }
      }

      const pages: Pages = []
      const complete = await fillPages(pages)
      if (disposed) return
      if (!complete) throw new Error('部分分页加载失败')
      setWords(withLocalEdits(flatten(pages)))
      await wordsCache.save(cacheOwner, toRaw(words.value), remote.maxUpdatedAt)
    } catch (error) {
      if (disposed) return
      log.error('词库同步失败:', error)
      fail('词库同步失败，当前显示的是上次的本地缓存')
    } finally {
      localEdits = null
    }
  }

  let load = loadLibrary

  /** 页面挂载时调用 */
  const start = async () => {
    const cached = userId ? await wordsCache.load(userId) : null
    if (disposed) return

    if (userId && cached && cached.words.length > 0) {
      setWords(cached.words.sort(compareWords))
      hasMoreWords.value = false
      isLoading.value = false
      load = () => reconcile(userId, cached.syncedMaxUpdatedAt)
    }
    await load()
  }

  return {
    words,
    isLoading,
    isLoadingMore,
    hasMoreWords,
    totalWords,
    loadError,
    getWord,
    upsertWords,
    removeWords,
    start,
    /** 失败后重试：首次加载只补缺页，缓存同步则重新比对 */
    retry: () => load(),
  }
}
