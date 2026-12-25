# Database Schema

*IELTS Vocabulary App — Supabase PostgreSQL*

## Overview

| Category | Count |
|----------|-------|
| Enum Types | 1 |
| Functions | 9 |
| Triggers | 5 |
| Tables | 15 |
| Views | 12 |
| Storage Buckets | 2 |
| Edge Functions | 4 |

---

## Enum Types

### relation_type_enum

```sql
CREATE TYPE relation_type_enum AS ENUM ('synonym', 'antonym', 'root', 'confused', 'topic');
```

---

## Functions

### update_updated_at()

Trigger function that sets `updated_at = now()` before UPDATE. Used by `user_config`.

```sql
CREATE OR REPLACE FUNCTION public.update_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;
```

### get_daily_spell_loads(p_source, p_days_ahead)

Returns daily spelling review load for the next N days (default 45). Used by frontend load balancer for spelling schedule distribution.

```sql
CREATE OR REPLACE FUNCTION get_daily_spell_loads(
  p_source TEXT, p_days_ahead INT DEFAULT 45
) RETURNS TABLE(day_offset INT, review_count BIGINT) AS $$
  SELECT (spell_next_review - CURRENT_DATE)::INT AS day_offset, COUNT(*) AS review_count
  FROM words
  WHERE user_id = auth.uid() AND source = p_source AND stop_spell = 0
    AND spell_next_review BETWEEN CURRENT_DATE + 1 AND CURRENT_DATE + p_days_ahead
  GROUP BY spell_next_review ORDER BY day_offset;
$$ LANGUAGE sql STABLE SECURITY INVOKER;
```

### get_daily_review_loads(p_source, p_days_ahead)

Returns daily review load for the next N days (default 45). DB 端 GROUP BY 聚合，替代前端传输上万行原始数据；用于复习计划的负荷均衡。

```sql
CREATE OR REPLACE FUNCTION get_daily_review_loads(
  p_source TEXT, p_days_ahead INT DEFAULT 45
) RETURNS TABLE(day_offset INT, review_count BIGINT) AS $$
  SELECT (next_review - CURRENT_DATE)::INT AS day_offset, COUNT(*) AS review_count
  FROM words
  WHERE user_id = auth.uid() AND source = p_source AND stop_review = 0
    AND next_review BETWEEN CURRENT_DATE + 1 AND CURRENT_DATE + p_days_ahead
  GROUP BY next_review ORDER BY day_offset;
$$ LANGUAGE sql STABLE SECURITY INVOKER;
```

### handle_new_user()

Trigger function that auto-creates a `user_config` row for new users. Prevents Edge Functions from failing on `.single()` when no config row exists.

```sql
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public AS $$
BEGIN
  INSERT INTO public.user_config (user_id, config)
  VALUES (NEW.id, '{}'::jsonb)
  ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END;
$$;
```

**Trigger:** `on_auth_user_created` AFTER INSERT ON `auth.users` → `handle_new_user()`

### delete_words_cascade(p_word_ids)

Transactional cascade delete of words and all associated data (relations, generation logs). Uses `auth.uid()` for RLS safety.

```sql
CREATE OR REPLACE FUNCTION delete_words_cascade(p_word_ids INT[])
RETURNS void AS $$
  -- Deletes words_relations, relation_generation_log, then words
  -- All scoped to auth.uid()
$$ LANGUAGE plpgsql SECURITY INVOKER;
```

### delete_source_cascade(p_user_id, p_source)

在一个事务里删除某来源的全部单词（含关系与生成日志，显式删除）与复习进度，返回删除数量。由 Edge Function `delete-source` 以 service role 调用（迁移 `20260613000002`；**必须先执行迁移再部署函数**）。`SECURITY INVOKER`：普通用户直接调用时受 RLS 约束，只能删自己的数据。

### batch_reschedule_review(p_word_ids, p_dates) / batch_reschedule_spell(p_word_ids, p_dates)

Bulk update review/spelling dates via UNNEST array alignment. Only modifies `next_review` / `spell_next_review`, does not touch SM-2 parameters or spell_strength.

```sql
CREATE OR REPLACE FUNCTION batch_reschedule_review(p_word_ids INT[], p_dates DATE[])
RETURNS VOID AS $$
  UPDATE words w SET next_review = u.new_date
  FROM UNNEST(p_word_ids, p_dates) AS u(wid, new_date)
  WHERE w.id = u.wid AND w.user_id = auth.uid();
$$ LANGUAGE sql VOLATILE SECURITY INVOKER;
```

