"""수명 관리 회귀 — 워밍업·교체 중 취소, 슬롯 반납, 요청 직렬화·크기 검사, 닫힌 뒤 parse_bytes, 엔진 경로 탐색,
교체 중 닫기·이중 닫기·Ctrl-C, 겹친 시작·워밍업, 짧은 제한 시간과 교체, 임시 파일 경합.

이 파일은 취소·슬롯 반납·요청 검사·엔진 경로·임시 파일·워커 종료. 닫기·Ctrl-C 는 test_lifecycle_close, 워밍업·교체 워커는
test_lifecycle_warmup, 시작·실패한 시작·RSS 교체는 test_lifecycle_start. 공통 픽스처(spawned·sent)와 도우미는 conftest."""

from __future__ import annotations

import asyncio
import gc
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

import kordoc._worker as worker_mod
from kordoc import (
    AsyncKordocClient, KordocClient, KordocClosed, KordocConfig, KordocProtocolError, KordocQueueFull, KordocStartError, KordocTimeout,
    KordocWorkerCrashed,
)

from conftest import fault, free_slots, node_path


def test_cancel_during_replacement_warmup_does_not_leak_workers(tmp_path: Path, spawned: list) -> None:
    doc = tmp_path / "a.docx"

    async def main() -> None:
        client = AsyncKordocClient(max_workers=1, **fault("slow", KORDOC_FAULT_DELAY_MS="1000"))
        await client.start()
        await client.warmup(doc)
        for _ in range(4):  # 실행 중 제한 시간 → 교체 워커 워밍업 중 제한 시간을 되풀이
            with pytest.raises(KordocTimeout):
                await client.parse(doc, timeout=0.5)
        # 닫기 전에도 살아 있는 워커는 max_workers 를 넘지 않는다 (종전: 취소된 교체 워커가 슬롯 없이 남아 0→1→2→3→4)
        assert len([w for w in spawned if w.alive]) <= 1
        await client.aclose()

    asyncio.run(main())
    assert len(spawned) >= 2  # 처음 워커와 교체 워커 — 교체 워커 워밍업은 요청 제한 시간에 끊기지 않고 이어 간다
    assert [w.pid for w in spawned if w.alive] == []


def test_cancelled_warmup_returns_every_slot(tmp_path: Path) -> None:
    doc = tmp_path / "a.docx"

    async def main() -> None:
        client = AsyncKordocClient(max_workers=2, max_queue=0, **fault("slow", KORDOC_FAULT_DELAY_MS="500"))
        await client.start()
        busy = asyncio.create_task(client.parse(doc))
        await asyncio.sleep(0.05)
        # 두 번째 자리는 진행 중 요청이 쥐고 있다 — max_queue=0 이라 곧바로 QueueFull (또는 제한 시간). 어느 쪽이든 받은 자리는 돌려준다
        with pytest.raises((TimeoutError, KordocQueueFull)):
            await asyncio.wait_for(client.warmup(doc), 0.1)
        await busy
        assert free_slots(client) == 2
        r = await asyncio.gather(client.parse(doc), client.parse(doc))
        assert all(x.success for x in r)
        await client.aclose()

    asyncio.run(main())


def test_cancelled_warmup_late_response_does_not_reach_next_request(tmp_path: Path) -> None:
    doc = tmp_path / "a.docx"

    async def main() -> None:
        client = AsyncKordocClient(max_workers=1, **fault("slow", KORDOC_FAULT_DELAY_MS="500"))
        await client.start()
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(client.warmup(doc), 0.1)
        assert (await client.parse(doc)).success
        await client.aclose()

    asyncio.run(main())


def test_warmup_worker_crash_is_reported_as_result(tmp_path: Path) -> None:
    with KordocClient(**fault("exit-on-parse")) as client:
        report = client.warmup(tmp_path / "a.docx")
    assert report.workers and not report.workers[0].success


