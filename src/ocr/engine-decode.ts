/** 내장 OCR 엔진의 det·rec 후처리(engine.ts 에서 나눔): CTC greedy 디코드와 글자 신뢰도·대안(`ctcDecode`·`lineChars`), 연결 성분 박스(`componentBoxes`) */

import type { OcrChar, OcrCharAlternative } from "../types.js"
import { DEFAULT_OCR_TUNING, DET_MIN_SIZE } from "./engine-params.js"

/** 회색조 중앙값 — 글줄 박스는 배경 픽셀이 다수라 배경 휘도가 된다 */
export function median(gray: Uint8Array): number {
  const hist = new Uint32Array(256)
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++
  for (let v = 0, n = 0; v < 256; v++) if ((n += hist[v]) * 2 >= gray.length) return v
  return 255
}

/** 글자 하나의 신뢰도·대안 — 글자(코드 포인트) 순서로 ctcDecode 의 steps 와 짝이다 */
export interface CharScore {
  confidence: number
  alternatives?: OcrCharAlternative[]
}

/** 대안으로 내는 최소 확률 — 이보다 낮은 글자는 읽기에 견줄 대안이 아니다 */
const MIN_ALTERNATIVE_PROB = 1e-3

/**
 * 인식 결과 글자마다 상자를 붙인다 (테스트용 export). 가로 경계는 이웃 글자의 CTC 시점 가운데 사이 중점이고 양끝은 줄 상자 끝이다 —
 * 글자 모양을 잰 것이 아니라 근사다. 세로는 줄 상자 그대로. 글자 수가 시점·점수와 맞지 않으면 null
 */
export function lineChars(text: string, steps: number[], scores: CharScore[], boxX: number, stepPx: number,
  line: { x: number; y: number; w: number; h: number }): OcrChar[] | null {
  const chars = [...text]
  if (chars.length !== steps.length || chars.length !== scores.length) return null
  const lo = line.x, hi = line.x + line.w
  const at = (i: number) => boxX + (steps[i] + 0.5) * stepPx
  const edge = (i: number) => i <= 0 ? lo : i >= chars.length ? hi : Math.min(hi, Math.max(lo, (at(i - 1) + at(i)) / 2))
  return chars.map((ch, i) => {
    const x = Math.round(edge(i))
    return { text: ch, box: { x, y: line.y, w: Math.max(0, Math.round(edge(i + 1)) - x), h: line.h }, ...scores[i] }
  })
}

/** 글자를 이은 것이 줄 글과 같으면 그 글자들 — 앞뒤 공백 글자는 줄 글이 뗐으면 함께 뗀다. 다르면(후처리가 고친 줄) undefined */
export function joinChars(list: OcrChar[], text: string): OcrChar[] | undefined {
  if (list.map(c => c.text).join("") === text) return list
  let a = 0, b = list.length
  while (a < b && !list[a].text.trim()) a++
  while (b > a && !list[b - 1].text.trim()) b--
  const trimmed = list.slice(a, b)
  return trimmed.length && trimmed.map(c => c.text).join("") === text ? trimmed : undefined
}