### get_words_fingerprint()

Returns `(word_count, max_updated_at)` for the current user's words — 前端缓存指纹，用于 reconcile 时判断本地词库缓存是否需要增量/全量重拉。

```sql
CREATE OR REPLACE FUNCTION public.get_words_fingerprint()
RETURNS TABLE (word_count bigint, max_updated_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER AS $$
  SELECT count(*)::bigint, max(updated_at) FROM words WHERE user_id = auth.uid();
$$;
```

> **触发器**：`update_updated_at()` 被 4 个表的 BEFORE UPDATE 触发器复用——`trg_user_config_updated_at`、`trg_course_progress_updated_at`、`trg_ai_review_sessions_updated_at`、`trg_words_updated_at`；另有 `on_auth_user_created`（auth.users → handle_new_user）。共 5 个触发器。

---

## Tables

### words

SM-2 spaced repetition vocabulary.

| Column | Type | Nullable | Default | Description |
|--------|------|----------|---------|-------------|
| id | serial | NO | auto | Primary key |
| user_id | uuid | NO | — | User identifier (Supabase Auth UUID) |
| word | varchar | NO | — | The vocabulary word |
| definition | varchar | YES | — | JSON: phonetic, definitions, examples |
| date_added | date | YES | — | Date word was added |
| remember_count | integer | YES | — | Times remembered |
| forget_count | integer | YES | — | Times forgotten |
| last_review | date | YES | — | Last review date (remember or forget) |
| stop_review | integer | YES | — | 1 = mastered, excluded from review |
| stop_spell | integer | YES | 0 | 1 = excluded from spelling queue |
| next_review | date | YES | — | Next review date (SM-2) |
| interval | integer | YES | — | Review interval in days (SM-2) |
| repetition | integer | YES | — | Successful repetitions (SM-2) |
| ease_factor | double precision | YES | — | Difficulty factor (SM-2) |
| last_score | integer | YES | — | Last review score |
| avg_elapsed_time | integer | YES | — | Average response time (ms) |
| lapse | integer | YES | — | Lapse counter |
| spell_strength | double precision | YES | — | Spelling strength (0-5) |
| spell_next_review | date | YES | — | Next spelling review date |
| last_spell | date | YES | — | Last spelling review date |
| source | varchar(20) | NO | — | Word source (IELTS, GRE, etc.) |

**Constraints:** PK `id`, UNIQUE `(word, user_id)`（`unique_word_per_user`：同一用户的同一个词只能存在一条，与 source 无关）

**Indexes:**
- `idx_words_user_id` ON (user_id)
- `idx_words_review_queue` ON (user_id, stop_review, next_review) WHERE stop_review = 0
- `idx_words_spell_queue` ON (user_id, stop_spell, spell_next_review) WHERE stop_spell = 0

---

### words_relations

Bidirectional word relationships (synonym, antonym, root, confused, topic).

| Column | Type | Nullable | Default |
|--------|------|----------|---------|
| id | serial | NO | auto |
| user_id | uuid | NO | — |
| word_id | integer | NO | — |
| related_word_id | integer | NO | — |
| relation_type | relation_type_enum | NO | — |
| confidence | double precision | YES | — |

**Constraints:** PK `id`, FK `word_id → words.id`, FK `related_word_id → words.id`, UNIQUE `(word_id, related_word_id, relation_type)`

**Indexes:** `idx_words_relations_user_id` ON (user_id), `idx_words_relations_user_type` ON (user_id, relation_type), `idx_words_relations_related_word` ON (related_word_id)

> 线上库里 `word_id` / `related_word_id` 的外键没有 `ON DELETE CASCADE`（`relation_generation_log.word_id` 同样），与 baseline 不一致。删除单词前必须先显式删除这两张表里的行。

---

### current_progress

Learning session progress per user (one row per user). Frontend direct access for progress restore.

| Column | Type | Nullable | Default |
|--------|------|----------|---------|
| id | serial | NO | auto |
| user_id | uuid | NO | — |
| mode | varchar(30) | YES | — |
| source | varchar(20) | YES | — |
| shuffle | boolean | YES | — |
| word_ids_snapshot | text | YES | — |
| current_index | integer | YES | — |
| initial_lapse_count | integer | YES | — |
| initial_lapse_word_count | integer | YES | — |

