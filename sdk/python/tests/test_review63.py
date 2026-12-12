"""63차 리뷰: 대기 순서, 부모가 끝난 뒤 남는 워커, 링크 뒤 ".." 경로, 상대 경로 cli, 스스로 끝난 워커의 자식, 클라이언트끼리 겹친 요청 id, env 검사, PATH 찾기."""

from __future__ import annotations

import asyncio
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from kordoc import AsyncKordocClient, KordocClient, KordocConfig, KordocStartError, KordocTimeout, KordocWorkerCrashed

from conftest import alive, fault, node_path, FAULT_WORKER


def _gone(pid: int, within: float) -> bool:
    end = time.monotonic() + within
    while time.monotonic() < end:
        if not alive(pid):
            return True
        time.sleep(0.05)
    return not alive(pid)


def test_waiting_request_is_served_in_arrival_order(tmp_path: Path) -> None:
    # 자리를 돌려받는 같은 루프 차례에 다음 요청을 보내는 작업이 먼저 기다리던 요청을 건너뛰었다.
    # 고치기 전에는 B 가 A 의 요청 20개 뒤로 밀려 제한 시간(3초)에 걸렸다
    order: list[str] = []

    async def main() -> None:
        async with AsyncKordocClient(**fault("slow", KORDOC_FAULT_DELAY_MS="100")) as client:
            async def a() -> None:
                for i in range(20):
                    await client.parse(tmp_path / f"a{i}.docx")
                    order.append("A")

            async def b() -> None:
                await asyncio.sleep(0.03)
                try:
                    await client.parse(tmp_path / "b.docx", timeout=3)
                    order.append("B")
                except KordocTimeout:
                    order.append("B-timeout")

            await asyncio.gather(a(), b())

    asyncio.run(main())
    assert "B" in order, order
    assert order.index("B") <= 2, order


_PARENT = """
import sys
from kordoc import KordocClient
c = KordocClient(node=sys.argv[1], cli=sys.argv[2], env={"KORDOC_FAULT": "busy", "KORDOC_FAULT_DELAY_MS": "15000",
                 "NODE_OPTIONS": "--max-old-space-size=512"}).start()
print(c.worker_pids()[0], flush=True)
c.parse(sys.argv[3])
"""


@pytest.mark.skipif(os.name == "nt", reason="POSIX 신호 시험")
@pytest.mark.parametrize("sig", [signal.SIGHUP, signal.SIGKILL])
def test_busy_worker_ends_soon_after_parent(sig: int, tmp_path: Path) -> None:
    # 워커는 제 세션이라 터미널 그룹 신호가 닿지 않고, 파싱하는 동안 stdin 을 읽지 않아 부모가 끝난 것을 몰랐다.
    # 고치기 전에는 부모가 정리 없이 끝난 뒤 워커가 파싱이 끝날 때까지(여기서 15초) 고아로 돌았다
    script = tmp_path / "parent.py"
    script.write_text(_PARENT, "utf-8")
    parent = subprocess.Popen([sys.executable, str(script), node_path(), str(FAULT_WORKER), str(tmp_path / "a.docx")],
                              stdout=subprocess.PIPE, text=True, start_new_session=True)
    worker = 0
    try:
        worker = int(parent.stdout.readline())  # type: ignore[union-attr]
        time.sleep(0.5)  # 워커가 파싱(동기 루프)에 들어간 뒤
        os.killpg(parent.pid, sig)  # 터미널이 닫힐 때처럼 부모의 프로세스 그룹에
        parent.wait(10)
        assert _gone(worker, 2.5), f"부모가 끝난 뒤 워커 {worker} 가 남았다"
    finally:
        parent.kill()
        parent.wait()
        parent.stdout.close()  # type: ignore[union-attr]
        if worker and alive(worker):
            os.killpg(worker, signal.SIGKILL)


def test_worker_keeps_user_node_options(tmp_path: Path) -> None:
    # 부모 감시는 NODE_OPTIONS 에 덧붙인다. 사용자가 준 NODE_OPTIONS 를 지우지 않는다
    probe = tmp_path / "probe.mjs"
    probe.write_text(
        "process.stdout.write(JSON.stringify({ready: true, protocol: 2, version: process.env.NODE_OPTIONS,"
        " capabilities: ['parse', 'options']}) + '\\n')\nprocess.stdin.resume()\n", "utf-8")
    with KordocClient(node=node_path(), cli=str(probe), env={"NODE_OPTIONS": "--max-old-space-size=512"}) as client:
        options = client.worker_info()[0]["version"]
    assert options.startswith("--max-old-space-size=512 --require "), options
    assert "_watch.cjs" in options