def test_oversized_request_is_rejected_before_reaching_a_worker(tmp_path: Path) -> None:
    with KordocClient(**fault("ok"), max_request_bytes=4096) as client:
        pid = client.worker_pids()
        with pytest.raises(KordocProtocolError) as e:
            client.parse(tmp_path / "a.docx", password="x" * 10000)
        assert e.value.code == "REQUEST_TOO_LARGE"
        assert client.worker_pids() == pid
        assert client.parse(tmp_path / "a.docx").success


def test_unserializable_option_is_rejected_before_reaching_a_worker(tmp_path: Path) -> None:
    with KordocClient(**fault("ok")) as client:
        pid = client.worker_pids()
        with pytest.raises(TypeError):
            client.parse(tmp_path / "a.docx", pages=[object()])
        assert client.worker_pids() == pid


def test_parse_bytes_after_close_raises_closed_without_temp_files(tmp_path: Path) -> None:
    temp = tmp_path / "tmp"
    temp.mkdir()

    async def main() -> None:
        client = AsyncKordocClient(**fault("ok"), temp_dir=str(temp))
        await client.start()
        await asyncio.gather(client.parse_bytes(b"a", suffix=".docx"), client.parse_bytes(b"b", suffix=".docx"))
        await client.aclose()
        with pytest.raises(KordocClosed):
            await client.parse_bytes(b"c", suffix=".docx")

    asyncio.run(main())
    assert list(temp.iterdir()) == []


def test_shell_shim_cli_resolves_to_dist_cli_js(tmp_path: Path) -> None:
    """Windows kordoc.cmd·pnpm 셸 shim 은 node 로 실행할 수 없다 — 옆의 node_modules/kordoc/dist/cli.js 로, 없으면 분명한 오류."""
    shim = tmp_path / "kordoc.cmd"
    shim.write_text("@ECHO off\r\nnode %~dp0\\node_modules\\kordoc\\dist\\cli.js %*\r\n")
    cli = tmp_path / "node_modules" / "kordoc" / "dist" / "cli.js"
    cli.parent.mkdir(parents=True)
    cli.write_text("#!/usr/bin/env node\n")
    assert KordocConfig(node="node", cli=str(shim)).command()[1] == str(cli.resolve())
    bare = tmp_path / "other" / "kordoc"
    bare.parent.mkdir()
    bare.write_text('#!/bin/sh\nexec node "$basedir/../kordoc/dist/cli.js" "$@"\n')
    with pytest.raises(KordocStartError, match="dist/cli.js"):
        KordocConfig(node="node", cli=str(bare)).command()


def test_nan_and_infinity_options_are_rejected_before_reaching_a_worker(tmp_path: Path) -> None:
    """JSON 이 아닌 NaN·Infinity 토큰을 보내 멀쩡한 워커를 버리지 않는다."""
    with KordocClient(**fault("ok")) as client:
        pid = client.worker_pids()
        for options in ({"pages": [float("nan")]}, {"pages": [float("inf")]}, {"ocr": float("nan")}):
            with pytest.raises(ValueError):
                client.parse(tmp_path / "a.docx", **options)
            with pytest.raises(ValueError):
                client.warmup(tmp_path / "a.docx", **options)
        assert client.worker_pids() == pid
        assert client.parse(tmp_path / "a.docx").success


def test_parse_bytes_racing_aclose_leaves_no_temp_root(tmp_path: Path) -> None:
    """임시 파일 쓰기가 executor 에서 기다리는 사이 aclose 가 끝나도 빈 kordoc-sdk-* 루트를 남기지 않는다."""
    async def once(temp: Path) -> None:
        client = await AsyncKordocClient(**fault("ok"), temp_dir=str(temp)).start()
        blockers = [asyncio.create_task(asyncio.to_thread(time.sleep, 0.3)) for _ in range(64)]  # executor 를 채운다
        t = asyncio.create_task(client.parse_bytes(b"x", suffix=".docx"))
        await asyncio.sleep(0)
        await client.aclose()
        with pytest.raises(KordocClosed):
            await t
        await asyncio.gather(*blockers)

    for i in range(3):
        temp = tmp_path / str(i)
        temp.mkdir()
        asyncio.run(once(temp))
        assert list(temp.iterdir()) == []