**Constraints:** PK `id`, UNIQUE `(user_id)`

---

### user_config

User configuration stored as JSONB (one row per user).

| Column | Type | Nullable | Default |
|--------|------|----------|---------|
| id | serial | NO | auto |
| user_id | uuid | NO | — |
| config | jsonb | YES | — |
| updated_at | timestamp | YES | CURRENT_TIMESTAMP |

**Constraints:** PK `id`, UNIQUE `(user_id)`

**Trigger:** `trg_user_config_updated_at` BEFORE UPDATE → `update_updated_at()`

---

### relation_generation_log

AI relation generation progress tracking.

| Column | Type | Nullable | Default |
|--------|------|----------|---------|
| id | serial | NO | auto |
| user_id | uuid | NO | — |
| word_id | integer | NO | — |
| relation_type | relation_type_enum | NO | — |
| processed_at | timestamp | NO | — |
| found_count | integer | YES | — |

**Constraints:** PK `id`, FK `word_id → words.id`, UNIQUE `(word_id, relation_type)`

**Indexes:** `idx_relation_generation_log_user_id` ON (user_id), `idx_relation_generation_log_user_type` ON (user_id, relation_type)

---

### speaking_topics

IELTS speaking practice topics (Part 1 & Part 2).

| Column | Type | Nullable | Default |
|--------|------|----------|---------|
| id | serial | NO | auto |
| user_id | uuid | NO | — |
| part | integer | NO | — |
| title | varchar(200) | NO | — |

**Constraints:** PK `id`, UNIQUE `(user_id, part, title)`

**Indexes:** `idx_speaking_topics_user_id` ON (user_id)

---

### speaking_questions

Questions within speaking topics.

| Column | Type | Nullable | Default |
|--------|------|----------|---------|
| id | serial | NO | auto |
| user_id | uuid | NO | — |
| topic_id | integer | NO | — |
| question_text | text | NO | — |

**Constraints:** PK `id`, FK `topic_id → speaking_topics.id ON DELETE CASCADE`

**Indexes:** `idx_speaking_questions_user_id` ON (user_id)

---

### speaking_records

User practice recordings with AI feedback.

| Column | Type | Nullable | Default |
|--------|------|----------|---------|
| id | serial | NO | auto |
| user_id | uuid | NO | — |
| question_id | integer | NO | — |
| user_answer | text | YES | — |
| audio_file | varchar(255) | YES | — |
| ai_feedback | text | YES | — |
| score | numeric(3,1) | YES | — |
| created_at | timestamp | YES | CURRENT_TIMESTAMP |

**Constraints:** PK `id`, FK `question_id → speaking_questions.id ON DELETE CASCADE`

**Indexes:** `idx_speaking_records_user_id` ON (user_id)

---

### writing_folders

Writing practice folders for organizing prompts.

| Column | Type | Nullable | Default |
|--------|------|----------|---------|
| id | serial | NO | auto |
| user_id | uuid | NO | — |
| name | varchar(100) | NO | — |
| sort_order | integer | YES | 0 |
| created_at | timestamptz | YES | now() |

**Constraints:** PK `id`, UNIQUE `(user_id, name)`

**Indexes:** `idx_writing_folders_user` ON (user_id)

---

### writing_prompts

IELTS writing task prompts (Task 1 or Task 2).

| Column | Type | Nullable | Default |
|--------|------|----------|---------|
| id | serial | NO | auto |
| user_id | uuid | NO | — |
| folder_id | integer | YES | — |
| task_type | integer | NO | — |
| prompt_text | text | NO | — |
| image_url | text | YES | — |
| sort_order | integer | YES | 0 |
| created_at | timestamptz | YES | now() |

**Constraints:** PK `id`, FK `folder_id → writing_folders.id ON DELETE SET NULL`, CHECK `task_type IN (1, 2)`

**Indexes:** `idx_writing_prompts_user` ON (user_id), `idx_writing_prompts_folder` ON (user_id, folder_id)

---

### writing_sessions

Individual writing practice sessions with multi-phase workflow.

