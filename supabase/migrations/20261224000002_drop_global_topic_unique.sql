-- 删除 speaking_topics 上遗留的全局唯一索引 (part, title)
--
-- 单用户时代的残留：线上库除了正确的 (user_id, part, title) 唯一约束外，还留着一个不含
-- user_id 的 uq_speaking_topics_part_title。只要有一个用户建过某主题，其他用户就无法再建
-- 同 part 同名的主题（导入同一份题库会直接报 23505 失败）。
-- baseline 中没有这个索引，这里只是让线上库与仓库一致。

ALTER TABLE public.speaking_topics DROP CONSTRAINT IF EXISTS uq_speaking_topics_part_title;
DROP INDEX IF EXISTS public.uq_speaking_topics_part_title;
