"""수명 관리 회귀: 교체 중 닫기·이중 닫기·시작 중 닫기·Ctrl-C. 공통 픽스처(spawned)와 도우미는 conftest."""

from __future__ import annotations

import asyncio
import json
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from kordoc import AsyncKordocClient, KordocClient, KordocClosed, KordocTimeout

from conftest import fault, live, ready_later


def test_sync_close_during_replacement_start_ends_other_threads(tmp_path: Path, spawned: list) -> None:
    """교체 워커가 ready 를 기다리는 동안 close 하면 그 자리를 기다리던 다른 스레드의 parse 도 KordocClosed 로 끝난다."""
    client = KordocClient(max_workers=1, **ready_later(tmp_path)).start()
    with pytest.raises(KordocTimeout):
        client.parse(tmp_path / "a.docx", timeout=0.2)  # 자리가 비었다 — 다음 요청이 교체 워커를 띄운다
    res: dict = {}

    def other() -> None:
        try:
            res["r"] = client.parse(tmp_path / "b.docx", timeout=20)
        except BaseException as e:
            res["r"] = e

    th = threading.Thread(target=other, daemon=True)
    th.start()
    time.sleep(0.3)  # 교체 워커 시작(ready 2초) 중
    client.close()
    th.join(3)
    assert not th.is_alive(), "close 뒤에도 parse 스레드가 멈춰 있다"
    assert isinstance(res["r"], KordocClosed)
    assert live(spawned) == []


def test_sync_close_during_replacement_warmup_ends_other_threads(tmp_path: Path, spawned: list) -> None:
    """교체 워커 워밍업 중에 close 해도 같다."""
    client = KordocClient(max_workers=1, **fault("by-file", KORDOC_FAULT_DELAY_MS="1500")).start()
    assert client.warmup(tmp_path / "w-slow.docx").ok
    with pytest.raises(KordocTimeout):
        client.parse(tmp_path / "hang.docx", timeout=0.3)
    res: dict = {}

    def other() -> None:
        try:
            res["r"] = client.parse(tmp_path / "b.docx", timeout=20)
        except BaseException as e:
            res["r"] = e

    th = threading.Thread(target=other, daemon=True)
    th.start()
    time.sleep(0.5)  # 교체 워커가 워밍업 문서(1.5초)를 파싱하는 중
    client.close()
    th.join(3)
    assert not th.is_alive(), "close 뒤에도 parse 스레드가 멈춰 있다"
    assert isinstance(res["r"], KordocClosed)
    assert live(spawned) == []


def test_aclose_during_replacement_start_ends_request_with_closed(tmp_path: Path, spawned: list) -> None:
    """비동기: aclose 는 띄우는 중인 교체 워커까지 정리하고, 그 자리를 기다리던 요청은 닫힌 뒤 처리되지 않는다."""
    async def main() -> None:
        client = await AsyncKordocClient(max_workers=1, **ready_later(tmp_path, mode="hang-first",
                                                                      KORDOC_FAULT_STATE=str(tmp_path / "hung"))).start()
        with pytest.raises(KordocTimeout):
            await client.parse(tmp_path / "a.docx", timeout=0.3)
        t = asyncio.create_task(client.parse(tmp_path / "b.docx"))
        await asyncio.sleep(0.3)
        await client.aclose()
        assert live(spawned) == []  # aclose 가 돌아온 시점에 이미 정리돼 있다
        with pytest.raises(KordocClosed):
            await asyncio.wait_for(t, 3)
        assert live(spawned) == []

    asyncio.run(main())


def test_aclose_during_replacement_warmup_ends_request_with_closed(tmp_path: Path, spawned: list) -> None:
    """요청 제한 시간은 교체 워커 워밍업을 끊지 않고, aclose 는 끊는다 — 그 자리를 기다리던 요청은 KordocClosed 로 끝나고 워커가 남지 않는다."""
    doc = tmp_path / "a.docx"

    async def main() -> None:
        client = await AsyncKordocClient(max_workers=1, **fault("slow", KORDOC_FAULT_DELAY_MS="1000")).start()
        await client.warmup(doc)
        with pytest.raises(KordocTimeout):
            await client.parse(doc, timeout=0.3)  # 실행 중 제한 시간 — 자리가 빈다
        with pytest.raises(KordocTimeout):
            await client.parse(doc, timeout=0.3)  # 교체 워커 워밍업(1초) 중 제한 시간 — 워밍업은 이어 간다
        assert (await client.parse(doc, timeout=5)).success
        with pytest.raises(KordocTimeout):
            await client.parse(doc, timeout=0.3)
        t = asyncio.create_task(client.parse(doc))
        await asyncio.sleep(0.4)  # 교체 워커가 워밍업 문서를 파싱하는 중
        await client.aclose()
        with pytest.raises(KordocClosed):
            await t

    asyncio.run(main())
    assert live(spawned) == []