| Column | Type | Nullable | Default | Description |
|--------|------|----------|---------|-------------|
| id | serial | NO | auto | Primary key |
| user_id | uuid | NO | — | User identifier (Supabase Auth UUID) |
| prompt_id | integer | YES | — | Reference to prompt |
| time_limit | integer | NO | — | Time limit in seconds |
| time_spent | integer | YES | — | Actual time spent (seconds) |
| status | varchar(20) | YES | 'writing' | Workflow phase |
| notes | text | YES | — | User notes |
| created_at | timestamptz | YES | now() | Creation timestamp |
| completed_at | timestamptz | YES | — | Completion timestamp |
| outline | text | YES | — | Planning outline |
| draft_content | text | YES | — | Draft essay |
| final_content | text | YES | — | Revised final essay |
| feedback | jsonb | YES | — | AI feedback JSON |
| scores | jsonb | YES | — | AI scoring JSON |
| word_count | integer | YES | — | Word count |

**Constraints:** PK `id`, FK `prompt_id → writing_prompts.id ON DELETE SET NULL`, CHECK `status IN ('outline', 'writing', 'feedback', 'revision', 'completed')`

**Indexes:** `idx_writing_sessions_user` ON (user_id), `idx_writing_sessions_status` ON (user_id, status), `idx_writing_sessions_prompt` ON (prompt_id)

---

### review_history

Per-review event log for trend analysis and statistics. Written fire-and-forget from frontend on each review/spelling submission.

| Column | Type | Nullable | Default | Description |
|--------|------|----------|---------|-------------|
| id | bigserial | NO | auto | Primary key |
| user_id | uuid | NO | — | User identifier (Supabase Auth UUID) |
| word_id | integer | NO | — | FK → words.id |
| reviewed_at | timestamptz | NO | NOW() | When the review happened |
| score | integer | YES | — | Review score (1-5) |
| remembered | boolean | NO | — | Whether the word was remembered |
| elapsed_time | integer | YES | — | Response time (seconds) |
| mode | varchar(10) | NO | — | 'review' or 'spelling' |
| source | varchar(20) | NO | — | Word source (IELTS, GRE, etc.) |

**Constraints:** PK `id`, FK `word_id → words.id ON DELETE CASCADE`, FK `user_id → auth.users(id) ON DELETE CASCADE`, CHECK `score >= 1 AND score <= 5`, CHECK `mode IN ('review', 'spelling')`

**Indexes:** `idx_review_history_user_date` ON (user_id, reviewed_at), `idx_review_history_word` ON (word_id)

**RLS Policies:**

| Policy | Operation | Rule |
|--------|-----------|------|
| Users can read own review history | SELECT | `auth.uid() = user_id` |
| Users can insert own review history | INSERT | `auth.uid() = user_id` |

---

### ai_prompt_cache

Shared cache for AI vocabulary assistant responses. No `user_id` — all authenticated users share the same cache. Entries are immutable (no UPDATE/DELETE policies).

| Column | Type | Nullable | Default | Description |
|--------|------|----------|---------|-------------|
| id | serial | NO | auto | Primary key |
| word | varchar | NO | — | Normalized word (lowercase, trimmed) |
| prompt_type | varchar(20) | NO | — | collocation / sentence / memory / synonym_antonym |
| response | text | NO | — | Cached DeepSeek response |
| created_by | uuid | YES | — | FK → auth.users(id), inserting user |
| created_at | timestamptz | NO | NOW() | Creation timestamp |

**Constraints:** PK `id`, UNIQUE `(word, prompt_type)`

**Indexes:** `idx_ai_prompt_cache_word` ON (word)

**RLS Policies:**

| Policy | Operation | Rule |
|--------|-----------|------|
| anyone_can_read | SELECT | `true` (all authenticated users) |
| insert_with_owner | INSERT | `created_by = auth.uid()` |

---

### course_progress

Course completion checkbox progress (cross-device sync).

```sql
CREATE TABLE course_progress (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  course text NOT NULL,
  progress jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, course)
);
```

**Trigger:** `trg_course_progress_updated_at` → `update_updated_at()`

**RLS Policies:**

| Policy | Operation | Rule |
|--------|-----------|------|
| users_own_progress | ALL | `auth.uid() = user_id` |

---

### ai_review_sessions

AI 复习会话：按 UTC 日期 + source 聚合当天 `review_history` 生成的翻译练习题，避免重复生成。

