"""58차 리뷰 — 워커 자손 종료, 응답 자산 경로 검사, 큰 응답 메모리, 잘못된 error·설정값, 제한 시간 뒤 자산 폴더 id."""

from __future__ import annotations

import os
import signal
import time
from pathlib import Path

import pytest

from kordoc import KordocClient, KordocTimeout, KordocWorkerCrashed

from conftest import alive, fault


def _gone(pid: int, within: float = 3.0) -> bool:
    end = time.monotonic() + within
    while time.monotonic() < end:
        if not alive(pid):
            return True
        time.sleep(0.05)
    return not alive(pid)


@pytest.mark.skipif(os.name == "nt", reason="POSIX 프로세스 그룹 시험")
@pytest.mark.parametrize("how", ["timeout", "close"])
def test_kill_ends_worker_descendants(how: str, tmp_path: Path) -> None:
    # 워커가 실제 일을 자식에게 맡기는 꼴(샌드박스 실행기): 제한 시간·close 로 워커를 끝내면 자식도 끝나야 한다.
    # 고치기 전에는 proc.kill() 만 해서 자식이 60초 동안 남았다
    state = tmp_path / "child.pid"
    child = 0
    try:
        with KordocClient(**fault("hang-child", KORDOC_FAULT_STATE=str(state)), close_timeout=1) as client:
            worker = client.worker_pids()[0]
            if how == "timeout":
                with pytest.raises(KordocTimeout):
                    client.parse(tmp_path / "a.docx", timeout=1.0)
                child = int(state.read_text())
                assert _gone(worker)
                assert _gone(child), "제한 시간으로 워커를 끝낸 뒤에도 워커의 자식이 남았다"
            else:
                import threading
                t = threading.Thread(target=lambda: _swallow(client, tmp_path / "a.docx"))
                t.start()
                end = time.monotonic() + 10
                while not state.exists() and time.monotonic() < end:
                    time.sleep(0.05)
                child = int(state.read_text())
        assert _gone(child), "close 뒤에도 워커의 자식이 남았다"
    finally:
        if child and alive(child):
            os.kill(child, signal.SIGKILL)


@pytest.mark.skipif(os.name == "nt", reason="POSIX 프로세스 그룹 시험")
def test_close_ends_children_of_worker_that_quits(tmp_path: Path) -> None:
    # close 가 quit 를 보내 워커가 스스로 끝나면 자식은 고아가 되어 남았다
    state = tmp_path / "child.pid"
    child = 0
    try:
        with KordocClient(**fault("child-ok", KORDOC_FAULT_STATE=str(state))) as client:
            assert client.parse(tmp_path / "a.docx").success
            child = int(state.read_text())
            assert alive(child)
        assert _gone(child), "close 뒤에도 워커가 띄운 자식이 남았다"
    finally:
        if child and alive(child):
            os.kill(child, signal.SIGKILL)


def _swallow(client: KordocClient, path: Path) -> None:
    try:
        client.parse(path)
    except Exception:  # noqa: BLE001 — close 가 진행 요청을 끝낸다
        pass


def test_big_response_line_peaks_near_twice_its_size(tmp_path: Path) -> None:
    # 응답 한 줄을 readline(읽기 버퍼 + 돌려줄 bytes) → json.loads(bytes → 글 → 객체)로 읽어 응답 크기의 3배 넘게 쥐었다
    import asyncio
    import tracemalloc

    from kordoc import AsyncKordocClient

    size = 20_000_000

    async def main() -> float:
        async with AsyncKordocClient(**fault("big-string", KORDOC_FAULT_SIZE=str(size)), request_timeout=60) as client:
            tracemalloc.start()
            try:
                base = tracemalloc.get_traced_memory()[0]
                tracemalloc.reset_peak()
                r = await client.parse(tmp_path / "a.docx")
                peak = tracemalloc.get_traced_memory()[1]
            finally:
                tracemalloc.stop()
            assert len(r.markdown) == size
            return (peak - base) / size

    ratio = asyncio.run(main())
    # 결과 글(1배)과 그것을 읽어 낸 응답 글(1배)은 함께 있어야 한다 — 고치기 전 3배 넘음
    assert ratio < 2.5, f"응답 크기의 {ratio:.2f}배"


@pytest.mark.parametrize("transport", ["inline", "files"])
def test_response_assets_dir_outside_request_is_refused(transport: str, tmp_path: Path) -> None:
    # 워커가 준 assetsDir 를 검사 없이 믿어 inline 요청에도 /etc/hosts 를 이미지로 읽었다
    kw = {"image_transport": "files", "assets_dir": tmp_path} if transport == "files" else {}
    with KordocClient(**fault("assets-outside")) as client:
        first = client.worker_pids()
        with pytest.raises(KordocWorkerCrashed, match="assetsDir"):
            client.parse(tmp_path / "a.docx", **kw)
        assert client.worker_pids() != first  # 이 워커는 버린다


@pytest.mark.skipif(os.name == "nt", reason="링크 시험")
def test_data_ref_must_be_file_name_inside_assets_dir(tmp_path: Path) -> None:
    with KordocClient(**fault("assets-refs")) as client:
        r = client.parse(tmp_path / "a.docx", image_transport="files", assets_dir=tmp_path)
    assert r.assets_dir is not None and r.assets_dir.parent == tmp_path.resolve()
    ok, absolute, parent, link = r.images
    assert ok.read() == b"PNG"
    for bad in (absolute, parent, link):
        with pytest.raises(ValueError, match="자산 폴더"):
            bad.read()