def test_cancel_during_temp_write_removes_the_copy(tmp_path: Path) -> None:
    """임시 파일을 쓰는 중에 취소돼도 쓰기가 끝나면 그 사본을 지운다 (aclose 까지 기다리지 않는다)."""
    async def main() -> None:
        async with AsyncKordocClient(**fault("ok"), temp_dir=str(tmp_path)) as client:
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(client.parse_bytes(b"\0" * (128 * 1024 * 1024), suffix=".docx"), 0.01)
            for _ in range(60):
                if not [p for p in tmp_path.rglob("*") if p.is_file()]:
                    break
                await asyncio.sleep(0.05)
            assert [p for p in tmp_path.rglob("*") if p.is_file()] == []
            assert (await client.parse_bytes(b"x", suffix=".docx")).success

    asyncio.run(main())
    assert list(tmp_path.iterdir()) == []


def test_missing_cli_path_is_reported_as_missing(tmp_path: Path) -> None:
    """없는 cli 경로는 셸 래퍼가 아니라 파일이 없다고 알린다."""
    with pytest.raises(KordocStartError, match="없습니다") as e:
        KordocConfig(node="node", cli=str(tmp_path / "nope" / "kordoc")).command()
    assert "셸 래퍼" not in str(e.value)


def test_cancelled_warmup_with_queue_returns_every_slot(tmp_path: Path) -> None:
    """max_queue>0 에서 두 번째 자리를 기다리다 취소된 warmup 도 받은 자리를 돌려준다."""
    async def main() -> None:
        async with AsyncKordocClient(max_workers=2, max_queue=64, **fault("slow", KORDOC_FAULT_DELAY_MS="500")) as client:
            busy = asyncio.create_task(client.parse(tmp_path / "a.docx"))
            await asyncio.sleep(0.05)
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(client.warmup(tmp_path / "w.docx"), 0.1)
            await busy
            assert free_slots(client) == 2
            assert all(r.success for r in await asyncio.gather(client.parse(tmp_path / "b.docx"),
                                                               client.parse(tmp_path / "c.docx")))

    asyncio.run(main())


def test_worker_exit_with_stderr_held_by_grandchild_keeps_slot_and_closes_pipes(tmp_path: Path) -> None:
    """워커가 끝나도 손자 프로세스가 stderr 를 쥐고 있으면 정리가 늦는다. 그 사이 제한 시간이 와도 자리를 잃지 않고,
    stderr 를 끝까지 기다리지 못하면 파이프를 닫아 닫힌 루프에서 transport 가 정리되며 나는 경고를 남기지 않는다."""
    async def main() -> None:
        async with AsyncKordocClient(max_workers=1, max_queue=0, request_timeout=1.5, **fault("exit-hold-stderr")) as client:
            with pytest.raises((KordocWorkerCrashed, KordocTimeout)):
                await client.parse(tmp_path / "a.docx")
            await asyncio.sleep(1)  # 버리던 워커 정리가 끝나도록
            assert free_slots(client) == 1
            with pytest.raises((KordocWorkerCrashed, KordocTimeout)):  # 자리가 있다 — QueueFull 이 아니다
                await client.parse(tmp_path / "b.docx")

    asyncio.run(main())
    gc.collect()


