"""수명 관리 회귀, 워밍업·교체 워커: 독 워밍업 문서, 교체 워커 워밍업 실패·이어받기, 짧은 제한 시간과 교체, 겹친 워밍업.
공통 픽스처(sent)와 도우미는 conftest."""

from __future__ import annotations

import asyncio
import threading
import time
from pathlib import Path

import pytest

import kordoc._worker as worker_mod
from kordoc import AsyncKordocClient, KordocClient, KordocStartError, KordocTimeout, WarmupReport

from conftest import alive, fault, free_slots, ready_later


def test_poison_warmup_document_does_not_break_later_requests(tmp_path: Path, sent: list) -> None:
    """워밍업 문서가 워커를 죽이면 결과로 보고하고, 그 문서를 교체 워커에 되풀이해 이후 요청을 모두 실패시키지 않는다."""
    async def main() -> None:
        async with AsyncKordocClient(max_workers=1, **fault("by-file")) as client:
            assert (await client.parse(tmp_path / "good.docx")).success
            report = await client.warmup(tmp_path / "crash.docx")
            assert not report.ok and report.workers[0].error
            sent.clear()
            for _ in range(3):
                assert (await client.parse(tmp_path / "good.docx")).success
            # 어느 워커에서도 성공하지 못한 문서는 등록하지 않는다 — 교체 워커가 그 문서로 워밍업하다 죽지 않는다
            assert [f for _, f in sent] == ["good.docx"] * 3

    asyncio.run(main())


def test_replacement_warmup_failure_does_not_fail_the_request(tmp_path: Path) -> None:
    """교체 워커 워밍업이 워커를 죽여도 요청은 예외 없이 워밍업 없는 새 워커가 받는다."""
    state = tmp_path / "crash-now"

    async def main() -> None:
        async with AsyncKordocClient(max_workers=1, **fault("by-file", KORDOC_FAULT_STATE=str(state))) as client:
            assert (await client.warmup(tmp_path / "crash.docx")).ok  # 처음에는 성공 — 교체 워커 워밍업으로 등록된다
            state.write_text("1")  # 이제부터 그 문서는 워커를 죽인다
            with pytest.raises(KordocTimeout):
                await client.parse(tmp_path / "hang.docx", timeout=0.3)
            r = await client.parse(tmp_path / "good.docx")
            assert r.success and r.markdown.endswith("good.docx")
            assert len(client.worker_pids()) == 1

    asyncio.run(main())


def test_warmup_on_empty_slot_warms_each_worker_once_and_reports_failures(tmp_path: Path, sent: list) -> None:
    """빈 자리(교체 대기)에서 warmup() 은 새 워커를 한 번만 워밍업하고, 실패해도 예외 대신 결과로 돌려준다."""
    async def main() -> None:
        async with AsyncKordocClient(max_workers=1, **fault("by-file", KORDOC_FAULT_DELAY_MS="300")) as client:
            assert (await client.warmup(tmp_path / "w-slow.docx")).ok
            with pytest.raises(KordocTimeout):
                await client.parse(tmp_path / "hang.docx", timeout=0.3)
            sent.clear()
            report = await client.warmup(tmp_path / "w-slow.docx")
            assert report.ok and len(report.workers) == 1
            assert sent == [(report.workers[0].pid, "w-slow.docx")]
        async with AsyncKordocClient(max_workers=1, **fault("exit-on-parse")) as client:
            for _ in range(2):  # 두 번째는 첫 번째가 죽인 워커 자리 — 교체 워커 워밍업 실패를 예외로 던지지 않는다
                report = await client.warmup(tmp_path / "a.docx")
                assert len(report.workers) == 1 and not report.workers[0].success

    asyncio.run(main())


@pytest.mark.parametrize("slow", ["warmup", "ready"])
def test_short_request_timeout_recovers_after_replacement(tmp_path: Path, slow: str) -> None:
    """request_timeout 이 교체 워커 시작·워밍업보다 짧아도 시작·워밍업은 끊기지 않고 이어져, 뒤 요청이 그 워커를 받는다."""
    env = (fault("by-file", KORDOC_FAULT_DELAY_MS="1000") if slow == "warmup"
           else ready_later(tmp_path, mode="by-file", delay_ms="1000"))

    async def main() -> None:
        async with AsyncKordocClient(max_workers=1, request_timeout=0.5, **env) as client:
            if slow == "warmup":
                assert (await client.warmup(tmp_path / "w-slow.docx")).ok
            assert (await client.parse(tmp_path / "a.docx")).success
            with pytest.raises(KordocTimeout):
                await client.parse(tmp_path / "hang.docx")
            outcomes = []
            for _ in range(6):
                try:
                    outcomes.append((await client.parse(tmp_path / "a.docx")).success)
                except KordocTimeout:
                    outcomes.append("timeout")
            assert True in outcomes, outcomes
            assert outcomes[-1] is True, outcomes

    asyncio.run(main())