| Column | Type | Notes |
|--------|------|-------|
| id | bigserial | PK |
| user_id | uuid | FK → auth.users, ON DELETE CASCADE |
| date | date | NOT NULL（UTC 日期） |
| source | varchar(20) | NOT NULL（按 source 隔离，后加列） |
| word_ids | integer[] | NOT NULL，本次会话覆盖的词 ID |
| questions | jsonb | NOT NULL，生成的题目（含 AI 批改结果） |
| created_at | timestamptz | DEFAULT now() |
| updated_at | timestamptz | DEFAULT now()，trigger 维护 |

- **UNIQUE**：`(user_id, date, source)`（原为 `(user_id, date)`，加 source 列时替换）
- **Index**：`idx_ai_review_sessions_user_date (user_id, date DESC)`
- **Trigger**：`trg_ai_review_sessions_updated_at` BEFORE UPDATE → `update_updated_at()`
- **RLS**：`users_own_ai_review_sessions` ALL `auth.uid() = user_id`

---

## Views

> 全部视图都开启 `security_invoker`，以查询者身份执行、受 `words` 等底表的 RLS 约束；`anon` 无任何权限，`authenticated` 只有 `SELECT`（`20261224000001_secure_stats_views.sql`）。
> 新建或 `CREATE OR REPLACE` 视图时必须写 `WITH (security_invoker = on)`：漏写会以属主 `postgres` 身份执行、绕过 RLS。

### stats_words_raw

Raw word data for statistics (EF, spell strength, heatmaps, accuracy). Exposes both `stop_review` and `stop_spell` flags — frontend filters by usage context (review stats use `stop_review=0`, spelling stats use `stop_spell=0`).

```sql
SELECT user_id, id, word, source, ease_factor,
    ROUND(ease_factor::numeric, 2) AS ef_rounded,
    ROUND(avg_elapsed_time::numeric) AS elapsed_time_rounded,
    next_review, spell_next_review,
    (COALESCE(remember_count, 0) + COALESCE(forget_count, 0)) AS review_count,
    spell_strength, ROUND(spell_strength::numeric, 2) AS spell_strength_rounded,
    COALESCE(repetition, 0) AS repetition, date_added,
    (COALESCE(repetition, 0) >= 3 OR spell_strength IS NOT NULL) AS spell_available,
    interval, last_score,
    COALESCE(lapse, 0) AS lapse,
    COALESCE(remember_count, 0) AS remember_count,
    COALESCE(forget_count, 0) AS forget_count,
    COALESCE(stop_review, 0) AS stop_review,
    COALESCE(stop_spell, 0) AS stop_spell
FROM words;
```

### stats_next_review_distribution

Words due for review by date.

```sql
SELECT user_id, source, next_review AS date, COUNT(*) AS count
FROM words WHERE stop_review = 0 AND next_review IS NOT NULL
GROUP BY user_id, source, next_review;
```

### stats_spell_next_review_distribution

Words due for spelling by date.

```sql
SELECT user_id, source, spell_next_review AS date, COUNT(*) AS count
FROM words WHERE stop_spell = 0 AND spell_next_review IS NOT NULL
GROUP BY user_id, source, spell_next_review;
```

### stats_elapsed_time_distribution

Words by average response time.

```sql
SELECT user_id, source, ROUND(avg_elapsed_time::numeric) AS elapsed_time, COUNT(*) AS count
FROM words WHERE stop_review = 0 AND avg_elapsed_time IS NOT NULL
GROUP BY user_id, source, ROUND(avg_elapsed_time::numeric);
```

### stats_review_count_distribution

Words by total review count.

```sql
SELECT user_id, source,
    (COALESCE(remember_count, 0) + COALESCE(forget_count, 0)) AS review_count,
    COUNT(*) AS count
FROM words WHERE stop_review = 0
GROUP BY user_id, source, (COALESCE(remember_count, 0) + COALESCE(forget_count, 0));
```

### stats_added_date_distribution

Words by date added.

```sql
SELECT user_id, source, date_added AS date, COUNT(*) AS count
FROM words WHERE stop_review = 0 AND date_added IS NOT NULL
GROUP BY user_id, source, date_added;
```

### word_source_stats

Aggregated statistics per source. Review counts use `stop_review`, spelling counts use `stop_spell`.

