/**
 * 쪽 래스터 하나를 내장 엔진으로 읽기 — PDF 쪽(pdf-ocr.ts)과 이미지 입력(image-ocr.ts)이 함께 쓴다.
 * 엔진 설정(builtinOcrConfig), 다시 읽기 판정(recognizeOcrPage), 괘선부터 빈 칸까지의 차례(readUpright), 줄 내보내기(pageLines)
 */

import { CloseCall, DEFAULT_OCR_TUNING, DET_MAX_LONG_SIDE, forgetDetections, getOcrEngine, type OcrEngine, type OcrItem, type OcrPageStats, type OcrTuning, type PageRecognizer } from "./engine.js"
import type { Box } from "./crop.js"
import type { CellRule, RowRule } from "./page-read.js"
import { deskewLike, deskewPage, rotateOcrPage, turnBox, verticalsStraightened } from "./deskew.js"
import { rescueEmptyCells } from "./empty-cell-rescue.js"
import { ModelFetchGate } from "./fetch-gate.js"
import { marginRings } from "./margin-rings.js"
import { DEFAULT_OCR_MODELS, ensureOcrModelsFor, handwritingFallbackModels, type OcrModelSelection, resolveOcrModels, unreadyOcrModels } from "./models.js"
import { validateOcrOptions } from "./options.js"
import { detectRulingLines, type RulingLines } from "./ruling-lines.js"
import { inSideStrip } from "./side-strip.js"
import { findStamps, levelStampLines, readsAsText, stampInk, withoutStamps } from "./stamp.js"
import { rereadStackedCells } from "./stacked-cell-lines.js"
import { orderWatermarkRows, restoreWatermarkLeads } from "./watermark-lines.js"
import type { WatermarkFilter } from "./watermark.js"
import { similarity } from "../diff/text-diff.js"
import type { OcrLine, OcrPageLines, OcrProvider, ParseOptions, ParseWarning } from "../types.js"
import { KordocError } from "../utils.js"

/**
 * OCR 래스터 픽셀 상한 (쪽·이미지 공통) — 이보다 큰 쪽은 배율을 낮춰 이 안에 맞춘다. 쪽 크기를 가리지 않고 ×3 으로 그리면 628B PDF
 * (4000pt 정사각 쪽)가 12000² 래스터에 사본·괘선 마스크까지 2.38GB 를 먹었다(16000² PNG 1.84GB). A2(1191×1684pt)도 216dpi 로 18MP 라
 * 공문서 판형은 줄지 않는다
 */
export const MAX_OCR_PIXELS = 24_000_000

export type OcrMode = "builtin" | OcrProvider

/** 내장 엔진 설정 — 모델 선택·튜닝·줄 내보내기 (ParseOptions 의 ocrDet·ocrDetLongSide·ocrRec·ocrRecDict·ocrLines) */
export interface BuiltinOcrConfig {
  watermark?: boolean
  models: OcrModelSelection
  tuning: Readonly<OcrTuning>
  /** 줄 내보내기 — undefined 면 끔(종전과 같은 일만 한다) */
  lines?: "kept" | "all"
  /** 확신도 낮은 쪽을 다시 읽을 손글씨 rec 모델 — 기본 설정·`ocrRec: "auto"` */
  handwriting?: OcrModelSelection
  /** 손글씨 rec 로 바꿀 문턱 — 쪽 평균 확신도 상한·확신도 상승 하한. lazy 면 모델을 미리 받지 않고 받기·인식 실패는 기본 rec 결과로 둔다.
   *  fetch 가 없으면(OCR 을 따로 켜지 않은 자동 OCR) 캐시에 있을 때만 쓴다 — 자동 OCR 은 내려받지 않는다 */
  autoRec?: { pageConf: number; gain: number; altConf?: number; sureGain?: number; minDiff?: number; minChars?: number; lazy?: true; fetch?: true }
  /** 자동 OCR(PDF 에서 ocr 을 지정하지 않음): 모델을 받지 않고 캐시 파일을 SHA-256 으로 검증만 한다. 깨졌으면 OCR 하지 않는다 */
  noFetch?: true
  /** 문서 하나의 손글씨 rec 받기(autoRec.fetch). 없으면 부를 때마다 받아 본다 */
  fetchGate?: ModelFetchGate
}