/** CTC greedy 디코드 — 연속 중복 붕괴 → blank(0) 제거 → 사전 매핑 (테스트용 export) */
export function ctcDecode(
  data: Float32Array,
  T: number,
  C: number,
  dict: string[],
  /** 주면 글자(코드 포인트)마다 신뢰도와 대안 이 개수까지를 charScores 로 함께 낸다 (ParseOptions.ocrChars) */
  alternatives?: number,
): { text: string; confidence: number; steps: number[]; charScores?: CharScore[] } | null {
  let text = ""
  const scores: CharScore[] | undefined = alternatives === undefined ? undefined : []
  let confSum = 0
  let confCount = 0
  let prev = -1
  /** 글자(코드 포인트)마다 CTC 시점 구간 [첫, 끝] — 괄호 모양 판별이 글자 자리를 픽셀로 옮길 때 쓴다 */
  const runs: Array<[number, number]> = []
  let open: Array<[number, number]> = []
  for (let t = 0; t < T; t++) {
    const off = t * C
    let best = 0
    let bestV = data[off]
    for (let c = 1; c < C; c++) {
      const v = data[off + c]
      if (v > bestV) { bestV = v; best = c }
    }
    const repeat = best === prev
    prev = best
    if (repeat && best !== 0) { for (const r of open) r[1] = t; continue }
    open = []
    if (best === 0) continue
    // 모델 출력이 softmax 확률이 아니면 (>1) 해당 스텝만 정규화
    let p = bestV
    const logits = p > 1.0001 || p < 0
    if (logits) {
      let denom = 0
      for (let c = 0; c < C; c++) denom += Math.exp(data[off + c] - bestV)
      p = 1 / denom
    }
    confSum += p
    confCount++
    const tok = best >= 1 && best <= dict.length ? dict[best - 1] : best === dict.length + 1 ? " " : ""
    text += tok
    for (const _ of tok) { const r: [number, number] = [t, t]; runs.push(r); open.push(r) }
    if (scores) {
      // 대안은 신뢰도를 잰 시점(글자 구간의 첫 시점)에서 고른 글자 다음으로 확률 높은 글자들 — 공백도 글자로, 여러 글자짜리 사전 항목은
      // 대안에서 빼고, 고른 것이 여러 글자짜리면 대안을 달지 않는다(글자 하나를 바꿀 대안이 아니다)
      const alts: OcrCharAlternative[] = []
      if (alternatives! > 0 && [...tok].length === 1) {
        const prob = (c: number) => logits ? Math.exp(data[off + c] - bestV) * p : data[off + c]
        for (let c = 1; c < C; c++) {
          if (c === best) continue
          const q = prob(c), alt = c <= dict.length ? dict[c - 1] : " "
          if (q < MIN_ALTERNATIVE_PROB || [...alt].length !== 1 || (alts.length === alternatives && q <= alts[alts.length - 1].confidence)) continue
          if (alts.length === alternatives) alts.pop()
          let i = alts.length
          while (i > 0 && alts[i - 1].confidence < q) i--
          alts.splice(i, 0, { text: alt, confidence: q })
        }
      }
      for (const _ of tok) scores.push(alts.length ? { confidence: p, alternatives: alts } : { confidence: p })
    }
  }
  if (!text) return null
  return { text, confidence: confCount > 0 ? confSum / confCount : 0, steps: runs.map(([a, b]) => (a + b) / 2), ...(scores && { charScores: scores }) }
}

/** 이진화 확률맵의 4-연결 성분 bbox (score = 성분 평균 확률, 테스트용 export) */
export function componentBoxes(
  prob: Float32Array,
  w: number,
  h: number,
  thresh: number = DEFAULT_OCR_TUNING.detThresh,
  boxThresh: number = DEFAULT_OCR_TUNING.detBoxThresh,
): Array<{ x1: number; y1: number; x2: number; y2: number }> {
  const visited = new Uint8Array(w * h)
  const boxes: Array<{ x1: number; y1: number; x2: number; y2: number; score: number }> = []
  const stack: number[] = []

  for (let start = 0; start < w * h; start++) {
    if (visited[start] || prob[start] <= thresh) continue
    let x1 = start % w, x2 = x1, y1 = (start / w) | 0, y2 = y1
    let sum = 0
    let count = 0
    stack.length = 0
    stack.push(start)
    visited[start] = 1
    while (stack.length) {
      const p = stack.pop()!
      const px = p % w
      const py = (p / w) | 0
      sum += prob[p]
      count++
      if (px < x1) x1 = px
      if (px > x2) x2 = px
      if (py < y1) y1 = py
      if (py > y2) y2 = py
      // 4-이웃
      if (px > 0 && !visited[p - 1] && prob[p - 1] > thresh) { visited[p - 1] = 1; stack.push(p - 1) }
      if (px < w - 1 && !visited[p + 1] && prob[p + 1] > thresh) { visited[p + 1] = 1; stack.push(p + 1) }
      if (py > 0 && !visited[p - w] && prob[p - w] > thresh) { visited[p - w] = 1; stack.push(p - w) }
      if (py < h - 1 && !visited[p + w] && prob[p + w] > thresh) { visited[p + w] = 1; stack.push(p + w) }
    }
    if (x2 - x1 + 1 < DET_MIN_SIZE && y2 - y1 + 1 < DET_MIN_SIZE) continue
    boxes.push({ x1, y1, x2, y2, score: sum / count })
  }

  return boxes
    .filter(b => b.score >= boxThresh)
    .sort((a, b) => (a.y1 - b.y1) || (a.x1 - b.x1))
}