def test_second_sync_close_waits_for_the_first(tmp_path: Path, spawned: list) -> None:
    """다른 스레드의 close 가 진행 중일 때 부른 close 는 정리가 끝날 때까지 기다린다."""
    client = KordocClient(max_workers=1, **fault("slow", KORDOC_FAULT_DELAY_MS="1500")).start()
    res: dict = {}

    def parse() -> None:
        try:
            res["p"] = client.parse(tmp_path / "a.docx")
        except BaseException as e:
            res["p"] = e

    tp = threading.Thread(target=parse, daemon=True)
    tp.start()
    time.sleep(0.2)
    t1 = threading.Thread(target=client.close, daemon=True)
    t1.start()
    time.sleep(0.2)
    client.close()
    assert live(spawned) == []
    tp.join(1)
    t1.join(1)
    assert not tp.is_alive() and not t1.is_alive()
    assert res["p"].success  # 진행 중이던 요청은 close_timeout 안에 끝났다


def test_cancelled_or_concurrent_aclose_still_closes(tmp_path: Path, spawned: list) -> None:
    """aclose 를 취소해도 닫기는 이어지고, 다시(또는 동시에) 부른 aclose 는 정리가 끝날 때까지 기다린다."""
    async def cancelled() -> None:
        client = await AsyncKordocClient(max_workers=2, **fault("slow", KORDOC_FAULT_DELAY_MS="1500")).start()
        t = asyncio.create_task(client.parse(tmp_path / "a.docx"))
        await asyncio.sleep(0.1)
        closing = asyncio.create_task(client.aclose())
        await asyncio.sleep(0.2)
        closing.cancel()
        with pytest.raises(asyncio.CancelledError):
            await closing
        await client.aclose()
        assert live(spawned) == []
        assert (await t).success

    async def concurrent() -> None:
        client = await AsyncKordocClient(max_workers=1, **fault("slow", KORDOC_FAULT_DELAY_MS="1000")).start()
        t = asyncio.create_task(client.parse(tmp_path / "a.docx"))
        await asyncio.sleep(0.1)
        first = asyncio.create_task(client.aclose())
        await asyncio.sleep(0)
        await client.aclose()
        assert live(spawned) == []
        await first
        assert (await t).success

    asyncio.run(cancelled())
    asyncio.run(concurrent())
    assert live(spawned) == []


CTRL_C = r"""
import json, os, signal, subprocess, sys, threading, time
import kordoc._worker as worker_mod
from kordoc import KordocClient

case, cfg = sys.argv[1], json.loads(sys.argv[2])
seen = []
original = worker_mod.Worker.start
async def start(self):
    seen.append(self)
    await original(self)
worker_mod.Worker.start = start

def alive(pid):
    state = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return bool(state) and not state.startswith("Z")

def interrupt_soon():
    threading.Timer(0.3, lambda: os.kill(os.getpid(), signal.SIGINT)).start()

def _try(fn, *a):
    try:
        return fn(*a)
    except BaseException as e:
        return e

signal.signal(signal.SIGINT, signal.default_int_handler)  # 백그라운드로 띄운 셸은 SIGINT 를 무시하게 물려준다
out = {}
if case == "start":
    client = KordocClient(max_workers=2, **cfg)
    interrupt_soon()
    try:
        client.start()
    except KeyboardInterrupt:
        out["interrupted"] = True
elif case == "close-early":
    client = KordocClient(max_workers=2, **cfg).start()
    client._loop.call_soon_threadsafe(time.sleep, 0.6)  # 루프가 aclose 를 꺼내기 전에 Ctrl-C 가 오게 붙잡아 둔다
    interrupt_soon()
    try:
        client.close()
    except KeyboardInterrupt:
        out["interrupted"] = True
else:
    client = KordocClient(max_workers=1, **cfg).start()
    interrupt_soon()
    th = threading.Thread(target=lambda: out.__setitem__("parse", repr(_try(client.parse, "/tmp/a.docx"))), daemon=True)
    th.start()
    time.sleep(0.1)
    try:
        client.close()
    except KeyboardInterrupt:
        out["interrupted"] = True
    th.join(3)
    out["parse_thread_alive"] = th.is_alive()
time.sleep(0.5)
out["alive"] = [w.pid for w in seen if w.pid and alive(w.pid)]
for pid in out["alive"]:
    os.kill(pid, signal.SIGKILL)  # 남은 워커는 기록만 하고 치운다 (no-quit 워커는 스스로 끝나지 않는다)
out["spawned"] = len(seen)
out["loop_threads"] = sum(t.name == "kordoc-sdk" for t in threading.enumerate())
print(json.dumps(out))
"""