/** `ocrRec: "auto"` 문턱 — 쪽 평균 확신도(글자 수 가중)가 이보다 낮은 쪽만 손글씨 rec 로 다시 읽고, 평균이 gain 이상 오를 때만 바꾼다.
 *  KoOCR-Bench 손글씨 쪽은 기본 rec .74~.90 → 손글씨 rec +.07~.22, 인쇄 쪽은 .87~.98 에 대개 +.05 이하였다 */
const AUTO_REC = { pageConf: 0.9, gain: 0.06 }
/** 기본 설정 문턱 — 쪽 확신도 .9 아래에서 손글씨 rec 가 +.10 넘게 오르면 바꾸고, +.08~.10 이면 손글씨 rec 확신도 .95 이상·두 결과 글
 *  8% 이상 차이·글자 80자 이상일 때만 바꾼다(altConf·minDiff·minChars). 인쇄 시험지(기본 .84~.90)는 손글씨 rec 로 +.066~.077·확신도
 *  .91~.94 에 그치고(수능 수학 CER .65 → .86 으로 망가졌다), 잡음 낀 인쇄 스캔은 .95 를 넘어도 두 rec 가 거의 같은 글을 읽으며(차이
 *  .007~.07), 짧은 영역(목차 64자)은 평균이 흔들린다. 손글씨 쪽은 +.08 넘게 올라 .95 를 넘고 글이 8.5~15% 다르다(기본 rec 가 실제로
 *  틀림). 종전(.85·.10)은 .85~.90 손글씨 쪽을 놓쳤다 */
const DEFAULT_AUTO_REC = { pageConf: 0.9, gain: 0.08, altConf: 0.95, sureGain: 0.1, minDiff: 0.08, minChars: 80, lazy: true as const }

export const DEFAULT_BUILTIN_OCR: Readonly<BuiltinOcrConfig> = Object.freeze({
  models: DEFAULT_OCR_MODELS, tuning: DEFAULT_OCR_TUNING, handwriting: handwritingFallbackModels(DEFAULT_OCR_MODELS), autoRec: DEFAULT_AUTO_REC,
})
/** OCR 을 켠(`ocr: true`·`"force"`) 기본 설정 — 손글씨 쪽을 처음 만나면 손글씨 rec 를 받는다 */
const DEFAULT_BUILTIN_OCR_FETCH: Readonly<BuiltinOcrConfig> = Object.freeze({ ...DEFAULT_BUILTIN_OCR, autoRec: { ...DEFAULT_AUTO_REC, fetch: true as const } })

/** ParseOptions → 내장 엔진 설정. 옵션이 없으면 기본 설정 객체 그대로. 잘못된 옵션은 throw — parse() 는 먼저 걸러 실패 결과로 낸다 */
export function builtinOcrConfig(o: ParseOptions | undefined): Readonly<BuiltinOcrConfig> {
  const { ocrWatermark, ocrDet, ocrDetLongSide: side, ocrRec, ocrRecDict, ocrLines, ocrLineCandidates, ocrChars } = o ?? {}
  if (!o || ([ocrWatermark, ocrDet, side, ocrRec, ocrRecDict].every(v => v === undefined) && !ocrLines)) return o?.ocr ? DEFAULT_BUILTIN_OCR_FETCH : DEFAULT_BUILTIN_OCR
  const bad = validateOcrOptions(o)
  if (bad) throw new KordocError(bad)
  const models = resolveOcrModels(o), base = o.ocr ? DEFAULT_BUILTIN_OCR_FETCH : DEFAULT_BUILTIN_OCR
  return {
    models,
    ...(ocrWatermark && { watermark: true }),
    ...((ocrRec === undefined || ocrRec === "auto") && { handwriting: handwritingFallbackModels(models), autoRec: ocrRec ? AUTO_REC : base.autoRec }),
    tuning: side === undefined && !ocrLineCandidates && !ocrChars ? DEFAULT_OCR_TUNING
      : { ...DEFAULT_OCR_TUNING, ...(side !== undefined && { detLongSide: side }), ...(ocrLineCandidates && { lineCandidates: ocrLineCandidates }), ...(ocrChars && { chars: ocrChars === true ? 0 : ocrChars }) },
    lines: ocrLines === "all" ? "all" : ocrLines ? "kept" : undefined,
  }
}

