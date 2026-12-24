/**
 * 내장 텍스트 OCR 엔진 — PP-OCRv5 korean (det DBNet + rec SVTR/CTC) ONNX 추론.
 *
 * 파이프라인: 페이지 RGBA → det(선 검출) → 박스 픽셀 분석(대비·행 밴드) → 라인 crop
 *   → rec 배치(CTC 인식) → 표기 후처리 → OcrItem[]
 * (좌표는 입력 픽셀 기준 top-left origin — 호출자가 PDF 좌표계로 변환).
 *
 * 전·후처리는 공식 inference.yml 스펙 그대로:
 *  - det: BGR, 긴 변 960 리사이즈(32 배수), mean/std [0.485,0.456,0.406]/[0.229,0.224,0.225],
 *         DBPostProcess thresh 0.3 / box_thresh 0.6 / unclip_ratio 1.5
 *  - rec: BGR, 높이 48 고정 비율 리사이즈 + 우측 zero-pad(최소 폭 320), (x/255-0.5)/0.5,
 *         CTC 디코드 (blank=0, 1..N=사전, N+1=공백), text_score 0.5.
 *         줄마다 따로 계산한다(ort-pool.ts). 공식처럼 여러 줄을 최대 폭까지 채워 묶으면 결과가 달라지고 CPU 에서는 더 느렸다
 * DB 후처리의 contour+minAreaRect 는 축정렬 connected-component bbox 로 근사
 * (공문서 스캔은 수평 텍스트가 지배적).
 *
 * 공식 파이프라인 밖의 보강 (근거는 bench/ocr-accuracy.mjs 코퍼스 실측, 각 모듈 주석):
 *  - 키 큰 박스(세로로 쌓인 글자)는 행 밴드로 갈라 밴드마다 인식 (line-split.ts)
 *  - 잉크 대비가 낮은 박스(배경 도안)는 인식하지 않음 — 환각 방지
 *  - 사전 밖 공문서 기호(○ △)·둥근 따옴표·천 단위 숫자 공백 복원, 점류 조각 폐기 (postprocess.ts)
 *  - 결과 좌표는 det 박스(unclip 여백) 대신 박스 안 잉크 외곽 — 텍스트층 아이템과 같은 기하
 *
 * 의존성(onnxruntime-node, sharp)은 optional — 미설치 시 create()가 명확한 에러.
 * 모델 미다운로드 시에도 즉시 실패 — 호출자가 ensureOcrModels() 먼저.
 *
 * 나눈 모듈: 타입·조율 값·문턱값은 engine-params.ts, CTC 디코드·연결 성분 박스는 engine-decode.ts, 줄·행 표지는 row-marks.ts,
 * 숫자 다시 읽기 판정은 number-reread.ts, 의존성·모델 파일 읽기는 engine-load.ts(공개 이름은 여기서 다시 내보낸다)
 */

import type { InferenceSession } from "onnxruntime-node"
import { createHash } from "crypto"
import { readFile } from "fs/promises"
import { basename } from "path"
import { KordocError } from "../utils.js"
import { DEFAULT_OCR_MODELS, type OcrModelSelection, type OcrModelSource, ocrSelectionKey, ocrSourcePath, parseCharacterDict } from "./models.js"
import { arrowGlyph, edgeTrim, leadingBullet, tallInkCount, tallInkRuns, grayCrop, inkBounds, inkStats, leaderRuns, leadingTriangle, leadingRing, splitRowBands, stackedGlyphBands, valleyBands } from "./line-split.js"
import { restoreGlyphs, ringAsks, ringGlyph, trimInklessEnds } from "./glyph-restore.js"
import type { RingRead } from "./glyph-restore.js"
import { dropNestedFragments, isDotFragment, joinLeaderItems, restoreBulletItems, restoreSymbols } from "./postprocess.js"
import { bandBoxes, splitBoxAtCellRules, splitBoxAtRowRules, lineCrop, fillRecInput, type Box, type LineCrop, REC_HEIGHT } from "./crop.js"
import { giveUpOrtPool, type LineInput, type LineOutput, type ModelRef, ortPool } from "./ort-pool.js"
import { mergeRowOverlaps, mergedParts } from "./row-merge.js"
import { createOrtSession, disableOrtTelemetry, ortProvidersSetting } from "./runtime-env.js"
import { findOcrTextGaps, rememberOcrTextGaps } from "./text-gaps.js"
import { ctcCandidates } from "./ctc-beam.js"
import type { OcrChar, OcrLineCandidate } from "../types.js"
import { type OcrItem, type OcrPageStats, type OcrTuning, DEFAULT_OCR_TUNING, DET_MIN_SIZE, NUMBER_STRETCH, DET_MAX_BOXES, REC_MIN_WIDTH, MAX_READS, TALL_RATIO, SOLE_BAND_RATIO, ROTATE_RATIO, ORIENT_MIN_BOXES, ORIENT_TALL_SHARE, ORIENT_SAMPLE, ORIENT_MIN_CONF, ORIENT_GAIN, FLIP_MIN_BOXES, FLIP_WIDE_RATIO, KEEP_MARGIN, RETRY_SCORE, MULTI_LINE_RATIO, WEAK_LINE_SCORE, TALL_LINE_RATIO, TALL_LINE_SCORE, MARK_GLYPH, LOW_MARK_SCORE, STACK_WORD_GAP, LEADER_MIN_DOTS, LEADER_CONTEXT, detInputSize, MIN_INK_RATIO, DET_MEAN, DET_STD, type SharpFactory, type LineJob, above, CloseCall } from "./engine-params.js"
import { badThousands, singleNumberText, NUMBER_PAIR, DECIMAL_PAIR, rereadDecimalPair, rereadNumberText } from "./number-reread.js"
import { rowHeadDashes, rowTailBoxes, joinGapLeaders, rowHeadBoxes, valleyRow, midBlankRow, placeholderSquares, footerInkBox, closingParens } from "./row-marks.js"
import { median, type CharScore, lineChars, joinChars, ctcDecode, componentBoxes, decodeSteps, topSteps } from "./engine-decode.js"
import { tryImport, verifiedBytes } from "./engine-load.js"
export { DEFAULT_OCR_TUNING, DET_MAX_LONG_SIDE, detInputSize, above, CloseCall } from "./engine-params.js"
export type { OcrItem, OcrPageStats, OcrTuning } from "./engine-params.js"
export { badThousands, singleNumberText, rereadDecimalPair, rereadNumberText } from "./number-reread.js"
export { rowHeadDashes, rowTailBoxes, joinGapLeaders, rowHeadBoxes, valleyRow, midBlankRow, placeholderSquares, footerInkBox, closingParens } from "./row-marks.js"
export { lineChars, ctcDecode, componentBoxes } from "./engine-decode.js"
export type { CharScore } from "./engine-decode.js"

export type PageRecognizer = Pick<OcrEngine, "recognizePage">