@pytest.mark.parametrize("case", ["start", "close", "close-early", "retire"])
def test_ctrl_c_during_sync_start_close_or_retire_leaves_no_worker(case: str) -> None:
    """동기 start·close 중 Ctrl-C: 띄운 워커를 남기지 않고, 다른 스레드의 parse 를 멈춘 채 두지 않는다 (별도 프로세스에서).
    close-early 는 루프가 닫기를 꺼내기도 전에 끊긴 close.
    retire 는 rss 상한으로 내보내며 quit 를 기다리던 워커 — 풀에서 이미 빠져 있어 끊긴 quit 가 직접 끝내야 한다."""
    cfg = {"start": fault("ok", KORDOC_FAULT_READY_DELAY_MS="1500"),
           "close": fault("slow", KORDOC_FAULT_DELAY_MS="3000"),
           "close-early": fault("no-quit"),
           "retire": {**fault("no-quit"), "max_worker_rss_bytes": 1}}[case]
    p = subprocess.run([sys.executable, "-c", CTRL_C, case, json.dumps(cfg)], capture_output=True, text=True, timeout=30)
    out = json.loads(p.stdout.strip().splitlines()[-1])
    assert out.get("interrupted"), p.stderr
    assert out["spawned"] >= 1 and out["alive"] == [], out
    assert out["loop_threads"] == 0, out
    if case == "close":
        assert out["parse_thread_alive"] is False and "KordocClosed" in out["parse"], out
    if case == "retire":
        assert "'success': True" in out["parse"], out  # 요청이 끝나 워커가 풀에서 빠진 뒤 quit 를 기다리던 중이었다
    assert "was destroyed but it is pending" not in p.stderr and "never awaited" not in p.stderr, p.stderr


CTRL_C_SPAWN = r"""
import asyncio, json, os, signal, subprocess, sys, threading, time
from kordoc import KordocClient

case = sys.argv[2]
client = KordocClient(max_workers=1, **json.loads(sys.argv[1]))
spawns, hooked = [], []
new_loop = asyncio.new_event_loop

def make_loop():
    loop = new_loop()
    create_task = loop.create_task
    def hook(coro, **kw):
        task = create_task(coro, **kw)
        if getattr(coro, "__qualname__", "").endswith("_connect_pipes"):
            spawns.append(True)
            if len(spawns) == (1 if case == "start" else 2):
                # 워커 프로세스를 막 만들고 파이프를 잇는 asyncio 내부 작업이 아직 돌기 전 — 이 순간 Ctrl-C 로 start()·close() 가 루프를 멈추게 한다
                hooked.append(True)
                time.sleep(0.2)  # 루프를 붙잡은 채 — close() 가 넘긴 닫기는 루프가 꺼내기 전에 끊긴다
                os.kill(os.getpid(), signal.SIGINT)
                for _ in range(500):
                    if client._loop is None:
                        break
                    time.sleep(0.01)
                time.sleep(0.2)  # 루프를 멈추며 남은 작업을 끝내는 정리가 루프에 올라오기까지
        return task
    loop.create_task = hook
    return loop

def parse():
    try:
        client.parse("/tmp/a.docx")
    except Exception as e:
        out["parse"] = type(e).__name__

asyncio.new_event_loop = make_loop
signal.signal(signal.SIGINT, signal.default_int_handler)
out = {}
try:
    client.start()
    if case == "replace":
        # 워커가 죽어 다음 요청이 교체 워커를 띄우는 동안 close() 가 끊긴다 — 띄우던 작업을 처음 끊는 것이 루프를 멈추는 정리다
        os.kill(client.worker_pids()[0], signal.SIGKILL)
        for _ in range(500):
            if not client.worker_pids():
                break
            time.sleep(0.01)
        th = threading.Thread(target=parse, daemon=True)
        th.start()
        for _ in range(500):
            if hooked:
                break
            time.sleep(0.01)
        client.close()
except KeyboardInterrupt:
    out["interrupted"] = True
time.sleep(0.5)
ps = subprocess.run(["ps", "-A", "-o", "pid=,ppid=,stat=,comm="], capture_output=True, text=True).stdout.split("\n")
out["children"] = [int(p[0]) for p in (l.split(None, 3) for l in ps)  # ps 자신은 뺀다
                   if len(p) == 4 and int(p[1]) == os.getpid() and not p[2].startswith("Z") and "ps" != os.path.basename(p[3])]
out["hooked"] = bool(hooked)
out["loop_threads"] = sum(t.name == "kordoc-sdk" for t in threading.enumerate())
print(json.dumps(out))
"""