/** 쪽 확신도 — 글자 수로 가중한 평균 */
export function meanConfidence(items: OcrItem[]): number {
  let n = 0, sum = 0
  for (const it of items) { const len = [...it.text].length; n += len; sum += it.confidence * len }
  return n ? sum / n : 0
}

/** 쪽 하나를 읽은 결과와 그때의 관측값 */
interface Read { items: OcrItem[]; stats: OcrPageStats }

/**
 * a > b. a·b 는 reads 의 쪽 확신도(meanConfidence)로 셈한 값이다. 그 오차는 줄마다의 상한을 같은 무게로 평균 낸 것을 넘지 않는다(읽은 값 그대로가
 * 아닌 신뢰도는 가장 나쁜 줄의 것으로 친다). 그 오차로 갈릴 만하면 CloseCall — 오차가 큰 줄부터 CPU 로 읽어 평균이 틈보다 넉넉히 작아지는 한도로
 */
export function aboveMean(a: number, b: number, ...reads: Read[]): boolean {
  const errors = reads.flatMap(({ items, stats: { slack } }) => {
    if (!slack?.worst) return []
    const sizes = items.map(it => [...it.text].length), n = sizes.reduce((s, v) => s + v, 0) || 1
    return items.map((it, i) => { const each = slack.each.get(it.confidence) ?? slack.worst; return { each, part: each * sizes[i] / n } })
  }).sort((p, q) => p.each - q.each)
  const gap = Math.abs(a - b), total = errors.reduce((s, e) => s + e.part, 0)
  if (total && gap <= total) {
    let sum = 0
    throw new CloseCall(errors.find(e => (sum += e.part) >= gap * 0.7)!.each * 0.999)
  }
  return a > b
}

/**
 * 쪽 인식 — 버린 줄이 많거나 확신도 낮은 쪽은 다시 읽어 나은 쪽을 쓴다(stats 도 고른 쪽 것으로). 줄을 GPU 로 읽다가 그 오차로 판정이 갈릴 만한
 * 비교를 만나면(CloseCall) 그 비교를 흔들 만큼 오차가 큰 줄만 CPU 로 읽어 처음부터 다시 정한다(나머지 줄은 엔진이 기억한 것을 쓴다). CPU 로만
 * 읽은 결과와 같다
 */
export async function recognizeOcrPage(
  engine: PageRecognizer, config: Readonly<BuiltinOcrConfig>, tuning: Readonly<OcrTuning>,
  rgba: Uint8Array, width: number, height: number, stats: OcrPageStats, cellRules?: CellRule[], rowRules?: RowRule[],
): Promise<OcrItem[]> {
  const read = async (by: PageRecognizer, t: Readonly<OcrTuning>): Promise<Read> => {
    const own: OcrPageStats = { droppedLowConf: 0, dropped: [] }
    return { items: await by.recognizePage(rgba, width, height, own, t, cellRules, rowRules), stats: own }
  }
  const best = async (t: Readonly<OcrTuning>): Promise<Read> => {
    const once = async (u: Readonly<OcrTuning>) => withHandwritingRec(await read(engine, u), config, by => read(by, u))
    // 테두리 장식 글씨와 색인 탭은 다시 읽어도 본문이 나아지지 않는다: 양옆 띠에서 버린 줄은 뺀다(국립공원공단 단체협약 41쪽 중 13쪽을 두 번 읽었다)
    const lostIn = ({ stats: { droppedLowConf, dropped } }: Read) => droppedLowConf - dropped!.filter(it => inSideStrip(it, width)).length
    const first = await once(t), { pageRotation } = first.stats, lost = lostIn(first)
    // 검출 상자 여럿이 저신뢰로 버려진 쪽 — 검출 크기를 5/3 배로 키워 다시 읽고(손글씨 rec 판정까지) 버린 줄이 줄고 확신도가 오르면 그것을
    // 쓴다. 하늘 수채화 바탕 손편지(640×920)는 960 검출에서 글줄이 획 조각으로 갈려 124줄 중 66줄을 버려 CER .51 이었고, 1600 검출 +
    // 손글씨 rec 면 버린 줄 0·CER .15. 검출 크기를 늘 키우면 손글씨 쪽 다수가 나빠졌다(1280 일괄 반려) — KoOCR 손글씨 108쪽 중 버린 줄
    // 15+·전체 줄 15%+ 인 쪽은 둘뿐(그 밖은 7줄 이하)
    // 큰 검출도 det 긴 변 상한(4096) 안에서. ocrDetLongSide 4096 에 5/3 을 곱하면 6827(검출 입력 3290만 화소)이었다. 이미 상한이면 다시 읽지 않는다
    if (!t.redetect || pageRotation || t.detLongSide >= DET_MAX_LONG_SIDE || lost < REDETECT.minDropped || lost < (first.items.length + lost) * REDETECT.minShare) return first
    const big = await once({ ...t, detLongSide: Math.min(DET_MAX_LONG_SIDE, Math.round(t.detLongSide * REDETECT.scale)) })
    return !big.stats.pageRotation && lostIn(big) < lost && aboveMean(meanConfidence(big.items), meanConfidence(first.items), first, big) ? big : first
  }
  forgetDetections(rgba)
  const { items, stats: own } = await settled(slack => best({ ...tuning, slack }), tuning.slack)
  if (!stats.dropped) delete own.dropped
  Object.assign(stats, own)
  return items
}

