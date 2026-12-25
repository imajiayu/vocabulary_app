// 4 个 Edge Function 共用的 CORS 头与预检响应。

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

/** OPTIONS 预检统一响应 */
export function handleOptions(): Response {
  return new Response('ok', { headers: corsHeaders })
}