@pytest.mark.parametrize("case", ["start", "replace"])
def test_ctrl_c_while_worker_process_is_being_created_does_not_hang(case: str) -> None:
    """루프를 멈추며 남은 작업을 끝낼 때 asyncio 내부 작업(프로세스 파이프 잇기)까지 취소하지 않는다. Python 3.12 까지는 그 작업이
    취소되면 transport 가 끝나지 않아 start() 가 영원히 멈추고, 다른 스레드의 start()·close() 도 수명 잠금에서 막힌다 (별도 프로세스에서).
    replace 는 교체 워커를 띄우는 중 루프가 꺼내기도 전에 끊긴 close() — 띄우던 작업을 정리가 한 번만 끊어, 거듭된 취소가 멈춘 기다림을 풀어 주지 않는다."""
    try:
        p = subprocess.run([sys.executable, "-c", CTRL_C_SPAWN, json.dumps(fault("ok")), case],
                           capture_output=True, text=True, timeout=20)
    except subprocess.TimeoutExpired as e:
        pytest.fail(f"start()·close() 가 돌아오지 않았다\n{e.stderr}")
    out = json.loads(p.stdout.strip().splitlines()[-1])
    assert out["hooked"] and out.get("interrupted"), (out, p.stderr)
    assert out["children"] == [] and out["loop_threads"] == 0, out
    if case == "replace":
        assert out.get("parse") == "KordocClosed", out
    assert "was destroyed but it is pending" not in p.stderr and "never awaited" not in p.stderr, p.stderr


def test_aclose_during_start_leaves_no_worker(tmp_path: Path, spawned: list) -> None:
    """start(명시·지연 시작) 진행 중에 aclose 하면 start 는 KordocClosed 로 끝나고 띄운 워커를 남기지 않는다."""
    async def explicit() -> None:
        client = AsyncKordocClient(max_workers=2, **fault("ok", KORDOC_FAULT_READY_DELAY_MS="500"))
        st = asyncio.create_task(client.start())
        await asyncio.sleep(0.1)
        await client.aclose()
        with pytest.raises(KordocClosed):
            await st
        assert client.worker_pids() == [] and live(spawned) == []

    async def lazy() -> None:
        client = AsyncKordocClient(max_workers=1, **fault("ok", KORDOC_FAULT_READY_DELAY_MS="500"))
        t = asyncio.create_task(client.parse(tmp_path / "a.docx"))
        await asyncio.sleep(0.1)
        await client.aclose()
        with pytest.raises(KordocClosed):
            await t
        assert client.worker_pids() == [] and live(spawned) == []

    asyncio.run(explicit())
    asyncio.run(lazy())
    assert len(spawned) == 3 and live(spawned) == []


def test_aclose_right_as_replacement_finishes_starts_no_new_work(tmp_path: Path, spawned: list,
                                                                 monkeypatch: pytest.MonkeyPatch) -> None:
    """교체 작업이 끝나는 순간 aclose 가 시작돼 닫기가 그 작업을 못 봐도, 깨어난 요청은 워밍업·교체를 새로 띄우지 않는다."""
    original = AsyncKordocClient._spawn
    closing: list = []

    async def spawn(self: AsyncKordocClient, slot, w=None):
        w = await original(self, slot, w)
        if not closing and slot.warmed is not None and Path(slot.warmed[0][0]).name == "x-slow.docx":
            closing.append(asyncio.ensure_future(self.aclose()))
        return w

    monkeypatch.setattr(AsyncKordocClient, "_spawn", spawn)

    async def main() -> None:
        client = await AsyncKordocClient(max_workers=1, **fault("by-file", KORDOC_FAULT_DELAY_MS="800")).start()
        assert (await client.warmup(tmp_path / "w.docx")).ok
        with pytest.raises(KordocTimeout):
            await client.parse(tmp_path / "hang.docx", timeout=0.3)  # 자리가 빈다
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(client.warmup(tmp_path / "x-slow.docx"), 0.3)  # 교체 워커가 x-slow 로 워밍업하는 중
        # 이어받은 parse 는 등록된 문서(w.docx)로 마저 워밍업하려 한다 — 그 순간 닫기가 시작된다
        with pytest.raises(KordocClosed):
            await client.parse(tmp_path / "good.docx")
        await closing[0]
        assert live(spawned) == []

    asyncio.run(main())
    assert live(spawned) == []
