/** 내장 OCR 엔진의 결과 타입·조율 값과 검출·인식 문턱값(engine.ts 에서 나눔). det 입력 크기 계산(`detInputSize`)도 둔다 */

import type { Box } from "./crop.js"
import type { OcrChar, OcrLineCandidate } from "../types.js"
import type { LetterGaps } from "./text-gaps.js"

/** OCR 인식 결과 한 줄 — 좌표는 입력 이미지 픽셀 (top-left origin, y down) */
export interface OcrItem {
  text: string
  x: number
  y: number
  w: number
  h: number
  /** CTC 평균 신뢰도 0~1 */
  confidence: number
  /** 이 줄 상자를 읽은 인식 모델의 읽기 후보 (tuning.lineCandidates 일 때, 상자 하나를 읽어 그대로 낸 줄만) */
  candidates?: OcrLineCandidate[]
  /** 글자마다 신뢰도·상자 (tuning.chars 일 때, 상자 하나를 바로 세워 읽어 그대로 낸 줄만) */
  chars?: OcrChar[]
  /** 수식 OCR 이 넣은 $LaTeX$ 상자(image-formula). 글이 이미 IR 꼴이라 이스케이프하지 않는다 */
  math?: true
}

export interface OcrPageStats {
  droppedLowConf: number
  /** 검출 상자 수(칸·행 경계로 가르기 전). 0 이면 글이 없는 쪽이라 손글씨 rec 로 다시 읽지 않는다(pdf-ocr withHandwritingRec) */
  detected?: number
  truncatedBoxes?: number
  /** 붉은 잉크를 빼고 읽은 도장 자리 (stamp.ts) */
  stamps?: Box[]
  /** 쪽 가장자리에서 글자로 읽혀 뺀 둥근 무늬 수 (margin-rings.ts) */
  rings?: number
  /** 주면 저신뢰로 버린 줄을 여기에 모은다 (ocrLines "all") — 없으면 세기만 */
  dropped?: OcrItem[]
  /** 신뢰도의 오차 상한 — worst 는 가장 나쁜 줄의 것, each 는 읽은 신뢰도마다의 것(GPU 로 읽은 줄이 있을 때). 쪽 신뢰도끼리 견줄 때 쓴다 */
  slack?: { worst: number; each: ReadonlyMap<number, number> }
  /** 가로 표를 눕혀 찍은 쪽으로 보여 인식하지 않고 돌릴 각만 적었다(orientPage) — 호출측이 래스터를 돌려(rotateQuarter) 다시 부른다 */
  pageRotation?: 90 | 180 | 270
}

/**
 * 엔진 튜닝 — 기본값이 제품 동작. 벤치·실험만 덮어쓴다 (공개 API 아님).
 */