/** 키 큰 잉크 덩어리(tallInkCount)로 세어지는 글자: 점·쉼표·따옴표·붙임표 말고 전부 */
const tallCh = (c: string) => !/[\s.,:;\u00b7\u2026'"\u2018-\u201d`\-_~]/.test(c)

export class OcrEngine {
  /** 읽은 crop — 화소가 같으면 다시 계산하지 않는다 (readCrop) */
  private reads = new Map<string, Promise<CropRead | null>>()

  private constructor(
    private det: InferenceSession,
    /** 이 스레드에서 읽을 때만 여는 rec 세션 */
    private recSession: { opened?: Promise<InferenceSession>; open: () => Promise<InferenceSession> },
    private recModel: ModelRef,
    private dict: string[],
    private ort: typeof import("onnxruntime-node"),
    private sharp: SharpFactory,
  ) {}

  static async create(models: OcrModelSelection = DEFAULT_OCR_MODELS): Promise<OcrEngine> {
    disableOrtTelemetry()
    const [ortMod, sharpModRaw] = await Promise.all([
      tryImport<typeof import("onnxruntime-node")>("onnxruntime-node", () => import("onnxruntime-node")),
      tryImport<{ default?: SharpFactory } & SharpFactory>(
        "sharp",
        () => import("sharp") as unknown as Promise<{ default?: SharpFactory } & SharpFactory>,
      ),
    ])
    const sharpAny = sharpModRaw as { default?: SharpFactory } | SharpFactory
    const sharpMod: SharpFactory =
      typeof sharpAny === "function" ? sharpAny : (sharpAny.default ?? (sharpAny as unknown as SharpFactory))

    const sessionOpts: import("onnxruntime-node").InferenceSession.SessionOptions = {
      graphOptimizationLevel: "all",
      logSeverityLevel: 3, // paddle2onnx 변환 잔여물 W 로그 폭주 억제
    }
    // 내장 모델은 캐시 경로에서 바로(ensureOcrModelsFor 가 검증), 로컬 파일은 한 번 읽은 바이트를 대조해 그 바이트로 연다 —
    // 대조 뒤 파일이 바뀌어도 검증하지 않은 바이트를 올리지 않는다. 로컬 파일을 모두 대조한 뒤에 세션을 만든다(하나가 틀리면 아무것도 안 올린다)
    const local = (s: OcrModelSource) => "spec" in s ? Promise.resolve(null) : verifiedBytes(s)
    const [detBytes, recBytes, dictBytes] = await Promise.all([local(models.det), local(models.rec), local(models.dict)])
    const eps = ortProvidersSetting()
    const session = (s: OcrModelSource, bytes: Uint8Array | null) =>
      bytes
        ? createOrtSession(o => ortMod.InferenceSession.create(bytes, o), sessionOpts).catch((e: unknown) => {
          // KORDOC_ORT_PROVIDERS 로 지정한 EP 를 못 쓸 때도 여기로 온다 — 원인을 함께 보여 준다
          throw new KordocError(`OCR 모델을 열지 못했습니다: ${basename(ocrSourcePath(s))} — ONNX 모델이 아니거나 손상됐거나 EP(${eps ?? "cpu"})를 쓸 수 없습니다: ${(e as Error).message}`)
        })
        : createOrtSession(o => ortMod.InferenceSession.create(ocrSourcePath(s), o), sessionOpts).catch((e: unknown) => {
          // 기본값은 기존 오류 그대로 두고, EP 를 직접 지정했을 때만 원인을 보여 준다
          if (!eps) throw e
          throw new KordocError(`OCR 세션을 만들지 못했습니다 — KORDOC_ORT_PROVIDERS(${eps}) 를 확인하세요: ${(e as Error).message}`)
        })
    const rec: OcrEngine["recSession"] = { open: () => rec.opened ??= session(models.rec, recBytes) }
    const [det, dictYml] = await Promise.all([
      session(models.det, detBytes),
      dictBytes ? new TextDecoder().decode(dictBytes) : readFile(ocrSourcePath(models.dict), "utf-8"),
      // 로컬 모델과 직접 지정한 EP 는 열어 봐야 맞는지 안다. 내장 모델은 워커가 연다
      recBytes || eps ? rec.open() : undefined,
    ])
    const dict = parseCharacterDict(dictYml)
    if (dict.length === 0) {
      throw "spec" in models.dict
        ? new Error("OCR 사전 파싱 실패 — 모델 캐시를 삭제 후 재다운로드하세요")
        : new KordocError(`OCR 사전 파싱 실패 — ${basename(models.dict.file.path)} 에 PostProcess.character_dict 목록이 없습니다`)
    }

    // 내장 rec 모델은 그래프 끝이 Softmax 라 출력이 확률이다. 로컬 모델은 모른다
    const recModel = { softmax: "spec" in models.rec, key: ocrSelectionKey({ det: models.rec, rec: models.rec, dict: models.rec }), source: recBytes ?? ocrSourcePath(models.rec) }
    return new OcrEngine(det, rec, recModel, dict, ortMod, sharpMod)
  }

  /** onnxruntime-node 1.14+ InferenceSession.release() — 구버전은 무시 */
  async destroy(): Promise<void> {
    this.reads.clear()
    for (const s of [this.det, await this.recSession.opened]) {
      const rel = (s as unknown as { release?: () => Promise<void> } | undefined)?.release
      if (typeof rel === "function") {
        try { await rel.call(s) } catch { /* ignore */ }
      }
    }
  }

  /**
   * 페이지 RGBA 픽셀 → 텍스트 라인 인식.
   * 반환 좌표는 입력 픽셀 기준. 라인은 위→아래, 좌→우 정렬.
   * @param stats 저신뢰(conf<0.5) 폐기 라인 카운트 출력 — 종전엔 무음 폐기라 관측 불가
   */
  /**
   * 박스 바깥 줄 머리 □ — 가는 테두리 □ 는 검출기가 글줄 박스에 넣지 않아 박스 왼쪽에 따로 남고 통째로 빠진다(장흥 계획 "□ 비전 및 목표",
   * 함평 "□ 국내외 여건"). 한글 넷 이상 줄의 박스 왼쪽 높이 1.6배 띠에 다른 박스가 없고, 넓힌 crop 의 맨 앞 덩어리가 속 빈 □ 인데
   * 박스 첫 글자에 걸치지 않으면 붙인다. 이 □ 는 글자 높이만큼 커(1.0배) 박스 안 판정 상한(0.92)을 1.05 로 푼다
   */
  private outerSquare(rgba: Uint8Array, width: number, it: OcrItem, items: OcrItem[]): void {
    if (/^[◎●▪□■▣❐❏○ㅇ‣\u2022·]/.test(it.text) || (it.text.match(/[가-힣]/g) ?? []).length < 4) return
    const ext = Math.round(it.h * 1.6), x = Math.max(0, it.x - ext)
    if (it.x - x < it.h * 0.8) return
    if (items.some(o => o !== it && o.x < it.x && o.x + o.w > x && o.y < it.y + it.h && o.y + o.h > it.y)) return
    const box = { x, y: it.y, w: it.x + it.w - x, h: it.h }
    const g = grayCrop(rgba, width, box)
    const b = leadingBullet(g, box.w, box.h, inkStats(g), it.x - x, 1.05)
    if (b?.mark !== "\u25a1" || b.covers) return
    // 박스 왼끝을 □ 왼끝(띠의 첫 잉크 열)으로 넓힌다
    const ink = inkStats(g), on = (v: number) => (ink.darkInk ? v <= ink.threshold : v > ink.threshold)
    let left = 0
    while (left < it.x - x && !Array.from({ length: box.h }, (_, y) => g[y * box.w + left]).some(on)) left++
    it.text = "\u25a1 " + it.text
    it.w += it.x - (x + left)
    it.x = x + left
  }

  async recognizePage(
    rgba: Uint8Array,
    width: number,
    height: number,
    stats?: OcrPageStats,
    tuning: Readonly<OcrTuning> = DEFAULT_OCR_TUNING,
    cellRules: Array<{ x1: number; y1: number; y2: number; thicknessPx: number }> = [],
    rowRules: Array<{ x1: number; x2: number; y1: number; thicknessPx: number }> = [],
  ): Promise<OcrItem[]> {
    if (width < DET_MIN_SIZE || height < DET_MIN_SIZE) return []
    const page: Reading = { exact: !tuning.approx, slack: 0 }
    const read = (jobs: LineJob[], nBest = 0, nAlternatives?: number) => this.recognizeJobs(rgba, width, jobs, nBest, nAlternatives, page)
    const detected = await this.detect(rgba, width, height, tuning, stats)
    if (stats) stats.detected = detected.length
    // 가로 표를 90° 눕혀 찍은 쪽(통계 간행물 가로 표) — 글줄 상자 대부분이 세로로 길다. 키 큰 상자 몇 개를 그대로·90°·270° 로 읽어
    // 돌린 쪽이 확실히 더 잘 읽히면 그 각을 적고 돌아간다. 상자 하나씩 돌려 읽으면(ROTATE_RATIO) 글은 나와도 표 행·열이 뒤바뀐다
    if (tuning.orientPage && stats && detected.length >= ORIENT_MIN_BOXES) {
      const tall = detected.filter(b => b.h >= b.w * TALL_RATIO)
      if (tall.length >= detected.length * ORIENT_TALL_SHARE) {
        const sample = [...tall].sort((a, b) => b.h - a.h).slice(0, ORIENT_SAMPLE)
        const rots = [0, 90, 270] as const
        const probe = await read(sample.flatMap((box, group) => rots.map(rot => ({ box, rot, group }))))
        const mean = (k: number) => sample.reduce((sum, _, i) => sum + (probe[i * rots.length + k]?.confidence ?? 0), 0) / sample.length
        const [m0, m90, m270] = rots.map((_, k) => mean(k))
        const best = Math.max(m90, m270)
        if (!above(ORIENT_MIN_CONF, best, page) && !above(m0 + ORIENT_GAIN, best, page)) {
          stats.pageRotation = above(m270, m90, page) ? 270 : 90
          return []
        }
      }
    }
    // 거꾸로 찍은 사진(영수증을 위아래 바꿔 찍음) — 검출 상자는 뒤집혀도 같은 자리에 나온다. 가로로 긴 상자 몇 개를 그대로·180° 로 읽어
    // 뒤집은 쪽이 확실히 더 잘 읽히면 그 각을 적고 돌아간다
    if (tuning.flipProbe && stats && detected.length >= FLIP_MIN_BOXES) {
      const wide = detected.filter(b => b.w >= b.h * FLIP_WIDE_RATIO)
      if (wide.length >= FLIP_MIN_BOXES) {
        const sample = [...wide].sort((a, b) => b.w - a.w).slice(0, ORIENT_SAMPLE)
        const probe = await read(sample.flatMap((box, group) => ([0, 180] as const).map(rot => ({ box, rot, group }))))
        const mean = (k: number) => sample.reduce((sum, _, i) => sum + (probe[i * 2 + k]?.confidence ?? 0), 0) / sample.length
        if (!above(ORIENT_MIN_CONF, mean(1), page) && !above(mean(0) + ORIENT_GAIN, mean(1), page)) {
          stats.pageRotation = 180
          return []
        }
      }
    }
    // 검출기가 글자 중간에서 끊은 글줄은 가르기 전에 다시 잇는다(row-merge.ts) — 칸 경계를 넘어 이어진 상자는 아래에서 경계선에 다시 갈린다
    const lines = tuning.postprocess ? await this.confirmRowMerges(rgba, width, detected, mergeRowOverlaps(rgba, width, detected), tuning, page) : detected
    const rows = rowRules.length ? lines.flatMap(b => splitBoxAtRowRules(b, rowRules)) : lines
    const boxes = cellRules.length ? rows.flatMap(b => splitBoxAtCellRules(b, cellRules)) : rows
    const footer = tuning.postprocess ? footerInkBox(rgba, width, height, boxes) : null

    // 박스 픽셀 분석 → 인식 작업(라인) 목록. group = 한 결과로 합칠 후보 묶음(회전 후보)
    const jobs: LineJob[] = []
    /** 리더로 가른 검출 박스 — 조각 인식 결과를 모아 한 아이템으로 합친다 */
    const joins: Array<{ box: Box; parts: Array<{ x: number; text: string; dotsBefore: boolean; confidence: number }>; trailDots: boolean }> = []
    let group = 0
    for (const b of boxes) {
      const gray = grayCrop(rgba, width, b)
      const ink = inkStats(gray)
      if (tuning.minInkContrast > 0 && ink.contrast < tuning.minInkContrast) continue
      // 잉크가 박스의 1% 미만이면 가는 선·티끌이다 — 연한 배경 도안 띠를 가로지르는 파란 세로선이 대비 검사를
      // 통과시키고 인식기가 도안을 "D D D … O" 로 읽었다(ice-election-cases 표지, 잉크 0.4%). 가장 가는 글자("-")도
      // 여백 포함 박스의 1.5% 안팎이라 남는다. 점 하나("·")는 여기서 빠지지만 isDotFragment 가 어차피 버린다
      if (tuning.minInkContrast > 0 && ink.inkRatio < MIN_INK_RATIO) continue
      if (tuning.splitTall && b.h >= b.w * TALL_RATIO) {
        const bands = splitRowBands(gray, b.w, b.h, ink, 0.45)
        if (bands.length >= 2) {
          for (const sub of bandBoxes(b, bands, height)) jobs.push({ box: sub, rot: 0, group: group++ })
          continue
        }
        // 글자 하나가 위아래 이웃 줄 글자 조각을 문 상자 — 띠 나누기가 끝의 조각을 버려 띠 하나만 남으면 그 띠만 읽는다. 기울기 보정한
        // 자간 넓은 목차에서 "보" 상자(높이 106)가 윗줄 "산" 아래끝·아랫줄 "농" 위끝을 물어 "본" 으로 읽혔다. 글자 꼴(폭이 높이의 절반
        // 이상, 높이 12px·상자의 25% 이상)이고 띠 밖에 버린 조각 잉크가 있을 때만 — 가는 세로 조각·점 무리를 읽으면 "4" 같은
        // 잡음이 됐고(손글씨 줄), 진한 원 속 흰 장 번호 "6" 처럼 채운 도형(잉크 35% 이상)은 띠가 바탕을 가리켜 종전대로 읽어야 남았다(정보화 계획 목차)
        const bh = bands.length === 1 ? bands[0].y1 - bands[0].y0 : 0
        const outside = (y0: number, y1: number) => {
          const isInk = (v: number) => (ink.darkInk ? v <= ink.threshold : v > ink.threshold)
          for (let y = 0; y < b.h; y++) if (y < y0 || y >= y1) for (let x = 0; x < b.w; x++) if (isInk(gray[y * b.w + x])) return true
          return false
        }
        const sole = bh && bh < b.h * SOLE_BAND_RATIO && bh >= Math.max(12, b.h * 0.25) && bands[0].x1 - bands[0].x0 >= bh * 0.5 && ink.inkRatio < 0.35 && outside(bands[0].y0, bands[0].y1)
          ? bandBoxes(b, bands, height)[0] : undefined
        if (sole) {
          jobs.push({ box: sole, rot: 0, group: group++ })
          continue
        }
        if (b.h >= b.w * ROTATE_RATIO) {
          for (const rot of [0, 90, 270] as const) jobs.push({ box: b, rot, group })
          group++
          continue
        }
      }
      // 한 줄 박스가 문 위아래 이웃 줄 글자 끝자락·좌우 끝 상자 테두리는 인식 crop 에서 배경으로 지운다 — 인식기가 받침·"|" 로
      // 읽는다 (line-split edgeTrim). 박스를 줄이면 인식 입력 배율이 바뀌어 가운뎃점이 "•" 로 커 보였다 — 박스·좌표는 그대로 둔다
      const trim = tuning.trimEdges ? edgeTrim(gray, b.w, b.h, ink) : null
      const keep = trim ? { ...trim, bg: median(gray) } : undefined
      // 목차 리더 점 무리는 인식하지 않고 앞뒤 글만 따로 인식한 뒤, 검출 박스 하나로 다시 합쳐 "제목 … 쪽번호" 아이템
      // 하나를 낸다 — 텍스트층도 목차 줄을 리더 글자까지 한 줄로 준다. 조각을 따로 두면 줄 기하가 바뀌어 뒤 단계가
      // 흔들렸다: 리더 자리를 비우면 속기록 1면 목차 줄이 2단 본문 줄로 잡혀 단 판정이 무너졌고(assembly-minutes-1179),
      // 리더를 따로 세우면 클러스터 표가 그것을 열로 삼았다(gwd-info-plan 목차). 리더 앞 조각은 점 한두 개까지 물려
      // 인식하고 물린 점은 결과 끝에서 지운다 — 끝 글자 바로 뒤에서 자르면 인식기가 오른쪽 맥락을 잃어 로마 숫자 Ⅰ 를
      // 1 로 읽었다(eval-rda "전략목표 Ⅰ"·"성과목표 Ⅰ-1", 박스 높이 0.5배 물림으로 Ⅰ·Ⅱ·Ⅲ 11줄 복원)
      const leaders = tuning.splitLeaders ? leaderRuns(gray, b.w, b.h, ink, LEADER_MIN_DOTS) : []
      if (leaders.length) {
        const join = joins.length
        joins.push({ box: b, parts: [], trailDots: false })
        let x0 = 0, dots = false
        for (const [a, c] of [...leaders, [b.w, b.w]]) {
          const bare = { x: b.x + x0, y: b.y, w: a - x0, h: b.h }
          const end = c > a ? Math.min(c, a + Math.round(b.h * LEADER_CONTEXT)) : a
          x0 = c
          if (bare.w >= DET_MIN_SIZE && inkStats(grayCrop(rgba, width, bare)).contrast >= Math.max(1, tuning.minInkContrast)) {
            jobs.push({ box: { ...bare, w: end - (bare.x - b.x) }, rot: 0, group: group++, join, dotsBefore: dots, trimDots: end > a })
            dots = false
          }
          if (c > a) dots = true
        }
        joins[join].trailDots = dots
        continue
      }
      // 지운 crop 은 원본 crop 과 한 그룹으로 둘 다 인식해 신뢰도가 높은 쪽을 쓴다 — 끝자락이 글자 획과 붙어 있거나
      // 인식기가 조각 없이도 흔들리는 줄(아이콘·로고 칸)에서 지우기가 오히려 틀리게 만들지 않게
      if (keep) jobs.push({ box: b, rot: 0, group, keep })
      jobs.push({ box: b, rot: 0, group: group++ })
    }

    if (footer) jobs.push({ box: footer, rot: 0, group: group++, footer: true })
    const results = await read(jobs, tuning.lineCandidates, tuning.chars)
    /** 읽기 후보를 받은 줄과 그때의 글 — 끝에서 글이 그대로인 줄에만 후보를 단다(이어 붙이거나 다시 읽어 고친 줄은 그 상자의 후보가 아니다) */
    const candidatesOf = tuning.lineCandidates ? new Map<OcrItem, { text: string; list: OcrLineCandidate[] }>() : undefined
    /** 글자를 받은 줄 — 후보와 같이 끝에서 글이 글자를 이은 것과 같은 줄에만 단다 */
    const charsOf = tuning.chars !== undefined ? new Map<OcrItem, OcrChar[]>() : undefined

    // 회전 후보 그룹은 최고 신뢰도 하나만
    const best = new Map<number, { job: LineJob; text: string; confidence: number; steps: number[]; stepPx: number; candidates?: OcrLineCandidate[]; charScores?: CharScore[] }>()
    // 끝자락을 지운 crop 은 원본보다 신뢰도가 KEEP_MARGIN 넘게 높을 때만 — 받침 조각 오독은 원본 0.46~0.89 → 지운 쪽 0.99 로
    // 차이가 크고, 차이가 작은 쪽은 띄어쓰기·대시 길이 같은 잡음이었다(과학영재 안내문 "gifted" → "gifed" +0.015)
    const score = (job: LineJob, confidence: number) => confidence - (job.keep ? KEEP_MARGIN : 0)
    jobs.forEach((job, i) => {
      const r = results[i]
      if (!r) return
      const cur = best.get(job.group)
      if (!cur || above(score(job, r.confidence), score(cur.job, cur.confidence), page)) best.set(job.group, { job, ...r })
    })
    // 지운 crop 만 줄 머리 가운뎃점을 읽은 그룹 — 원본 crop 은 윗줄 끝자락에 묻혀 "·" 를 놓쳤다("·군의원" → "군의원", 선관위 사례집 표
    // 칸). 공백 빼고 나머지 글이 같으면 원본 결과 앞에 "·" 를 붙인다
    jobs.forEach((job, i) => {
      const r = results[i], cur = best.get(job.group)
      if (!job.keep || !r || !cur || cur.job === job) return
      const b = cur.text.replace(/\s/g, "")
      if (r.text.replace(/\s/g, "") === "\u00b7" + b && /^[가-힣]/.test(b)) best.set(job.group, { ...cur, text: "\u00b7" + cur.text, steps: [r.steps[0], ...cur.steps] })
    })

    // 워터마크 보정 뒤 촘촘한 글줄이 긴 상자 하나씩으로 이어지면 위아래 줄까지 물어 빈 글로 읽힌다.
    // 이웃 줄도 비었거나 확실히 읽힌 경우에만 빈 줄의 가운데를 다시 읽는다. 같은 자리에 다른 검출이 있으면 중복을 피한다.
    if (tuning.postprocess && tuning.retryWatermarkRows && jobs.length <= DET_MAX_BOXES) {
      const wide = jobs.filter(j => !j.keep && !j.footer && j.join === undefined && j.rot === 0 &&
        j.box.h >= 12 && j.box.w >= j.box.h * 5)
      const empty = wide.filter(j => !best.get(j.group)?.text.trim())
      // 빈 검출이 많은 쪽은 겹침 검사 전에 건너뛴다. 추가 crop은 최대 16×3200×48 RGB.
      const narrow = empty.length > 16 ? [] : empty.flatMap(job => {
        const b = job.box
        const gap = (o: Box) => Math.abs(b.y + b.h / 2 - (o.y + o.h / 2))
        const shared = (o: Box) => Math.min(b.x + b.w, o.x + o.w) - Math.max(b.x, o.x)
        if (jobs.some(j => j.group !== job.group && shared(j.box) > 0 && gap(j.box) < Math.max(b.h, j.box.h) / 3)) return []
        const adjacent = ({ box: o }: LineJob) => o !== b && shared(o) >= Math.max(b.w, o.w) / 2 && gap(o) <= Math.min(b.h, o.h) * 2 / 3
        // 둘 다 비었으면 자기 높이의 2/3, 잘 읽힌 이웃이 기준이면 더 낮은 쪽의 2/3만 남긴다.
        const anchor = empty.some(adjacent) ? job : wide.find(j => adjacent(j) && (best.get(j.group)?.confidence ?? 0) >= RETRY_SCORE)
        if (!anchor) return []
        const pad = Math.round(b.h / 2 - Math.min(b.h, anchor.box.h) / 3)
        return [{ ...job, box: { ...b, y: b.y + pad, h: b.h - pad * 2 } }]
      })
      const reads = narrow.length ? await read(narrow, tuning.lineCandidates, tuning.chars) : []
      reads.forEach((r, i) => {
        if (!r || r.confidence < RETRY_SCORE || (r.text.match(/\p{L}/gu) ?? []).length < 4) return
        const job = narrow[i]
        best.set(job.group, { job, ...r })
      })
    }

    let items: OcrItem[] = []
    /** 아이템을 읽은 검출 상자 (그대로 읽은 줄만) — 숫자 자릿수 재인식(아래)이 같은 상자를 다시 읽는다 */
    const boxOf = new Map<OcrItem, Box>()
    /** 신뢰도에 걸려 버린 상자 — 줄 띠가 둘 이상이면 띠마다 다시 읽는다(아래) */
    const retry: Box[] = []
    /** 신뢰도 문턱 아래로 버린 한 글자 표시 기호(○·× 등) — 같은 쪽에서 같은 기호를 같은 크기로 확신한 상자가 있으면 되살린다 */
    const lowMarks: OcrItem[] = []
    // 원문자 고리 속 글자만 따로 다시 읽는다(glyph-restore ringAsks) — 사전 밖 ㉠·ⓐ 를 모델이 빠뜨리거나 ①~⑨ 로 바꿔 읽은 자리
    const ringReads = new Map<LineJob, RingRead[]>()
    if (tuning.postprocess) {
      const asks = [...best.values()].flatMap(r => r.job.rot === 0 ? ringAsks(rgba, width, r.job.box, r.text, r.steps, r.stepPx).map(a => ({ ...a, job: r.job })) : [])
      const res = asks.length ? await read(asks.map((a, k) => ({ box: a.box, rot: 0 as const, group: k }))) : []
      asks.forEach((a, k) => {
        const glyph = res[k] ? ringGlyph(res[k]!.text, a.jamo, res[k]!.confidence) : null
        if (glyph) ringReads.set(a.job, [...ringReads.get(a.job) ?? [], { x0: a.x0, x1: a.x1, glyph }])
      })
    }
    for (const r of best.values()) {
      const { job, confidence, stepPx } = r
      const { text: read, steps } = tuning.postprocess && job.rot === 0 ? trimInklessEnds(rgba, width, job.box, r.text, r.steps, stepPx) : r
      const note: { ringLead?: boolean } = {}
      const raw = tuning.postprocess && job.rot === 0 ? restoreGlyphs(rgba, width, job.box, read, steps, stepPx, note, ringReads.get(job)) : read
      let text = tuning.postprocess ? restoreSymbols(raw.trim(), note.ringLead) : raw
      if (!text.trim()) continue
      // 빗금 하나만 든 칸을 "(/:"·"(/" 로 지어 읽었다(여수 인원표 "현원/정원" 칸) — 키 큰 잉크 덩어리가 하나뿐이면 "/"
      if (tuning.postprocess && job.rot === 0 && text !== "/" && /^[(:;/)]+$/.test(text) && text.includes("/")) {
        const g = grayCrop(rgba, width, job.box)
        if (tallInkCount(g, job.box.w, job.box.h, inkStats(g)) === 1) text = "/"
      }
      // 사전 밖·작은 점으로 읽히거나 빠지는 글머리(◎ ● ▪ □) — 첫 글리프 모양으로 되살린다 (line-split.ts)
      let ringByShape = false
      if (tuning.postprocess && job.rot === 0 && !/^[◎●▪□■▣❐❏○ㅇ◆◇◈]/.test(text)) {
        const chars = [...read], k = chars.findIndex(c => c.trim())
        if (k >= 0 && steps.length === chars.length) {
          const g = grayCrop(rgba, width, job.box)
          const b = leadingBullet(g, job.box.w, job.box.h, inkStats(g), (steps[k] + 0.5) * stepPx)
          // ◎ 는 "O" 로 잘못 읽은 자리만 바꾼다(장식 아이콘에 끼워 넣지 않게). ●▪ 는 본문 줄(뒤 글 한글 4음절 이상)에서만 —
          // 표 칸의 큰 가운뎃점("·수학"·"·승합", 글꼴에 따라 네모·원으로 그려짐)은 정답도 "·" 다
          const body = (text.match(/[가-힣]/g) ?? []).length >= 4
          const miss = /^[Oo0•·ㆍ∙‧○]/.test(text)
          // © 로도 읽는다(1° 기울인 함평 목차 ◎ 열)
          if (b?.mark === "\u25ce" && b.covers && /^[Oo0○©]/.test(text)) { text = b.mark + " " + text.slice(1).trimStart(); ringByShape = true }
          // □ 는 인식에서 빠진 자리만(첫 글자 앞) — 모델은 사전에 □ 가 있어도 내지 않고 통째로 빠뜨린다
          else if (b?.mark === "\u25a1" || b?.mark === "\u25a3") { if (!b.covers && body) text = b.mark + " " + text }
          // 마름모 ◆◇◈ 는 사전 밖이라 다른 기호(√ 등)로 읽거나 빠뜨린다 — 기호 글자 자리면 바꾸고, 빠졌으면 본문 줄에 붙인다
          else if (b?.mark === "\u25c6" || b?.mark === "\u25c7" || b?.mark === "\u25c8") {
            if (b.covers ? /^[\p{S}\p{P}]/u.test(text) : body) text = b.covers ? b.mark + " " + text.slice(1).trimStart() : b.mark + " " + text
          }
          // ❐ 는 모델이 자모 ㅁ 으로 읽거나 빠뜨린다 — 그림자 모양으로 정했으니 그 글자를 바꾸거나 붙인다
          else if (b?.mark === "\u2023") { if (b.covers ? text.startsWith("\u2192") : body) text = b.covers ? b.mark + " " + text.slice(1).trimStart() : b.mark + " " + text }
          else if (b?.mark === "\u2750" || b?.mark === "\u274f") { if (b.covers ? /^[ㅁ口]/.test(text) : body) text = b.covers ? b.mark + text.slice(1) : b.mark + " " + text }
          else if (b && b.mark !== "\u25ce" && body) text = b.covers ? (miss ? b.mark + " " + text.slice(1).trimStart() : text) : b.mark + " " + text
          // 통째로 빠진 고리 글머리 ○ — 첫 글자 앞 맨 왼쪽 조각이 도형 ○ 일 때만 (line-split leadingRing)
          else if (!b && body && /^[가-힣]/.test(chars[k]) && leadingRing(g, job.box.w, job.box.h, inkStats(g), (steps[k] + 0.5) * stepPx)) text = "\u25cb " + text
        }
      }
      // 숫자 앞 △·▲ 는 사전 밖이라 빈칸으로 사라진다 — 박스 맨 앞 글자 모양으로 되살린다 (line-split.ts)
      if (tuning.postprocess && /^\d/.test(text) && job.rot === 0) {
        const g = grayCrop(rgba, width, job.box)
        const tri = leadingTriangle(g, job.box.w, job.box.h, inkStats(g))
        if (tri) text = tri + text
      }
      // 홀로 선 화살표는 모양대로 — 사전에 → 만 있다 (line-split arrowGlyph)
      if (tuning.postprocess && text === "\u2192" && job.rot === 0 && job.join === undefined) {
        const g = grayCrop(rgba, width, job.box)
        text = arrowGlyph(g, job.box.w, job.box.h, inkStats(g)) ?? text
      }
      // 쪽 번호 꼴만 받고 막대는 붙임표로(OCR 코퍼스 정답 쪽 번호 31곳 모두 "-")
      if (job.footer) {
        if (!/^[-\u2013\u2014]?\s*(?:\d{1,4}|[ivxIVXⅰ-ⅹⅠ-Ⅹ]{1,4})\s*[-\u2013\u2014]?$/.test(text.trim())) continue
        text = text.replace(/[\u2013\u2014]/g, "-")
      }
      if (tuning.postprocess && isDotFragment(text)) continue
      // 모양으로 정한 ◎ 하나만 든 상자(목차 ◎ 열)는 인식 신뢰도와 상관없이 받는다 — 기울기 보정 뒤 "◎" 를 0.27~0.43 으로 읽어 열 절반이 빠졌다
      if (confidence < tuning.textScore && !(ringByShape && text.trim() === "\u25ce")) {
        if (tuning.postprocess && job.rot === 0 && job.join === undefined && !job.footer) retry.push(job.box)
        if (tuning.postprocess && job.rot === 0 && job.join === undefined && !job.footer && MARK_GLYPH.test(text.trim()) && confidence >= LOW_MARK_SCORE) {
          lowMarks.push({ text: text.trim(), ...this.itemBox(rgba, width, job.box, tuning), confidence })
        }
        if (stats) {
          stats.droppedLowConf++
          stats.dropped?.push({ text, ...this.itemBox(rgba, width, job.box, tuning), confidence })
          if (r.candidates && job.join === undefined && stats.dropped) stats.dropped[stats.dropped.length - 1].candidates = r.candidates
          if (r.charScores && job.rot === 0 && job.join === undefined && stats.dropped) {
            const it = stats.dropped[stats.dropped.length - 1], list = lineChars(r.text, r.steps, r.charScores, job.box.x, r.stepPx, it)
            const fit = list && joinChars(list, it.text)
            if (fit) it.chars = fit
          }
        }
        continue
      }
      if (job.join !== undefined) {
        if (job.trimDots) text = text.replace(/[\s.:\u00b7\u2022\u2024\u2025\u2026\u2219\u22c5\u318d]+$/u, "")
        if (text) joins[job.join].parts.push({ x: job.box.x, text, dotsBefore: job.dotsBefore === true, confidence })
        continue
      }
      const item = { text, ...this.itemBox(rgba, width, job.box, tuning), confidence }
      if (r.candidates) candidatesOf?.set(item, { text, list: r.candidates })
      const list = r.charScores && job.rot === 0 ? lineChars(r.text, r.steps, r.charScores, job.box.x, r.stepPx, item) : undefined
      if (list) charsOf?.set(item, list)
      if (job.rot === 0) rememberOcrTextGaps(item, findOcrTextGaps(rgba, width, job.box, read, text, steps, stepPx))
      if (job.rot === 0 && job.keep === undefined) boxOf.set(item, job.box)
      items.push(item)
    }
    // 천 단위 쉼표 뒤 자릿수가 3 이 아닌 수("37,369,00"·"2,618,631,00,000") — 자간 좁은 숫자 글꼴에서 같은 숫자 연속을 CTC 가 한 자로
    // 합쳤다(관보 계속비). 그 상자만 가로로 늘려 다시 읽어, 자릿수가 바로 서고 숫자 밖 글은 같으면 바꾼다
    for (const stretch of tuning.postprocess ? NUMBER_STRETCH : []) {
      // 수 하나만 든 상자만 — 여러 값이 붙은 상자("7,3022,6071,364…")를 다시 읽으면 틈 정보가 바뀌어 칸 가르기가 흔들렸다(통계표)
      const fix = items.filter(it => boxOf.has(it) && singleNumberText(it.text) && badThousands(it.text))
      if (!fix.length) break
      const res = await read(fix.map((it, k) => ({ box: boxOf.get(it)!, rot: 0 as const, group: k, stretch })))
      fix.forEach((it, k) => {
        const r = res[k]
        // 다시 읽어도 수 하나여야 — 공백 없이 붙은 여러 값("6,8052,2951…")이 띄어 읽히면 그 줄만 모양이 달라져 행 펼치기가 깨졌다
        if (!r || /\s/.test(r.text.trim()) || badThousands(r.text) || above(it.confidence - 0.05, r.confidence, page)) return
        const merged = rereadNumberText(it.text, r.text)
        if (merged === null) return
        it.text = merged
        rememberOcrTextGaps(it, findOcrTextGaps(rgba, width, boxOf.get(it)!, r.text, it.text, r.steps, r.stepPx))
      })
    }
    // 소수 짝("12.1/18.1", 기온 최저/최고) — 좁은 숫자 글꼴에서 점이 앞뒤 숫자에 붙어 빠졌다("121/18.1"·"124/188", 날씨 표). 쪽의 수 짝
    // 다섯 이상에 60% 넘게 양쪽이 소수일 때만 점이 빠진 짝을 늘려 다시 읽는다(rereadDecimalPair)
    const pairs = tuning.postprocess ? items.filter(it => boxOf.has(it) && NUMBER_PAIR.test(it.text.trim())) : []
    let undotted = pairs.filter(it => !DECIMAL_PAIR.test(it.text.trim()))
    if (pairs.length >= 5 && pairs.length - undotted.length >= pairs.length * 0.6) {
      for (const stretch of NUMBER_STRETCH) {
        if (!undotted.length) break
        const res = await read(undotted.map((it, k) => ({ box: boxOf.get(it)!, rot: 0 as const, group: k, stretch })))
        undotted = undotted.filter((it, k) => {
          const r = res[k]
          const fixed = r && !above(it.confidence - 0.05, r.confidence, page) ? rereadDecimalPair(it.text, r.text) : null
          if (fixed === null) return true
          it.text = fixed
          return false
        })
      }
    }
    // 두 줄을 한 상자로 잡았지만 문턱은 넘긴 줄 — 줄 간격 좁은 여러 줄 칸에서 윗줄 상자가 아랫줄까지 덮어(높이 60px, 쪽 상자 높이 중앙값 51 의
    // 1.1배 넘게) "서울특별시 은평구, 대전광역시 …" 를 "서울시은평구대전광역시…" 0.60 으로 읽었다(복지사업 우수기관 표). 가운데 빈 행에서
    // 두 줄로 갈라 다시 읽고, 두 줄 모두 원래보다 0.1 넘게 확신하고 0.85 이상일 때만 바꾼다(한글 두 자 넘게 읽힌 줄만 — 영문 손글씨 그림은 갈라도 쓰레기였다)
    if (tuning.postprocess) {
      const hs = [...boxOf.values()].map(b => b.h).sort((x, y) => x - y)
      const medH = hs.length ? hs[hs.length >> 1] : 0
      const tall = items.filter(it => {
        const b = boxOf.get(it)
        return b && medH && b.h >= medH * TALL_LINE_RATIO && it.confidence < TALL_LINE_SCORE && b.w >= b.h * 3 && (it.text.match(/[가-힣]/g) ?? []).length >= 2
      })
      const halves: Array<{ it: OcrItem; top: Box; bottom: Box }> = []
      for (const it of tall) {
        const b = boxOf.get(it)!
        const gray = grayCrop(rgba, width, b)
        const cut = midBlankRow(gray, b.w, b.h, inkStats(gray)) ?? valleyRow(gray, b.w, b.h, inkStats(gray))
        if (cut) halves.push({ it, top: { ...b, h: cut[0] }, bottom: { ...b, y: b.y + cut[1], h: b.h - cut[1] } })
      }
      const res = halves.length ? await read(halves.flatMap((hv, k) => [{ box: hv.top, rot: 0 as const, group: 2 * k }, { box: hv.bottom, rot: 0 as const, group: 2 * k + 1 }])) : []
      halves.forEach((hv, k) => {
        const a = res[2 * k], c = res[2 * k + 1]
        const need = Math.max(hv.it.confidence + 0.1, 0.85)
        // 확신 못 한 조각은 그 자리를 다른 아이템이 반 넘게 덮을 때만 버린다 — 앞뒤 줄 글자 끝자락을 또 읽은 조각이다
        const covered = (bx: Box) => items.some(o => o !== hv.it && Math.max(0, Math.min(bx.x + bx.w, o.x + o.w) - Math.max(bx.x, o.x)) * Math.max(0, Math.min(bx.y + bx.h, o.y + o.h) - Math.max(bx.y, o.y)) * 2 > bx.w * bx.h)
        const parts: OcrItem[] = []
        for (const [r, box] of [[a, hv.top], [c, hv.bottom]] as const) {
          if (r && !above(need, r.confidence, page) && r.text.trim()) parts.push({ text: restoreSymbols(restoreGlyphs(rgba, width, box, r.text, r.steps, r.stepPx).trim()), ...this.itemBox(rgba, width, box, tuning), confidence: r.confidence })
          else if (!covered(box)) return
        }
        if (parts.length) items.splice(items.indexOf(hv.it), 1, ...parts)
      })
    }
    // 두 줄을 한 상자로 잡아 인식이 무너진 표 칸 — 상자가 넓어 세로로 긴 상자 가르기(splitTall)에 안 걸린다(여수 인원표 "산 단 환 경 /
    // 관 리 과" 가 "살다까" 로 읽혀 버려짐). 버려질 상자만 가운데 빈 행에서 두 줄로 갈라 다시 읽어 신뢰도를 넘는 줄을 받는다
    // 빈 글로 읽힌 상자 — 세로로 쌓인 글자 상자는 한 줄로 읽으면 아무것도 안 나오기도 한다(아래 세로 글자 다시 읽기만)
    const blank = tuning.postprocess ? jobs.filter(j => j.rot === 0 && j.join === undefined && !j.footer && !j.keep && !best.has(j.group)).map(j => j.box) : []
    // 쪽 한 줄 높이: 확신해 읽은 가로 줄 상자 높이의 중앙값(여덟 줄 이상일 때)
    const sure = [...boxOf.entries()].filter(([it, b]) => it.confidence >= RETRY_SCORE && b.w >= b.h * 1.5).map(([, b]) => b.h).sort((a, b) => a - b)
    const lineH = sure.length >= 8 ? sure[sure.length >> 1] : 0
    /** 쪽 한 줄 높이의 MULTI_LINE_RATIO 배 넘는 상자(세로 상자 가르기에 안 걸리는 꼴)를 골짜기 행에서 줄 수만큼 가른 상자들. 줄 수는
     *  높이÷한 줄 높이를 반올림한 값부터 하나 적은 값까지(상자가 이웃 줄 끝자락을 물어 높이가 부풀기도 한다). 못 가르면 null */
    const valleySplit = (b: Box): Box[] | null => {
      // 한 줄 높이 두 배보다 좁은 상자는 글자를 세로로 쌓은 칸이다(통계표 머리 "대/구". 갈라 읽으면 한 글자 띠라 버려졌다)
      if (!lineH || b.h >= b.w * TALL_RATIO || b.h < lineH * MULTI_LINE_RATIO || b.w < lineH * 2) return null
      // 표 칸 안(양옆 칸 세로 괘선 조각이 상자 높이 80% 이상을 덮음)만. 수식 줄(수능 수학)·손글씨 줄은 위아래로 큰 글자가 골짜기를 만들어
      // 줄을 잘못 갈랐다. 여러 줄 상자는 칸 행 경계를 넘어 잡히기도 해 한 칸 괘선이 상자 전체를 덮기를 요구하지 않는다
      const ruled = (left: boolean) => cellRules.filter(r => left ? r.x1 <= b.x + 2 : r.x1 >= b.x + b.w - 2)
        .reduce((s, r) => s + Math.max(0, Math.min(r.y2, b.y + b.h) - Math.max(r.y1, b.y)), 0) >= b.h * 0.8
      if (!ruled(true) || !ruled(false)) return null
      const gray = grayCrop(rgba, width, b), ink = inkStats(gray)
      const n = Math.min(4, Math.round(b.h / lineH))
      for (const k of [n, n - 1]) {
        const bands = valleyBands(gray, b.w, b.h, ink, k)
        if (bands) return bandBoxes(b, bands, height)
      }
      return null
    }
    // 여러 줄을 문 상자를 문턱 넘게만 읽은 줄. 갈라 다시 읽어 줄마다 확신하고 평균이 뚜렷이 오르면 바꾼다(촘촘한 표 칸 "신경계 / 두통" → "실걸계" .57)
    if (tuning.postprocess && lineH) {
      const weak = items.flatMap(it => {
        const b = boxOf.get(it)
        const parts = b && it.confidence < WEAK_LINE_SCORE ? valleySplit(b) : null
        return parts && parts.length >= 2 ? [{ it, parts }] : []
      })
      const flat = weak.flatMap(w => w.parts)
      const res = flat.length ? await read(flat.map((box, k) => ({ box, rot: 0 as const, group: k }))) : []
      let k = 0
      for (const w of weak) {
        const rs = res.slice(k, k += w.parts.length)
        if (rs.some(r => !r || r.confidence < RETRY_SCORE || !r.text.trim())) continue
        if (above(w.it.confidence + 0.15, rs.reduce((s, r) => s + r!.confidence, 0) / rs.length, page)) continue
        const parts = w.parts.map((box, i) => ({ text: restoreSymbols(restoreGlyphs(rgba, width, box, rs[i]!.text, rs[i]!.steps, rs[i]!.stepPx).trim()), ...this.itemBox(rgba, width, box, tuning), confidence: rs[i]!.confidence }))
        items.splice(items.indexOf(w.it), 1, ...parts)
      }
    }
    if (retry.length || blank.length) {
      const subs: Box[] = []
      /** 골짜기 행으로 가른 띠 (valleySplit) */
      const valleyed = new Set<Box>()
      /** 세로로 쌓인 글자 상자 — 글자 띠마다 한 자씩 다시 읽는다 */
      const stacks: Array<{ box: Box; parts: Box[]; word: boolean }> = []
      for (const b of [...retry, ...blank]) {
        const gray = grayCrop(rgba, width, b)
        const ink = inkStats(gray)
        const cut = retry.includes(b) ? midBlankRow(gray, b.w, b.h, ink) : null
        // 가로 글줄만 — 좁은 세로쓰기 조직도 칸("중앙노동위원회")의 두 글자 조각("원회")은 순서가 섞여 들어갔다(web068). 표 칸 안(양옆에 칸
        // 세로 괘선) 상자는 줄 폭이 줄 높이 두 배면 가로 글줄이다 — 세 배를 요구하면 머리 칸 두 줄 "연금 / 수급자"(줄 높이 36·상자 폭 105)가
        // 갈리지 않고 "주자"로 읽혀 버려졌다. 칸 밖(그림 이름표 "주사바늘")은 정답이 그림 글을 빼므로 종전대로 세 배
        const inCell = cellRules.some(r => r.x1 <= b.x + 2 && r.y1 <= b.y && r.y2 >= b.y + b.h) && cellRules.some(r => r.x1 >= b.x + b.w - 2 && r.y1 <= b.y && r.y2 >= b.y + b.h)
        if (cut && b.w >= (inCell ? 2 : 3) * Math.max(cut[0], b.h - cut[1])) { subs.push({ ...b, h: cut[0] }, { ...b, y: b.y + cut[1], h: b.h - cut[1] }); continue }
        // 빈 행 없이 줄끼리 맞닿은 여러 줄 상자는 골짜기 행에서 줄 수만큼 가른다(촘촘한 표 칸 "구역 / 설사" 가 한 상자로 .10)
        const valley = retry.includes(b) ? valleySplit(b) : null
        if (valley) { subs.push(...valley); for (const v of valley) valleyed.add(v); continue }
        const bands = stackedGlyphBands(gray, b.w, b.h, ink)
        // 띠 사이 틈이 글자 높이 0.3배 안이면 세로쓰기 낱말("서/울" 틈 4px·글자 21px) — 한 아이템으로. 더 벌어지면 위아래 두 줄 끝 글자
        // ("자주식 대 / 기계식 대" 틈 8px·글자 22px)라 띠마다 아이템으로 둔다(붙이면 "대대" 가 한 줄에 갔다)
        if (bands) stacks.push({ box: b, parts: bandBoxes(b, bands, height), word: bands.every((x, i) => i === 0 || x.y0 - bands[i - 1].y1 <= STACK_WORD_GAP * Math.max(x.y1 - x.y0, bands[i - 1].y1 - bands[i - 1].y0)) })
      }
      // 이미 읽힌 아이템과 반 넘게 겹치는 줄은 뺀다 — 검출기가 두 줄 상자와 아랫줄 상자를 함께 내 "봉림동" 이 두 번 들어갔다(창원 계획)
      const overlap = (a: Box, o: OcrItem) => Math.max(0, Math.min(a.x + a.w, o.x + o.w) - Math.max(a.x, o.x)) * Math.max(0, Math.min(a.y + a.h, o.y + o.h) - Math.max(a.y, o.y))
      for (let k = subs.length - 1; k >= 0; k--) if (subs[k].h < 8 || items.some(o => overlap(subs[k], o) * 2 > subs[k].w * subs[k].h)) subs.splice(k, 1)
      const res = subs.length ? await read(subs.map((box, k) => ({ box, rot: 0 as const, group: k }))) : []
      subs.forEach((box, k) => {
        const r = res[k]
        // 문턱은 본 인식보다 높게 — 그림 속 작은 글("e-learning" → "eleanig" 0.79)이 붙었다(나라배움터 계획)
        if (!r || r.confidence < RETRY_SCORE) return
        let text = restoreSymbols(restoreGlyphs(rgba, width, box, r.text, r.steps, r.stepPx).trim())
        // 골짜기로 가른 띠 끝의 짝 없는 닫는 따옴표는 칸 모서리 조각이다(여수 계획 현원표 머리 "전문 경력관’")
        if (valleyed.has(box) && !/[‘'"“]/u.test(text)) text = text.replace(/(?<=[가-힣])[’”]$/u, "")
        // 글자·숫자가 두 자 이상이어야 — 장식 띠를 "---" 로 읽었고(경기 학교 매뉴얼 머리), 그림 세로 축 글자 한 자("s")가 끼어 줄 묶음이 바뀌었다(ODL 134)
        if ((text.match(/[\p{L}\p{N}]/gu) ?? []).length < 2) return
        // 골짜기로 가른 띠는 겹치는 줄에 이미 든 글이면 버린다. 띠가 이웃 줄 낱말("간식")을 다시 읽어 두 번 들어갔다(수능 국어 표)
        if (valleyed.has(box) && items.some(o => overlap(box, o) > 0 && o.text.replace(/\s/g, "").includes(text.replace(/\s/g, "")))) return
        items.push({ text, ...this.itemBox(rgba, width, box, tuning), confidence: r.confidence })
      })
      const free = stacks.filter(st => !items.some(o => overlap(st.box, o) * 2 > st.box.w * st.box.h))
      const parts = free.flatMap(st => st.parts)
      const partRes = parts.length ? await read(parts.map((box, k) => ({ box, rot: 0 as const, group: k }))) : []
      let k = 0
      for (const st of free) {
        const rs = partRes.slice(k, k += st.parts.length)
        // 띠마다 한글 한 자를 확신할 때만 — 쌍점·괄호 같은 기호 상자는 띠가 갈려도 한 자 꼴이 아니다
        if (rs.length !== st.parts.length || rs.some(r => !r || r.confidence < RETRY_SCORE || !/^[가-힣]$/.test(r.text.trim()))) continue
        if (st.word) items.push({ text: rs.map(r => r!.text.trim()).join(""), ...this.itemBox(rgba, width, st.box, tuning), confidence: Math.min(...rs.map(r => r!.confidence)) })
        else st.parts.forEach((box, i) => items.push({ text: rs[i]!.text.trim(), ...this.itemBox(rgba, width, box, tuning), confidence: rs[i]!.confidence }))
      }
    }
    // 표 칸 하나만 든 "○" 를 .44 로 읽어 버려 칸이 비었다(topik 신분증 표 — 같은 열 다른 칸 "○" 는 같은 25px 상자로 .88~.94). 같은 기호를
    // 문턱 넘게 읽은 상자가 같은 크기(±20%)로 같은 열이나 같은 행에 있고 그 자리에 다른 아이템이 없을 때만 받는다
    for (const m of lowMarks) {
      const aligned = (o: OcrItem) => Math.abs(o.x + o.w / 2 - (m.x + m.w / 2)) <= m.w / 2 || Math.abs(o.y + o.h / 2 - (m.y + m.h / 2)) <= m.h / 2
      const peer = items.some(o => o.text.trim() === m.text && o.confidence >= tuning.textScore && Math.abs(o.w - m.w) <= m.w * 0.2 && Math.abs(o.h - m.h) <= m.h * 0.2 && aligned(o))
      const taken = items.some(o => Math.min(m.x + m.w, o.x + o.w) > Math.max(m.x, o.x) && Math.min(m.y + m.h, o.y + o.h) > Math.max(m.y, o.y))
      if (peer && !taken) items.push(m)
    }
    const leaderEnds = new Map<OcrItem, { lead: boolean; trail: boolean }>()
    for (const j of joins) {
      if (!j.parts.length) continue
      j.parts.sort((a, b) => a.x - b.x)
      let text = ""
      // 리더 점 무리 가장자리에 걸친 점·쌍점 조각은 리더의 일부다("행정지원국 : … 419", "추진방향· … 7")
      const junk = /[\s.:\u00b7\u2022\u2024\u2025\u2026\u2219\u22c5\u318d]+$/u
      for (const p of j.parts) {
        if (p.dotsBefore) text = text.replace(junk, "")
        const t = p.dotsBefore ? p.text.replace(/^[\s.:\u00b7\u2022\u2024\u2025\u2026\u2219\u22c5\u318d]+/u, "") : p.text
        if (t) text += (p.dotsBefore ? (text ? " \u2026 " : "\u2026") : text ? " " : "") + t
      }
      if (j.trailDots) text = text.replace(junk, "") + " \u2026"
      text = text.trim()
      if (!text) continue
      const item = { text, ...this.itemBox(rgba, width, j.box, tuning), confidence: Math.min(...j.parts.map(p => p.confidence)) }
      items.push(item)
      // 첫 조각이 점·쌍점 잡티였다 지워졌으면 박스는 리더로 시작한다
      leaderEnds.set(item, { lead: text.startsWith("\u2026"), trail: j.trailDots })
    }
    if (leaderEnds.size) items = joinLeaderItems(items, leaderEnds)
    if (tuning.postprocess) items = dropNestedFragments(items, (a, b) => above(a, b, page))
    if (tuning.postprocess) for (const it of items) this.outerSquare(rgba, width, it, items)
    if (tuning.postprocess) items.push(...closingParens(rgba, width, items))
    if (tuning.postprocess) items.push(...placeholderSquares(rgba, width, height, items))
    if (tuning.postprocess) items.push(...rowHeadDashes(rgba, width, items))
    if (tuning.postprocess) {
      // 줄 끝 쪽 번호 — 목차 줄 오른쪽 끝의 홑 숫자("1. 사업 개요 … 1")는 획이 가늘고 홀로 서서 검출기가 놓친다(같은 열의 "9" 는 잡힌다).
      // 아이템 줄 오른쪽, 같은 높이 띠에 상자 밖 잉크 무리가 하나뿐이면 다시 인식해 숫자만 받는다
      const tails = rowTailBoxes(rgba, width, items)
      if (tails.length) {
        const res = await read(tails.map((box, k) => ({ box, rot: 0 as const, group: k })))
        tails.forEach((box, k) => {
          const t = res[k]?.text.trim() ?? ""
          if (/^\d{1,4}$/.test(t) && (res[k]?.confidence ?? 0) >= tuning.textScore) items.push({ text: t, ...this.itemBox(rgba, width, box, tuning), confidence: res[k]!.confidence })
        })
      }
      // 줄 머리 장 번호 — 같은 방식으로 앞쪽 무리를 다시 인식해 번호 꼴("Ⅱ."·"III."·"3.")만 받는다
      const heads = rowHeadBoxes(rgba, width, items)
      if (heads.length) {
        const res = await read(heads.map((box, k) => ({ box, rot: 0 as const, group: k })))
        heads.forEach((box, k) => {
          const t = res[k]?.text.trim() ?? ""
          if (/^(?:[IVXⅠ-Ⅻ]{1,4}|\d{1,2})\s?\.$/.test(t) && (res[k]?.confidence ?? 0) >= tuning.textScore) items.push({ text: t, ...this.itemBox(rgba, width, box, tuning), confidence: res[k]!.confidence })
        })
      }
    }
    // 줄 끝 쪽 번호(rowTailBoxes)까지 들어온 뒤에 잇는다
    if (tuning.postprocess) items = joinGapLeaders(rgba, width, items)
    if (tuning.postprocess) restoreBulletItems(items)
    if (candidatesOf) for (const it of items) { const c = candidatesOf.get(it); if (c && c.text === it.text) it.candidates = c.list }
    if (charsOf) for (const it of items) { const c = charsOf.get(it); const list = c && joinChars(c, it.text); if (list) it.chars = list }
    items.sort((a, b) => (a.y - b.y) || (a.x - b.x))
    if (stats) stats.slack = page.slack
    return items
  }

  /**
   * 주어진 줄 상자를 검출 없이 읽는다: 괘선 상자 안을 줄 띠로 가른 쪽이 부른다(stacked-cell-lines). 글이 안 나왔거나 부호를 못 읽은 상자는
   * null. 신뢰도 문턱은 부르는 쪽이 건다
   */
  async recognizeLines(rgba: Uint8Array, width: number, boxes: Box[], tuning: Readonly<OcrTuning> = DEFAULT_OCR_TUNING): Promise<Array<OcrItem | null>> {
    const res = await this.recognizeJobs(rgba, width, boxes.map((box, k) => ({ box, rot: 0 as const, group: k })))
    return boxes.map((box, k) => {
      const r = res[k]
      let text = r ? restoreSymbols(restoreGlyphs(rgba, width, box, r.text, r.steps, r.stepPx).trim()) : ""
      if (!r || !text) return null
      if (/\d/.test(text)) {
        const g = grayCrop(rgba, width, box), ink = inkStats(g), runs = tallInkRuns(g, box.w, box.h, ink)
        // 숫자 앞 △·▲ 는 사전 밖이라 빈칸으로 빠진다: 맨 앞 모양으로 되살린다(recognizePage 와 같은 규칙)
        if (/^\d/.test(text)) text = (leadingTriangle(g, box.w, box.h, ink) ?? "") + text
        // 그래도 못 읽은 키 큰 글자가 남았으면 부호를 모르는 줄이라 버린다: 부호 빠진 감액은 확신해 읽은 그럴듯한 증액이 된다("△26.7%" → "26.7%").
        // 첫 숫자 앞에 읽힌 글자(여는 괄호)보다 많은 덩어리나 괄호 하나치고 넓은 덩어리(괄호와 △ 가 붙음)가 서 있거나("(△3명)" → "(3명)"), 줄 전체의
        // 덩어리가 글자보다 많으면 못 읽은 것이다. 줄 전체 비교는 한글 없는 줄만: 한글은 한 글자가 여러 덩어리다
        const chars = [...r.text], at = chars.findIndex(c => /\d/.test(c)), left = (r.steps[at] + 0.5) * r.stepPx - box.h * 0.4
        const head = runs.filter(x => (x.x0 + x.x1) / 2 < left)
        if (/^[([]?\s*\d/.test(text) && (head.length > chars.slice(0, at).filter(tallCh).length || head.some(x => x.x1 - x.x0 > box.h * 0.5))) return null
        if (!/[가-힣]/.test(text) && runs.length > [...text].filter(tallCh).length) return null
      }
      return { text, ...this.itemBox(rgba, width, box, tuning), confidence: r.confidence }
    })
  }

  /** 결과 좌표 — det 박스 그대로 또는 박스 안 잉크 외곽 (tightBoxes) */
  private itemBox(rgba: Uint8Array, width: number, b: Box, tuning: Readonly<OcrTuning>): Box {
    if (!tuning.tightBoxes) return b
    const gray = grayCrop(rgba, width, b)
    const t = inkBounds(gray, b.w, b.h, inkStats(gray))
    return { x: b.x + t.x0, y: b.y + t.y0, w: t.x1 - t.x0, h: t.y1 - t.y0 }
  }

  // ─── det ─────────────────────────────────────────────

  private async detect(
    rgba: Uint8Array,
    width: number,
    height: number,
    tuning: Readonly<OcrTuning>,
    stats?: OcrPageStats,
  ): Promise<Box[]> {
    const { dw, dh } = detInputSize(width, height, tuning.detLongSide)

    const rgb = await this.sharp(rgba, { raw: { width, height, channels: 4 } })
      .resize(dw, dh, { fit: "fill" })
      .removeAlpha()
      .raw()
      .toBuffer()

    // HWC RGB → CHW BGR float32 정규화
    const plane = dw * dh
    const input = new Float32Array(3 * plane)
    for (let i = 0; i < plane; i++) {
      const r = rgb[i * 3] / 255
      const g = rgb[i * 3 + 1] / 255
      const b = rgb[i * 3 + 2] / 255
      input[i] = (b - DET_MEAN[0]) / DET_STD[0]
      input[plane + i] = (g - DET_MEAN[1]) / DET_STD[1]
      input[2 * plane + i] = (r - DET_MEAN[2]) / DET_STD[2]
    }

    const tensor = new this.ort.Tensor("float32", input, [1, 3, dh, dw])
    const out = await this.det.run({ [this.det.inputNames[0]]: tensor })
    const probMap = out[this.det.outputNames[0]].data as Float32Array

    const rawBoxes = componentBoxes(probMap, dw, dh, tuning.detThresh, tuning.detBoxThresh)
    if (stats) stats.truncatedBoxes = Math.max(0, rawBoxes.length - DET_MAX_BOXES)
    const sx = width / dw
    const sy = height / dh
    const boxes: Box[] = []
    for (const rb of rawBoxes.slice(0, DET_MAX_BOXES)) {
      // unclip: DB 는 학습 시 텍스트 영역을 수축시키므로 검출 박스를 되팽창
      const bw = rb.x2 - rb.x1 + 1
      const bh = rb.y2 - rb.y1 + 1
      const delta = (bw * bh * tuning.detUnclip) / (2 * (bw + bh))
      const x1 = Math.max(0, Math.floor((rb.x1 - delta) * sx))
      const y1 = Math.max(0, Math.floor((rb.y1 - delta) * sy))
      const x2 = Math.min(width, Math.ceil((rb.x2 + 1 + delta) * sx))
      const y2 = Math.min(height, Math.ceil((rb.y2 + 1 + delta) * sy))
      if (x2 - x1 < DET_MIN_SIZE || y2 - y1 < DET_MIN_SIZE) continue
      boxes.push({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 })
    }
    return boxes
  }

  // ─── rec ─────────────────────────────────────────────

  /**
   * 합친 상자(row-merge.ts)를 읽어 보고 받는다. 잉크가 겹쳐도 따로 읽어 멀쩡한 줄은 합치면 오히려 틀렸다: 글자 크기가 다른 이름표와
   * 설명("PDF" + "스캔 · 도장 · 서식" 에서 가운뎃점 탈락), 작은 글 스캔("홀수형" 0.97 + "(Odd number type)" → "수_(Odd…" 0.95),
   * 목차 줄과 리더 뒤 쪽 번호("[표 Ⅱ-19] …" 의 Ⅱ 가 II 로). 합친 줄이 이음매에서 먼 바깥 글자와 띄어쓰기를 그대로 읽고,
   * 원 상자 어느 것보다 또렷하거나(함평 목차 "부서를" 0.79 + "별" 0.99 → "부서별" 1.00), 원 상자들의 글을 이음매 글자만 빼고 그대로
   * 담으면서 가장 흐린 원 상자보다 또렷할 때만("02-01-01 고" 0.91 + "교통수단별 …" → "02-01-01 교통수단별 …" 0.98) 받는다.
   * 원 상자도 본 경로처럼 끝자락 지운 crop 과 그대로를 둘 다 읽어 높은 쪽으로 견준다
   */
  private async confirmRowMerges(rgba: Uint8Array, width: number, detected: Box[], merged: Box[], tuning: Readonly<OcrTuning>, page: Reading = CPU_ONLY): Promise<Box[]> {
    const parts = mergedParts(detected, merged)
    if (!parts.size) return merged
    const jobs: LineJob[] = []
    const groupOf = new Map<Box, number>()
    for (const b of [...parts.keys(), ...[...parts.values()].flat()]) {
      if (groupOf.has(b)) continue
      const gray = grayCrop(rgba, width, b)
      const trim = tuning.trimEdges ? edgeTrim(gray, b.w, b.h, inkStats(gray)) : null
      if (trim) jobs.push({ box: b, rot: 0, group: groupOf.size, keep: { ...trim, bg: median(gray) } })
      jobs.push({ box: b, rot: 0, group: groupOf.size })
      groupOf.set(b, groupOf.size)
    }
    const res = await this.recognizeJobs(rgba, width, jobs, 0, undefined, page)
    const best = new Map<number, { text: string; spaces: number; score: number }>()
    jobs.forEach((job, i) => {
      const r = res[i], raw = r?.text.trim() ?? "", text = raw.replace(/\s/g, "")
      const score = text ? r!.confidence - (job.keep ? KEEP_MARGIN : 0) : 0
      if (!best.has(job.group) || above(score, best.get(job.group)!.score, page)) best.set(job.group, { text, spaces: raw.length - text.length, score })
    })
    const read = (b: Box) => best.get(groupOf.get(b)!)!
    return merged.flatMap(u => {
      const own = parts.get(u)
      if (!own) return [u]
      // 안 읽힌 원 상자(점·선 조각)는 신뢰도 견줌에서 뺀다 — 넣으면 가장 흐린 쪽이 0 이 되어 무엇이든 받는다
      const whole = read(u), each = own.map(read), scores = each.map(r => r.score).filter(v => v !== 0 && above(v, 0, page))
      if (!scores.length) return [u]
      // 이음매에서 먼 바깥 절반은 합쳐 읽어도 그대로여야 한다 — 맨 왼쪽 상자 글의 앞 절반으로 시작하고 맨 오른쪽 상자 글의 뒤 절반으로 끝난다
      const first = each[own.indexOf(own.reduce((a, b) => (b.x < a.x ? b : a)))].text, last = each[own.indexOf(own.reduce((a, b) => (b.x > a.x ? b : a)))].text
      const ends = whole.text.startsWith(first.slice(0, Math.ceil(first.length / 2))) && whole.text.endsWith(last.slice(last.length >> 1))
      // 이음매에 닿는 끝 글자는 조각을 읽은 것일 수 있다 — 왼쪽에 이웃이 있으면 첫 글자, 오른쪽에 있으면 끝 글자를 빼고 견준다
      const kept = own.every((b, i) => whole.text.includes(each[i].text.slice(own.some(o => o.x < b.x) ? 1 : 0, own.some(o => o.x > b.x) ? -1 : undefined)))
      // 합친 crop 은 원 상자보다 높아 글자가 작게 들어간다 — 낱말 사이가 붙어 읽히면(이음매마다 하나는 조각 글자 옆 공백일 수 있다) 되돌린다
      const spaced = whole.spaces >= each.reduce((n, r) => n + r.spaces, 0) - (own.length - 1)
      return ends && spaced && (above(whole.score, Math.max(...scores), page) || kept && above(whole.score, Math.min(...scores), page)) ? [u] : own
    })
  }

  /** 라인 작업들을 인식한다 — 결과는 jobs 순서 */
  private async recognizeJobs(
    rgba: Uint8Array,
    pageW: number,
    jobs: LineJob[],
    /** 줄마다 읽기 후보를 이 개수까지 함께 구한다 (0 이면 구하지 않는다) */
    nBest = 0,
    /** 글자마다 신뢰도와 대안 이 개수까지를 함께 구한다 (없으면 구하지 않는다) */
    nAlternatives?: number,
    page: Reading = CPU_ONLY,
  ): Promise<Array<LineRead | null>> {
    const crops = jobs.map(j => lineCrop(rgba, pageW, j.box, j.rot, j.keep, j.stretch))
    const results: Array<LineRead | null> = new Array(jobs.length).fill(null)
    // 긴 줄부터 맡겨야 여러 워커가 엇비슷하게 끝난다
    const order = crops.map((_, i) => i).sort((a, b) => crops[b].w - crops[a].w)
    await Promise.all(order.map(async i => {
      const r = await this.readCrop(crops[i], nBest, nAlternatives, page.exact)
      if (!r) return
      if (r.slack > page.slack) page.slack = r.slack
      results[i] = placeRead(r, rgba, pageW, jobs[i], crops[i].w)
    }))
    return results
  }

  /**
   * crop 하나의 글. 방향 표본·이어 붙이기 판정이 읽은 crop 을 본 인식이 또 읽으므로(영수증 줄의 25%) 같은 화소는 한 번만 계산한다.
   * exact 면 GPU 로 읽어 둔 것은 쓰지 않는다
   */
  private async readCrop(crop: LineCrop, nBest: number, nAlternatives: number | undefined, exact: boolean): Promise<CropRead | null> {
    const key = `${crop.w}:${nBest}:${nAlternatives}:${createHash("sha1").update(crop.rgb).digest("base64")}`
    let read = this.reads.get(key)
    if (!read || (exact && (await read)?.slack)) {
      read = this.inferCrop(crop, nBest, nAlternatives, exact)
      read.catch(() => this.reads.delete(key))
      this.reads.set(key, read)
      if (this.reads.size > MAX_READS) this.reads.delete(this.reads.keys().next().value!)
    }
    return read
  }

  private async inferCrop({ rgb, w }: LineCrop, nBest: number, nAlternatives: number | undefined, exact: boolean): Promise<CropRead | null> {
    const width = Math.max(REC_MIN_WIDTH, w), full = nBest > 0 || nAlternatives !== undefined
    const { T, C, steps, data, approx } = await this.computeLine({ rgb, w, width, full }, exact)
    // CTC 클래스 = blank + 사전 + 공백 — 사전과 짝이 아닌 rec 모델은 글자를 엉뚱하게 옮긴다(로컬 모델 교체 시 실수)
    if (C !== this.dict.length + 2) throw new KordocError(`OCR rec 출력 클래스 ${C}개가 사전 ${this.dict.length}자 + 2 와 다릅니다 — 모델에 맞는 사전(ocrRecDict)을 지정하세요`)
    const read = steps ? decodeSteps(steps, this.dict) : { spread: 0, ...ctcDecode(data!, T, C, this.dict, nAlternatives, this.recModel.softmax) }
    const { spread = 0, text, confidence = 0 } = read ?? {}, slack = approx ? GPU_SLACK * spread + 2e-6 : 0
    // GPU 로 읽은 줄은 글자가 갈릴 수 있거나 신뢰도가 문턱(모두 0.05 의 배수)에 붙었으면 CPU 로 다시 읽는다
    if (approx && (steps!.close || confidence < 0.975 && Math.abs(confidence * 20 - Math.round(confidence * 20)) <= slack * 20)) return this.inferCrop({ rgb, w }, nBest, nAlternatives, true)
    if (!text) return null
    const candidates = nBest > 0 ? ctcCandidates(data!, T, C, this.dict, nBest) : undefined
    const { spread: _, ...rest } = read as NonNullable<ReturnType<typeof decodeSteps>>
    return { ...rest, slack, stepW: width / T, end: (w * T) / width + 1, ...(candidates?.length ? { candidates } : {}) }
  }

  /** rec 모델 계산 — 워커 풀에서, 풀을 못 쓰면 이 스레드에서 */
  private async computeLine(line: LineInput, exact: boolean): Promise<LineOutput> {
    try {
      const out = await ortPool()?.read(this.recModel, line, exact)
      if (out) return out
    } catch (e) { giveUpOrtPool(e) }
    const rec = await this.recSession.open(), x = new Float32Array(3 * REC_HEIGHT * line.width)
    fillRecInput(line.rgb, line.w, line.width, x)
    const out = (await rec.run({ [rec.inputNames[0]]: new this.ort.Tensor("float32", x, [1, 3, REC_HEIGHT, line.width]) }))[rec.outputNames[0]]
    const data = out.data as Float32Array, [, T, C] = out.dims
    return line.full ? { T, C, data } : { T, C, steps: topSteps(data, 0, T, C, this.recModel.softmax) }
  }
}

/** 쪽 하나를 읽는 동안: exact 면 CPU 로만 읽는다. slack 은 지금까지 GPU 로 읽은 신뢰도의 오차 상한(engine-params above) */
interface Reading { exact: boolean; slack: number }
const CPU_ONLY: Reading = Object.freeze({ exact: true, slack: 0 })

/** GPU 신뢰도의 오차 상한 = 이 값 × p(1-p) 의 평균 + 2e-6 — 실제 줄 3,575개에서 CPU 와의 차가 이 상한의 19% 를 넘지 않았다 */
const GPU_SLACK = 0.015

/** crop 하나를 읽은 결과 — stepW 는 CTC 시점 하나가 덮는 모델 입력 폭, end 는 crop 이 끝나고 채운 자리가 시작하는 시점, slack 은 신뢰도 오차 상한(CPU 로 읽었으면 0) */
type CropRead = NonNullable<ReturnType<typeof ctcDecode>> & { stepW: number; end: number; slack: number; candidates?: OcrLineCandidate[] }
/** 줄 하나를 읽은 결과 — stepPx 는 CTC 시점 하나가 덮는 원본 픽셀 폭 */
interface LineRead { text: string; confidence: number; steps: number[]; stepPx: number; candidates?: OcrLineCandidate[]; charScores?: CharScore[] }

/** crop 결과를 쪽의 줄로 옮긴다: 시점 폭을 원본 픽셀로 바꾸고, 채운 자리(crop 폭 밖)에 지어낸 글자를 버린다 */
function placeRead({ stepW, end, slack: _, ...r }: CropRead, rgba: Uint8Array, pageW: number, job: LineJob, cropW: number): LineRead {
  // crop 은 높이 48 로 줄인 뒤 모델 입력 폭까지 오른쪽을 채웠다 (회전 crop 은 세로 축)
  const placed: LineRead = { ...r, stepPx: stepW * ((job.rot === 0 ? job.box.w : job.box.h) / cropW) }
  // CTC 는 짧은 박스의 진짜 끝 글자도 마지막 시점에 찍어("54" → 시점 36·39) 자리만으로는 못 가른다. crop 안 키 큰 잉크 덩어리보다 키 큰 글자가 많을
  // 때 남는 것만 지어낸 것으로 버린다 — 칸에 "/" 하나만 든 박스가 "/)"·"(/:)" 로 읽혔다(여수 인원표). 점·쉼표류는 덩어리로 안 세니 그대로 둔다.
  // "(cid:9)" 환각은 restoreSymbols 가 통째로 걷도록 손대지 않는다. crop 안 글자가 두 자 이하인 작은 박스만 — 긴 낱말은 그림 성분이 글자 높이를
  // 부풀려 소문자를 덩어리로 못 세었다("ToContent" → "ToCont")
  const chars = [...r.text]
  if (job.rot !== 0 || chars.length !== r.steps.length || !r.steps.some(t => t > end) || r.text.includes("(cid:")) return placed
  const inside = chars.filter((c, i) => r.steps[i] <= end && tallCh(c)).length
  if (inside > 2) return placed
  const g = grayCrop(rgba, pageW, job.box)
  let budget = tallInkCount(g, job.box.w, job.box.h, inkStats(g)) - inside
  const keep = chars.map((c, i) => r.steps[i] <= end || !tallCh(c) || budget-- > 0)
  return { ...placed, text: chars.filter((_, i) => keep[i]).join(""), steps: r.steps.filter((_, i) => keep[i]), ...(r.charScores && { charScores: r.charScores.filter((_, i) => keep[i]) }) }
}

// ─── 엔진 캐시 (watch/서버 장기 실행에서 세션 재사용) — 모델 선택마다 하나 ───
const engines = new Map<string, Promise<OcrEngine>>()

export function getOcrEngine(models: OcrModelSelection = DEFAULT_OCR_MODELS): Promise<OcrEngine> {
  const key = ocrSelectionKey(models)
  let p = engines.get(key)
  if (!p) {
    p = OcrEngine.create(models).catch(err => {
      engines.delete(key) // 실패는 캐시하지 않음 — 모델 설치 후 재시도 가능
      throw err
    })
    engines.set(key, p)
  }
  return p
}
