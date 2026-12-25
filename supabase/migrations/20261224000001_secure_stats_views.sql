-- 安全修复：统计视图绕过 RLS（严重）
--
-- 问题：public 下 12 个视图都由 postgres（BYPASSRLS）拥有，且未开 security_invoker，
-- 查询视图时按"属主"而非"调用者"做权限检查 —— words / words_relations 上的 RLS 完全不生效。
-- 叠加 Supabase 默认授权（anon / authenticated 对 public 所有关系有全部权限）：
--   1. 任何人拿前端 bundle 里公开的 anon key、无需登录，即可经视图读到所有用户的学习数据；
--   2. stats_words_raw 是单表简单视图，PostgreSQL 视其为可自动更新视图，
--      同样无需登录就能经它 UPDATE / DELETE words 表的任意行。
--
-- 修复：
--   1. security_invoker = on：视图按调用者身份执行，基表 RLS 重新生效；
--   2. 收回 anon 的全部权限、收回 authenticated 的写权限（视图只用于读统计）。
--
-- 对前端无影响：shared/api/stats.ts 始终以登录用户身份查询，并自带 user_id 过滤。
--
-- ⚠️ 之后若用 CREATE OR REPLACE VIEW 改这些视图，必须带上 WITH (security_invoker = on)：
--    CREATE OR REPLACE 会用新的选项列表整体替换旧的，不写就等于把漏洞改回来。

DO $$
DECLARE
  v TEXT;
BEGIN
  FOREACH v IN ARRAY ARRAY[
    'stats_words_raw',
    'stats_next_review_distribution',
    'stats_spell_next_review_distribution',
    'stats_elapsed_time_distribution',
    'stats_review_count_distribution',
    'stats_interval_distribution',
    'stats_added_date_distribution',
    'stats_mastered_overview',
    'stats_daily_activity',
    'stats_hourly_distribution',
    'word_source_stats',
    'relation_stats'
  ] LOOP
    EXECUTE format('ALTER VIEW public.%I SET (security_invoker = on)', v);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', v);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', v);
  END LOOP;
END $$;
