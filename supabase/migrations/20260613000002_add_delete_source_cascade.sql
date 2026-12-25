-- 2.6：delete_source_cascade —— 事务化删除某 source 的全部学习数据
--
-- 背景：delete-source Edge Function 此前分两次独立 DELETE（words、current_progress）+ 末尾改 config，
-- 无事务保护。先前已把"先删数据后摘 config"的顺序排稳（commit fb41eb9）使孤儿可重试恢复，
-- 但 words 与 current_progress 之间仍存在中途失败的窗口。本函数把二者收进单一 plpgsql 事务，
-- 彻底消除该窗口。
--
-- 参数化 p_user_id（而非 delete_words_cascade 用的 auth.uid()）：Edge Function 以 service role 调用
-- （绕过 RLS），此时 auth.uid() 为 NULL；Edge Function 已先行校验 JWT，p_user_id 取自校验后的用户。
-- SECURITY INVOKER：service role 本就有全表权限，函数仅按 p_user_id 显式收敛删除范围，不引入提权面。
--
-- 必须显式先删 words_relations / relation_generation_log：baseline 里这两张表的外键带 ON DELETE CASCADE，
-- 但线上库的实际外键没有（NO ACTION），只删 words 会报 23503。显式删除在两种结构下都成立，
-- 与 delete_words_cascade 的做法一致。
CREATE OR REPLACE FUNCTION delete_source_cascade(p_user_id UUID, p_source TEXT)
RETURNS TABLE(deleted_words INT, deleted_progress INT) AS $$
DECLARE
  v_words INT;
  v_progress INT;
  v_ids INT[];
BEGIN
  SELECT array_agg(id) INTO v_ids
    FROM words
    WHERE user_id = p_user_id AND source = p_source;

  DELETE FROM words_relations
    WHERE word_id = ANY(v_ids) OR related_word_id = ANY(v_ids);

  DELETE FROM relation_generation_log
    WHERE word_id = ANY(v_ids);

  WITH del AS (
    DELETE FROM words
      WHERE user_id = p_user_id AND source = p_source
      RETURNING id
  )
  SELECT count(*)::INT INTO v_words FROM del;

  WITH del AS (
    DELETE FROM current_progress
      WHERE user_id = p_user_id AND source = p_source
      RETURNING id
  )
  SELECT count(*)::INT INTO v_progress FROM del;

  deleted_words := v_words;
  deleted_progress := v_progress;
  RETURN NEXT;
END;
$$ LANGUAGE plpgsql SECURITY INVOKER;