/** 신뢰도 오차를 slack 까지 봐주며 읽는다. 그 오차로 갈릴 만한 비교를 만나면(CloseCall) 그것이 준 한도로 처음부터 다시 읽는다 */
export async function settled<T>(read: (slack: number) => Promise<T>, slack = Infinity): Promise<T> {
  for (let tries = 0; ; tries++) {
    try { return await read(slack) } catch (e) {
      if (!(e instanceof CloseCall)) throw e
      slack = tries < 4 ? Math.min(slack, e.limit) : 0
    }
  }
}

/** 저신뢰로 버린 줄이 많은 쪽을 큰 검출로 다시 읽는 문턱 */
const REDETECT = { minDropped: 15, minShare: 0.15, scale: 5 / 3 }

/** 손글씨 rec 가 있으면(기본·`ocrRec: "auto"`) 확신도 낮은 쪽을 손글씨 rec 로 다시 읽어 더 확신하는 쪽을 쓴다 */
async function withHandwritingRec(base: Read, config: Readonly<BuiltinOcrConfig>, read: (by: PageRecognizer) => Promise<Read>): Promise<Read> {
  const { handwriting, autoRec: auto = AUTO_REC as NonNullable<BuiltinOcrConfig["autoRec"]> } = config, mean = meanConfidence(base.items)
  // 검출 상자가 없는 쪽(빈 쪽)은 다시 읽지 않는다. 같은 검출기로 다시 읽어도 글이 없는데, 글자 수 0 이라 평균 확신도가 0 으로 잡혀
  // 손글씨 쪽처럼 보였다(빈 쪽마다 손글씨 rec 를 받으러 갔다)
  if (!handwriting || base.stats.pageRotation || base.stats.detected === 0 || !aboveMean(auto.pageConf, mean, base)) return base
  let alt: Read
  try {
    // 받지 않는 설정(자동 OCR)은 캐시 파일이 있고 SHA-256 까지 맞을 때만. 크기만 보면 깨진 파일을 받으러 나갔다.
    // 받는 설정은 문서에 한 번만 받아 본다(실패도 기억). 받는 동안은 쪽 제한 시간이 흐르지 않는다(fetch-gate.ts)
    if (auto.lazy && !(auto.fetch ? await (config.fetchGate ?? newModelFetchGate()).ensure(handwriting) : !(await unreadyOcrModels(handwriting)).length)) return base
    alt = await read(await getOcrEngine(handwriting))
  } catch (e) {
    // 기본 설정은 손글씨 rec 를 고르지 않았다 — 받기(오프라인)·인식 실패는 기본 rec 결과로 둔다
    if (!auto.lazy || e instanceof CloseCall) throw e
    return base
  }
  const now = meanConfidence(alt.items)
  if (aboveMean(auto.gain, now - mean, base, alt)) return base
  if (auto.altConf !== undefined && aboveMean(auto.sureGain ?? Infinity, now - mean, base, alt)) {
    if (aboveMean(auto.altConf, now, alt)) return base
    const [a, b] = [base, alt].map(r => r.items.map(it => it.text).join("").replace(/\s/g, ""))
    if (a.length < (auto.minChars ?? 0) || 1 - similarity(a, b) < (auto.minDiff ?? 0)) return base
  }
  return alt
}

