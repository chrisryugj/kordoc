"""런타임 설정 — Node·kordoc 엔진 위치, 풀 크기, 제한 시간, 입출력 상한."""

from __future__ import annotations

import os
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping

from ._errors import KordocStartError
from ._protocol import abs_path

#: SDK 가 요구하는 워커 기능
REQUIRED_CAPABILITIES = ("parse", "options")


@dataclass(frozen=True)
class KordocConfig:
    """``KordocClient``·``AsyncKordocClient`` 설정.

    node: Node 실행 파일. 없으면 ``KORDOC_NODE`` → PATH 의 ``node``.
    cli: kordoc 엔진 진입점(``dist/cli.js`` 또는 npm 이 깐 ``kordoc`` 링크). 없으면 ``KORDOC_CLI`` → PATH 의 ``kordoc``.
        상대 경로는 설정을 만들 때(``KORDOC_CLI`` 는 클라이언트가 처음 워커를 띄울 때)의 현재 폴더 기준이다.
    max_workers: 상주 워커 수(기본 1). 코어 수로 자동으로 늘리지 않는다.
    max_queue: 워커를 기다리는 요청 수 상한. 넘으면 ``KordocQueueFull``.
    request_timeout: 요청 기본 제한 시간(초, 대기 포함). None 이면 무제한.
    start_timeout / warmup_timeout / close_timeout: 시작(ready)·워밍업 한 건·종료 대기 제한(초).
    max_worker_rss_bytes: 응답의 rss 가 이 값을 넘으면 그 워커를 작업 사이에 새 워커로 바꾼다. None 이면 끔.
    max_request_bytes / max_response_bytes: 워커에 넘기는 입출력 한 줄 상한.
    stderr_tail_bytes: 예외에 붙일 워커 stderr 끝부분 크기.
    env: 워커 환경에 덧붙일 변수(``KORDOC_OFFLINE``, ``KORDOC_MODEL_CACHE`` 등). 나머지는 현재 환경을 물려받는다.
    temp_dir: ``parse_bytes`` 임시 파일을 둘 위치(기본: 시스템 임시 폴더).
    """

    node: str | os.PathLike[str] | None = None
    cli: str | os.PathLike[str] | None = None
    max_workers: int = 1
    max_queue: int = 64
    request_timeout: float | None = None
    start_timeout: float = 30.0
    warmup_timeout: float = 300.0
    close_timeout: float = 10.0
    max_worker_rss_bytes: int | None = None
    max_request_bytes: int = 8 * 1024 * 1024
    max_response_bytes: int = 256 * 1024 * 1024
    stderr_tail_bytes: int = 64 * 1024
    env: Mapping[str, str] = field(default_factory=dict)
    temp_dir: str | os.PathLike[str] | None = None

    def __post_init__(self) -> None:
        # 잘못된 값은 만들 때 알린다. 종전엔 검사 없이 받아 0초 제한 시간·음수 상한이 워커 인자나 asyncio 에서 엉뚱하게 터졌다
        def whole(name: str, low: int, none_ok: bool = False) -> None:
            v = getattr(self, name)
            if v is None and none_ok:
                return
            if isinstance(v, bool) or not isinstance(v, int) or v < low:
                raise ValueError(f"{name} 는 {low} 이상 정수여야 합니다: {v!r}")

        def seconds(name: str, none_ok: bool = False) -> None:
            v = getattr(self, name)
            if v is None and none_ok:
                return
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not v > 0:
                raise ValueError(f"{name} 는 0 보다 큰 초여야 합니다: {v!r}")

        # 상대 경로는 만들 때의 현재 폴더로 푼다. 종전엔 워커를 띄울 때마다 그때의 현재 폴더로 풀어, 시작 뒤 os.chdir 하면
        # 교체 워커가 뜨지 않아 그 뒤 요청이 모두 실패했다. node 는 폴더가 붙은 경로만(이름만이면 PATH 에서 찾는다)
        for name in ("node", "cli"):
            v = getattr(self, name)
            if v and (name == "cli" or os.sep in os.fspath(v) or (os.altsep and os.altsep in os.fspath(v))):
                object.__setattr__(self, name, abs_path(v))
        whole("max_workers", 1)
        whole("max_queue", 0)
        whole("max_request_bytes", 1)
        whole("max_response_bytes", 1)
        whole("stderr_tail_bytes", 0)
        whole("max_worker_rss_bytes", 1, none_ok=True)
        seconds("request_timeout", none_ok=True)
        seconds("start_timeout")
        seconds("warmup_timeout")
        seconds("close_timeout")
        # env 도 만들 때 본다. 종전엔 워커를 띄울 때 asyncio 의 TypeError·ValueError 가 그대로 샜다
        if not isinstance(self.env, Mapping):
            raise TypeError(f"env 는 이름→값 매핑이어야 합니다: {self.env!r}")
        for k, v in self.env.items():
            if not isinstance(k, str) or not isinstance(v, str):
                raise TypeError(f"env 의 이름·값은 문자열이어야 합니다: {k!r}={v!r}")
            if not k or "=" in k or "\0" in k or "\0" in v:
                raise ValueError(f"env 이름은 비지 않고 '=' 와 NUL 이 없어야 하며, 값에는 NUL 이 없어야 합니다: {k!r}={v!r}")

    def command(self) -> list[str]:
        """워커 실행 인자 배열 — shell 을 거치지 않는다."""
        node = str(self.node) if self.node else os.environ.get("KORDOC_NODE") or shutil.which("node")
        cli = str(self.cli) if self.cli else os.environ.get("KORDOC_CLI") or shutil.which("kordoc")
        if not node:
            raise KordocStartError("Node 실행 파일을 찾지 못했습니다 — KordocConfig(node=...) 또는 KORDOC_NODE 를 지정하세요")
        if not cli:
            raise KordocStartError("kordoc 엔진을 찾지 못했습니다 — `npm i -g kordoc` 후 KordocConfig(cli=...) 또는 KORDOC_CLI 를 지정하세요")
        cli_path = _engine_entry(Path(cli))
        return [
            node, str(cli_path), "parse-worker", "--protocol", "2",
            "--max-request-bytes", str(self.max_request_bytes),
            "--max-response-bytes", str(self.max_response_bytes),
        ]

    def environment(self) -> dict[str, str]:
        env = dict(os.environ)
        env.update(self.env)
        return env


