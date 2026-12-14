"""65차 리뷰: PID 네임스페이스를 나누는 실행기 안에서 부모 감시가 멀쩡한 워커를 죽이던 것."""

from __future__ import annotations

import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from kordoc import KordocClient

from conftest import alive, fault, node_path, FAULT_WORKER

pytestmark = pytest.mark.skipif(os.name == "nt", reason="셸 실행기 시험")


def _launcher(tmp_path: Path, before: str) -> str:
    """node 를 자식으로 띄우는 실행기(runsc do, bwrap 처럼 부모가 SDK 프로세스가 아니다)"""
    path = tmp_path / "launcher.sh"
    path.write_text(f'#!/bin/sh\n{before}\n"{node_path()}" "$@"\n', "utf-8")
    path.chmod(0o755)
    return str(path)


def _dead_pid() -> int:
    p = subprocess.Popen(["true"])
    p.wait()
    return p.pid


def test_worker_survives_when_parent_pid_is_not_visible(tmp_path: Path) -> None:
    # 격리 안에서는 호스트의 부모 pid 가 보이지 않아(ESRCH) 감시가 부모가 끝난 것으로 보고 0.5초마다 워커를 죽였다.
    # 네임스페이스가 없는 OS 에서도 돌게, 실행기가 부모 pid 를 없는 pid 로 바꿔 같은 결과(ESRCH)를 만든다
    given = fault("slow", KORDOC_FAULT_DELAY_MS="1500")
    given["node"] = _launcher(tmp_path, f"export KORDOC_SDK_PARENT_PID={_dead_pid()}")
    with KordocClient(**given, max_workers=1) as client:
        first = client.worker_pids()
        assert client.parse(tmp_path / "a.docx").success
        time.sleep(0.8)
        assert client.parse(tmp_path / "b.docx").success
        assert client.worker_pids() == first or not first


_PARENT = """
import sys
from kordoc import KordocClient
c = KordocClient(node=sys.argv[1], cli=sys.argv[2], env={"KORDOC_FAULT": "busy", "KORDOC_FAULT_DELAY_MS": "15000"}).start()
print(c.worker_pids()[0], flush=True)
c.parse(sys.argv[3])
"""


def test_wrapped_busy_worker_still_ends_after_parent(tmp_path: Path) -> None:
    # 부모 pid 가 보이는 실행기(네임스페이스를 나누지 않음) 아래 워커는 종전처럼 부모가 끝나면 끝난다
    script = tmp_path / "parent.py"
    script.write_text(_PARENT, "utf-8")
    parent = subprocess.Popen([sys.executable, str(script), _launcher(tmp_path, ":"), str(FAULT_WORKER), str(tmp_path / "a.docx")],
                              stdout=subprocess.PIPE, text=True, start_new_session=True)
    launcher = 0
    try:
        launcher = int(parent.stdout.readline())  # type: ignore[union-attr]
        time.sleep(0.5)
        parent.kill()
        parent.wait(10)
        end = time.monotonic() + 3
        while alive(launcher) and time.monotonic() < end:
            time.sleep(0.05)
        assert not alive(launcher), "부모가 끝난 뒤 실행기와 워커가 남았다"
    finally:
        parent.kill()
        parent.wait()
        parent.stdout.close()  # type: ignore[union-attr]
        if launcher and alive(launcher):
            os.killpg(launcher, signal.SIGKILL)