/** 바로 세운 쪽 래스터와 읽는 조건 */
export interface UprightPage {
  rgba: Uint8Array
  width: number
  height: number
  /** 기울기를 바로잡은 각과 휘어진 쪽을 편 기준점 */
  angle: number
  dewarp?: OcrPageLines["dewarp"]
  /** px/pt, 그리고 눕힌 쪽을 세웠을 때의 px/pt */
  scale: number
  turnedScale: number
  /** 그림 영역만 쓸 쪽, 벡터 괘선이 따로 있는 쪽 — PDF 좌표를 지켜야 해서 쪽을 돌리지 않고 괘선 칸도 다시 읽지 않는다 */
  regions?: boolean
  vector?: boolean
  /** 청·적 순서를 바꾼 래스터다 (PDF 쪽) */
  bgr?: boolean
  /** 봐줄 신뢰도 오차 (engine OcrTuning.slack) */
  slack?: number
}

/** 쪽을 읽은 결과 — 눕힌 쪽이면 세운 래스터 기준이다 */
export interface UprightRead extends Omit<UprightPage, "turnedScale" | "regions" | "vector" | "bgr"> {
  items: OcrItem[]
  stats: OcrPageStats
  ruling?: RulingLines
  tuning: Readonly<OcrTuning>
  /** 눕힌 쪽을 세웠다 */
  turned: boolean
  /** 워터마크를 보정한 래스터에서 읽었다 */
  filtered: boolean
}

