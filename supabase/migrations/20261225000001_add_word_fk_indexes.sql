-- 为引用 words(id) 的外键列补索引。
--
-- 删除单词时，Postgres 要逐词检查引用它的行。以下两列没有以其开头的索引，每个词都触发一次全表扫描：
-- 用线上数据实测，删除 IELTS 来源（6491 词）要 9.8 秒，超过 API 角色 8 秒的 statement_timeout，
-- 整个删除会超时回滚。
CREATE INDEX IF NOT EXISTS idx_words_relations_related_word
  ON words_relations (related_word_id);

CREATE INDEX IF NOT EXISTS idx_review_history_word
  ON review_history (word_id);
