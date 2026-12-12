"""63차 리뷰: 대기 순서."""

from __future__ import annotations

import asyncio
from pathlib import Path

from kordoc import AsyncKordocClient, KordocTimeout

from conftest import fault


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