export interface OcrTuning {
  /** det 입력 긴 변 (공식 resize_long). 1920 보존 실험은 recall Δ median +0.04pp에
   *  속도 -25%로 기각 (2026-08-02) */
  detLongSide: number
  detThresh: number
  detBoxThresh: number
  detUnclip: number
  /** 인식 신뢰도 하한 (공식 drop_score) */
  textScore: number
  /** 키 큰 박스 행 밴드 분할 */
  splitTall: boolean
  /** 한 줄 박스에 걸린 이웃 줄 끝자락·상자 테두리를 지운 crop 도 인식 (line-split edgeTrim). 그림 영역만 읽을 때는 끈다 —
   *  쪽 배율·두 배 재인식 중 평균 신뢰도로 한쪽을 통째로 고르는데 지운 판이 한쪽 신뢰도만 올려 선택이 뒤집혔다(ODL 073) */
  trimEdges: boolean
  /** 워터마크를 보정한 래스터에서 겹쳐 잡힌 빈 글줄만 좁혀 다시 읽는다 */
  retryWatermarkRows?: boolean
  /** 이 대비(전경/배경 평균 휘도 차) 미만 박스는 글자가 아님 — 0 이면 끔 */
  minInkContrast: number
  /** 기호·따옴표 복원 + 점류 조각 폐기 */
  postprocess: boolean
  /** 결과 좌표를 det 박스(unclip 여백 포함) 대신 박스 안 잉크 외곽으로 */
  tightBoxes: boolean
  /** 목차 리더 점 무리를 빼고 앞뒤를 따로 인식 (line-split.ts leaderRuns) */
  splitLeaders: boolean
  /** 눕혀 찍은 쪽 판정 — 검출 상자 대부분이 세로로 길면 돌릴 각을 stats.pageRotation 에 적고 인식을 건너뛴다 */
  orientPage: boolean
  /** 거꾸로 찍은 쪽 판정(이미지 입력) — 가로로 긴 상자 몇 개를 그대로·180° 로 읽어 돌린 쪽이 확실히 더 잘 읽히면 stats.pageRotation = 180 */
  flipProbe?: boolean
  /** 저신뢰로 버린 줄이 많은 쪽을 큰 검출로 다시 읽기 (pdf-ocr recognizeOcrPage). 그림 영역만 읽을 때는 끈다 — 차트 글 영역은
   *  눈금·범례 조각을 늘 많이 버려 다시 읽기가 걸렸고 "single" 이 "sing le" 로 갈렸다(ODL 027) */
  redetect: boolean
  /** 줄마다 읽기 후보를 이 개수까지 낸다 (ParseOptions.ocrLineCandidates, ctc-beam.ts) — 없으면 후보를 구하지 않는다 */
  lineCandidates?: number
  /** 줄을 GPU 로 읽어도 되는 신뢰도 오차 상한 — 없거나 0 이면 CPU 로만 읽는다. CloseCall 을 받아 다시 읽는 곳(raster-ocr recognizeOcrPage)만 준다 */
  slack?: number
  /** 글자마다 신뢰도·상자를 내고, 대안을 이 개수까지 함께 낸다 (ParseOptions.ocrChars) — 0 이면 대안 없이, 없으면 글자를 내지 않는다 */
  chars?: number
}

export const DEFAULT_OCR_TUNING: Readonly<OcrTuning> = Object.freeze({
  detLongSide: 960,
  detThresh: 0.3,
  detBoxThresh: 0.6,
  detUnclip: 1.5,
  textScore: 0.5,
  splitTall: true,
  trimEdges: true,
  minInkContrast: 35,
  postprocess: true,
  tightBoxes: true,
  splitLeaders: true,
  orientPage: true,
  redetect: true,
})

/** GPU 로 읽은 신뢰도의 오차로 갈릴 만큼 붙은 비교를 만났다 — 오차가 limit 을 넘는 줄을 CPU 로 읽어 다시 정한다 */
export class CloseCall extends Error {
  constructor(readonly limit: number) { super() }
}

/**
 * a > b. a·b 는 신뢰도 하나씩에 상수를 더하거나 뺀 값이고 slack 은 신뢰도 하나의 오차 상한이다. 붙었으면 CloseCall.
 * 상수 문턱과 견줄 때는 그냥 견준다: 문턱에 붙은 줄은 읽을 때 이미 CPU 로 다시 읽었다(nearScore)
 */
export function above(a: number, b: number, { slack = 0 }: { slack?: number }): boolean {
  if (slack && Math.abs(a - b) <= slack * 2) throw new CloseCall(Math.abs(a - b) * 0.49)
  return a > b
}

