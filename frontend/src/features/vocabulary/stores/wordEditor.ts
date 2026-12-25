// stores/wordEditor.ts - Word Editor Modal 状态管理
import { defineStore } from 'pinia'
import { ref, shallowRef, computed, watch, toRaw } from 'vue'
import { api } from '@/shared/api'
import { getImportLoadBalanceParams } from '@/shared/services/importLoadBalance'
import type { UpdateWordPayload } from '@/shared/api/words'
import type { Word, RelatedWord, SourceLang, DefinitionObject } from '@/shared/types'
import { logger } from '@/shared/utils/logger'
import { applyBoldToDefinition, stripBoldFromDefinition, mergeDefinitionFillingGaps, isDefinitionEmpty } from '@/shared/utils/definition'
import { findOptimalDay } from '@/shared/core/loadBalancer'
import { addDays, getUtcToday } from '@/shared/utils/date'
import { useSettings } from '@/shared/composables/useSettings'
import { useToast } from '@/shared/composables/useToast'
import { getSourceLangConfig } from '@/shared/config/sourceLanguage'
import { deleteTtsCacheForWord } from '@/shared/utils/audio/ttsCacheCleanup'

const log = logger.create('WordEditor')

export type DuplicateCheckState = 'idle' | 'checking' | 'duplicate' | 'clear'
export type DuplicateCheckerFn = (word: string, excludeId: number) => Promise<boolean>

export interface WordCreateContext {
  source: string
  lang: SourceLang
  /** AI 释义兜底的例句领域（领域 key）；不传则用通用例句 */
  exampleDomain?: string
}

type WordPatch = Partial<Word> & UpdateWordPayload

/**
 * 一次弹窗会话注册的监听。close() 只换新的一组，不清空旧的：
 * 写入在发起时拿住自己那一组，弹窗关掉之后回执仍能送达列表。
 */
interface EditorListeners {
  updated: Array<(word: Word) => void>
  deleted: Array<(wordId: number) => void>
  forgot: Array<(wordId: number, updatedWord: Word, scheduledDay: number) => void>
  spellReset: Array<(wordId: number, updatedWord: Word, scheduledDay: number) => void>
  mastered: Array<(wordId: number) => void>
  close: Array<(finalWord: Word | undefined) => void>
}

const createListeners = (): EditorListeners =>
  ({ updated: [], deleted: [], forgot: [], spellReset: [], mastered: [], close: [] })

interface WriteOptions {
  /** 失败时的提示文案 */
  failure: string
  /** false：落库成功才更新界面。用于副作用（改队列、计负荷、发通知）撤不回来的操作 */
  optimistic?: boolean
  lang?: SourceLang
  /** 默认取当前会话的监听；发起前已有 await 的操作须传入 await 之前拿住的那一组 */
  listeners?: EditorListeners
  /** 落库成功后、通知 updated 监听之前执行 */
  onSaved?: (word: Word) => void
}

/** 忽略加粗标签比较释义：进入编辑态会去掉加粗，那不算用户改动 */
function sameDefinition(a: DefinitionObject, b: DefinitionObject): boolean {
  return JSON.stringify(stripBoldFromDefinition(a)) === JSON.stringify(stripBoldFromDefinition(b))
}

/** 构造空白 Word 占位（id=-1，尚未写入 DB）— 供新建 / 课程点词未命中时使用 */
function buildBlankWord(source: string, text = '', definition?: string): Word {
  return {
    id: -1,
    word: text,
    definition: definition ? { definitions: [definition] } : {},
    ease_factor: 0,
    stop_review: 0,
    stop_spell: 0,
    date_added: '',
    repetition: 0,
    interval: 0,
    next_review: '',
    lapse: 0,
    spell_strength: null,
    spell_next_review: null,
    source,
    related_words: [],
    last_review: null,
    last_spell: null,
    remember_count: 0,
    forget_count: 0,
    avg_elapsed_time: 0,
    updated_at: '',
  }
}

