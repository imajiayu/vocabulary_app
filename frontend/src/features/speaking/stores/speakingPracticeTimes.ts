// stores/speakingPracticeTimes.ts - 口语「各主题上次练习时间」跨组件树共享状态
import { defineStore } from 'pinia'
import { ref } from 'vue'

/**
 * 侧边栏（SpeakingSidebar 子树）与练习区（QuestionPractice，挂在 HomePage 另一分支）
 * 是兄弟节点、不共享 provide/inject 树，故用 Pinia store 跨模块桥接：
 *   - 侧边栏加载题库时 setAll() 灌入 { topicId: 最近一次 created_at }
 *   - 练习区录音保存确认后 markPracticed(topicId) 即时刷新对应主题时间
 * TopicItem 通过 storeToRefs 读取 topicLastPracticed 渲染。
 */
export const useSpeakingPracticeTimesStore = defineStore('speakingPracticeTimes', () => {
  const topicLastPracticed = ref<Record<number, string>>({})

  function setAll(map: Record<number, string>) {
    topicLastPracticed.value = map || {}
  }

  function markPracticed(topicId: number | undefined | null) {
    if (topicId == null) return
    topicLastPracticed.value = {
      ...topicLastPracticed.value,
      // new Date().toISOString() 已带 'Z'（UTC），与 DB 无时区时间戳的格式化逻辑兼容
      [topicId]: new Date().toISOString()
    }
  }

  function clear() {
    topicLastPracticed.value = {}
  }

  return { topicLastPracticed, setAll, markPracticed, clear }
})