export const DET_MIN_SIZE = 3
/** 숫자 자릿수 재인식의 가로 배율 — 앞 배율로 안 바로 서면 다음 배율로 */
export const NUMBER_STRETCH = [1.6, 2.2]
export const DET_MAX_BOXES = 3000
export const REC_MIN_WIDTH = 320
/** 엔진이 기억하는 읽은 crop 수 — 한 줄에 1KB 안팎 */
export const MAX_READS = 4096
/** 키 큰 박스 판정 (공식 파이프라인의 세로 판정 h/w ≥ 1.5 와 같은 문턱) */
export const TALL_RATIO = 1.5
/** 세로로 긴 상자에서 띠가 하나만 남았을 때 그 띠만 읽는 높이 비율 상한(나머지는 이웃 줄 조각) */
export const SOLE_BAND_RATIO = 0.7
/** 밴드로 갈라지지 않는 키 큰 박스 중 이 비율 이상은 90° 회전 글자 후보 */
export const ROTATE_RATIO = 3
/** 눕힌 쪽 판정 — 키 큰(TALL_RATIO) 상자가 이만큼 이상이고 가로로 긴 상자의 이 배수 이상일 때만 본다. 네모난 상자(숫자 한둘·글머리표)는 방향을 말해 주지 않아 빼고 견준다 */
export const ORIENT_MIN_TALL = 4
export const ORIENT_TALL_OVER_WIDE = 2
/** 방향을 가릴 표본 상자 수 — 키 큰 순 */
export const ORIENT_SAMPLE = 12
/** 돌려 읽은 표본 평균 신뢰도 하한, 그대로 읽은 것보다 앞서야 할 차 */
export const ORIENT_MIN_CONF = 0.7
export const ORIENT_GAIN = 0.1
/** 거꾸로 판정 — 가로로 긴(폭이 높이의 이 배수 이상) 상자가 이만큼 이상일 때만 본다 */
export const FLIP_MIN_BOXES = 4
export const FLIP_WIDE_RATIO = 2
/** 이웃 줄 끝자락을 지운 crop 이 원본 crop 을 이기려면 넘어야 할 신뢰도 차 (recognizePage 주석) */
export const KEEP_MARGIN = 0.06
/** 두 줄로 갈라 다시 읽은 줄(recognizePage 재시도)을 받을 신뢰도 하한 */
export const RETRY_SCORE = 0.9
/** 쪽 한 줄 높이의 이 배수 넘는 가로 상자는 여러 줄을 문 것으로 보고 골짜기 행에서 가른다(valleyBands) */
export const MULTI_LINE_RATIO = 1.8
/** 이 신뢰도 아래로 읽힌 여러 줄 상자는 갈라 다시 읽어 본다 */
export const WEAK_LINE_SCORE = 0.75
/** 문턱은 넘었지만 두 줄을 덮은 상자 — 쪽 상자 높이 중앙값 대비 높이 배율·이보다 확신이 낮을 때만 갈라 다시 읽는다 */
export const TALL_LINE_RATIO = 1.1
export const TALL_LINE_SCORE = 0.9
/** 되살릴 한 글자 표시 기호와 그 최소 신뢰도 (같은 열·행에 같은 기호·크기의 확신 상자가 있을 때만 — engine 버림 단계) */
export const MARK_GLYPH = /^[\u25cb\u25cf\u25ce\u00d7\u25b3\u25b2\u25a1\u25a0\u25c7\u25c6]$/
export const LOW_MARK_SCORE = 0.3
/** 이 신뢰도 아래 줄은 상자 높이가 다르면 앞줄에 잇지 않는다 (ocr-blocks) */
export const JOIN_SCORE = 0.8
/** 줄 하나의 신뢰도와 견주는 상수 문턱 전부. 문턱을 새로 쓰면 여기에도 넣는다 — 빠지면 GPU 로 읽은 줄이 그 문턱에서 갈릴 수 있다 */
const SCORES = [LOW_MARK_SCORE, DEFAULT_OCR_TUNING.textScore, WEAK_LINE_SCORE, JOIN_SCORE, RETRY_SCORE, TALL_LINE_SCORE]
export const nearScore = (confidence: number, slack: number): boolean => SCORES.some(s => Math.abs(confidence - s) <= slack)
/** 세로로 쌓인 글자 띠를 한 낱말로 붙일 띠 사이 틈 상한 (글자 높이 대비) */
export const STACK_WORD_GAP = 0.3
/** 리더로 볼 최소 점 수 — 말줄임표 "…"(3점)보다 많이. 목차 쪽번호 박스가 무는 점은 코퍼스 실측 4~9개가 대부분 */
export const LEADER_MIN_DOTS = 4
/** 리더 앞 조각 crop 을 리더 안쪽으로 더 무는 폭 (박스 높이 배수, recognizePage 주석) */
export const LEADER_CONTEXT = 0.5
/** det 입력 짧은 변 하한·그때 긴 변 상한 (detInputSize) */
const DET_MIN_SHORT_SIDE = 80
/** det 입력 긴 변 상한. 옵션(ocrDetLongSide 32~4096)과 다시 읽기(pdf-ocr recognizeOcrPage)도 이 안에서 */
export const DET_MAX_LONG_SIDE = 4096

