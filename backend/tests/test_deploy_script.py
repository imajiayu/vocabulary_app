# -*- coding: utf-8 -*-
"""
部署脚本的失败路径演练：真实 git 仓库 + 假的 pip / npm / npx / systemctl / curl。

回滚是只有出事时才会执行的代码，写错了平时看不出来。
"""
import os
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "deploy.sh"

# 所有假命令共用一份脚本，按调用名区分。$FAIL 命中的命令返回失败。
# $STATE/backend 是后端当前状态：up / down / dying（优雅重载期间旧 worker 仍在应答，随后退出）
FAKE_COMMAND = r"""#!/usr/bin/env bash
name=$(basename "$0")
state=$(cat "$STATE/backend")
[ "$name" = sudo ] && exec "$@"
echo "$name $*" >> "$STATE/calls"
[ -n "$FAIL" ] && [[ "$name $*" == $FAIL* ]] && exit 1
case "$name $*" in
  "npx vite build"*) mkdir -p dist_new; cp version.txt dist_new/ ;;
  "systemctl reload vocabulary-backend") echo "${AFTER_RELOAD:-up}" > "$STATE/backend" ;;
  "systemctl restart vocabulary-backend") echo up > "$STATE/backend" ;;
  sleep*) [ "$state" = dying ] && echo down > "$STATE/backend" ;;
  curl*)
    if [ "$state" = down ]; then printf 000; exit 7; fi
    printf 200 ;;
esac
exit 0
"""


class Server:
    def __init__(self, root: Path):
        self.app = root / "app"
        self.state = root / "state"
        self.bin = root / "bin"
        self.env = {
            **os.environ,
            "PATH": f"{self.bin}{os.pathsep}{os.environ['PATH']}",
            "APP_DIR": str(self.app), "STATE": str(self.state), "FAIL": "",
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t",
            "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t",
        }
        self.state.mkdir()
        (self.state / "backend").write_text("up")
        self.bin.mkdir()
        for name in ("sudo", "sleep", "pip", "npm", "npx", "systemctl", "curl"):
            path = self.bin / name
            path.write_text(FAKE_COMMAND)
            path.chmod(0o755)

        origin = root / "origin"
        (origin / "frontend").mkdir(parents=True)
        (origin / "requirements.txt").write_text("")
        self.git("init", "-q", "-b", "main", cwd=origin)
        self.old_sha = self.commit(origin, "old")
        self.git("clone", "-q", str(origin), str(self.app), cwd=root)
        self.new_sha = self.commit(origin, "new")
        self.git("fetch", "-q", "origin", "main")

        (self.app / ".venv" / "bin").mkdir(parents=True)
        (self.app / ".venv" / "bin" / "activate").write_text("")
        self.write_dist("dist", "old")

    def git(self, *args, cwd=None):
        return subprocess.run(
            ["git", *args], cwd=cwd or self.app, env=self.env, check=True, capture_output=True, text=True,
        ).stdout.strip()

    def commit(self, repo, version):
        (repo / "frontend" / "version.txt").write_text(version)
        self.git("add", "-A", cwd=repo)
        self.git("commit", "-q", "-m", version, cwd=repo)
        return self.git("rev-parse", "HEAD", cwd=repo)

    def write_dist(self, name, version):
        (self.app / "frontend" / name).mkdir()
        (self.app / "frontend" / name / "version.txt").write_text(version)

    def deploy(self, **env):
        return subprocess.run(
            ["bash", str(SCRIPT)], env={**self.env, **env}, capture_output=True, text=True, timeout=60,
        )

    @property
    def head(self):
        return self.git("rev-parse", "HEAD")

    @property
    def served(self):
        return (self.app / "frontend" / "dist" / "version.txt").read_text()

    @property
    def restarts(self):
        calls = (self.state / "calls").read_text().splitlines()
        return [c for c in calls if c.startswith("systemctl") and c.endswith("vocabulary-backend")]


@pytest.fixture
def server(tmp_path):
    return Server(tmp_path)


def test_success(server):
    result = server.deploy()
    assert result.returncode == 0, result.stdout + result.stderr
    assert (server.head, server.served) == (server.new_sha, "new")
    assert not (server.app / "frontend" / "dist_old").exists()


@pytest.mark.parametrize("command", ["pip install", "npm ci", "npx vue-tsc", "npx vite build"])
def test_build_failure_leaves_live_site_untouched(server, command):
    # 更早一次中断的部署留下的 dist_old，不能被当成"上一版"换回去
    server.write_dist("dist_old", "ancient")

    result = server.deploy(FAIL=command)

    assert result.returncode == 1
    assert (server.head, server.served) == (server.old_sha, "old")
    assert server.restarts == []
    assert result.stdout.count("rolling back") == 1


def test_new_backend_that_cannot_start_is_rolled_back(server):
    """重载瞬间旧 worker 给出的 200 不能算数；之后 curl 因连接被拒而非 0 退出，也不能中断脚本"""
    result = server.deploy(AFTER_RELOAD="dying")

    assert result.returncode == 1
    assert (server.head, server.served) == (server.old_sha, "old")
    assert server.restarts[-1] == "systemctl restart vocabulary-backend"
    assert result.stdout.count("rolling back") == 1


def test_service_that_refuses_to_reload_and_restart_is_rolled_back(server):
    result = server.deploy(FAIL="systemctl re")
    assert result.returncode == 1
    assert (server.head, server.served) == (server.old_sha, "old")
