import { test } from 'node:test'
import assert from 'node:assert/strict'
import { day, loadFunction, request, state } from './harness.mjs'

const handler = await loadFunction('adjust-max-prep-days')

test('缩短准备期只收敛超出上限的字段，不推迟已到期 / 即将到期的词', async () => {
  const word = (id, interval, next_review, extra = {}) => ({
    id, user_id: 'u1', source: 'IELTS', stop_review: 0, stop_spell: 0,
    interval, next_review, spell_next_review: null, ...extra,
  })
  state.users = { jwt: 'u1' }
  state.tables = {
    words: [
      word('逾期', 80, day(-3)),
      word('今天到期', 80, day(0)),
      word('两天后到期', 80, day(2)),
      word('超远期', 80, day(80)),
      word('间隔未超但日期超出', 30, day(60)),
      word('拼写超出', 10, day(5), { spell_next_review: day(70) }),
      word('已停止复习', 80, day(80), { stop_review: 1 }),
      word('其他来源', 80, day(80), { source: 'GRE' }),
    ],
  }

  const res = await handler(request('POST', { token: 'jwt', body: { maxPrepDays: 45, source: 'IELTS' } }))

  assert.equal(res.status, 200)
  assert.deepEqual(
    state.tables.words.map((w) => [w.id, w.interval, w.next_review, w.spell_next_review]),
    [
      ['逾期', 45, day(-3), null],
      ['今天到期', 45, day(0), null],
      ['两天后到期', 45, day(2), null],
      ['超远期', 45, day(45), null],
      ['间隔未超但日期超出', 30, day(45), null],
      ['拼写超出', 10, day(5), day(45)],
      ['已停止复习', 80, day(80), null],
      ['其他来源', 80, day(80), null],
    ],
  )
  assert.deepEqual((await res.json()).affected, { interval: 4, next_review: 2, spell_next_review: 1 })
})
