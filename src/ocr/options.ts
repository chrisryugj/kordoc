/**
 * 내장 OCR 엔진 옵션 검증 — parse()·parse-worker 가 함께 쓴다.
 * 모델·다운로드 모듈을 끌어오지 않게 따로 둔다(OCR 을 안 쓰는 파싱도 이 검증은 지난다).
 */

import { isAbsolute } from "path"
import type { ParseOptions } from "../types.js"

export const PAGE_IMAGE_MODES = ["png", "webp", "watermark-reduced"] as const

export type OcrEngineOptions = Pick<ParseOptions,
  "ocrWatermark" | "ocrLines" | "ocrLineCandidates" | "ocrChars" |
  "ocrDet" | "ocrDetLongSide" | "ocrRec" | "ocrRecDict" | "pageImages">

/** 사유에 적을 받은 값 — JSON 으로 못 적는 값(BigInt·순환 객체)은 형만 */
function shown(v: unknown): string | undefined {
  try { return JSON.stringify(v) } catch { return typeof v }
}

/** OCR 엔진 옵션 검증 — 잘못이면 사유 문자열(parse() 실패 결과·워커 INVALID_OPTIONS 가 그대로 쓴다), 맞으면 null */
export function validateOcrOptions(o: OcrEngineOptions | undefined): string | null {
  if (!o) return null
  if (o.ocrWatermark !== undefined && typeof o.ocrWatermark !== "boolean") return "ocrWatermark 는 true·false 입니다"
  // 후보 수 상한 5 — 빔 폭(ctc-beam.ts 32)과 함께 줄마다의 일을 묶는다
  const n = o.ocrLineCandidates
  if (n !== undefined && (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 5)) return `ocrLineCandidates 는 0~5 정수입니다 (받은 값: ${shown(n)})`
  if (n && !o.ocrLines) return "ocrLineCandidates 는 ocrLines 와 함께 씁니다 (후보는 ocrLines 의 줄에 실립니다)"
  // 대안 수 상한 5 — 후보와 같게
  const ch = o.ocrChars
  if (ch !== undefined && typeof ch !== "boolean" && (typeof ch !== "number" || !Number.isInteger(ch) || ch < 0 || ch > 5)) return `ocrChars 는 true·false 또는 0~5 정수입니다 (받은 값: ${shown(ch)})`
  if (ch && !o.ocrLines) return "ocrChars 는 ocrLines 와 함께 씁니다 (글자는 ocrLines 의 줄에 실립니다)"
  if (o.pageImages !== undefined && typeof o.pageImages !== "boolean" && !PAGE_IMAGE_MODES.includes(o.pageImages)) {
    return `pageImages 는 true·false·"png"·"webp"·"watermark-reduced" 입니다 (받은 값: ${shown(o.pageImages)})`
  }
  if (o.ocrLines !== undefined && typeof o.ocrLines !== "boolean" && o.ocrLines !== "all") return `ocrLines 는 true·false·"all" 입니다 (받은 값: ${shown(o.ocrLines)})`
  const det = o.ocrDet
  if (det !== undefined && det !== "mobile" && det !== "server" && det !== "medium") {
    if (typeof det === "string" || !det || typeof det !== "object") return `ocrDet 은 "mobile"·"server"·"medium" 또는 {path, sha256} 입니다 (받은 값: ${shown(det)})`
    const bad = modelFileError("ocrDet", det)
    if (bad) return bad
  }
  const side = o.ocrDetLongSide
  if (side !== undefined && (typeof side !== "number" || !Number.isInteger(side) || side < 32 || side > 4096)) {
    return `ocrDetLongSide 는 32~4096 정수입니다 (받은 값: ${shown(side)})`
  }
  const rec = o.ocrRec
  if (rec !== undefined && rec !== "handwriting" && rec !== "auto" && rec !== "printed") {
    if (typeof rec === "string") return `ocrRec 은 "handwriting"·"auto"·"printed" 또는 {path, sha256} 입니다 (받은 값: ${shown(rec)})`
    const bad = modelFileError("ocrRec", rec)
    if (bad) return bad
  }
  if (o.ocrRecDict !== undefined) {
    const bad = modelFileError("ocrRecDict", o.ocrRecDict)
    if (bad) return bad
  }
  return null
}

function modelFileError(key: string, f: unknown): string | null {
  if (!f || typeof f !== "object" || Array.isArray(f)) return `${key} 는 {path, sha256} 객체입니다`
  const { path, sha256, ...rest } = f as Record<string, unknown>
  const extra = Object.keys(rest)
  if (extra.length) return `${key}: 모르는 키 ${extra.join(", ")}`
  if (typeof path !== "string" || !isAbsolute(path)) return `${key}.path 는 절대 경로입니다 (받은 값: ${shown(path)})`
  if (typeof sha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(sha256)) return `${key}.sha256 은 16진 64자입니다`
  return null
}
