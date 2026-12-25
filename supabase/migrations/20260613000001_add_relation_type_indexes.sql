-- A.9：words_relations / relation_generation_log 补 (user_id, relation_type) 复合索引
--
-- 现状：两表仅有单列 (user_id) 索引（baseline）。但两处热路径均按 (user_id, relation_type) 过滤：
--   1. backend/services/generation_service.py:283 增量生成加载已处理 word_id
--      —— SELECT word_id FROM relation_generation_log WHERE user_id = :uid AND relation_type = :rt
--   2. frontend/src/shared/api/relations.ts:97-108 按类型清空关系
--      —— DELETE FROM words_relations / relation_generation_log WHERE user_id = ? AND relation_type = ?
-- 单列 (user_id) 索引下，relation_type 过滤退化为对该用户全部关系行的顺序扫描。
-- 复合索引令上述查询走索引前缀，随单用户关系量增长收益放大。
-- 纯增量变更，不改任何行为。

CREATE INDEX IF NOT EXISTS idx_words_relations_user_type
  ON words_relations (user_id, relation_type);

CREATE INDEX IF NOT EXISTS idx_relation_generation_log_user_type
  ON relation_generation_log (user_id, relation_type);