/** 바로 세운 래스터 하나를 읽는다: 괘선 → 인식 → (눕힌 쪽이면 세워 다시) → 검출이 놓친 칸 */
export async function readUpright(engine: PageRecognizer, config: Readonly<BuiltinOcrConfig>, page: UprightPage, filter?: WatermarkFilter, flipProbe = false): Promise<UprightRead> {
  let { rgba, width, height, dewarp, scale } = page
  let { angle } = page
  const { regions, vector } = page, whole = !regions && !vector, { postprocess } = config.tuning, stats: OcrPageStats = { droppedLowConf: 0, ...(config.lines === "all" && { dropped: [] }) }
  const stamped = whole && postprocess ? await stampFree(engine, config, page) : undefined
  let shown = rgba
  if (stamped) { rgba = stamped.rgba; stats.stamps = stamped.stamps }
  const slopeTolerant = angle === 0 && verticalsStraightened(dewarp, height)
  let ruling = vector ? undefined : detectRulingLines(rgba, width, height, scale, { slopeTolerant })
  // 그림 영역만 읽는 쪽은 표 행 경계 보강선(isolated)을 뺀다 — 도해 상자·화살표 선이 행 경계로 잡혀 이름표 읽기 순서가 흔들렸다(ODL 055 팜유 흐름도)
  if (ruling && regions) ruling = { ...ruling, horizontals: ruling.horizontals.filter(h => !h.isolated) }
  let input = (whole && filter?.apply(rgba, width, height)) || rgba
  // 눕힌 쪽 판정은 쪽 래스터 전체를 읽을 때만 — 벡터 글자 쪽은 벡터 괘선, 그림 영역은 PDF 좌표를 그대로 써야 한다.
  // 그림 영역은 끝자락 지우기도 끈다(engine OcrTuning.trimEdges)
  const tuning: Readonly<OcrTuning> = regions ? { ...config.tuning, trimEdges: false, orientPage: false, redetect: false, slack: page.slack }
    : vector ? { ...config.tuning, orientPage: false } : { ...config.tuning, retryWatermarkRows: input !== rgba, flipProbe }
  // 괘선을 먼저 찾아 검출 상자를 표 칸·행 경계에서 가른다 — 연한 칸 구분선(cellDividers)만이 아니라 진한 칸 경계도. 촘촘한 표에서 검출기가 이웃 칸
  // 글을 한 줄로 묶었다(검정고시 계획 과목 표, 통계 보도자료 표 "2023 2024p ’23년대비" → "20232024p’23"). 칸 경계 = 위아래 끝이 모두 가로 괘선에
  // 닿는 세로선 — 끝이 떠 있는 여백선·단 구분선은 글줄을 가르면 안 된다(속기록 2단). 행 경계는 양끝이 세로 괘선에 닿는 가로선이다
  const read = (t: Readonly<OcrTuning>) => recognizeOcrPage(engine, config, t, input, width, height, stats, ruling && [...(ruling.cellDividers ?? []), ...cellEdgeVerticals(ruling)], ruling && cellEdgeHorizontals(ruling))
  let items = await read(tuning)
  // 가로 표를 눕혀 찍은 쪽 — 래스터를 세워 괘선부터 다시 읽는다(좌표·블록 상자는 세운 쪽 기준)
  const turned = !!stats.pageRotation
  if (stats.pageRotation) {
    const rot = stats.pageRotation, [w, h] = [width, height]
    if (stamped) {
      shown = rotateOcrPage(shown, shown, w, h, rot).rgba
      stats.stamps = stamped.stamps.map(b => turnBox(b, w, h, rot))
    }
    ;({ rgba, input, width, height } = rotateOcrPage(rgba, input, width, height, rot))
    scale = page.turnedScale
    delete stats.pageRotation
    // 눕힌 쪽은 글줄이 세로라 세우기 전에는 기울기를 재지 못한다. 0.4° 기운 채로 읽으면 긴 줄의 상자가 1.5배 높아져 글자가 작게 들어가고
    // 좁은 숫자가 빠졌다("제51조" → "제5조", 단체협약 #489). 세우기 전에 편 쪽은 다시 펴지 않는다
    const level = angle || dewarp ? undefined : deskewPage(rgba, width, height)
    // 편 기준점은 세우기 전 행 기준이라 세운 래스터 좌표에 맞지 않는다 — 싣지 않는다
    dewarp = level?.dewarp
    if (level && (level.angle || dewarp)) {
      angle = level.angle
      if (stamped) shown = deskewLike(level, shown, width, height)
      input = input === rgba ? level.rgba : deskewLike(level, input, width, height)
      rgba = level.rgba
    }
    ruling = detectRulingLines(rgba, width, height, scale, { slopeTolerant: angle === 0 && verticalsStraightened(dewarp, height) })
    items = await read({ ...tuning, orientPage: false, flipProbe: false })
  }
  if (ruling && whole && postprocess) {
    // 쪽 검출이 놓친 칸 글: 좁은 닫힌 상자에 쌓인 줄은 상자 안을 줄 띠로 나눠 다시 읽고, 그래도 빈 칸은 칸만 잘라 검출부터 다시 한다.
    // 차례를 바꾸면 쌓인 글이 글자 조각으로 읽혀 채워지고("도면 / 번호" → "L / 번 / 호") 줄 띠로 읽을 빈 상자가 남지 않는다(관보 토지조서)
    const again = flipProbe ? config.tuning : tuning
    // 잘못 읽은 줄이 빠지면 그 줄이 가로지르던 이웃 상자도 읽을 수 있어("사용 / 형태"), 뺀 줄이 있으면 한 번 더 본다
    for (let pass = 0; pass < 2; pass++) {
      const { add, drop } = await rereadStackedCells(engine, again, rgba, width, height, ruling, items)
      items = [...items.filter(it => !drop.has(it)), ...add]
      if (!drop.size) break
    }
    items = [...items, ...await rescueEmptyCells(engine, again, rgba, width, height, ruling, items)]
  }
  const rings = whole && postprocess ? marginRings(items, rgba, width, height) : undefined
  if (rings?.size) {
    items = items.filter(it => !rings.has(it))
    stats.rings = rings.size
    stats.dropped?.push(...rings)
  }
  const filtered = input !== rgba && postprocess
  if (filtered) restoreWatermarkLeads(items, rgba, width)
  if (stats.stamps) levelStampLines(items, stats.stamps)
  return { rgba: stamped ? shown : rgba, width, height, angle, dewarp, scale, items, stats, ruling, tuning, turned, filtered }
}

