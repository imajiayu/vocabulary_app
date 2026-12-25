// 函数内用户鉴权 + service-role 客户端（网关 verify_jwt 已关闭，由各函数内 getUser 验证）。

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.95.2'
import { json } from './response.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

/**
 * 用请求里的 Authorization 头验证用户。
 * 成功返回 `{ user }`；失败返回 401 Response —— 调用方 `if (x instanceof Response) return x`。
 */
export async function authenticateUser(
  req: Request,
): Promise<{ user: { id: string } } | Response> {
  const authClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: req.headers.get('Authorization')! } },
  })
  const { data: { user }, error } = await authClient.auth.getUser()
  if (error || !user) {
    return json({ success: false, error: 'Unauthorized' }, 401)
  }
  return { user }
}

/**
 * 验证调用方是登录用户，或带 service role key 的内部调用（quick-add-word → fetch-definition）。
 * 通过返回 null；失败返回 401 Response。
 */
export async function authorizeUserOrService(req: Request): Promise<Response | null> {
  if (req.headers.get('Authorization') === `Bearer ${SERVICE_KEY}`) return null
  const auth = await authenticateUser(req)
  return auth instanceof Response ? auth : null
}

/** service-role 客户端（绕过 RLS 执行批量/级联操作） */
export function createServiceClient() {
  return createClient(SUPABASE_URL, SERVICE_KEY)
}
