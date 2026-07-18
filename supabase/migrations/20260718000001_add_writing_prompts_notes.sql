-- writing_prompts 补加 notes 列
-- 背景：baseline_tables.sql 的 CREATE TABLE 里已含 notes TEXT，但线上库在该列
--       并入 baseline 之前就已建表，导致实际 schema 缺列。前端 PromptNotes.vue /
--       WritingApi.updatePromptNotes 写入时报 "Could not find the 'notes' column
--       of 'writing_prompts' in the schema cache"。
-- IF NOT EXISTS 保证幂等：从 baseline 全新初始化时该列已存在，此迁移即为 no-op。

ALTER TABLE writing_prompts
  ADD COLUMN IF NOT EXISTS notes TEXT;
