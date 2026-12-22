"""파싱 결과 — 엔진의 ParseResult JSON 을 그대로 보존하고 자주 쓰는 필드만 타입으로 꺼낸다."""

from __future__ import annotations

import base64
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping

from ._errors import KordocParseFailed


class Image:
    """결과 이미지. 바이트는 ``read()`` 를 부를 때만 해독(inline)하거나 파일에서 읽는다(files)."""

    __slots__ = ("filename", "mime_type", "source", "path", "byte_length", "_b64", "_refused")

    def __init__(self, raw: Mapping[str, Any], assets_dir: Path | None) -> None:
        self.filename: str | None = raw.get("filename")
        self.mime_type: str | None = raw.get("mimeType")
        self.source: str | None = raw.get("source")
        ref = raw.get("dataRef")
        self._b64: str | None = raw.get("data") if isinstance(raw.get("data"), str) else None
        self._refused: str | None = None
        self.path: Path | None = None
        self.byte_length: int | None = None
        if isinstance(ref, Mapping) and assets_dir is not None:
            # dataRef.path 는 자산 폴더 안 파일 이름이다. 경로(/etc/shells·../x)는 받지 않는다. 워커가 준 값을 그대로 이으면 폴더 밖을 읽었다
            name = ref.get("path")
            if isinstance(name, str) and name not in ("", ".", "..") and not os.path.isabs(name) and os.path.basename(name) == name \
                    and "/" not in name and "\\" not in name and ":" not in name:
                self.path = assets_dir / name
                self.byte_length = int(ref["byteLength"])
            else:
                self._refused = repr(name)

    def read(self) -> bytes:
        """이미지 바이트. files 전송이면 파일을 읽는다(자산 폴더 밖을 가리키는 링크는 읽지 않는다)."""
        if self.path is not None:
            real = os.path.realpath(self.path)
            if os.path.dirname(real) != os.path.realpath(self.path.parent):
                raise ValueError(f"이미지 파일이 자산 폴더 밖을 가리킵니다: {self.path}")
            return Path(real).read_bytes()
        if self._refused is not None:
            raise ValueError(f"dataRef.path 가 자산 폴더 안 파일 이름이 아닙니다: {self._refused}")
        if self._b64 is not None:
            return base64.b64decode(self._b64)
        raise ValueError("이미지 바이트가 결과에 없습니다 (options images=False)")

    def __repr__(self) -> str:
        where = f"path={str(self.path)!r}" if self.path else "inline"
        return f"Image(filename={self.filename!r}, mime_type={self.mime_type!r}, {where})"


@dataclass(frozen=True)
class OcrBox:
    """OCR 줄의 잉크 외곽 상자 — OCR 래스터 픽셀(왼쪽 위 원점, y 아래로)."""

    x: float
    y: float
    w: float
    h: float


@dataclass(frozen=True)
class OcrLine:
    text: str
    box: OcrBox
    #: CTC 평균 신뢰도 0~1
    confidence: float
    #: 저신뢰로 버려 블록에 들어가지 않은 줄 (``ocr_lines="all"`` 일 때만 True 가 있다)
    dropped: bool = False


@dataclass(frozen=True)
class OcrPageLines:
    """OCR 쪽 하나의 줄. ``scale`` 은 래스터 px / PDF pt — 블록 bbox(PDF pt, 아래 원점)로는 ``x / scale``, ``쪽 높이 − (y + h) / scale``."""

    page_number: int
    width: int
    height: int
    scale: float
    #: 기울기 보정으로 래스터를 돌린 각(°). 좌표는 돌린 래스터 기준. 행마다 편 페이지는 ``ParseResult.ocr_dewarp`` 도 본다(둘 다 있으면 펴기를 먼저, 회전을 나중에 되돌린다)
    deskew_angle: float
    #: 텍스트층이 있는 쪽이라 그림 영역만 읽었다
    regions_only: bool
    lines: tuple[OcrLine, ...]

    @classmethod
    def from_raw(cls, raw: Mapping[str, Any]) -> "OcrPageLines":
        return cls(
            page_number=raw["pageNumber"], width=raw["width"], height=raw["height"], scale=raw["scale"],
            deskew_angle=raw["deskewAngle"], regions_only=bool(raw.get("regionsOnly", False)),
            # 상자는 x·y·w·h 만 꺼낸다 — 엔진이 키를 더해도 SDK 가 깨지지 않게(엔진·SDK 버전은 따로 간다)
            lines=tuple(OcrLine(text=ln["text"], box=OcrBox(ln["box"]["x"], ln["box"]["y"], ln["box"]["w"], ln["box"]["h"]),
                                confidence=ln["confidence"], dropped=bool(ln.get("dropped", False))) for ln in raw["lines"]),
        )


