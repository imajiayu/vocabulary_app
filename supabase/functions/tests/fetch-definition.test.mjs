import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { loadFunction, request, SERVICE_KEY, state } from './harness.mjs'

const handler = await loadFunction('fetch-definition')

let upstreamCalls
beforeEach(() => {
  state.users = { jwt: 'u1' }
  upstreamCalls = 0
  globalThis.fetch = async () => { upstreamCalls++; return new Response('<html></html>') }
})

for (const [label, token] of [['没有 Authorization', undefined], ['只带公开的 anon key', 'anon-key']]) {
  test(`${label}：拒绝且不访问上游词典`, async () => {
    const res = await handler(request('POST', { token, body: { word: 'apple' } }))
    assert.equal(res.status, 401)
    assert.equal(upstreamCalls, 0)
  })
}

for (const [label, token] of [['登录用户', 'jwt'], ['quick-add-word 的 service role key', SERVICE_KEY]]) {
  test(`${label}：放行`, async () => {
    const res = await handler(request('POST', { token, body: { word: 'apple' } }))
    assert.equal(res.status, 200)
    assert.equal(upstreamCalls, 1)
  })
}
