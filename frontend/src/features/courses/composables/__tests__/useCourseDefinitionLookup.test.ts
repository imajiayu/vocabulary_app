import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const INDEX = { 'книга': '书', 'сімʼя': '家庭' }

let lookup: typeof import('../useCourseDefinitionLookup')
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(async () => {
  vi.resetModules()
  lookup = await import('../useCourseDefinitionLookup')
  fetchMock = vi.fn(async () => new Response(JSON.stringify(INDEX)))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

it('预热与查询只请求一次索引文件', async () => {
  lookup.prefetchCourseDefinitions('uk')
  expect(await lookup.lookupCourseDefinition(' Книга ', 'uk')).toBe('书')
  expect(await lookup.lookupCourseDefinition("сім'я", 'uk')).toBe('家庭')
  expect(await lookup.lookupCourseDefinition('constructor', 'uk')).toBeUndefined()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('加载失败不缓存，下次查询重新请求', async () => {
  fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  lookup.prefetchCourseDefinitions('uk')
  await new Promise(resolve => setTimeout(resolve))
  expect(await lookup.lookupCourseDefinition('книга', 'uk')).toBe('书')

  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('没有课程的语言不发请求', async () => {
  expect(await lookup.lookupCourseDefinition('book', 'en')).toBeUndefined()
  expect(fetchMock).not.toHaveBeenCalled()
})
