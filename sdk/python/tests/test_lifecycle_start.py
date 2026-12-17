"""수명 관리 회귀, 시작: 겹친 시작, 취소된 시작 뒤 호출, 실패한 시작의 정리·루프 멈춤, RSS 교체 회수.
공통 픽스처(spawned)와 도우미는 conftest."""

from __future__ import annotations

import asyncio
import threading
from pathlib import Path

import pytest

import kordoc._worker as worker_mod
from kordoc import AsyncKordocClient, KordocClient, KordocStartError, KordocTimeout

from conftest import alive, fault, free_slots, live


def test_concurrent_start_respects_max_workers(tmp_path: Path, spawned: list) -> None:
    """겹친 start·지연 시작은 한 번만 워커를 띄운다. 동기 클라이언트는 루프 스레드를 하나만 둔다."""
    async def lazy() -> None:
        async with AsyncKordocClient(max_workers=1, **fault("slow", KORDOC_FAULT_DELAY_MS="300")) as client:
            await asyncio.gather(*(client.parse(tmp_path / f"{i}.docx") for i in range(4)))
            assert len(client.worker_pids()) == 1

    async def explicit() -> None:
        client = AsyncKordocClient(max_workers=2, **fault("ok"))
        await asyncio.gather(client.start(), client.start())
        assert len(client.worker_pids()) == 2 and free_slots(client) == 2
        await client.aclose()

    asyncio.run(lazy())
    assert len(spawned) == 1
    asyncio.run(explicit())
    assert len(spawned) == 3
    for _ in range(5):
        before = sum(t.name == "kordoc-sdk" for t in threading.enumerate())
        client = KordocClient(max_workers=1, **fault("ok"))
        barrier = threading.Barrier(2)
        threads = [threading.Thread(target=lambda: (barrier.wait(), client.start()), daemon=True) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(10)
        assert not any(t.is_alive() for t in threads)
        assert sum(t.name == "kordoc-sdk" for t in threading.enumerate()) - before == 1
        assert len(client.worker_pids()) == 1
        client.close()
        assert sum(t.name == "kordoc-sdk" for t in threading.enumerate()) == before
    assert live(spawned) == []


def test_start_right_after_a_cancelled_start_is_not_cancelled(tmp_path: Path, spawned: list) -> None:
    """명시 start() 가 제한 시간으로 취소된 직후(시작 작업이 워커를 끝내는 몇 ms 동안) 부른 parse·start 는
    그 취소를 넘겨받지 않고 새로 시작한다 (아무도 취소하지 않은 호출이 CancelledError 를 받으면 TaskGroup·asyncio.run 이 취소로 본다)."""
    env = fault("ok", KORDOC_FAULT_READY_DELAY_MS="500")

    async def then_parse() -> None:
        client = AsyncKordocClient(max_workers=1, **env)
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(client.start(), 0.1)
        assert (await client.parse(tmp_path / "a.docx")).success
        assert len(client.worker_pids()) == 1
        await client.aclose()

    async def retry_start() -> None:
        client = AsyncKordocClient(max_workers=2, **env)
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(client.start(), 0.1)
        await asyncio.wait_for(client.start(), 5)
        assert len(client.worker_pids()) == 2 and free_slots(client) == 2
        await client.aclose()

    async def lazy_waiting() -> None:
        # 같은 시작을 지연 시작 요청이 기다리고 있으면 끊긴 start() 는 시작을 멈추지 않는다 — 그 요청이 워커를 받는다
        client = AsyncKordocClient(max_workers=1, **env)
        t = asyncio.create_task(client.parse(tmp_path / "a.docx"))
        await asyncio.sleep(0)
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(client.start(), 0.1)
        assert (await t).success
        assert len(client.worker_pids()) == 1 and len(spawned) == before + 1
        await client.aclose()

    for _ in range(3):
        asyncio.run(then_parse())
        asyncio.run(retry_start())
        before = len(spawned)
        asyncio.run(lazy_waiting())
    assert live(spawned) == []


def test_failed_sync_start_cleanup_cannot_stop_successful_retry(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    ready = tmp_path / "ready"
    ready.touch()
    client = KordocClient(start_timeout=0.2, **fault("ok", KORDOC_FAULT_READY_STATE=str(ready),
                                                   KORDOC_FAULT_READY_DELAY_MS="2000"))
    cleaning, resume = threading.Event(), threading.Event()
    original = client._stop_loop
    errors = []

    def stop(*args, **kwargs):
        cleaning.set()
        assert resume.wait(5)
        return original(*args, **kwargs)

    monkeypatch.setattr(client, "_stop_loop", stop)

    def first():
        try:
            client.start()
        except BaseException as e:
            errors.append(e)

    thread = threading.Thread(target=first, daemon=True)
    thread.start()
    try:
        assert cleaning.wait(5)
        ready.unlink()
        client.start()
        assert client.parse(tmp_path / "a.docx").success
        resume.set()
        thread.join(5)
        assert not thread.is_alive() and isinstance(errors[0], KordocStartError)
        assert client.parse(tmp_path / "b.docx").success
    finally:
        resume.set()
        thread.join(5)
        client.close()


def test_rss_retirement_keeps_live_worker_visible_and_holds_replacement_slot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, spawned: list,
) -> None:
    async def main() -> None:
        retiring, finish = asyncio.Event(), asyncio.Event()
        replacing = asyncio.Event()
        original_quit = worker_mod.Worker.quit
        client = await AsyncKordocClient(max_workers=1, max_worker_rss_bytes=1, close_timeout=0.2,
                                        **fault("no-quit")).start()
        original_replace = client._replace

        async def quit(worker, timeout):
            retiring.set()
            await finish.wait()
            await original_quit(worker, timeout)

        async def replace(slot, spec):
            replacing.set()
            await original_replace(slot, spec)

        monkeypatch.setattr(worker_mod.Worker, "quit", quit)
        monkeypatch.setattr(client, "_replace", replace)
        pending = None
        pid = client.worker_pids()[0]
        try:
            assert (await client.parse(tmp_path / "a.docx")).success
            await asyncio.wait_for(retiring.wait(), 5)
            assert alive(pid)
            assert client.worker_pids() == [pid]
            assert [w["pid"] for w in client.worker_info()] == [pid]
            assert client.worker_info()[0]["rss"] > 1

            pending = asyncio.create_task(client.parse(tmp_path / "b.docx", timeout=0.1))
            await asyncio.wait_for(replacing.wait(), 5)
            with pytest.raises(KordocTimeout):
                await pending
            assert len(spawned) == 1 and alive(pid)
            assert client.worker_pids() == [pid]

            # A timed-out waiter must leave retirement and its slot available to the next request.
            finish.set()
            result = await asyncio.wait_for(client.parse(tmp_path / "c.docx"), 5)
            assert result.success and result.raw["pid"] != pid
            assert not alive(pid)
            assert len(spawned) == 2
        finally:
            finish.set()
            if pending is not None:
                await asyncio.gather(pending, return_exceptions=True)
            await client.aclose()
        assert not live(spawned)

    asyncio.run(main())


@pytest.mark.parametrize("observation", ["worker_pids", "worker_info"])
def test_failed_sync_start_observation_does_not_keep_loop_alive(
    monkeypatch: pytest.MonkeyPatch, observation: str,
) -> None:
    client = KordocClient(start_timeout=0.15, **fault("no-ready"))
    cleaning, release = threading.Event(), threading.Event()
    errors = []
    original = client._stop_loop

    def stop(*args, **kwargs):
        cleaning.set()
        assert release.wait(5)
        return original(*args, **kwargs)

    def start():
        try:
            client.start()
        except BaseException as e:
            errors.append(e)

    monkeypatch.setattr(client, "_stop_loop", stop)
    caller = threading.Thread(target=start, daemon=True)
    caller.start()
    try:
        assert cleaning.wait(5)
        loop_thread = client._thread
        assert getattr(client, observation)() == []
        release.set()
        caller.join(5)
        assert not caller.is_alive()
        assert len(errors) == 1 and isinstance(errors[0], KordocStartError)
        assert client._loop is None
        assert loop_thread is not None and not loop_thread.is_alive()
    finally:
        release.set()
        caller.join(5)
        client.close()


def test_all_concurrent_failed_sync_starts_stop_loop(monkeypatch: pytest.MonkeyPatch) -> None:
    client = KordocClient(start_timeout=0.15, **fault("no-ready"))
    first_submitted, second_done = threading.Event(), threading.Event()
    submitters, errors, shutdowns = [], [], []
    original_submit, original_call, original_shutdown = asyncio.run_coroutine_threadsafe, client._call, client._shutdown

    class FinishLast:  # 먼저 넘긴 start 가 나중에 끝난다 — 마지막으로 끝난 호출이 루프를 멈춰야 한다
        def __init__(self, future):
            self._future = future

        def result(self):
            assert second_done.wait(5)
            return self._future.result()

        def cancel(self):
            return self._future.cancel()

    def submit(coro, loop):
        future = original_submit(coro, loop)
        if coro.cr_code.co_name == "start":
            submitters.append(threading.get_ident())  # _call holds the real submission lock
            if len(submitters) == 1:
                first_submitted.set()
                return FinishLast(future)
        return future

    def call(coro, **kwargs):
        try:
            return original_call(coro, **kwargs)
        finally:
            if len(submitters) == 2 and threading.get_ident() == submitters[1]:
                second_done.set()

    async def shutdown():
        shutdowns.append(1)
        await original_shutdown()

    def start():
        try:
            client.start()
        except BaseException as e:
            errors.append(e)

    monkeypatch.setattr(asyncio, "run_coroutine_threadsafe", submit)
    monkeypatch.setattr(client, "_call", call)
    monkeypatch.setattr(client, "_shutdown", shutdown)
    callers = [threading.Thread(target=start, daemon=True) for _ in range(2)]
    try:
        callers[0].start()
        assert first_submitted.wait(5)
        loop_thread = client._thread
        callers[1].start()
        for caller in callers:
            caller.join(10)
        assert not any(caller.is_alive() for caller in callers)
        assert len(errors) == 2 and all(isinstance(e, KordocStartError) for e in errors)
        assert client._loop is None
        assert loop_thread is not None and not loop_thread.is_alive()
        assert len(shutdowns) == 1  # 먼저 실패한 호출은 멈추지 않고, 마지막으로 끝난 호출이 한 번 멈춘다
    finally:
        second_done.set()
        for caller in callers:
            caller.join(5)
        client.close()


@pytest.mark.parametrize("ending", ["exception", "cancelled", "waiter-cancelled"])
def test_finished_retirement_does_not_poison_the_slot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ending: str,
) -> None:
    """RSS 교체의 회수 작업이 예외·취소로 끝나도 그 자리는 이전 워커를 끝낸 뒤 새 워커로 복구한다."""
    async def main() -> None:
        quitting, finish, replacing = asyncio.Event(), asyncio.Event(), asyncio.Event()
        original_quit, original_start = worker_mod.Worker.quit, worker_mod.Worker.start
        others_alive_at_spawn: list[list[int | None]] = []
        client = await AsyncKordocClient(max_workers=1, max_worker_rss_bytes=1, **fault("ok")).start()
        original_replace = client._replace
        pid = client.worker_pids()[0]

        async def quit(worker, timeout):
            if worker.pid == pid:  # 첫 회수만 막고 실패시킨다
                quitting.set()
                await finish.wait()
                if ending == "exception":
                    raise RuntimeError("주입한 회수 실패")
            await original_quit(worker, timeout)

        async def start(worker):
            others_alive_at_spawn.append([w.pid for w in client._workers if w is not worker and w.alive])
            await original_start(worker)

        async def replace(slot, spec):
            replacing.set()
            await original_replace(slot, spec)

        monkeypatch.setattr(worker_mod.Worker, "quit", quit)
        monkeypatch.setattr(worker_mod.Worker, "start", start)
        monkeypatch.setattr(client, "_replace", replace)
        try:
            assert (await client.parse(tmp_path / "a.docx")).success  # rss 상한을 넘어 회수가 시작된다
            await asyncio.wait_for(quitting.wait(), 5)
            retiring = next(iter(client._retiring))
            if ending == "waiter-cancelled":
                waiter = asyncio.create_task(client.parse(tmp_path / "b.docx"))
                await asyncio.wait_for(replacing.wait(), 5)
                await asyncio.sleep(0)  # 대기자가 회수 작업을 기다리기 시작한다
                waiter.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await waiter
                assert alive(pid) and not retiring.done()  # 대기자의 취소는 회수를 끊지 않는다
                finish.set()
            elif ending == "cancelled":
                retiring.cancel()
            else:
                finish.set()
            await asyncio.wait_for(asyncio.wait({retiring}), 5)
            for name in ("c.docx", "d.docx"):  # 같은 자리의 이후 요청이 계속 성공한다
                result = await asyncio.wait_for(client.parse(tmp_path / name), 5)
                assert result.success and result.raw["pid"] != pid
            assert others_alive_at_spawn == [[], []]  # 이전 워커를 끝낸 뒤에만 교체 워커를 띄운다
            assert len(client.worker_pids()) <= 1  # 살아 있는 워커는 상한(1) 안
        finally:
            finish.set()
            await client.aclose()
        assert not alive(pid)

    asyncio.run(main())