def test_concurrent_kills_of_one_worker(tmp_path: Path) -> None:
    """같은 워커를 두 곳에서 동시에 끝내도(aclose 와 실패 요청 정리가 겹칠 때) 서로의 stderr 정리를 깨지 않는다."""
    async def main() -> None:
        w = worker_mod.Worker(KordocConfig(**fault("exit-hold-stderr")))
        await w.start()
        msg = {"id": 1, "cmd": "parse", "file": str(tmp_path / "a.docx")}
        with pytest.raises(KordocWorkerCrashed):
            await w.request(msg, (json.dumps(msg) + "\n").encode())
        await asyncio.gather(w.kill(), w.kill())
        assert not w.alive

    asyncio.run(main())
    gc.collect()


def test_circular_option_error_is_not_reported_as_nan(tmp_path: Path) -> None:
    """순환 참조 같은 다른 직렬화 오류를 NaN·Infinity 로 안내하지 않는다 (워커를 버리지 않는 것은 그대로)."""
    pages: list = []
    pages.append(pages)
    with KordocClient(**fault("ok")) as client:
        pid = client.worker_pids()
        with pytest.raises(ValueError, match="Circular reference") as e:
            client.parse(tmp_path / "a.docx", pages=pages)
        assert "NaN" not in str(e.value)
        with pytest.raises(ValueError, match="NaN"):
            client.parse(tmp_path / "a.docx", pages=[float("nan")])
        assert client.worker_pids() == pid


def test_close_does_not_spin_on_a_finished_job_still_in_its_set() -> None:
    """닫기가 회수 작업을 볼 때 이미 끝났지만 집합에서 빼는 완료 콜백은 아직 돌지 않은 작업이 있어도 루프를 붙잡고 돌지 않는다.
    3.12+ 의 gather 는 끝난 작업만 받으면 양보 없이 바로 끝나, 그 작업을 되풀이해 기다리면 콜백이 돌 틈이 없다(CI 3.14 멈춤)."""
    script = (
        "import asyncio\n"
        "from kordoc import AsyncKordocClient\n"
        "from kordoc._client import _task\n"
        "async def finished():\n"
        "    pass\n"
        "async def main():\n"
        "    client = AsyncKordocClient()\n"
        "    _task(finished(), client._retiring)  # 닫기 작업보다 한 걸음 먼저 끝난다 — 집합에서 빼는 콜백은 그다음 차례\n"
        "    await asyncio.wait_for(client.aclose(), 5)\n"
        "asyncio.run(main())\n"
    )
    p = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=30)
    assert p.returncode == 0, p.stderr


HOLD_PIPES = """
import { spawn } from "node:child_process"
import { writeFileSync } from "node:fs"
const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: ["ignore", "inherit", "inherit"], detached: true })
holder.unref()
writeFileSync(process.env.HOLDER_PID_FILE, String(holder.pid))
process.stdout.write(JSON.stringify({ ready: true, version: "0.0.0-fault", protocol: 2,
  capabilities: ["parse", "options", "transport.images.inline", "transport.images.files"] }) + "\\n")
setInterval(() => {}, 1 << 30)
"""


def test_kill_does_not_wait_for_pipes_held_by_a_descendant(tmp_path: Path) -> None:
    """살아 있는 워커를 끝낼 때 stdout·stderr 를 물려받은 자손이 파이프를 쥐고 있어도 kill 은 그 자손을 기다리지 않는다
    (wait 는 파이프가 다 닫혀야 풀린다 — 정리 대기가 자손의 수명만큼 늘지 않게)."""
    cli = tmp_path / "hold-pipes.mjs"
    cli.write_text(HOLD_PIPES)
    pid_file = tmp_path / "holder.pid"

    async def main() -> None:
        w = worker_mod.Worker(KordocConfig(node=node_path(), cli=str(cli), env={"HOLDER_PID_FILE": str(pid_file)}))
        await w.start()
        t = time.monotonic()
        await asyncio.wait_for(w.kill(), 10)
        assert time.monotonic() - t < 5 and not w.alive

    try:
        asyncio.run(main())
        gc.collect()
    finally:
        if pid_file.exists():
            try:
                os.kill(int(pid_file.read_text()), signal.SIGKILL)
            except ProcessLookupError:
                pass
