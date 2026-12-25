// stores/pendingRecords.ts - 已提交但还没写进数据库的录音记录
import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'
import type { SpeakingRecord } from '@/shared/types'
import { api } from '@/shared/api'
import type { CreateRecordPayload } from '@/shared/api/speaking'
import { speakingLogger } from '@/shared/utils/logger'
import { useSpeakingPracticeTimesStore } from './speakingPracticeTimes'

/** 列表中的一条记录；没有 saveStatus 表示已入库 */
export type RecordListItem = SpeakingRecord & { saveStatus?: 'saving' | 'failed' }

export interface PendingRecord extends SpeakingRecord {
  audio_file: File
  topic_id: number
  saveStatus: 'saving' | 'failed'
}

/**
 * 保存中 / 保存失败的记录，录音文件只存在这里的内存中。
 *
 * 放在 Pinia 而不是练习区组件里：切题会重新拉取列表、切 tab 会卸载组件，
 * 都不能让还没入库的录音跟着消失。
 */
export const useSpeakingPendingRecordsStore = defineStore('speakingPendingRecords', () => {
  const practiceTimes = useSpeakingPracticeTimesStore()

  const pending = ref<PendingRecord[]>([])
  /** 最近一次入库成功的记录，练习区监听它把记录补进当前列表 */
  const lastSaved = shallowRef<SpeakingRecord | null>(null)

  window.addEventListener('beforeunload', (event) => {
    if (pending.value.length > 0) event.preventDefault()
  })

  function discard(id: number) {
    pending.value = pending.value.filter(r => r.id !== id)
  }

  async function persist(record: PendingRecord): Promise<boolean> {
    record.saveStatus = 'saving'
    try {
      const saved = await api.speaking.createRecord({
        question_id: record.question_id,
        user_answer: record.user_answer,
        audio_file: record.audio_file,
        ai_feedback: record.ai_feedback,
        score: record.score
      })
      discard(record.id)
      lastSaved.value = saved
      practiceTimes.markPracticed(record.topic_id)
      return true
    } catch (e) {
      speakingLogger.error('保存记录失败:', e)
      record.saveStatus = 'failed'
      return false
    }
  }

  /** 提交一条新记录，返回是否入库成功；失败的记录留在 pending 里等重试 */
  function save(payload: Required<CreateRecordPayload>, topicId: number): Promise<boolean> {
    pending.value.push({
      ...payload,
      // 负数，避免与数据库 id 冲突
      id: -Date.now(),
      topic_id: topicId,
      created_at: new Date().toISOString(),
      saveStatus: 'saving'
    })
    return persist(pending.value[pending.value.length - 1])
  }

  function retry(id: number): Promise<boolean> {
    return persist(pending.value.find(r => r.id === id)!)
  }

  return { pending, lastSaved, save, retry, discard }
})
