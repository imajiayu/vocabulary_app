// @vitest-environment happy-dom
import { it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import type { Question } from '@/shared/types'

const speaking = vi.hoisted(() => ({
  getTopicsDirect: vi.fn(),
  getTopicLastPracticedDirect: vi.fn(),
  updateQuestionDirect: vi.fn(),
  updateTopicDirect: vi.fn(),
}))
const emptyComponent = vi.hoisted(() => ({ default: { template: '<div />' } }))

vi.mock('@/shared/api', () => ({ api: { speaking } }))
vi.mock('@/features/courses/composables/useCourseAccess', () => ({ checkCourseAccess: vi.fn() }))
vi.mock('@/features/courses/composables/useCourseConfig', () => ({ useCourseConfig: () => ({ config: {} }) }))
vi.mock('@/features/writing/composables', () => ({ createWritingContext: vi.fn() }))
vi.mock('@/features/writing/components/WritingSidebar.vue', () => emptyComponent)
vi.mock('@/features/vocabulary/index/WordIndex.vue', () => emptyComponent)
vi.mock('@/pages/WritingPage.vue', () => emptyComponent)
vi.mock('@/pages/SettingsPage.vue', () => emptyComponent)
vi.mock('@/pages/CourseIndexPage.vue', () => emptyComponent)

import HomePage from '../HomePage.vue'
import SpeakingPage from '../SpeakingPage.vue'
import QuestionItem from '@/features/speaking/components/QuestionItem.vue'
import TopicItem from '@/features/speaking/components/TopicItem.vue'

it('在侧边栏改题目或主题名后，练习区的当前题同步更新而不是被取消选中', async () => {
  // 刷新页面后当前题由 HomePage 从 localStorage 恢复，侧边栏自己并没有「选中」过它
  localStorage.setItem('activeTab', 'speaking')
  localStorage.setItem('sidebarExpanded', 'true')
  localStorage.setItem('selectedQuestion', '31')
  speaking.getTopicLastPracticedDirect.mockResolvedValue({})
  speaking.getTopicsDirect.mockResolvedValue([{
    id: 3,
    part: 2,
    title: 'Books',
    questions: [{ id: 31, question_text: 'Why do people read?', topic_id: 3, topic_title: 'Books', part: 2 }],
  }])
  speaking.updateQuestionDirect.mockResolvedValue({ id: 31, topic_id: 3, question_text: 'Why do children read?' })
  speaking.updateTopicDirect.mockResolvedValue({ id: 3, part: 2, title: 'Reading', questions: [] })

  const wrapper = mount(HomePage, {
    global: {
      plugins: [createPinia()],
      stubs: { MainNavigation: true, UserProfile: true, QuestionPractice: true, teleport: true, transition: true },
    },
  })
  const currentQuestion = () => wrapper.findComponent(SpeakingPage).props('selectQuestion') as Question | null
  await vi.waitFor(() => expect(wrapper.findComponent(QuestionItem).exists()).toBe(true))
  expect(currentQuestion()?.question_text).toBe('Why do people read?')

  await wrapper.findComponent(QuestionItem).find('[title="编辑问题"]').trigger('click')
  const questionInput = wrapper.findComponent(QuestionItem).find('textarea')
  await questionInput.setValue('Why do children read?')
  await questionInput.trigger('blur')
  await flushPromises()
  expect(currentQuestion()).toEqual({
    id: 31,
    question_text: 'Why do children read?',
    topic_id: 3,
    topic_title: 'Books',
    part: 2,
  })

  await wrapper.findComponent(TopicItem).find('[title="编辑主题"]').trigger('click')
  const topicInput = wrapper.findComponent(TopicItem).find('.inline-form input')
  await topicInput.setValue('Reading')
  await topicInput.trigger('blur')
  await flushPromises()
  expect(currentQuestion()?.topic_title).toBe('Reading')
})
