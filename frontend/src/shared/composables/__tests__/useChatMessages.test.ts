import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, nextTick } from 'vue'
import type { Word } from '@/shared/types'

interface Payload { message: string; word: string; definition: string; history: unknown[] }
interface Request { payload: Payload; reply: (response: string) => void; fail: () => void }

// 隔离依赖：不触发真实 LLM/Supabase 调用；每次提问都挂起，由用例决定何时返回
const requests = vi.hoisted(() => [] as unknown[]) as Request[]
vi.mock('@/shared/api', () => ({
  api: {
    vocabularyAssistance: {
      sendMessage: (payload: Payload) => new Promise((resolve, reject) => {
        requests.push({
          payload,
          reply: response => resolve({ response }),
          fail: () => reject(new Error('network')),
        })
      }),
    },
  },
}))

vi.mock('@/shared/composables/useSettings', () => ({
  useSettings: () => ({
    settings: ref({}),
    loadSettings: vi.fn(async () => {}),
  }),
}))

import { useChatMessages } from '../useChatMessages'

function makeWord(id: number, word: string): Word {
  return { id, word, definition: { definitions: [`${word} 的释义`] } } as unknown as Word
}

const flush = () => new Promise(resolve => setTimeout(resolve))

beforeEach(() => {
  requests.length = 0
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('useChatMessages — 单次复习会话内按单词保留聊天', () => {
  it('错题模式下同一单词被反复遍历时应恢复其聊天记录', async () => {
    const currentWord = ref<Word | null>(makeWord(1, 'apple'))
    const { messages } = useChatMessages(currentWord, ref(true))

    // 在单词 1 上产生一段对话
    messages.value.push({ role: 'user', content: 'hi' })
    messages.value.push({ role: 'assistant', content: 'hello' })

    // 切到单词 2：单词 1 的对话应被暂存，当前清空
    currentWord.value = makeWord(2, 'banana')
    await nextTick()
    expect(messages.value).toEqual([])

    // 再次复习到单词 1：聊天记录应被恢复
    currentWord.value = makeWord(1, 'apple')
    await nextTick()
    expect(messages.value).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ])
  })

  it('不同单词的聊天记录互不串扰', async () => {
    const currentWord = ref<Word | null>(makeWord(1, 'apple'))
    const { messages } = useChatMessages(currentWord, ref(true))

    messages.value.push({ role: 'user', content: 'on-1' })

    currentWord.value = makeWord(2, 'banana')
    await nextTick()
    messages.value.push({ role: 'user', content: 'on-2' })

    currentWord.value = makeWord(1, 'apple')
    await nextTick()
    expect(messages.value).toEqual([{ role: 'user', content: 'on-1' }])

    currentWord.value = makeWord(2, 'banana')
    await nextTick()
    expect(messages.value).toEqual([{ role: 'user', content: 'on-2' }])
  })
})

describe('useChatMessages — 回复归属', () => {
  const setup = () => {
    const currentWord = ref<Word | null>(makeWord(1, 'apple'))
    const chat = useChatMessages(currentWord, ref(true))
    const ask = async (question: string) => {
      chat.userInput.value = question
      void chat.sendMessage()
      await flush()
    }
    const switchTo = async (word: Word | null) => {
      currentWord.value = word
      await nextTick()
    }
    return { ...chat, ask, switchTo }
  }

  it('等待回复期间切词，回复仍落在提问的那个词下', async () => {
    const { messages, ask, switchTo } = setup()
    await ask('怎么用？')
    await switchTo(makeWord(2, 'banana'))
    requests[0].reply('apple 的用法')
    await flush()
    expect(messages.value).toEqual([])

    await switchTo(makeWord(1, 'apple'))
    expect(messages.value).toEqual([
      { role: 'user', content: '怎么用？' },
      { role: 'assistant', content: 'apple 的用法' },
    ])
  })

  it('等待回复期间切词后请求失败，错误提示也落在提问的那个词下', async () => {
    const { messages, ask, switchTo } = setup()
    await ask('怎么用？')
    await switchTo(makeWord(2, 'banana'))
    requests[0].fail()
    await flush()
    expect(messages.value).toEqual([])
    await switchTo(makeWord(1, 'apple'))
    expect(messages.value).toHaveLength(2)
  })

  it('刚发送就切词，提问的仍是原来的词', async () => {
    const { userInput, sendMessage, switchTo } = setup()
    userInput.value = '怎么用？'
    void sendMessage()
    await switchTo(makeWord(2, 'banana'))
    await flush()
    expect(requests[0].payload).toMatchObject({ word: 'apple', definition: 'apple 的释义' })
  })

  it('一个词在等待回复时，其他词可以独立提问', async () => {
    const { messages, isLoading, ask, switchTo } = setup()
    await ask('apple 问题')
    expect(isLoading.value).toBe(true)

    await switchTo(makeWord(2, 'banana'))
    expect(isLoading.value).toBe(false)
    await ask('banana 问题')
    requests[1].reply('banana 回答')
    await flush()
    expect(isLoading.value).toBe(false)
    expect(messages.value.map(m => m.content)).toEqual(['banana 问题', 'banana 回答'])

    await switchTo(makeWord(1, 'apple'))
    expect(isLoading.value).toBe(true)
  })

  it('追问时带上当前词此前的对话，不含失败的那一轮', async () => {
    const { ask } = setup()
    await ask('第一问')
    requests[0].reply('第一答')
    await flush()
    await ask('失败的提问')
    requests[1].fail()
    await flush()
    await ask('追问')
    expect(requests[0].payload.history).toEqual([])
    expect(requests[2].payload.history).toEqual([
      { role: 'user', content: '第一问' },
      { role: 'assistant', content: '第一答' },
    ])
  })
})