def test_cancel_again_while_discarding_keeps_the_slot(tmp_path: Path) -> None:
    """워커를 버리는 동안 다시 취소돼도 자리를 돌려준다 — 다음 요청이 KordocQueueFull 을 받지 않는다."""
    async def main() -> None:
        async with AsyncKordocClient(max_workers=1, max_queue=0, **fault("hang")) as client:
            t = asyncio.create_task(client.parse(tmp_path / "a.docx"))
            await asyncio.sleep(0.3)
            t.cancel()
            await asyncio.sleep(0)
            t.cancel()
            with pytest.raises(asyncio.CancelledError):
                await t
            assert free_slots(client) == 1
            with pytest.raises(KordocTimeout):  # 자리가 있다 — 새 워커가 받아 멈춘다(hang)
                await client.parse(tmp_path / "b.docx", timeout=0.5)

    asyncio.run(main())


def test_concurrent_warmups_do_not_deadlock(tmp_path: Path) -> None:
    """자리가 바쁠 때 warmup() 둘이 겹쳐도 서로 자리를 나눠 쥐고 멈추지 않는다."""
    async def main() -> None:
        async with AsyncKordocClient(max_workers=2, **fault("slow", KORDOC_FAULT_DELAY_MS="300")) as client:
            busy = [asyncio.create_task(client.parse(tmp_path / "a.docx")) for _ in range(2)]
            await asyncio.sleep(0.05)
            reports = await asyncio.wait_for(asyncio.gather(client.warmup(tmp_path / "w.docx"),
                                                            client.warmup(tmp_path / "w.docx")), 5)
            assert all(r.ok and len(r.workers) == 2 for r in reports)
            await asyncio.gather(*busy)
            assert free_slots(client) == 2

    asyncio.run(main())


def test_concurrent_warmups_after_restart(tmp_path: Path) -> None:
    """실패한 시작과 겹쳐 warmup() 둘이 경합한 뒤 새 루프에서 다시 시작해도 겹친 warmup() 은 둘 다 돈다."""
    ready = tmp_path / "ready"
    env = fault("by-file", KORDOC_FAULT_DELAY_MS="800", KORDOC_FAULT_READY_STATE=str(ready), KORDOC_FAULT_READY_DELAY_MS="3000")
    doc = tmp_path / "w-slow.docx"

    def together(*calls) -> list:
        res: list = [None] * len(calls)

        def run(i: int) -> None:
            try:
                res[i] = calls[i]()
            except BaseException as e:
                res[i] = e

        threads = [threading.Thread(target=run, args=(i,), daemon=True) for i in range(len(calls))]
        for t in threads:
            t.start()
            time.sleep(0.2)
        for t in threads:
            t.join(10)
        assert not any(t.is_alive() for t in threads), res
        return res

    def warmed(*results: object) -> bool:
        return all(isinstance(r, WarmupReport) and r.ok for r in results)

    ready.touch()  # 이 파일이 있는 동안 ready 가 늦다 — 첫 시작은 start_timeout 을 넘긴다
    client = KordocClient(max_workers=1, start_timeout=1, **env)

    def warm() -> WarmupReport:
        return client.warmup(doc)

    started, *first = together(client.start, warm, warm)  # 실패할 시작을 기다리며 warmup() 둘이 겹친다
    assert isinstance(started, KordocStartError) and not any(isinstance(r, WarmupReport) for r in first), (started, first)
    ready.unlink()
    try:
        started, *reports = together(client.start, warm, warm)
        assert started is client and warmed(*reports), (started, reports)
        assert warmed(*together(warm, warm))
    finally:
        client.close()

    ready.touch()
    aclient = AsyncKordocClient(max_workers=1, start_timeout=1, **env)

    async def overlapped() -> list:
        return list(await asyncio.wait_for(asyncio.gather(aclient.start(), aclient.warmup(doc), aclient.warmup(doc),
                                                          return_exceptions=True), 10))

    async def restart() -> None:
        try:
            started, *reports = await overlapped()
            assert started is aclient and warmed(*reports), (started, reports)
            assert warmed(*await asyncio.wait_for(asyncio.gather(aclient.warmup(doc), aclient.warmup(doc)), 10))
        finally:
            await aclient.aclose()

    first = asyncio.run(overlapped())
    assert all(isinstance(r, KordocStartError) for r in first), first
    ready.unlink()
    asyncio.run(restart())


