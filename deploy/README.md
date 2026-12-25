# 部署手册

push 到 `main` 只会自动部署**前端构建 + 后端代码**（`.github/workflows/deploy.yml`）。
数据库迁移、Edge Functions、nginx、systemd 都**不在** CI 覆盖范围内，需要按下面手动执行。

以下命令均在仓库根目录运行。

## 数据库迁移

> ⚠️ **不要用 `supabase db push`**。线上库没有 `supabase_migrations.schema_migrations`
> 迁移历史表（历次变更都是手工执行的），`db push` 会认为所有迁移都没跑过，从 baseline 开始重放。

用 psql 逐个执行新增的迁移文件（`-1` 整个文件一个事务，出错自动回滚）：

```bash
DB="$(grep '^DATABASE_URL=' backend/.env | cut -d= -f2-)"
psql "$DB" -v ON_ERROR_STOP=1 -1 \
  -f supabase/migrations/<时间戳>_<名称>.sql
```

改视图时注意：`CREATE OR REPLACE VIEW` 必须带 `WITH (security_invoker = on)`，
否则视图会以属主身份执行、绕过 RLS（见 `20261224000001_secure_stats_views.sql`）。

## Edge Functions

先执行迁移再部署函数：`delete-source` 调用数据库函数 `delete_source_cascade`（`20260613000002`），缺它时「删除来源」会一直报错。

`--no-verify-jwt` 不能省：鉴权在函数内做，漏掉会被网关重置为 `verify_jwt=true` 而返回 401。

```bash
for fn in adjust-max-prep-days delete-source fetch-definition quick-add-word; do
  supabase functions deploy "$fn" \
    --project-ref oilcmmlkkmikmftqjlih --no-verify-jwt
done
```

## nginx

```bash
scp deploy/nginx-vocabulary-app.conf \
  root@8.152.193.35:/etc/nginx/sites-available/vocabulary-app.new
ssh root@8.152.193.35 '
  set -e
  cp -L /etc/nginx/sites-enabled/vocabulary-app /root/vocabulary-app.nginx.bak
  cat /etc/nginx/sites-available/vocabulary-app.new > /etc/nginx/sites-enabled/vocabulary-app
  nginx -t || { cat /root/vocabulary-app.nginx.bak > /etc/nginx/sites-enabled/vocabulary-app; exit 1; }
  systemctl reload nginx
  rm /etc/nginx/sites-available/vocabulary-app.new
'
```

## systemd

必须是单 worker：生成任务的状态在进程内存里，多 worker 时设置页会误报「生成中断」，重复点击还会起多份任务。

```bash
scp deploy/vocabulary-backend.service \
  root@8.152.193.35:/etc/systemd/system/vocabulary-backend.service
ssh root@8.152.193.35 '
  systemctl daemon-reload &&
  systemctl restart vocabulary-backend &&
  sleep 2 &&
  curl -fsS http://127.0.0.1:5001/api/health
'
```