```sql
SELECT user_id, source,
    count(*) AS total,
    count(*) FILTER (WHERE stop_review = 1) AS remembered,
    count(*) FILTER (WHERE stop_review = 0) AS unremembered,
    count(*) FILTER (WHERE stop_review = 0 AND next_review IS NOT NULL AND next_review <= CURRENT_DATE) AS due_count,
    count(*) FILTER (WHERE stop_review = 0 AND lapse > 0) AS lapse_count,
    count(*) FILTER (WHERE stop_spell = 0 AND (repetition >= 3 OR spell_strength IS NOT NULL)) AS spelling_count,
    count(*) FILTER (WHERE stop_spell = 0 AND (repetition >= 3 OR spell_strength IS NOT NULL)
        AND (spell_next_review IS NULL OR spell_next_review <= CURRENT_DATE)) AS today_spell_count
FROM words GROUP BY user_id, source;
```

### stats_interval_distribution

Words by review interval in days (active words only).

```sql
SELECT user_id, source,
    interval, COUNT(*) AS count
FROM words WHERE stop_review = 0 AND interval IS NOT NULL
GROUP BY user_id, source, interval;
```

### stats_mastered_overview

Aggregated statistics for mastered words (stop_review = 1).

```sql
SELECT user_id, source,
    COUNT(*) AS total_mastered,
    AVG(ease_factor) AS avg_ease_factor,
    AVG(COALESCE(remember_count, 0) + COALESCE(forget_count, 0)) AS avg_review_count,
    AVG(avg_elapsed_time) AS avg_elapsed_time
FROM words WHERE stop_review = 1
GROUP BY user_id, source;
```

### stats_daily_activity

Daily review activity from review_history (timezone: UTC).

```sql
SELECT user_id, source,
    (reviewed_at AT TIME ZONE 'UTC')::date AS date,
    COUNT(*) AS total_reviews,
    COUNT(*) FILTER (WHERE remembered) AS correct,
    COUNT(*) FILTER (WHERE NOT remembered) AS incorrect,
    COUNT(*) FILTER (WHERE mode = 'review') AS review_mode_count,
    COUNT(*) FILTER (WHERE mode = 'spelling') AS spelling_mode_count
FROM review_history
GROUP BY user_id, source, (reviewed_at AT TIME ZONE 'UTC')::date;
```

### stats_hourly_distribution

Hourly review distribution from review_history (timezone: UTC).

```sql
SELECT user_id, source,
    EXTRACT(HOUR FROM reviewed_at AT TIME ZONE 'UTC')::integer AS hour,
    COUNT(*) AS count
FROM review_history
GROUP BY user_id, source, EXTRACT(HOUR FROM reviewed_at AT TIME ZONE 'UTC')::integer;
```

### relation_stats

Relation counts by type (divided by 2 for bidirectional pairs).

```sql
SELECT user_id, relation_type, count(*) / 2 AS count
FROM words_relations GROUP BY user_id, relation_type;
```

---

## Storage Buckets

| Bucket | Public | Purpose |
|--------|--------|---------|
| speaking-audios | Yes | Audio recordings for speaking practice |
| writing-images | Yes | Images for writing prompts (Task 1 charts/diagrams) |

### speaking-audios RLS Policies

Files organized by user folder: `user_{id}/recording_{timestamp}.wav`

| Policy | Operation | Rule |
|--------|-----------|------|
| Users can upload to their folder | INSERT | `bucket_id = 'speaking-audios' AND foldername[1] LIKE 'user_%'` |
| Public read access for speaking audios | SELECT | `bucket_id = 'speaking-audios'` |
| Users can delete from their folder | DELETE | `bucket_id = 'speaking-audios' AND foldername[1] LIKE 'user_%'` |

### writing-images RLS Policies

Files organized by user folder: `user_{id}/{filename}`

| Policy | Operation | Rule |
|--------|-----------|------|
| Writing images upload | INSERT | `bucket_id = 'writing-images' AND foldername[1] LIKE 'user_%'` |
| Writing images read | SELECT | `bucket_id = 'writing-images'` |
| Writing images delete | DELETE | `bucket_id = 'writing-images' AND foldername[1] LIKE 'user_%'` |

---

## Edge Functions

Located in `/supabase/functions/`. 4 个函数共用 `_shared/`（`cors.ts` / `auth.ts` / `response.ts`）：统一 CORS 头、函数内 `getUser` 鉴权 + service-role 客户端、JSON 响应封装。网关 `verify_jwt` 已关闭，鉴权在函数内完成——**部署必须带 `--no-verify-jwt`**。