def test_replacement_started_by_cancelled_warmup_is_warmed_before_parse(tmp_path: Path, sent: list) -> None:
    """warmup() 이 빈 자리에서 띄우던 교체 워커를 warmup() 취소 뒤 parse 가 이어받아도, 그 워커는 요청을 받기 전에
    등록된 워밍업 문서로 워밍업한다 (교체 작업을 처음 만든 호출이 아니라 받는 쪽이 바라는 문서를 따른다)."""
    async def main() -> None:
        async with AsyncKordocClient(max_workers=1, **ready_later(tmp_path, mode="by-file", delay_ms="1000")) as client:
            assert (await client.warmup(tmp_path / "w.docx")).ok
            with pytest.raises(KordocTimeout):
                await client.parse(tmp_path / "hang.docx", timeout=0.3)
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(client.warmup(tmp_path / "w.docx"), 0.3)  # 교체 워커 ready(1초) 를 기다리다 취소
            sent.clear()
            assert (await client.parse(tmp_path / "good.docx")).success
            pid = client.worker_pids()[0]
            assert sent == [(pid, "w.docx"), (pid, "good.docx")]

    async def mid_warmup() -> None:
        # 취소된 warmup() 이 아직 등록되지 않은 다른 문서로 교체 워커를 워밍업하던 중이면, 이어받은 parse 는 등록된 문서로 마저 워밍업한다
        async with AsyncKordocClient(max_workers=1, **fault("by-file", KORDOC_FAULT_DELAY_MS="800")) as client:
            assert (await client.warmup(tmp_path / "w.docx")).ok
            with pytest.raises(KordocTimeout):
                await client.parse(tmp_path / "hang.docx", timeout=0.3)
            sent.clear()
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(client.warmup(tmp_path / "x-slow.docx"), 0.3)  # 교체 워커가 x-slow(0.8초) 를 파싱하는 중
            assert (await client.parse(tmp_path / "good.docx")).success
            pid = client.worker_pids()[0]
            assert sent == [(pid, "x-slow.docx"), (pid, "w.docx"), (pid, "good.docx")]

    async def other_doc_during_ready() -> None:
        # 취소된 warmup() 이 다른 문서로 띄우던 교체 워커가 아직 ready 전이면, 띄운 뒤에 바라는 문서를 읽어 이어받은 parse 의 문서로만 워밍업한다
        async with AsyncKordocClient(max_workers=1, **ready_later(tmp_path, mode="by-file", delay_ms="1000")) as client:
            assert (await client.warmup(tmp_path / "w.docx")).ok
            with pytest.raises(KordocTimeout):
                await client.parse(tmp_path / "hang.docx", timeout=0.3)
            sent.clear()
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(client.warmup(tmp_path / "x.docx"), 0.3)  # 교체 워커 ready(1초) 를 기다리다 취소
            assert (await client.parse(tmp_path / "good.docx")).success
            pid = client.worker_pids()[0]
            assert sent == [(pid, "w.docx"), (pid, "good.docx")]

    asyncio.run(main())
    asyncio.run(mid_warmup())
    (tmp_path / "ready").unlink()
    asyncio.run(other_doc_during_ready())


def test_warmup_taking_over_a_replacement_mid_warmup_warms_it_once(tmp_path: Path, sent: list) -> None:
    """parse 가 띄운 교체 워커가 워밍업하는 중에 parse 가 시간 초과되고 warmup() 이 그 자리를 받아도 같은 문서로 두 번
    워밍업하지 않는다. 다른 문서로 부른 warmup() 은 그 문서로 한 번 더 파싱한다."""
    async def main() -> None:
        async with AsyncKordocClient(max_workers=1, **fault("by-file", KORDOC_FAULT_DELAY_MS="800")) as client:
            assert (await client.warmup(tmp_path / "w-slow.docx")).ok
            for doc, expected in (("w-slow.docx", ["w-slow.docx"]), ("other-slow.docx", ["w-slow.docx", "other-slow.docx"])):
                with pytest.raises(KordocTimeout):
                    await client.parse(tmp_path / "hang.docx", timeout=0.3)
                sent.clear()
                with pytest.raises(KordocTimeout):
                    await client.parse(tmp_path / "good.docx", timeout=0.3)  # 교체 워커 워밍업(0.8초) 중 시간 초과
                report = await client.warmup(tmp_path / doc)
                assert report.ok and len(report.workers) == 1
                pid = report.workers[0].pid
                assert sent == [(pid, f) for f in expected], (doc, sent)

    asyncio.run(main())