@dataclass(frozen=True)
class OcrLineCandidate:
    """OCR 줄의 읽기 후보(``ocr_line_candidates=N``). ``text`` 는 표기 후처리 전의 인식 결과, ``probability`` 는 그 읽기의 확률(모든 정렬의 합, 0~1) —
    같은 줄의 후보끼리 견줄 수 있다. 줄의 ``confidence``(가장 유력한 정렬에서 글자별 최고 확률의 평균)와는 다른 척도다."""

    text: str
    probability: float


@dataclass(frozen=True)
class OcrCharAlternative:
    """글자 대안(``ocr_chars=N``) — ``confidence`` 는 고른 글자의 ``confidence`` 와 같은 시점·같은 척도다."""

    text: str
    confidence: float


@dataclass(frozen=True)
class OcrChar:
    """OCR 줄의 글자 하나(``ocr_chars``). ``box`` 는 래스터 픽셀 — 세로는 줄 상자 그대로, 가로는 인식 시점으로 나눈 근사다.
    ``confidence`` 는 이 글자를 고른 CTC 시점의 확률, ``alternatives`` 는 같은 시점에서 다음으로 확률 높은 글자(``ocr_chars=N`` 일 때)."""

    text: str
    box: OcrBox
    confidence: float
    alternatives: tuple[OcrCharAlternative, ...] = ()


@dataclass(frozen=True)
class OcrDewarp:
    """글줄 기울기가 위아래로 달라(휴대폰 사진의 원근 등) 회전 대신 행마다 세로로 밀어 편 페이지(``ocr_dewarp``). 좌표는 편 래스터 기준이다.
    ``knots`` 는 (행 y(px), 그 행의 기울기 θ(°, ``deskew_angle`` 과 같은 뜻)) 이고 θ(y) 는 기준점 사이를 직선으로 잇는다(바깥은 끝 기준점 각).
    입력 좌표로는 ``x₀ = x``, ``y₀ = y + (x − cx)·tan θ(y)``. ``deskew_angle`` 이 0 이 아니면 그 뒤에 회전을 되돌린다."""

    cx: float
    knots: tuple[tuple[float, float], ...]


@dataclass(frozen=True)
class PageImage:
    """PDF·이미지에서 내보낸 쪽 그림. 내장 OCR의 ``OcrPageLines``와 같은 좌표를 쓰며 바이트는 ``image.read()``로 읽는다."""

    page_number: int
    width: int
    height: int
    image: Image