@pytest.mark.skipif(os.name == "nt", reason="링크 시험")
@pytest.mark.parametrize("relative", [True, False])
def test_dotdot_after_symlink_names_the_file_the_os_opens(relative: bool, tmp_path: Path,
                                                          monkeypatch: pytest.MonkeyPatch) -> None:
    # "링크/../문서" 를 os.path.abspath 가 글자로 줄여 OS 가 여는 파일(링크가 가리키는 폴더의 위)과 다른 파일을 보냈다
    (tmp_path / "real" / "sub").mkdir(parents=True)
    (tmp_path / "real" / "doc.txt").write_text("a")
    (tmp_path / "doc.txt").write_text("b")
    (tmp_path / "link").symlink_to(tmp_path / "real" / "sub")
    monkeypatch.chdir(tmp_path)
    given = os.path.join("link", "..", "doc.txt")
    if not relative:
        given = os.path.join(str(tmp_path), given)
    with KordocClient(**fault("ok")) as client:
        sent = client.parse(given).markdown.removeprefix("ok:")
    assert os.path.samefile(sent, tmp_path / "real" / "doc.txt"), sent
    assert Path(given).read_text() == "a"  # 이 프로세스가 여는 파일과 같다


@pytest.mark.parametrize("given", ["config", "env"])
def test_relative_cli_survives_chdir_for_replacement_worker(given: str, tmp_path: Path,
                                                             monkeypatch: pytest.MonkeyPatch) -> None:
    # 상대 경로 cli 를 워커를 띄울 때마다 그때의 현재 폴더로 풀어, 시작 뒤 chdir 하면 교체 워커가 뜨지 않아 모든 요청이 실패했다
    monkeypatch.chdir(FAULT_WORKER.parent)
    rel = FAULT_WORKER.name
    if given == "env":
        monkeypatch.setenv("KORDOC_CLI", rel)
    client = KordocClient(node=node_path(), cli=rel if given == "config" else None, env={"KORDOC_FAULT": "by-file"})
    monkeypatch.chdir(tmp_path)  # 만든 뒤 시작 전에 옮겨도 만들 때의 폴더 기준
    if given == "env":
        monkeypatch.chdir(FAULT_WORKER.parent)  # 환경변수는 처음 띄울 때의 폴더 기준
    with client:
        monkeypatch.chdir(tmp_path)
        with pytest.raises(KordocTimeout):
            client.parse(tmp_path / "hang.docx", timeout=0.5)  # 워커를 버려 다음 요청이 교체 워커를 띄운다
        assert client.parse(tmp_path / "a.docx").markdown == f"ok:{tmp_path / 'a.docx'}"


@pytest.mark.skipif(os.name == "nt", reason="POSIX 프로세스 그룹 시험")
@pytest.mark.parametrize("when", ["during-request", "while-idle"])
def test_children_of_worker_that_died_by_itself_are_ended(when: str, tmp_path: Path) -> None:
    # 워커가 자식을 남기고 스스로 끝나면 kill() 이 returncode 를 보고 아무것도 하지 않아 자식이 60초 남았다
    state = tmp_path / "child.pid"
    child = 0
    try:
        mode = "crash-child" if when == "during-request" else "child-ok"
        with KordocClient(**fault(mode, KORDOC_FAULT_STATE=str(state))) as client:
            if when == "during-request":
                with pytest.raises(KordocWorkerCrashed):
                    client.parse(tmp_path / "a.docx")
                child = int(state.read_text())
            else:
                client.parse(tmp_path / "a.docx")
                child = int(state.read_text())
                os.kill(client.worker_pids()[0], signal.SIGKILL)  # 요청 사이에 워커만 끝난다
                time.sleep(0.3)
                client.parse(tmp_path / "b.docx")  # 교체하며 죽은 워커의 그룹을 끈다
            assert _gone(child, 3.0), f"죽은 워커의 자식 {child} 가 남았다"
    finally:
        if child and alive(child):
            os.kill(child, signal.SIGKILL)


def test_assets_dirs_of_two_clients_do_not_share_an_id_prefix(engine: dict, sdk_fixtures: Path, tmp_path: Path) -> None:
    # 요청 id 가 클라이언트마다 1 부터라 같은 assets_dir 를 쓰는 두 클라이언트의 자산 폴더 이름이 kordoc-1-* 로 겹쳤다
    doc = sdk_fixtures / "이미지 문서.docx"
    with KordocClient(**engine) as a, KordocClient(**engine) as b:
        da = a.parse(doc, image_transport="files", assets_dir=tmp_path).assets_dir
        db = b.parse(doc, image_transport="files", assets_dir=tmp_path).assets_dir
    assert da is not None and db is not None
    assert da.name.rsplit("-", 1)[0] != db.name.rsplit("-", 1)[0], (da.name, db.name)
    with KordocClient(**fault("hang")) as c:
        with pytest.raises(KordocTimeout) as e:
            c.parse(tmp_path / "a.docx", timeout=0.3)
    assert 0 < e.value.request_id < 2 ** 53  # JSON 안전 정수


@pytest.mark.parametrize("bad", [{"KORDOC_OFFLINE": 1}, {1: "x"}, {"A=B": "1"}, {"": "1"}, {"X\x00": "1"}, {"X": "a\x00b"}, ["X"]])
def test_env_is_checked_when_config_is_made(bad: object) -> None:
    # env 를 만들 때 보지 않아 워커를 띄울 때 TypeError·ValueError 가 그대로 샜다
    with pytest.raises((TypeError, ValueError)):
        KordocConfig(node=node_path(), cli=str(FAULT_WORKER), env=bad)  # type: ignore[arg-type]
    assert KordocConfig(node=node_path(), cli=str(FAULT_WORKER), env={"KORDOC_OFFLINE": "1"}).env == {"KORDOC_OFFLINE": "1"}


