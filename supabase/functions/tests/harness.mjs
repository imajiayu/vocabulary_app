/**
 * 在 Node 里直接运行 Edge Function 源码的测试夹具（Node >= 22.18 自带 TypeScript 类型剥离，无需 Deno）。
 *
 * 运行：node --test 'supabase/functions/tests/*.test.mjs'
 *
 * https 依赖换成本地替身：supabase-js → 内存表（fake-supabase.mjs），deno_dom → 空壳（不测 HTML 解析）。
 */
import { registerHooks } from 'node:module'
import { state } from './fake-supabase.mjs'

export { state }

export const SERVICE_KEY = 'service-role-key'

const env = {
  SUPABASE_URL: 'http://supabase.test',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('https://esm.sh/@supabase/supabase-js@')) {
      return { url: new URL('./fake-supabase.mjs', import.meta.url).href, shortCircuit: true }
    }
    if (specifier.startsWith('https://deno.land/x/deno_dom@')) {
      const source = 'export class Element {}; export class DOMParser { parseFromString() { return null } }'
      return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

let served
globalThis.Deno = {
  env: { get: (key) => env[key] },
  serve: (handler) => { served = handler },
}

/** 加载一个 Edge Function，返回它的请求处理函数 */
export async function loadFunction(name, extraEnv = {}) {
  Object.assign(env, extraEnv)
  await import(`../${name}/index.ts`)
  return served
}

export function request(method, { token, body } = {}) {
  return new Request('http://edge.test/', {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: body && JSON.stringify(body),
  })
}

/** 距今 n 天的 UTC 日期 */
export function day(n) {
  return new Date(Date.now() + n * 86400000).toISOString().split('T')[0]
}
