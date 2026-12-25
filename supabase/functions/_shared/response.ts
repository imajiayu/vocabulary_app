// JSON 响应封装：统一附加 CORS 头 + Content-Type。

import { corsHeaders } from './cors.ts'

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