def test_windows_path_lookup_never_tries_current_folder() -> None:
    # shutil.which 는 Windows 에서 현재 폴더를 PATH 보다 먼저 보아, 문서 폴더에 놓인 node.exe 를 실행할 수 있었다
    from kordoc._config import _path_candidates

    got = _path_candidates("node", '.;"C:\\Program Files\\nodejs";relative\\bin;;C:\\tools', windows=True)
    assert got == ["C:\\Program Files\\nodejs\\node.exe", "C:\\Program Files\\nodejs\\node.cmd", "C:\\Program Files\\nodejs\\node",
                   "C:\\tools\\node.exe", "C:\\tools\\node.cmd", "C:\\tools\\node"]
    assert _path_candidates("node", ":.:bin:/usr/bin", windows=False) == ["/usr/bin/node"]


@pytest.mark.skipif(os.name == "nt", reason="실행 권한 시험")
def test_bare_node_name_is_found_only_on_absolute_path_entries(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # PATH 의 빈 항목·"." 은 현재 폴더라 그 폴더의 같은 이름 실행 파일을 골랐다
    real = os.path.dirname(os.path.abspath(node_path()))
    fake = tmp_path / "node"
    fake.write_text("#!/bin/sh\nexit 0\n")
    fake.chmod(0o755)
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("KORDOC_NODE", raising=False)
    monkeypatch.setenv("PATH", ":.")
    with pytest.raises(KordocStartError):
        KordocConfig(cli=str(FAULT_WORKER)).command()
    monkeypatch.setenv("PATH", f".:{real}")
    assert KordocConfig(node="node", cli=str(FAULT_WORKER)).command()[0] == os.path.join(real, "node")


class _FakeKernel32:
    """Windows kernel32 의 작업 개체 함수 흉내 — 부른 차례와 인자를 남긴다"""

    def __init__(self, fail: str = "") -> None:
        self.calls: list[tuple] = []
        self.fail = fail

    def __getattr__(self, name: str):
        def call(*args):
            self.calls.append((name, *args))
            if name == self.fail:
                return 0
            return {"CreateJobObjectW": 11, "OpenProcess": 22}.get(name, 1)
        return call


def test_windows_job_holds_worker_and_its_children() -> None:
    # Windows 는 quit 로 스스로 끝난 워커의 자식을 끄지 않았다(taskkill /T 는 끝난 워커의 자식을 찾지 못한다).
    # 워커를 작업 개체에 넣으면 그 자식도 들어와, 워커가 끝난 뒤에도 작업째 끈다
    import ctypes

    from kordoc import _worker

    assert ctypes.sizeof(_worker._JobLimits) == (144 if ctypes.sizeof(ctypes.c_void_p) == 8 else 112)
    k = _FakeKernel32()
    assert _worker._job_for(1234, k) == 11
    names = [c[0] for c in k.calls]
    assert names == ["CreateJobObjectW", "OpenProcess", "SetInformationJobObject", "AssignProcessToJobObject", "CloseHandle"]
    assert k.calls[1][1:] == (0x0101, False, 1234)
    assert k.calls[2][1:3] == (11, 9) and k.calls[2][4] == ctypes.sizeof(_worker._JobLimits)
    assert k.calls[2][3]._obj.LimitFlags == 0x2000  # 핸들이 닫히면(부모가 끝날 때 포함) 작업 안 프로세스를 끈다
    assert k.calls[4] == ("CloseHandle", 22)  # 프로세스 핸들만 닫는다
    k = _FakeKernel32(fail="AssignProcessToJobObject")
    assert _worker._job_for(1234, k) is None
    assert ("CloseHandle", 11) in k.calls and ("CloseHandle", 22) in k.calls
    k = _FakeKernel32()
    _worker._end_job(11, k)
    assert k.calls == [("TerminateJobObject", 11, 1), ("CloseHandle", 11)]


def test_windows_kill_tree_ends_job_even_after_worker_quit(monkeypatch: pytest.MonkeyPatch) -> None:
    # quit 로 끝난 워커(rest=[])도 작업이 있으면 작업째 끈다. 종전 Windows 경로는 rest 가 있으면 아무것도 하지 않았다
    from kordoc import _worker

    ended: list[object] = []
    monkeypatch.setattr(_worker, "_end_job", lambda job, k=None: ended.append(job))
    monkeypatch.setattr(_worker.subprocess, "run", lambda *a, **kw: pytest.fail("작업이 있으면 taskkill 을 쓰지 않는다"))
    monkeypatch.setattr(_worker.os, "name", "nt")
    _worker._kill_tree(1234, [], job=11)
    _worker._kill_tree(1234, None, job=12)
    monkeypatch.undo()
    assert ended == [11, 12]
