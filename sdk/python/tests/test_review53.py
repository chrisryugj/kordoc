"""53차 리뷰 재현: parse_bytes(suffix=...) 가 suffix 를 검사하지 않았다. 임시 파일 경로는 "input" + suffix 이고 끝나면
dirname(경로) 를 rmtree 한다. Windows 는 "\\..\\..\\x" 를 글자로 줄여 임시 폴더 밖에 쓰고, rmtree 가 그 위 폴더를 지울 수 있었다(코드상)."""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from kordoc import AsyncKordocClient, KordocClient

from conftest import fault

BAD = ["\\..\\..\\x", "/../../x", "/x", "\\x", "..", ".", "x", ".hwp/x", ".hwp\\x", ".hwp.", " .hwp", ".hw p", ".hwp\x00",
       ".아래아", "." + "a" * 17, ".hwp\n"]


@pytest.mark.parametrize("suffix", BAD)
def test_parse_bytes_rejects_suffix_with_path_parts(suffix: str, tmp_path: Path) -> None:
    temp = tmp_path / "tmp"
    temp.mkdir()

    async def main() -> None:
        async with AsyncKordocClient(**fault("ok"), temp_dir=str(temp)) as client:
            with pytest.raises(ValueError):
                await client.parse_bytes(b"x", suffix=suffix)

    asyncio.run(main())
    assert list(temp.iterdir()) == []  # 임시 루트도 만들지 않는다
    assert sorted(p.name for p in tmp_path.iterdir()) == ["tmp"]


def test_parse_bytes_keeps_plain_suffix_inside_temp_dir(tmp_path: Path) -> None:
    temp = tmp_path / "tmp"
    temp.mkdir()
    with KordocClient(**fault("ok"), temp_dir=str(temp)) as client:
        for suffix in ["", ".hwpx", ".HWP", ".pdf", ".jpeg"]:
            r = client.parse_bytes(b"x", suffix=suffix)
            path = Path(r.markdown.removeprefix("ok:"))
            assert path.name == "input" + suffix
            assert path.parent.parent.parent == temp  # temp/kordoc-sdk-*/요청 폴더/input…
            assert not path.parent.exists()  # 끝난 요청 폴더만 지운다
    assert list(temp.iterdir()) == []
