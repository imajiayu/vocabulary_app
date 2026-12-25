-- 加宽 current_progress.mode / source。
--
-- mode VARCHAR(20) 放不下 'mode_skilled_spelling'（21 字符），source VARCHAR(10) 放不下
-- words.source 允许的 20 字符来源名（如 LegalEnglish），这两种情况保存进度都报 22001、整行写不进去。
--
-- 加宽 varchar 不重写表；可重复执行。
ALTER TABLE current_progress
  ALTER COLUMN mode TYPE VARCHAR(30),
  ALTER COLUMN source TYPE VARCHAR(20);
