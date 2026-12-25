// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import VocabPreloadSection from '../sections/VocabPreloadSection.vue'
import { courses } from '../../data/courses'

vi.mock('@/shared/composables/useAuth', () => ({
  getCurrentUserId: () => 'user-1',
  useAuth: () => ({ session: { value: null } }),
}))
vi.mock('../../composables/useCourseSource', async () => {
  const { ref } = await import('vue')
  return { useCourseSource: () => ({ selectedSource: ref('UKA'), loadSources: async () => {} }) }
})

afterEach(() => vi.unstubAllGlobals())

it('课时里用 ASCII 撇号的词，能匹配到词库中归一化后的写法', async () => {
  const stored = ['сімʼя', 'студент']
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const filter = new URL(String(input)).searchParams.get('word') ?? ''
    const queried = filter.replace(/^in\.\(|\)$/g, '').split(',').map(w => w.replace(/^"|"$/g, ''))
    const rows = stored.filter(w => queried.includes(w)).map(word => ({ word }))
    return new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } })
  })

  const wrapper = mount(VocabPreloadSection, {
    props: {
      section: {
        type: 'vocab-preload' as const,
        groups: [{ words: [
          { word: "сім'я", def: '家庭' },
          { word: 'Студент', def: '大学生' },
          { word: 'кава', def: '咖啡' },
        ] }],
      },
    },
    global: { plugins: [createPinia()], provide: { courseConfig: courses.ukrainian } },
  })
  await flushPromises()
  await vi.waitFor(() => expect(wrapper.findAll('.course-vocab-row.added').length).toBeGreaterThan(0))

  expect(wrapper.findAll('.course-vocab-row.added').map(r => r.attributes('data-word')))
    .toEqual(["сім'я", 'Студент'])
})