def _engine_entry(cli: Path) -> Path:
    """kordoc 엔진의 JS 진입점. npm 전역 설치의 ``kordoc`` 은 macOS·Linux 에서 ``dist/cli.js`` 링크라 그대로 쓴다.
    Windows ``kordoc.cmd``·pnpm 셸 shim 은 node 로 실행할 수 없어(ready 전에 끝난다) 옆의 ``node_modules/kordoc/dist/cli.js`` 로
    바꾸고, 그것도 없으면 분명한 오류를 낸다."""
    path = cli.resolve()
    if not path.is_file():
        raise KordocStartError(
            f"kordoc 엔진 경로에 파일이 없습니다: {path} — KordocConfig(cli=...) 또는 KORDOC_CLI 에 kordoc 패키지의 dist/cli.js 를 지정하세요")
    if path.suffix.lower() in (".js", ".mjs", ".cjs"):
        return path
    beside = path.parent / "node_modules" / "kordoc" / "dist" / "cli.js"
    if beside.exists():
        return beside.resolve()
    try:
        head = path.read_bytes()[:128]
    except OSError:
        head = b""
    if head.startswith(b"#!") and b"node" in head.split(b"\n", 1)[0]:
        return path  # 확장자 없는 node 스크립트
    raise KordocStartError(
        f"kordoc 엔진 경로가 셸 래퍼입니다: {path} — KordocConfig(cli=...) 또는 KORDOC_CLI 에 kordoc 패키지의 dist/cli.js 를 지정하세요")