### adjust-max-prep-days

When `maxPrepDays` setting decreases, adjusts words with `interval` or `next_review` exceeding the new limit.

**Endpoint:** `POST /adjust-max-prep-days`

**Authentication:** JWT Bearer token (user ID extracted from token)

**Request:** （`source` 必填——调整仅作用于该 source）
```json
{ "maxPrepDays": 30, "source": "IELTS" }
```

**Response:**
```json
{
  "success": true,
  "affected": {
    "interval": 5,
    "next_review": 3,
    "spell_next_review": 2
  }
}
```

**Logic:**
1. Words with `interval > maxPrepDays` → cap `interval` to `maxPrepDays`
2. Words with `next_review > maxDate` (`today + maxPrepDays`) → cap `next_review` to `maxDate`
3. Words with `spell_next_review > maxDate` → cap `spell_next_review` to `maxDate`

> 三步各自独立，`affected` 也是独立计数。第 1 步不能顺带改 `next_review`：interval 大只说明上次排得远，已到期或即将到期的词会因此被推迟 `maxPrepDays` 天。

---

### delete-source

Cascade deletes a vocabulary source and all associated data.

**Endpoint:** `POST /delete-source`

**Authentication:** JWT Bearer token (user ID extracted from token)

**Request:**
```json
{ "sourceName": "GRE" }
```

**Response:**
```json
{
  "success": true,
  "message": "成功删除 source 'GRE'",
  "deleted_words": 150,
  "deleted_progress": 1,
  "remaining_sources": ["IELTS"]
}
```

**Logic:**
1. Validate source exists in `user_config.config.sources.customSources`
2. Require at least 1 source remaining after deletion
3. Call `delete_source_cascade` — delete words + progress in one transaction
4. Remove source from `user_config.config.sources.customSources`
5. Remove source from `user_config.config.sources.sourceOrder`

> **顺序说明**：先删数据（步骤 3），最后才从 config 摘除 source（步骤 4-5）。中途失败时 config 仍保留该 source → UI 可见 → 可安全重试（删除幂等）。

---

### fetch-definition

CORS proxy for fetching word definitions. Supports two sources: English (有道词典 HTML 解析) and Ukrainian (Wiktionary MediaWiki API). Returns structured definition data (phonetic, definitions, examples). Does NOT bold examples — bolding is done by the frontend.

**Endpoint:** `POST /fetch-definition`

**Authentication:** 用户 JWT，或 service role key（供 `quick-add-word` 内部调用）；都不是则返回 401。抓取失败则返回 200 + `success: false`。

**Request:** （`lang` 可省略，默认英语；`uk` 走 Wiktionary）
```json
{ "word": "abandon", "lang": "en" }
```

**Response:**
```json
{
  "success": true,
  "definition": {
    "phonetic": { "us": "/əˈbændən/", "uk": "/əˈbændən/" },
    "definitions": ["vt. 遗弃；放弃", "n. 放任；狂热"],
    "examples": [
      { "en": "He abandoned his wife and children.", "zh": "他抛弃了妻儿。" }
    ]
  }
}
```

**Logic:**
1. Fetch `https://dict.youdao.com/w/eng/{word}/` with 10s timeout
2. Parse HTML with deno-dom (CSS selectors identical to previous BeautifulSoup implementation)
3. Extract phonetic (UK/US), definitions, and up to 3 examples
4. Return raw data — frontend applies `applyBoldToDefinition()` before writing to DB

---

### quick-add-word

iOS 快捷指令快速添加单词到词库。**不走 Supabase JWT**，用 API Key 鉴权（`QUICK_ADD_USERS` env：`{ "key": { "user_id": "uuid", "default_source": "IELTS" }, ... }`）区分多用户。

**Endpoints:**
- `GET /quick-add-word` → 返回该用户的 source 列表 + 默认 source
- `POST /quick-add-word` → `{ "word": "apple", "source": "IELTS" }`（source 可省略，用 default）
  - source（含 `default_source`）必须仍在用户的 `customSources` 里，否则返回 400 并列出可用来源；读取配置失败返回 500
  - 同步调用 `fetch-definition` 拿释义并入库（service-role 客户端）
  - 返回的 `message` 含每个已添加单词的简短释义

**Authentication:** `Authorization: Bearer {api_key}`，key 在 `QUICK_ADD_USERS` 中查表；无效返回 401。