def test_warmup_workers_overlap_and_reports_keep_slot_order(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    async def main() -> None:
        both_entered, release = asyncio.Event(), asyncio.Event()
        entered = []
        original = worker_mod.Worker.request
        client = await AsyncKordocClient(max_workers=2, **fault("slow", KORDOC_FAULT_DELAY_MS="10")).start()
        order = [slot.worker.pid for slot in client._slots._queue]

        async def request(worker, msg, line):
            entered.append(worker.pid)
            if len(entered) == 2:
                both_entered.set()
            await release.wait()
            return await original(worker, msg, line)

        monkeypatch.setattr(worker_mod.Worker, "request", request)
        warming = asyncio.create_task(client.warmup(tmp_path / "warm.docx"))
        try:
            try:
                await asyncio.wait_for(both_entered.wait(), 3)
            except TimeoutError:
                pass
            assert both_entered.is_set(), "all acquired workers must enter warmup before either finishes"
            assert len(entered) == len(set(entered)) == 2
            assert not warming.done()
            release.set()
            report = await asyncio.wait_for(warming, 5)
            assert report.ok
            assert [worker.pid for worker in report.workers] == order
        finally:
            release.set()
            if not warming.done():
                warming.cancel()
            await asyncio.gather(warming, return_exceptions=True)
            await client.aclose()

    asyncio.run(main())


@pytest.mark.parametrize("failure", ["cancel", "exception"])
def test_parallel_warmup_settles_all_workers_before_returning_slots(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failure: str,
) -> None:
    """Acceptance coverage: sibling failures and repeated cancellation cannot release active slots."""
    async def main() -> None:
        entered, killing, release = asyncio.Event(), asyncio.Event(), asyncio.Event()
        requests, kills = set(), set()
        original_request, original_kill = worker_mod.Worker.request, worker_mod.Worker.kill
        client = await AsyncKordocClient(max_workers=2, **fault("by-file", KORDOC_FAULT_DELAY_MS="5000")).start()
        pids = client.worker_pids()

        async def request(worker, msg, line):
            if Path(msg["file"]).name != "warm-slow.docx":
                return await original_request(worker, msg, line)
            running = asyncio.create_task(original_request(worker, msg, line))
            try:
                await asyncio.sleep(0)  # original has written the request and is waiting for its response
                requests.add(worker.pid)
                if len(requests) == 2:
                    entered.set()
                await entered.wait()
                if failure == "exception" and worker.pid == pids[0]:
                    raise RuntimeError("warmup acceptance failure")
                return await running
            finally:
                if not running.done():
                    running.cancel()
                await asyncio.gather(running, return_exceptions=True)

        async def kill(worker):
            if worker.pid in pids:
                if failure == "exception" and worker.pid == pids[0]:
                    await original_kill(worker)
                    return  # 실패를 부모에게 전달한 뒤 형제 워커 종료를 기다린다
                kills.add(worker.pid)
                if failure == "exception" or len(kills) == 2:
                    killing.set()
                await release.wait()
            await original_kill(worker)

        monkeypatch.setattr(worker_mod.Worker, "request", request)
        monkeypatch.setattr(worker_mod.Worker, "kill", kill)
        warming = asyncio.create_task(client.warmup(tmp_path / "warm-slow.docx"))
        try:
            await asyncio.wait_for(entered.wait(), 5)
            if failure == "cancel":
                warming.cancel()
            await asyncio.wait_for(killing.wait(), 5)
            if failure == "cancel":
                warming.cancel()
            await asyncio.sleep(0)
            assert not warming.done()
            assert free_slots(client) == 0
            if failure == "cancel":
                assert all(alive(pid) for pid in pids)
            else:
                assert not alive(pids[0]) and alive(pids[1])
            release.set()
            with pytest.raises(asyncio.CancelledError if failure == "cancel" else RuntimeError):
                await asyncio.wait_for(warming, 5)
            assert free_slots(client) == 2
            assert not any(alive(pid) for pid in pids)
            files = [tmp_path / "after-a.docx", tmp_path / "after-b.docx"]
            results = await asyncio.wait_for(asyncio.gather(*(client.parse(file) for file in files)), 5)
            assert [r.markdown for r in results] == [f"ok:{file}" for file in files]
            assert len({r.raw["pid"] for r in results}) == 2
        finally:
            release.set()
            if not warming.done():
                warming.cancel()
            await asyncio.gather(warming, return_exceptions=True)
            remaining = client.worker_pids()
            await client.aclose()
            assert not any(alive(pid) for pid in remaining + pids)

    asyncio.run(main())
