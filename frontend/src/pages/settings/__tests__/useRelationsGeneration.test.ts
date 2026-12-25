/**
 * 生成状态机与进度流（SSE）的配合：断流后不能停在「运行中」，排队中的任务算进行中。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GenerationTaskStatus } from '@/shared/api/relations'

const relations = vi.hoisted(() => ({
  getStatsDirect: vi.fn(),
  getGenerationStatus: vi.fn(),
  createProgressStream: vi.fn(),
  startGeneration: vi.fn(),
}))
vi.mock('@/shared/api', () => ({ api: { relations } }))

import { useRelationsGeneration } from '../useRelationsGeneration'

class FakeEventSource {
  static CLOSED = 2
  readyState = 1
  private listeners: Record<string, (e: Event) => void> = {}
  addEventListener(type: string, fn: (e: Event) => void) { this.listeners[type] = fn }
  close() { this.readyState = FakeEventSource.CLOSED }
  emit(type: string, data: unknown) { this.listeners[type](new MessageEvent(type, { data: JSON.stringify(data) })) }
  /** 浏览器放弃重连（如重连时 token 已过期返回 401） */
  fail() { this.close(); this.listeners.error(new Event('error')) }
}

const status = (s: GenerationTaskStatus['status'], extra: Partial<GenerationTaskStatus> = {}): GenerationTaskStatus =>
  ({ status: s, processed: 0, total: 10, found: 0, saved: 0, skipped: 0, save_errors: 0, ...extra })
const flush = () => new Promise((resolve) => setTimeout(resolve))

let streams: FakeEventSource[]
let showToast: ReturnType<typeof vi.fn<(message: string) => void>>

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('EventSource', FakeEventSource)
  streams = []
  showToast = vi.fn()
  relations.getStatsDirect.mockResolvedValue({ total: 0 })
  relations.createProgressStream.mockImplementation(async () => {
    streams.push(new FakeEventSource())
    return streams[streams.length - 1]
  })
})

async function startSynonym() {
  const generation = useRelationsGeneration(showToast)
  await generation.handleGenerate('synonym')
  await flush()
  return generation
}

describe('进度流断开后与服务端对账', () => {
  it('空闲超时断开但任务仍在跑：重连并继续接收进度', async () => {
    const g = await startSynonym()
    relations.getGenerationStatus.mockResolvedValue({ synonym: status('running', { processed: 3 }) })

    streams[0].emit('done', { message: 'idle timeout' })
    await flush()

    expect(g.generationStatus.value.synonym.processed).toBe(3)
    expect(streams).toHaveLength(2)
    streams[1].emit('completed', { relation_type: 'synonym', ...status('completed', { saved: 7 }) })
    expect(g.hasResult('synonym')).toBe(true)
  })

  it('断开期间任务已完成：显示结果并刷新统计，不再重连', async () => {
    const g = await startSynonym()
    relations.getGenerationStatus.mockResolvedValue({ synonym: status('completed', { saved: 7 }) })

    streams[0].emit('done', { message: 'idle timeout' })
    await flush()

    expect(g.isRunning('synonym')).toBe(false)
    expect(g.generationStatus.value.synonym.saved).toBe(7)
    expect(relations.getStatsDirect).toHaveBeenCalled()
    expect(streams).toHaveLength(1)
  })

  it('后端重启丢失任务：退出运行中并提示重新生成', async () => {
    const g = await startSynonym()
    relations.getGenerationStatus.mockResolvedValue({ synonym: { status: 'idle' } })

    streams[0].emit('done', { message: 'no active tasks' })
    await flush()

    expect(g.isRunning('synonym')).toBe(false)
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('同义词'))
  })

  it('浏览器放弃重连时同样对账', async () => {
    const g = await startSynonym()
    relations.getGenerationStatus.mockResolvedValue({ synonym: status('running') })

    streams[0].fail()
    await flush()

    expect(g.isRunning('synonym')).toBe(true)
    expect(streams).toHaveLength(2)
  })

  it('任务都已结束时的正常断开不发请求', async () => {
    await startSynonym()
    streams[0].emit('completed', { relation_type: 'synonym', ...status('completed') })
    streams[0].emit('done', { message: 'no active tasks' })
    await flush()

    expect(relations.getGenerationStatus).not.toHaveBeenCalled()
  })
})

describe('任务状态', () => {
  it('排队中算进行中，并与 0% 区分显示', async () => {
    const g = await startSynonym()
    streams[0].emit('progress', { synonym: status('queued', { total: 0 }) })

    expect(g.isRunning('synonym')).toBe(true)
    expect(g.progressLabel('synonym')).toBe('排队中')

    streams[0].emit('progress', { synonym: status('running', { processed: 5 }) })
    expect(g.progressLabel('synonym')).toBe('50%')
  })

  it('进入设置页时只有排队中的任务也会接上进度流', async () => {
    relations.getGenerationStatus.mockResolvedValue({ topic: status('queued', { total: 0 }) })
    await useRelationsGeneration(showToast).initGenerationStatus()
    await flush()
    expect(streams).toHaveLength(1)
  })

  it('有批次保存失败：提示重新生成', async () => {
    await startSynonym()
    streams[0].emit('completed', { relation_type: 'synonym', ...status('completed', { save_errors: 2 }) })
    expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/同义词.*2 批.*重新生成/))
  })

  it('建连时服务端重放的旧终态不会让已收起的结果再次出现', async () => {
    const g = await startSynonym()
    streams[0].emit('completed', { relation_type: 'topic', ...status('completed', { save_errors: 1 }) })
    expect(g.hasResult('topic')).toBeFalsy()
    expect(showToast).not.toHaveBeenCalled()
  })
})
