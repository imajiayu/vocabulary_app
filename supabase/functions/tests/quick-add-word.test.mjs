import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { loadFunction, request, state } from './harness.mjs'

const handler = await loadFunction('quick-add-word', {
  QUICK_ADD_USERS: JSON.stringify({ key: { user_id: 'u1', default_source: 'IELTS' } }),
})
const add = (body) => handler(request('POST', { token: 'key', body }))

function configure(sources) {
  state.tables = { user_config: [{ user_id: 'u1', config: sources ? { sources } : {} }], words: [] }
}

beforeEach(() => {
  state.errors = {}
  configure({ customSources: { IELTS: 'en', Ukrainian: 'uk' }, sourceOrder: ['Ukrainian', 'IELTS'] })
  globalThis.fetch = async () => Response.json({ success: false })
})

test('来源已不存在：拒绝并列出可用来源，不写入单词', async () => {
  const res = await add({ word: 'apple', source: 'GRE' })
  assert.equal(res.status, 400)
  const { success, message } = await res.json()
  assert.equal(success, false)
  for (const name of ['GRE', 'Ukrainian', 'IELTS']) assert.match(message, new RegExp(name))
  assert.deepEqual(state.tables.words, [])
})

test('默认来源已失效：报错，而不是静默改投其他来源', async () => {
  configure({ customSources: { Ukrainian: 'uk' }, sourceOrder: ['Ukrainian'] })
  const res = await add({ word: 'apple' })
  assert.equal(res.status, 400)
  assert.deepEqual(state.tables.words, [])
})

test('读取配置失败：返回 500，不按英语误存', async () => {
  state.errors = { user_config: { message: 'connection reset' } }
  const res = await add({ word: "п'ять", source: 'Ukrainian' })
  assert.equal(res.status, 500)
  assert.deepEqual(state.tables.words, [])
})

test('新用户的空配置沿用默认来源 IELTS', async () => {
  configure(null)
  assert.equal((await add({ word: 'apple' })).status, 200)
  assert.equal(state.tables.words[0].source, 'IELTS')

  const res = await handler(request('GET', { token: 'key' }))
  assert.deepEqual((await res.json()).sources, ['IELTS'])
})

test('按来源语言规范化撇号', async () => {
  assert.equal((await add({ word: "П'ять", source: 'Ukrainian' })).status, 200)
  assert.equal(state.tables.words[0].word, 'пʼять')
})