/** 도장이 찍힌 쪽이면 도장 자리의 붉은 잉크를 뺀 래스터 (stamp.ts). 읽히는 붉은 글씨가 걸린 자리는 그대로 둔다 */
async function stampFree(engine: PageRecognizer, config: Readonly<BuiltinOcrConfig>, { rgba, width, height, scale, bgr }: UprightPage): Promise<{ rgba: Uint8Array; stamps: Box[] } | undefined> {
  const red = bgr ? 2 : 0, stamps: Box[] = []
  for (const box of findStamps(rgba, width, height, scale, red)) {
    const crop = stampInk(rgba, width, height, box, scale, red)
    // 조각은 키우지 않고 검출한다: 쪽의 검출 크기로 키우면 도장마다 0.2초가 더 들고, 직인의 획을 "100" 으로 읽거나 서식의 "인" 을 놓쳤다
    const detLongSide = Math.min(config.tuning.detLongSide, Math.max(crop.width, crop.height))
    if (!readsAsText(await engine.recognizePage(crop.rgba, crop.width, crop.height, { droppedLowConf: 0 }, { ...config.tuning, detLongSide, orientPage: false, slack: 0 }), crop, scale)) stamps.push(box)
  }
  return stamps.length ? { rgba: withoutStamps(rgba, width, stamps, red), stamps } : undefined
}

/** 버린 줄과 읽지 않은 상자를 알린다 */
export function lossWarnings({ droppedLowConf, truncatedBoxes, stamps, rings }: OcrPageStats, page: number, label = ""): ParseWarning[] {
  return [
    ...(droppedLowConf > 0 ? [{ page, message: `${label}저신뢰 OCR 라인 ${droppedLowConf}개 폐기 (인식 결손 가능)`, code: "OCR_LOW_CONF" as const }] : []),
    ...(truncatedBoxes ? [{ page, message: `${label}OCR 검출 상자가 너무 많아 ${truncatedBoxes}개는 인식하지 않음 (일부 글 결손)`, code: "PARTIAL_PARSE" as const }] : []),
    ...(stamps ? [{ page, message: `${label}붉은 도장 자리 ${stamps.length}곳은 붉은 잉크를 빼고 읽음 (도장 글은 결과에 없음)`, code: "OCR_STAMP" as const }] : []),
    ...(rings ? [{ page, message: `${label}쪽 가장자리에서 글자로 읽힌 둥근 무늬 ${rings}곳을 뺌 (철 구멍·점 로고)`, code: "OCR_MARGIN_GLYPH" as const }] : []),
  ]
}

/** 문서 하나의 손글씨 rec 받기 문지기(fetch-gate.ts). 문서마다 하나를 만들어 설정(fetchGate)에 싣는다 */
export function newModelFetchGate(): ModelFetchGate {
  return new ModelFetchGate(sel => ensureOcrModelsFor(sel, reportModelDownload))
}

/** 설정의 모델을 갖춰 엔진을 연다. 처음부터 쓸 손글씨 rec 도 받아 둔다 */
export async function openOcrEngine(config: Readonly<BuiltinOcrConfig>): Promise<OcrEngine> {
  const need = [config.models, ...(config.handwriting && !config.autoRec?.lazy ? [config.handwriting] : [])]
  if (config.noFetch) {
    // 자동 OCR 은 받지 않는다. 캐시 파일이 깨졌으면 OCR 하지 않고 알린다(호출자가 NEEDS_OCR 폴백)
    const bad = new Set((await Promise.all(need.map(m => unreadyOcrModels(m)))).flat())
    if (bad.size) throw new KordocError(`OCR 모델 캐시 손상(${[...bad].join(", ")}): 자동 OCR 은 모델을 받지 않습니다. ocr: true(CLI --ocr-mode on)로 다시 파싱하거나 kordoc models 로 다시 받으세요`)
  } else for (const m of need) await ensureOcrModelsFor(m, reportModelDownload)
  return getOcrEngine(config.models)
}

/** 다운로드를 알린 모델 — 진행 콜백은 받은 조각마다 오고 첫 콜백도 downloaded > 0 이라, 종전 조건(downloaded === 0)으로는 안내가 나가지 않았다 */
const announced = new Set<string>()

