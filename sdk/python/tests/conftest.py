"""SDK 테스트 공통 — 실제 엔진(빌드한 dist/cli.js)과 합성 문서·Node parse() 기대 결과.

KORDOC_CLI: 엔진 진입점 (기본: 저장소 dist/cli.js — `npm run build` 필요)
KORDOC_NODE: Node 실행 파일 (기본: PATH 의 node)
KORDOC_SDK_FIXTURES: tests/fixtures/sdk-docs.ts 가 만든 디렉터리 (없으면 그 스크립트로 임시 생성 — 저장소 node_modules 필요)
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

import kordoc._worker as worker_mod
from kordoc import AsyncKordocClient

REPO =Path(__file__).resolve().parents[3]
FAULT_WORKER = REPO / "sdk" / "fixtures" / "fault-worker.mjs"
PROTOCOL_FIXTURE = REPO / "sdk" / "fixtures" / "protocol-v2.json"


def node_path() -> str:
    node = os.environ.get("KORDOC_NODE") or shutil.which("node")
    if not node:
        pytest.skip("node 가 없습니다")
    return node


@pytest.fixture(scope="session")
def engine_cli() -> str:
    cli = os.environ.get("KORDOC_CLI") or str(REPO / "dist" / "cli.js")
    if not Path(cli).exists():
        pytest.fail(f"엔진이 없습니다: {cli} — 저장소에서 `npm run build` 하거나 KORDOC_CLI 를 지정하세요")
    return cli


@pytest.fixture(scope="session")
def sdk_fixtures(tmp_path_factory: pytest.TempPathFactory) -> Path:
    given = os.environ.get("KORDOC_SDK_FIXTURES")
    if given:
        return Path(given)
    out = tmp_path_factory.mktemp("sdk-fixtures")
    subprocess.run([node_path(), "--import", "tsx", str(REPO / "tests" / "fixtures" / "sdk-docs.ts"), str(out)],
                   cwd=REPO, check=True)
    return out


@pytest.fixture(scope="session")
def manifest(sdk_fixtures: Path) -> list[dict]:
    return json.loads((sdk_fixtures / "manifest.json").read_text("utf-8"))


@pytest.fixture
def engine(engine_cli: str) -> dict:
    """KordocClient(**engine) 로 실제 엔진에 붙는다."""
    return {"node": node_path(), "cli": engine_cli}


def fault(mode: str, **env: str) -> dict:
    """KordocClient(**fault("hang")) — 장애 주입 워커."""
    return {"node": node_path(), "cli": str(FAULT_WORKER), "env": {"KORDOC_FAULT": mode, **env}}


SNAKE = {
    "tableFormat": "table_format", "htmlTables": "html_tables", "htmlCellLinks": "html_cell_links", "layoutTables": "layout_tables",
    "classifyTables": "classify_tables", "rowPages": "row_pages", "reflowPages": "reflow_pages", "scriptTags": "script_tags", "removeHeaderFooter": "remove_header_footer",
    "dedupeRunningHeaders": "dedupe_running_headers", "keepTrailingEmptyCols": "keep_trailing_empty_cols",
    "keepEmptyParagraphs": "keep_empty_paragraphs", "includeFieldPlaceholders": "include_field_placeholders",
    "inlineImages": "inline_images", "qrCodes": "qr_codes", "imageFormat": "image_format", "imagePlacement": "image_placement", "dropBlankImages": "drop_blank_images", "formulaOcr": "formula_ocr", "ocrLines": "ocr_lines", "ocrLineCandidates": "ocr_line_candidates", "ocrChars": "ocr_chars", "pageImages": "page_images", "ocrDet": "ocr_det",
    "ocrWatermark": "ocr_watermark", "ocrDetLongSide": "ocr_det_long_side", "ocrRec": "ocr_rec", "ocrRecDict": "ocr_rec_dict",
    "imageAlt": "image_alt", "xlsxPercent": "xlsx_percent", "xlsxImages": "xlsx_images", "pptxOrder": "pptx_order", "maxImages": "max_images", "maxImageBytes": "max_image_bytes",
}


def kwargs_of(options: dict) -> dict:
    return {SNAKE.get(k, k): v for k, v in options.items()}


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    # 좀비(회수 전)도 kill 0 은 성공한다 — SDK 가 wait 로 회수했는지는 ps 로 본다
    state = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return bool(state) and not state.startswith("Z")


# ─── 수명 관리 회귀(test_lifecycle*.py) 공통 ───

@pytest.fixture
def spawned(monkeypatch: pytest.MonkeyPatch) -> list[worker_mod.Worker]:
    """띄운 워커를 전부 기록 — 닫은 뒤 살아 남은 워커(누수)를 본다."""
    seen: list[worker_mod.Worker] = []
    original = worker_mod.Worker.start

    async def start(self: worker_mod.Worker) -> None:
        seen.append(self)
        await original(self)

    monkeypatch.setattr(worker_mod.Worker, "start", start)
    return seen


def live(workers: list) -> list[int]:
    return [w.pid for w in workers if w.pid is not None and alive(w.pid)]


def free_slots(client: AsyncKordocClient) -> int:
    assert client._slots is not None
    return client._slots.qsize()


def ready_later(tmp_path: Path, mode: str = "hang", delay_ms: str = "2000", **env: str) -> dict:
    """처음 워커는 바로, 교체 워커만 delay_ms 늦게 ready 를 쓰는 장애 워커."""
    return fault(mode, KORDOC_FAULT_READY_STATE=str(tmp_path / "ready"), KORDOC_FAULT_READY_DELAY_MS=delay_ms, **env)


@pytest.fixture
def sent(monkeypatch: pytest.MonkeyPatch) -> list[tuple[int | None, str]]:
    """워커에 보낸 요청 (pid, 파일 이름)."""
    seen: list[tuple[int | None, str]] = []
    original = worker_mod.Worker.request

    async def request(self: worker_mod.Worker, msg: dict, line: bytes) -> dict:
        seen.append((self.pid, Path(msg["file"]).name))
        return await original(self, msg, line)

    monkeypatch.setattr(worker_mod.Worker, "request", request)
    return seen