@pytest.mark.parametrize("call", ["parse", "warmup", "lint_blocks"])
def test_failed_start_and_call_waiting_on_it_stop_the_loop_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, call: str,
) -> None:
    """명시 start() 와 같은 시작을 기다리던 다른 스레드의 호출이 함께 실패하면 루프는 정확히 한 번 멈추고, 다시 시작할 수 있다."""
    client = KordocClient(**fault("ok"))
    submitted, joined = threading.Event(), threading.Event()
    original_submit, original_start = asyncio.run_coroutine_threadsafe, worker_mod.Worker.start
    original_shutdown = client._shutdown
    shutdowns: list[int] = []
    errors: dict[str, BaseException] = {}
    calls = {
        "parse": lambda: client.parse(tmp_path / "a.docx"),
        "warmup": lambda: client.warmup(tmp_path / "w.docx"),
        "lint_blocks": lambda: client.lint_blocks([{"id": "p1", "text": "가"}]),
    }

    def submit(coro, loop):
        future = original_submit(coro, loop)
        name = coro.cr_code.co_name
        if name == "start":
            submitted.set()
        elif name == call:
            joined.set()
        return future

    async def fail_start(worker):
        await asyncio.to_thread(joined.wait, 5)  # 다른 스레드의 호출이 같은 시작에 합류한 뒤에 실패한다
        raise KordocStartError("주입한 시작 실패")

    async def shutdown():
        shutdowns.append(threading.get_ident())
        await original_shutdown()

    def run(name, fn):
        try:
            fn()
        except BaseException as e:
            errors[name] = e

    monkeypatch.setattr(asyncio, "run_coroutine_threadsafe", submit)
    monkeypatch.setattr(worker_mod.Worker, "start", fail_start)
    monkeypatch.setattr(client, "_shutdown", shutdown)
    first = threading.Thread(target=run, args=("start", client.start), daemon=True)
    second = threading.Thread(target=run, args=(call, calls[call]), daemon=True)
    first.start()
    try:
        assert submitted.wait(5)
        loop_thread = client._thread
        second.start()
        first.join(10)
        second.join(10)
        assert not first.is_alive() and not second.is_alive()
        assert isinstance(errors.get("start"), KordocStartError), errors
        assert isinstance(errors.get(call), KordocStartError), errors
        assert client._loop is None and loop_thread is not None and not loop_thread.is_alive()
        assert len(shutdowns) == 1
        monkeypatch.setattr(worker_mod.Worker, "start", original_start)
        client.start()  # 실패한 뒤 다시 시작하면 새 루프에서 돈다
        assert client.parse(tmp_path / "b.docx").success
    finally:
        joined.set()
        first.join(5)
        second.join(5)
        client.close()