/** 내장 모델 다운로드 안내 (stderr, 모델마다 한 번) */
function reportModelDownload(p: { phase: string; downloaded: number; spec: { name: string; filename: string; sizeMb: number } }): void {
  if (p.phase !== "download" || announced.has(p.spec.filename)) return
  announced.add(p.spec.filename)
  process.stderr.write(`[kordoc-ocr] ${p.spec.name} 다운로드 중 (~${p.spec.sizeMb}MB)...\n`)
}

/** OcrItem(래스터 px) → 결과 줄 */
export function toOcrLine(it: OcrItem, dropped = false): OcrLine {
  return { text: it.text, box: { x: it.x, y: it.y, w: it.w, h: it.h }, confidence: it.confidence, ...(dropped ? { dropped: true as const } : {}), ...(it.candidates && { candidates: it.candidates }), ...(it.chars && { chars: it.chars }) }
}

/** 쪽 줄 묶음 — 블록에 쓴 줄 + (all) 버린 줄을 위→아래, 왼→오른 순으로 */
export function pageLines(pageNumber: number, width: number, height: number, scale: number, deskewAngle: number,
  kept: OcrItem[], dropped: OcrItem[] = [], regionsOnly = false, dewarp?: OcrPageLines["dewarp"], filtered = false, stamps?: Box[]): OcrPageLines {
  const lines = [...kept.map(it => toOcrLine(it)), ...dropped.map(it => toOcrLine(it, true))]
    .sort((a, b) => (a.box.y - b.box.y) || (a.box.x - b.box.x))
  if (filtered) orderWatermarkRows(lines)
  return { pageNumber, width, height, scale, deskewAngle, ...(dewarp ? { dewarp } : {}), ...(regionsOnly ? { regionsOnly: true as const } : {}), ...(stamps ? { stamps } : {}), lines }
}

/** 위아래 끝이 모두 가로 괘선에 닿는 세로선 — 표 칸 경계 */
export function cellEdgeVerticals(r: RulingLines): RulingLines["verticals"] {
  const touches = (x: number, y: number) => r.horizontals.some(h => Math.abs(h.y1 - y) <= h.thicknessPx + 3 && h.x1 - 3 <= x && h.x2 + 3 >= x)
  return r.verticals.filter(v => touches(v.x1, Math.min(v.y1, v.y2)) && touches(v.x1, Math.max(v.y1, v.y2)))
}

/** 양끝이 모두 세로 괘선에 닿는 가로선 — 표 행 경계 */
export function cellEdgeHorizontals(r: RulingLines): RulingLines["horizontals"] {
  const touches = (x: number, y: number) => r.verticals.some(v => Math.abs(v.x1 - x) <= v.thicknessPx + 3 && Math.min(v.y1, v.y2) - 3 <= y && Math.max(v.y1, v.y2) + 3 >= y)
  return r.horizontals.filter(h => touches(Math.min(h.x1, h.x2), h.y1) && touches(Math.max(h.x1, h.x2), h.y1))
}

/**
 * 옅은 그림 글 명암 늘리기 — 투명도(소프트 마스크)를 씌운 글 그림은 흰 바탕에 휘도 230 언저리로 그려져 검출기가 글줄을 못 잡았다
 * (ODL 184 각주 띠 "1 Evaluated against …", 그림 파일만 따로 읽으면 읽힌다). 영역 휘도의 어두운 끝(1%)이 밝은 끝(99%)과 120 넘게
 * 차이 나지 않으면 그 폭을 0~255 로 늘린다 — 대비가 제대로 된 영역은 그대로
 */
export function stretchFaintCrop(rgba: Uint8Array): void {
  const n = rgba.length >> 2
  if (!n) return
  const hist = new Uint32Array(256)
  for (let i = 0; i < n; i++) hist[(rgba[i * 4] * 77 + rgba[i * 4 + 1] * 150 + rgba[i * 4 + 2] * 29) >> 8]++
  let lo = 0, hi = 255
  for (let acc = 0; lo < 255 && (acc += hist[lo]) < n * 0.01;) lo++
  for (let acc = 0; hi > 0 && (acc += hist[hi]) < n * 0.01;) hi--
  if (hi - lo >= 120 || hi - lo < 16) return
  const k = 255 / (hi - lo)
  for (let i = 0; i < n * 4; i++) if ((i & 3) !== 3) rgba[i] = Math.max(0, Math.min(255, Math.round((rgba[i] - lo) * k)))
}