export const useWordEditorStore = defineStore('wordEditor', () => {
  // ── State ──
  const currentWord = ref<Word | null>(null)
  const originalWord = ref<Word | null>(null)
  const isOpen = ref(false)
  const isEditing = ref(false)
  const mode = ref<string>('') // 复习模式，如 'mode_lapse', 'mode_review', 'mode_spelling'
  const relatedWords = shallowRef<RelatedWord[]>([])
  const isLoadingRelated = ref(false)

  // ── 创建模式（课程页未命中 / 用户主动添加 → 进入编辑态空白页） ──
  const isCreating = ref(false)
  const createContext = ref<WordCreateContext | null>(null)
  // 记录"当前释义对应的单词"：同词时获取释义做非破坏性合并（保护课程预填），
  // 单词变化后再获取则整体替换，避免旧单词释义被一直保留
  const definitionWord = ref<string | null>(null)

  // ── 重复检测 ──
  const duplicateCheckState = ref<DuplicateCheckState>('idle')
  const duplicateChecker = ref<DuplicateCheckerFn | null>(null)

  // 当 word 文本变化时重置检测状态
  watch(() => currentWord.value?.word, () => {
    if (duplicateCheckState.value !== 'idle') {
      duplicateCheckState.value = 'idle'
    }
  })

  const toast = useToast()
  let listeners = createListeners()

  // ── 写入 ──

  // 有写入在途的词：latest 是界面上的内容（含未确认的改动），confirmed 是已知落库的内容。
  // 弹窗可能先于回执关闭，或对同一词连续操作，回执只能以这里为底，不能用各自发起时的快照
  const inFlight = new Map<number, { latest: Word; confirmed: Word; writes: number }>()

  /**
   * 更新某个词的已保存内容；弹窗正显示它时一并刷新。
   * 编辑态下用户动过的字段保留草稿、只换底稿，取消编辑即可看到新内容。
   */
  function applySaved(next: Word) {
    const entry = inFlight.get(next.id)
    if (entry) entry.latest = next

    const saved = originalWord.value
    const draft = currentWord.value
    if (!saved || !draft || saved.id !== next.id) return

    originalWord.value = { ...next }
    currentWord.value = isEditing.value
      ? {
          ...next,
          word: draft.word === saved.word ? next.word : draft.word,
          definition: sameDefinition(draft.definition, saved.definition)
            ? stripBoldFromDefinition(next.definition)
            : draft.definition,
        }
      : { ...next }
  }

  /**
   * 单词字段写入的唯一出口：先更新界面再落库，成功后并入服务端结果
   * （updated_at 由触发器维护，列表缓存靠它判断新旧），失败则退回已落库的值并提示。
   */
  async function writeWord(word: Word, patch: WordPatch, options: WriteOptions): Promise<boolean> {
    const { failure, optimistic = true, lang, onSaved } = options
    const target = options.listeners ?? listeners
    const entry = inFlight.get(word.id) ?? { latest: word, confirmed: word, writes: 0 }
    inFlight.set(word.id, entry)
    entry.writes++

    const publish = (changes: Partial<Word>, beforeNotify?: (word: Word) => void) => {
      entry.latest = { ...entry.latest, ...changes }
      applySaved(entry.latest)
      beforeNotify?.({ ...entry.latest })
      target.updated.forEach(cb => cb({ ...entry.latest }))
    }
    const keys = Object.keys(patch) as (keyof WordPatch)[]
    const pick = (source: Word, picked: (keyof WordPatch)[]) =>
      Object.fromEntries(picked.map(key => [key, source[key]])) as Partial<Word>
    // 回执只动仍停留在本次写入值上的字段：期间又被改过的，以更晚那次写入为准
    const ownKeys = () => optimistic
      ? keys.filter(key => toRaw(entry.latest[key]) === toRaw(patch[key]))
      : keys

    if (optimistic) publish(patch)

    let row: Word | null = null
    try {
      row = await api.words.updateWordDirect(word.id, patch, lang)
    } catch (error) {
      log.error(failure, error)
      toast.error(failure)
    }
    if (--entry.writes === 0) inFlight.delete(word.id)

    if (row) {
      entry.confirmed = { ...entry.confirmed, ...pick(row, keys) }
      const updated_at = row.updated_at > entry.latest.updated_at ? row.updated_at : entry.latest.updated_at
      publish({ ...pick(row, ownKeys()), updated_at }, onSaved)
    } else if (optimistic) {
      publish(pick(entry.confirmed, ownKeys()))
    }
    return row !== null
  }

  // ── Getters ──
  const hasChanges = computed(() => {
    if (!currentWord.value || !originalWord.value) return false
    return JSON.stringify(currentWord.value) !== JSON.stringify(originalWord.value)
  })

  const canSave = computed(() => {
    if (!currentWord.value || !isEditing.value) return false
    if (isCreating.value) return !!currentWord.value.word.trim()
    return hasChanges.value
  })

  // ── Actions ──

  /**
   * 打开单词编辑器
   * @param word 要编辑的单词
   * @param editMode 是否直接进入编辑模式
   * @param reviewMode 当前复习模式（可选）
   */
  function open(word: Word, editMode = false, reviewMode = '') {
    currentWord.value = { ...word }
    originalWord.value = { ...word }
    isEditing.value = editMode
    mode.value = reviewMode
    isOpen.value = true
    isCreating.value = false
    createContext.value = null

    // 重置关联词状态
    relatedWords.value = []
    isLoadingRelated.value = false

    // 编辑模式下 strip bold，让用户看到纯文本
    if (editMode && currentWord.value.definition) {
      currentWord.value = {
        ...currentWord.value,
        definition: stripBoldFromDefinition(currentWord.value.definition)
      }
    }

    // 异步加载关联词（不阻塞 modal 打开，非英语源跳过）
    loadRelatedWords(word)
  }

  /**
   * 课程页点词调用：先查 (user, source, word) 是否存在
   *  - 命中：走 open() 进入正常模式
   *  - 未命中：进入创建态（openForCreate），预填单词和释义
   */
  async function openForCourse(
    wordText: string,
    definition: string | undefined,
    ctx: WordCreateContext
  ): Promise<void> {
    const cleaned = wordText.trim()
    if (!cleaned) return

    let existing: Word | null = null
    try {
      existing = await api.words.getWordByTextAndSourceDirect(cleaned, ctx.source, ctx.lang)
    } catch (error) {
      log.error('查询课程单词失败:', error)
    }

    if (existing) {
      open(existing)
      return
    }

    openForCreate(ctx, cleaned, definition)
  }

  /**
   * 打开空白编辑器（新建单词）
   *  - 用户从课程导航栏/选中文本点"添加"时调用
   *  - 课程点词未命中时由 openForCourse 转发进来
   */
  function openForCreate(
    ctx: WordCreateContext,
    initialWord = '',
    initialDef?: string
  ) {
    currentWord.value = buildBlankWord(ctx.source, initialWord, initialDef)
    originalWord.value = { ...currentWord.value }
    isOpen.value = true
    isEditing.value = true
    isCreating.value = true
    createContext.value = { ...ctx }
    mode.value = ''
    relatedWords.value = []
    isLoadingRelated.value = false
    duplicateCheckState.value = 'idle'
    // 课程预填释义归属当前单词；无预填则置空（首次获取按整体替换处理）
    definitionWord.value = initialDef ? initialWord.trim() : null
  }

  /**
   * 保存新建：负荷均衡 → createWordDirect → 切到正常模式
   * 成功后触发 onWordUpdated（列表视图可监听以刷新）
   */
  async function saveCreate(): Promise<boolean> {
    if (!createContext.value || !currentWord.value) return false

    const ctx = createContext.value
    const target = listeners
    const wordText = currentWord.value.word.trim()
    if (!wordText) return false

    // 重复检测：第一次点击查询 → 第二次点击确认保存（与 update 路径同步 UX）
    if (duplicateCheckState.value === 'idle') {
      duplicateCheckState.value = 'checking'
      try {
        const exists = await api.words.checkWordExistsDirect(wordText, -1, ctx.lang)
        if (currentWord.value?.word.trim() !== wordText) {
          duplicateCheckState.value = 'idle'
          return false
        }
        duplicateCheckState.value = exists ? 'duplicate' : 'clear'
      } catch (error) {
        log.error('重复检测失败:', error)
        duplicateCheckState.value = 'clear'
      }
      return false
    }

    if (duplicateCheckState.value === 'duplicate') return false

    // 释义加粗（与 update 路径一致）
    const strippedDef = stripBoldFromDefinition(currentWord.value.definition)
    const boldedDef = applyBoldToDefinition(strippedDef, wordText)
    const hasDef = !!(boldedDef?.definitions && boldedDef.definitions.length)

    try {
      const created = await api.words.createWordDirect(
        wordText,
        ctx.source,
        await getImportLoadBalanceParams(ctx.source),
        ctx.lang,
        hasDef ? { definition: boldedDef } : undefined
      )

      // 切到正常模式（请求期间弹窗可能已关闭或换了词，那就只通知列表）
      if (createContext.value === ctx) showExisting(created)
      target.updated.forEach(cb => cb({ ...created }))

      // 无预填释义 → 后台爬取
      if (!hasDef) fetchDefinitionAsync(created.id, ctx.lang, target)

      return true
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      log.error('创建单词失败:', error)
      // 并发竞态：刚好被其他入口创建 → 查询后切到正常模式
      if (msg.includes('已存在')) {
        const found = await api.words.getWordByTextAndSourceDirect(wordText, ctx.source, ctx.lang)
          .catch(() => null)
        if (createContext.value !== ctx) return false
        if (found) {
          showExisting(found)
          return true
        }
        duplicateCheckState.value = 'duplicate'
      } else {
        toast.error('新建单词失败，请检查网络后重试')
      }
      return false
    }
  }

  /** 创建态 → 正常模式，显示已入库的词 */
  function showExisting(word: Word) {
    currentWord.value = { ...word }
    originalWord.value = { ...word }
    isEditing.value = false
    isCreating.value = false
    createContext.value = null
    duplicateCheckState.value = 'idle'
    loadRelatedWords(word)
  }

  /**
   * 加载单词的关联词（非英语源跳过）
   */
  async function loadRelatedWords(word: Word) {
    const { settings } = useSettings()
    const customSources = settings.value?.sources?.customSources || {}
    const langConfig = getSourceLangConfig(word.source || '', customSources)
    if (!langConfig.supportsRelations) return

    isLoadingRelated.value = true
    let loaded: RelatedWord[] = []
    try {
      loaded = await api.words.getRelatedWordsDirect(word.id)
    } catch (error) {
      log.error('加载关联词失败:', error)
    }
    // 等待期间可能已切到别的词，那边有自己的加载
    if (currentWord.value?.id !== word.id) return
    relatedWords.value = loaded
    isLoadingRelated.value = false
  }

  /**
   * 关闭单词编辑器。交给调用方的是已保存的内容：
   * 编辑中途离开时草稿并未落库，不能让列表和缓存当真；创建态的占位词更不能流出去
   */
  function close() {
    closeWith(isCreating.value || !originalWord.value ? undefined : { ...originalWord.value })
  }

  function closeWith(finalWord: Word | undefined) {
    listeners.close.forEach(cb => cb(finalWord))

    // 重置状态
    isOpen.value = false
    isEditing.value = false
    currentWord.value = null
    originalWord.value = null
    mode.value = ''
    relatedWords.value = []
    isLoadingRelated.value = false
    duplicateCheckState.value = 'idle'
    isCreating.value = false
    createContext.value = null
    listeners = createListeners()
    duplicateChecker.value = null
  }

  /**
   * 进入编辑模式
   */
  function startEdit() {
    isEditing.value = true
    // strip bold，让编辑时看到纯文本
    if (currentWord.value?.definition) {
      currentWord.value = {
        ...currentWord.value,
        definition: stripBoldFromDefinition(currentWord.value.definition)
      }
    }
  }

  /**
   * 取消编辑，恢复原始数据；创建态下直接关闭
   */
  function cancelEdit() {
    if (isCreating.value) {
      close()
      return
    }
    if (originalWord.value) {
      currentWord.value = { ...originalWord.value }
    }
    isEditing.value = false
    duplicateCheckState.value = 'idle'
  }

  /**
   * 保存单词更改 — 乐观更新
   *
   * 如果 word 字段被修改，第一次点击触发重复检测（返回 false），
   * 检测通过后第二次点击才执行实际保存。
   * 如果只修改了 definition，直接保存。
   */
  async function save(): Promise<boolean> {
    if (!currentWord.value || !originalWord.value || !canSave.value) return false

    // 创建态走独立路径
    if (isCreating.value) return saveCreate()

    const saved = originalWord.value
    const wordId = saved.id
    const wordFieldChanged = currentWord.value.word !== saved.word
    const customSources = useSettings().settings.value?.sources?.customSources || {}
    const lang: SourceLang = customSources[saved.source || ''] ?? 'en'

    // ── 重复检测阶段 ──
    if (wordFieldChanged && duplicateCheckState.value === 'idle') {
      duplicateCheckState.value = 'checking'
      const wordTextSnapshot = currentWord.value.word

      try {
        let exists: boolean
        if (duplicateChecker.value) {
          exists = await duplicateChecker.value(wordTextSnapshot, wordId)
        } else {
          exists = await api.words.checkWordExistsDirect(wordTextSnapshot, wordId, lang)
        }

        // 防止竞态：检测期间用户已修改 word 文本，watcher 已重置为 idle
        if (duplicateCheckState.value !== 'checking') return false

        // 再次确认文本未变
        if (currentWord.value?.word !== wordTextSnapshot) {
          duplicateCheckState.value = 'idle'
          return false
        }

        duplicateCheckState.value = exists ? 'duplicate' : 'clear'
      } catch (error) {
        log.error('重复检测失败:', error)
        // 网络错误时放行，让后端 constraint 兜底
        duplicateCheckState.value = 'clear'
      }
      return false
    }

    // ── 实际保存 ──
    // 保存前：strip → re-bold（基于当前 word 文本重新加粗）
    const draft = {
      word: currentWord.value.word,
      definition: stripBoldFromDefinition(currentWord.value.definition),
    }
    const definitionChanged = !sameDefinition(draft.definition, saved.definition)
    const target = listeners

    isEditing.value = false
    duplicateCheckState.value = 'idle'

    const ok = await writeWord(
      saved,
      { word: draft.word, definition: applyBoldToDefinition(draft.definition, draft.word) },
      {
        failure: '保存失败，请检查网络后重试',
        lang, // 触发 word 规范化，如乌克兰语 ' / ' → ʼ
        onSaved: () => {
          if (!wordFieldChanged) return
          deleteTtsCacheForWord(saved.word, saved.source, customSources)
          // 用户这次自己写了释义就不再抓取：抓取会直接写库，把刚保存的内容盖掉
          if (!definitionChanged) fetchDefinitionAsync(wordId, undefined, target)
        },
      }
    )

    // 没存上就回到编辑态，用户输入的内容不能跟着回滚一起丢
    if (!ok && currentWord.value?.id === wordId && !isEditing.value) {
      isEditing.value = true
      currentWord.value = { ...currentWord.value, ...draft }
    }
    return ok
  }

  // ── 创建态：获取释义 ──
  const isFetchingDefinition = ref(false)

  /**
   * 创建态下根据当前 word + createContext.lang 拉取释义，覆盖左侧表单
   * 不依赖 wordId、不写 DB；保存时由 saveCreate 持久化
   */
  async function fetchDefinitionForCreate(): Promise<boolean> {
    if (!isCreating.value || !createContext.value || !currentWord.value) return false
    const wordText = currentWord.value.word.trim()
    if (!wordText || isFetchingDefinition.value) return false

    const ctx = createContext.value
    const definitionBefore = currentWord.value.definition
    isFetchingDefinition.value = true
    try {
      const fetched = await api.words.fetchDefinitionByTextDirect(
        wordText,
        createContext.value.lang,
        createContext.value.exampleDomain
      )
      if (createContext.value !== ctx) return true
      // 已有释义归属当前单词（课程预填），或是等待期间用户刚敲进去的 → 只补齐空缺；
      // 单词已变化（或属于上次抓取的旧词）则整体替换，避免旧释义被一直保留
      const existing = currentWord.value.definition ?? {}
      const typedMeanwhile = !sameDefinition(existing, definitionBefore)
      const keepExisting = (definitionWord.value === wordText || typedMeanwhile) && !isDefinitionEmpty(existing)
      const next = keepExisting ? mergeDefinitionFillingGaps(existing, fetched) : fetched
      // 编辑表单展示纯文本，由 saveCreate 时再 strip → re-bold
      currentWord.value = {
        ...currentWord.value,
        definition: stripBoldFromDefinition(next),
      }
      definitionWord.value = wordText
      return true
    } catch (error) {
      log.error('创建态获取释义失败:', error)
      return false
    } finally {
      isFetchingDefinition.value = false
    }
  }

  /**
   * 异步获取释义（由 API 层写库）并更新弹窗与列表
   * @param lang 可选语言：传入可避免后端查 user_config 解析 source → lang
   */
  async function fetchDefinitionAsync(wordId: number, lang?: SourceLang, target = listeners) {
    try {
      const word = updateCurrentWord(await api.words.fetchDefinition(wordId, lang))
      target.updated.forEach(cb => cb(word))
    } catch (defError) {
      log.error('获取释义失败:', defError)
    }
  }

  /**
   * 并入抓取到的释义（列表页批量抓取时也会调用），返回合并后的完整单词。
   * 只取释义：其余字段可能正有写入在途，返回行里的是旧值
   */
  function updateCurrentWord(fetched: Word): Word {
    const base = inFlight.get(fetched.id)?.latest
      ?? (originalWord.value?.id === fetched.id ? originalWord.value : fetched)
    const next = { ...base, definition: fetched.definition, updated_at: fetched.updated_at }
    applySaved(next)
    return next
  }

  /**
   * 删除单词：确认落库后才从列表移除并关闭弹窗，失败时一切保持原样
   */
  async function deleteWord(): Promise<boolean> {
    const word = originalWord.value
    if (!word) return false
    const target = listeners

    try {
      await api.words.deleteWordDirect(word.id)
    } catch (error) {
      log.error('删除单词失败:', error)
      toast.error('删除失败，请检查网络后重试')
      return false
    }

    target.deleted.forEach(cb => cb(word.id))
    if (originalWord.value?.id === word.id) closeWith(undefined)
    const { settings } = useSettings()
    deleteTtsCacheForWord(word.word, word.source, settings.value?.sources?.customSources || {})
    return true
  }

  /**
   * 标记单词为"忘记"（进入错题集）
   * 重置学习进度，设置 lapse = 1（二值标记，前端维护 expanding retrieval）
   * 通过负载均衡选择最优复习日期，避免某天负荷堆积
   */
  async function markForgot(): Promise<boolean> {
    const word = originalWord.value
    if (!word) return false
    const target = listeners
    const { loadSettings } = useSettings()

    try {
      // 计算阶段（需 await）
      const userSettings = await loadSettings()
      const source = word.source || 'IELTS'
      const sourceLearning = userSettings.sourceSettings[source]?.learning
      const dailyLimit = sourceLearning?.dailyReviewLimit || 50
      const maxPrepDays = sourceLearning?.maxPrepDays || 45

      let loads: number[]
      try {
        const { useReviewStore } = await import('../stores/review')
        loads = useReviewStore().reviewLoadsCache ?? await api.words.getDailyReviewLoadsDirect(source, maxPrepDays)
      } catch {
        loads = await api.words.getDailyReviewLoadsDirect(source, maxPrepDays)
      }

      const { chosenDay } = findOptimalDay({
        baseInterval: 1,
        dailyLimit,
        currentLoads: loads,
      })

      const today = getUtcToday()
      const nextReview = addDays(today, chosenDay)
      const newEaseFactor = parseFloat(Math.max(1.3, word.ease_factor - 0.4).toFixed(2))

      return await writeWord(word, {
        repetition: 0,
        interval: 1,
        next_review: nextReview,
        ease_factor: newEaseFactor,
        lapse: 1,
        stop_review: 0,
        last_review: today,
        forget_count: word.forget_count + 1,
      }, {
        failure: '设为忘记失败，请检查网络后重试',
        optimistic: false,
        listeners: target,
        onSaved: updated => target.forgot.forEach(cb => cb(word.id, updated, chosenDay)),
      })
    } catch (error) {
      log.error('标记忘记失败:', error)
      toast.error('设为忘记失败，请检查网络后重试')
      return false
    }
  }

  /**
   * 重置拼写进度
   * 将 spell_strength 归零，通过负载均衡选择最优拼写日期
   */
  async function resetSpelling(): Promise<boolean> {
    const word = originalWord.value
    if (!word) return false
    const target = listeners
    const { loadSettings } = useSettings()

    try {
      // 计算阶段（需 await）
      const userSettings = await loadSettings()
      const source = word.source || 'IELTS'
      const sourceLearning = userSettings.sourceSettings[source]?.learning
      // fallback 100，与 wordResultService 普通拼写路径的默认上限对齐
      const dailyLimit = sourceLearning?.dailySpellLimit || 100
      const maxPrepDays = sourceLearning?.maxPrepDays || 45

      let loads: number[]
      try {
        const { useReviewStore } = await import('../stores/review')
        loads = useReviewStore().spellLoadsCache ?? await api.words.getDailySpellLoadsDirect(source, maxPrepDays)
      } catch {
        loads = await api.words.getDailySpellLoadsDirect(source, maxPrepDays)
      }

      const { chosenDay } = findOptimalDay({
        baseInterval: 1,
        dailyLimit,
        currentLoads: loads,
      })

      const today = getUtcToday()
      const nextSpellReview = addDays(today, chosenDay)

      return await writeWord(word, {
        spell_strength: 0,
        spell_next_review: nextSpellReview,
        stop_spell: 0,
      }, {
        failure: '重置拼写失败，请检查网络后重试',
        optimistic: false,
        listeners: target,
        onSaved: updated => target.spellReset.forEach(cb => cb(word.id, updated, chosenDay)),
      })
    } catch (error) {
      log.error('重置拼写失败:', error)
      toast.error('重置拼写失败，请检查网络后重试')
      return false
    }
  }

  /** 当前单词的乐观字段写入 */
  async function patchCurrent(patch: WordPatch, failure: string, onSaved?: () => void): Promise<boolean> {
    if (!originalWord.value) return false
    return writeWord(originalWord.value, patch, { failure, onSaved })
  }

  async function downgradeSpell(): Promise<boolean> {
    const word = originalWord.value
    if (!word) return false
    const spell_strength = parseFloat(Math.max(0, (word.spell_strength ?? 0) - 1.0).toFixed(2))
    // 降级意味着该词未掌握牢固，若此前已"不再拼写"，需翻转回 0 重新纳入拼写队列
    return patchCurrent(
      word.stop_spell === 1 ? { spell_strength, stop_spell: 0 } : { spell_strength },
      '拼写降级失败，请检查网络后重试'
    )
  }

  /** 标记单词为"已掌握"（停止复习） */
  function markMastered(): Promise<boolean> {
    const wordId = originalWord.value?.id
    const target = listeners
    return patchCurrent({ stop_review: 1 }, '标记掌握失败，请检查网络后重试', () => {
      if (wordId !== undefined) target.mastered.forEach(cb => cb(wordId))
    })
  }

  /** 标记单词为"不再拼写"（停止拼写） */
  const markSpellMastered = () => patchCurrent({ stop_spell: 1 }, '停止拼写失败，请检查网络后重试')

  /** 恢复拼写（取消"不再拼写"状态） */
  const restoreSpell = () => patchCurrent({ stop_spell: 0 }, '恢复拼写失败，请检查网络后重试')

  /** 恢复复习（取消"已掌握"状态） */
  const restoreReview = () => patchCurrent({ stop_review: 0 }, '恢复复习失败，请检查网络后重试')

  // ── 回调注册 ──

  function onWordUpdated(callback: (word: Word) => void) {
    listeners.updated.push(callback)
  }

  function onWordDeleted(callback: (wordId: number) => void) {
    listeners.deleted.push(callback)
  }

  function onWordForgot(callback: (wordId: number, updatedWord: Word, scheduledDay: number) => void) {
    listeners.forgot.push(callback)
  }

  function onWordSpellReset(callback: (wordId: number, updatedWord: Word, scheduledDay: number) => void) {
    listeners.spellReset.push(callback)
  }

  function onWordMastered(callback: (wordId: number) => void) {
    listeners.mastered.push(callback)
  }

  function onClose(callback: (finalWord: Word | undefined) => void) {
    listeners.close.push(callback)
  }

  function setDuplicateChecker(fn: DuplicateCheckerFn) {
    duplicateChecker.value = fn
  }

  return {
    // State
    currentWord,
    isOpen,
    isEditing,
    mode,
    relatedWords,
    isLoadingRelated,
    isCreating,
    createContext,
    isFetchingDefinition,

    // Getters
    hasChanges,
    canSave,
    duplicateCheckState,

    // Actions
    open,
    openForCourse,
    openForCreate,
    fetchDefinitionForCreate,
    close,
    startEdit,
    cancelEdit,
    save,
    deleteWord,
    markForgot,
    downgradeSpell,
    resetSpelling,
    markMastered,
    markSpellMastered,
    restoreSpell,
    restoreReview,
    updateCurrentWord,

    // 回调注册
    onWordUpdated,
    onWordDeleted,
    onWordForgot,
    onWordSpellReset,
    onWordMastered,
    onClose,
    setDuplicateChecker,
  }
})