/**
 * det 입력 크기 — 긴 변을 longSide 에 맞추고 32 배수로. 아주 납작한 띠(한 줄 손글씨 3685×183)는 긴 변을 맞추면 짧은 변이 48px 로 줄어
 * 글자가 검출 크기 밑으로 사라졌다(띠 하나에 상자 여섯) — 짧은 변을 DET_MIN_SHORT_SIDE 아래로 줄이지 않는다(긴 변은 4096 까지)
 * longSide 도 4096 에서 자른다.
 */
export function detInputSize(width: number, height: number, longSide: number): { dw: number; dh: number } {
  let ratio = Math.min(longSide, DET_MAX_LONG_SIDE) / Math.max(width, height)
  if (Math.min(width, height) * ratio < DET_MIN_SHORT_SIDE) ratio = Math.min(DET_MIN_SHORT_SIDE / Math.min(width, height), DET_MAX_LONG_SIDE / Math.max(width, height))
  return { dw: Math.max(32, Math.round((width * ratio) / 32) * 32), dh: Math.max(32, Math.round((height * ratio) / 32) * 32) }
}
/** 박스 잉크 비율 하한 (engine recognizePage 주석) */
export const MIN_INK_RATIO = 0.01
// det: BGR 채널 순서에 yml 기재 순서 그대로 적용 (mean[0]→B)
export const DET_MEAN = [0.485, 0.456, 0.406]
export const DET_STD = [0.229, 0.224, 0.225]

export type SharpFactory = (
  input: Uint8Array | Buffer,
  options?: { raw?: { width: number; height: number; channels: number } },
) => SharpChain
interface SharpChain {
  resize(w: number, h: number, opts?: { fit?: string }): SharpChain
  removeAlpha(): SharpChain
  raw(): { toBuffer(): Promise<Buffer> }
}

/** 목차 리더로 가른 검출 박스 — 조각마다 읽은 글을 모아 한 아이템으로 합친다. trailDots: 리더로 끝난다 */
export interface LeaderLine { box: Box; parts: Array<{ x: number; text: string; dotsBefore: boolean; confidence: number; gaps?: LetterGaps }>; trailDots: boolean }

/** 인식 대상 한 줄 — rot 는 crop 회전(90=반시계, 270=시계). join: 이 조각이 든 리더 줄, dotsBefore: 앞에 리더가 있었는지,
 *  trimDots: crop 이 뒤 리더 점을 물었는지(결과 끝 점을 지운다) */
/** keep: 인식 crop 에서 남길 박스 로컬 구간 — 밖(이웃 줄 끝자락·상자 테두리)은 배경으로 칠한다 (edgeTrim) */
export interface LineJob { box: Box; rot: 0 | 90 | 180 | 270; group: number; stretch?: number; footer?: boolean; join?: LeaderLine; dotsBefore?: boolean; trimDots?: boolean; keep?: { x0: number; x1: number; y0: number; y1: number; bg: number } }