@dataclass(frozen=True)
class ParseResult:
    """엔진 ``parse()`` 결과. ``raw`` 는 워커가 보낸 JSON 원본(알 수 없는 필드 포함)이다."""

    raw: dict[str, Any]
    assets_dir: Path | None = None

    @property
    def success(self) -> bool:
        return bool(self.raw.get("success"))

    @property
    def file_type(self) -> str:
        return str(self.raw.get("fileType", "unknown"))

    @property
    def markdown(self) -> str:
        return self.raw.get("markdown", "")

    @property
    def blocks(self) -> list[dict[str, Any]]:
        return self.raw.get("blocks", [])

    @property
    def pages(self) -> list[dict[str, Any]] | None:
        return self.raw.get("pages")

    @property
    def ocr_lines(self) -> list[OcrPageLines] | None:
        """내장 OCR 이 읽은 쪽별 줄(``ocr_lines=True``·``"all"`` 일 때). 옵션을 안 줬거나 PDF·이미지가 아니면 None, OCR 을 돌린 쪽이 없으면 빈 목록."""
        raw = self.raw.get("ocrLines")
        return None if raw is None else [OcrPageLines.from_raw(p) for p in raw]

    @property
    def ocr_line_candidates(self) -> list[list[tuple[OcrLineCandidate, ...]]]:
        """``ocr_lines`` 의 연장 — 줄마다 인식 모델의 읽기 후보(확률 내림차순). ``ocr_line_candidates[p][i]`` 가 ``ocr_lines[p].lines[i]`` 의 후보이고,
        옵션(``ocr_line_candidates=N``)을 안 줬거나 후보가 없는 줄은 빈 튜플."""
        return [[tuple(OcrLineCandidate(c["text"], c["probability"]) for c in ln.get("candidates") or ()) for ln in p["lines"]]
                for p in self.raw.get("ocrLines") or []]

    @property
    def ocr_chars(self) -> list[list[tuple[OcrChar, ...]]]:
        """``ocr_lines`` 의 연장 — 줄마다 글자별 신뢰도·상자. ``ocr_chars[p][i]`` 가 ``ocr_lines[p].lines[i]`` 의 글자이고,
        옵션(``ocr_chars``)을 안 줬거나 글자가 없는 줄(표기 후처리로 글이 바뀐 줄 등)은 빈 튜플."""
        return [[tuple(OcrChar(c["text"], OcrBox(c["box"]["x"], c["box"]["y"], c["box"]["w"], c["box"]["h"]), c["confidence"],
                               tuple(OcrCharAlternative(a["text"], a["confidence"]) for a in c.get("alternatives") or ()))
                       for c in ln.get("chars") or ()) for ln in p["lines"]]
                for p in self.raw.get("ocrLines") or []]

    @property
    def ocr_dewarp(self) -> list[OcrDewarp | None]:
        """``ocr_lines`` 의 연장 — 페이지마다 행별 기울기 보정. ``ocr_dewarp[p]`` 가 ``ocr_lines[p]`` 의 보정이고, 행마다 펴지 않은 페이지는 None."""
        return [None if (d := p.get("dewarp")) is None else OcrDewarp(d["cx"], tuple((k[0], k[1]) for k in d["knots"]))
                for p in self.raw.get("ocrLines") or []]

    @property
    def page_images(self) -> list[PageImage]:
        """OCR을 꺼도 내보낼 수 있는 쪽 그림(``page_images=True``·``"png"``·``"webp"``·``"watermark-reduced"``, PDF·이미지 입력). 쪽 번호 순, 옵션을 안 줬으면 빈 목록."""
        return [PageImage(p["pageNumber"], p["width"], p["height"], Image(p, self.assets_dir)) for p in self.raw.get("pageImages") or []]

    @property
    def metadata(self) -> dict[str, Any] | None:
        return self.raw.get("metadata")

    @property
    def warnings(self) -> list[dict[str, Any]]:
        return self.raw.get("warnings") or []

    @property
    def error(self) -> str | None:
        return self.raw.get("error")

    @property
    def code(self) -> str | None:
        return self.raw.get("code")

    @property
    def images(self) -> list[Image]:
        return [Image(i, self.assets_dir) for i in self.raw.get("images") or []]

    def raise_for_error(self) -> "ParseResult":
        """파싱 실패면 ``KordocParseFailed`` — 성공이면 자기 자신."""
        if not self.success:
            raise KordocParseFailed(self.code, self.error or "파싱 실패")
        return self


@dataclass(frozen=True)
class WorkerWarmup:
    """워커 하나의 워밍업 결과. ``warnings`` 는 엔진 경고 그대로(예: OCR 을 건너뛴 경고는 OCR 준비 완료가 아니다)."""

    pid: int
    success: bool
    warnings: list[dict[str, Any]]
    error: str | None = None


@dataclass(frozen=True)
class WarmupReport:
    workers: list[WorkerWarmup]

    @property
    def ok(self) -> bool:
        """모든 워커에서 워밍업 문서를 파싱했는가 (경고 유무와 별개)."""
        return all(w.success for w in self.workers)
