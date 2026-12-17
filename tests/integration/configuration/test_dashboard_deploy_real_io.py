from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Final
from uuid import uuid4

import pytest

DEPLOY_SCRIPT: Final = Path(__file__).resolve().parents[3] / "litellm/deploy/docker/deploy_dashboard.sh"
NODE_IMAGE: Final = "node:24.19-alpine3.24@sha256:d32cdf619f63fe0471182d08996dd516c6275bb5fd31ae06e55a570bd9e1ad43"
PREVIOUS_HOME: Final = "<html>Previous dashboard</html>"
NEW_HOME: Final = "<html>Updated dashboard</html>"


def _run(
    *args: str, cwd: Path, env: Mapping[str, str] | None = None, check: bool = True
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(args, cwd=cwd, env=env, check=check, capture_output=True, text=True, timeout=120)


def _program(path: Path, source: str) -> None:
    path.write_text(source, encoding="utf-8")
    path.chmod(0o700)


def _source_checkout(directory: Path, identifier: str) -> Path:
    deploy: Final = directory / "litellm/deploy/docker/deploy_dashboard.sh"
    helper: Final = directory / "litellm/scripts/with_dashboard_node.sh"
    manifest: Final = directory / "litellm/ui/litellm-dashboard/package.json"
    deploy.parent.mkdir(parents=True)
    helper.parent.mkdir(parents=True)
    manifest.parent.mkdir(parents=True)
    shutil.copy2(DEPLOY_SCRIPT, deploy)
    _program(helper, '#!/bin/sh\nexec "$@"\n')
    manifest.write_text(json.dumps({"name": identifier}), encoding="utf-8")
    _run("git", "init", "-b", "main", cwd=directory)
    _run("git", "add", "litellm", cwd=directory)
    _run(
        "git",
        "-c",
        "user.name=Deployment test",
        "-c",
        "user.email=deployment@example.test",
        "-c",
        "commit.gpgSign=false",
        "commit",
        "-m",
        "Add dashboard fixture",
        cwd=directory,
    )
    _run("git", "remote", "add", "origin", str(directory), cwd=directory)
    return deploy


def _local_transport(directory: Path) -> Mapping[str, str]:
    directory.mkdir()
    _program(
        directory / "ssh",
        '#!/bin/sh\nset -e\ntest "$1" = -- && test "$2" = fixture@local\nexec sh -c "$3"\n',
    )
    _program(
        directory / "npm",
        f"""#!/bin/sh
set -e
case "$1" in
    ci) ;;
    run) test "$2" = build
         mkdir -p out/home
         printf '%s' '{NEW_HOME}' > out/home/index.html ;;
    *) exit 2 ;;
esac
""",
    )
    if shutil.which("flock") is None:
        _program(
            directory / "flock",
            f"#!{sys.executable}\nimport fcntl\nimport sys\nfcntl.flock(int(sys.argv[-1]), fcntl.LOCK_EX | fcntl.LOCK_NB)\n",
        )
    return {**os.environ, "PATH": os.pathsep.join((str(directory), os.environ["PATH"]))}


def _compose_fixture(directory: Path, image: str, reject_new: bool) -> None:
    directory.mkdir()
    (directory / "previous.html").write_text(PREVIOUS_HOME, encoding="utf-8")
    (directory / "server.cjs").write_text(
        """const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const root = process.env.LITELLM_UI_PATH;
let healthResets = 2;
let homeResets = root === '/baseline' ? 0 : 2;
createServer((request, response) => {
  if (request.url === '/health/liveliness') {
    if (healthResets-- > 0) {
      return request.socket.resetAndDestroy();
    }
    return response.end('healthy');
  }
  if (request.url !== '/ui/home/') {
    response.statusCode = 404;
    return response.end();
  }
  if (homeResets-- > 0) {
    return request.socket.resetAndDestroy();
  }
  if (process.env.REJECT_NEW === '1' && root !== '/baseline') {
    return response.end('Unexpected dashboard');
  }
  response.end(readFileSync(root + '/home/index.html'));
}).listen(4000, '0.0.0.0');
""",
        encoding="utf-8",
    )
    (directory / "Dockerfile").write_text(
        f"""FROM {NODE_IMAGE}
ENV LITELLM_UI_PATH=/baseline
COPY previous.html /baseline/home/index.html
COPY server.cjs /server.cjs
ENTRYPOINT ["node", "/server.cjs"]
""",
        encoding="utf-8",
    )
    (directory / "compose.yaml").write_text(
        f"""services:
  litellm:
    image: {image}
    depends_on:
      - database
    environment:
      REJECT_NEW: "{int(reject_new)}"
    ports:
      - "127.0.0.1::4000"
  database:
    image: {NODE_IMAGE}
    command: ["sleep", "300"]
""",
        encoding="utf-8",
    )
    _run("docker", "build", "--builder", "default", "--load", "--tag", image, ".", cwd=directory)


@pytest.mark.parametrize("reject_new", [False, True], ids=["activates dashboard", "rolls back wrong dashboard"])
def test_dashboard_deploy_recovers_from_connection_resets_and_verifies_the_served_home(
    tmp_path: Path, reject_new: bool
) -> None:
    if shutil.which("docker") is None or _run("docker", "compose", "version", cwd=tmp_path, check=False).returncode:
        pytest.skip("Docker Compose is required")
    identifier: Final = f"dashboard-deploy-{uuid4().hex}"
    checkout: Final = tmp_path / "source"
    script: Final = _source_checkout(checkout, identifier)
    env: Final = _local_transport(tmp_path / "bin")
    target: Final = tmp_path / "compose project"
    image: Final = f"{identifier}:active"
    _compose_fixture(target, image, reject_new)
    project: Final = ("docker", "compose", "-p", identifier)
    settings: Final = {**env, "COMPOSE_PROJECT_NAME": identifier}
    revision: Final = _run("git", "rev-parse", "HEAD", cwd=checkout).stdout.strip()
    previous: Final = _run("docker", "image", "inspect", "--format", "{{.Id}}", image, cwd=target).stdout.strip()
    try:
        _run(*project, "up", "-d", "--wait", cwd=target)
        database: Final = _run(*project, "ps", "--quiet", "database", cwd=target).stdout.strip()
        original_proxy: Final = _run(*project, "ps", "--quiet", "litellm", cwd=target).stdout.strip()
        assert database and original_proxy
        result: Final = _run(str(script), "fixture@local", str(target), cwd=checkout, env=settings, check=False)
        assert result.returncode == int(reject_new), result.stdout + result.stderr
        address: Final = _run(*project, "port", "litellm", "4000", cwd=target).stdout.strip()
        assert _run("curl", "-fsS", f"http://{address}/health/liveliness", cwd=target).stdout == "healthy"
        home: Final = _run("curl", "-fsS", f"http://{address}/ui/home/", cwd=target).stdout
        assert home == (PREVIOUS_HOME if reject_new else NEW_HOME)
        assert _run(*project, "ps", "--quiet", "database", cwd=target).stdout.strip() == database
        current_proxy: Final = _run(*project, "ps", "--quiet", "litellm", cwd=target).stdout.strip()
        current_image: Final = _run(
            "docker", "inspect", "--format", "{{.Image}}", current_proxy, cwd=target
        ).stdout.strip()
        assert current_proxy != original_proxy
        assert (current_image == previous) is reject_new
    finally:
        _run(*project, "down", cwd=target, check=False)
        _run(
            "docker",
            "image",
            "rm",
            image,
            f"litellm-dashboard:{revision}",
            f"litellm-dashboard:rollback-{previous.removeprefix('sha256:')}",
            cwd=target,
            check=False,
        )
