#!/usr/bin/env bash
# 服务器端部署流程，由 .github/workflows/deploy.yml 经 SSH 调用（调用前须已 git fetch origin main）。
# 任何一步失败都退回部署前的版本并以非 0 退出。失败路径由 backend/tests/test_deploy_script.py 演练。
#
# 流程全部包在函数里、最后一行才执行：脚本自身也在仓库中，git reset 会在运行途中替换它，
# 而 bash 是边读边执行的。

set -eE # -E：函数内的失败也触发 ERR trap

APP_DIR="${APP_DIR:-/opt/vocabulary_app}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:5001/api/health}"
HEALTH_ATTEMPTS=20

# 只有本次部署确实动过的部分才回滚
FRONTEND_SWAPPED=0
BACKEND_RELOADED=0

rollback() {
  trap - ERR
  set +e # 尽力而为：某一步失败（如 pip 连不上）不能妨碍后面恢复服务
  echo "Deploy failed, rolling back to $OLD_SHA..."
  cd "$APP_DIR"
  git reset --hard "$OLD_SHA"
  pip install -r requirements.txt
  # 不能凭 dist_old 存在就还原：它可能是更早某次中断的部署留下的，比仍在服务的 dist 还旧
  if [ "$FRONTEND_SWAPPED" = 1 ]; then
    rm -rf frontend/dist
    mv frontend/dist_old frontend/dist
  fi
  if [ "$BACKEND_RELOADED" = 1 ]; then
    sudo systemctl restart vocabulary-backend
    sudo systemctl reload nginx
  fi
  exit 1
}

wait_until_healthy() {
  local code
  # 优雅重载是异步的：命令返回后旧 worker 可能还会应答片刻，先等它退出，否则会把旧代码的 200
  # 当成新代码健康
  sleep 2
  for ((i = 0; i < HEALTH_ATTEMPTS; i++)); do
    # 连不上时 curl 以非 0 退出，不接住的话 set -e 会直接中断脚本、跳过回滚
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$HEALTH_URL") || code=000
    if [ "$code" = 200 ]; then
      return 0
    fi
    sleep 1
  done
  echo "Health check failed (HTTP $code)"
  return 1
}

main() {
  cd "$APP_DIR"
  OLD_SHA=$(git rev-parse HEAD)
  trap rollback ERR
  git reset --hard origin/main

  # 后端依赖
  source .venv/bin/activate
  pip install -r requirements.txt

  # 前端：构建到临时目录，避免覆盖正在服务的 dist/
  cd frontend
  npm ci
  npx vue-tsc -b
  npx vite build --outDir dist_new

  # 前端：原子替换（mv 在同一文件系统上是原子操作）
  rm -rf dist_old
  if [ -d dist ]; then
    mv dist dist_old
    FRONTEND_SWAPPED=1
  fi
  mv dist_new dist
  cd ..

  # 后端：优雅重载（SIGHUP），失败则 restart 兜底
  BACKEND_RELOADED=1
  sudo systemctl reload vocabulary-backend || sudo systemctl restart vocabulary-backend
  sudo systemctl reload nginx

  if ! wait_until_healthy; then
    rollback
  fi

  trap - ERR
  rm -rf frontend/dist_old
  echo "Deploy successful"
}

main
