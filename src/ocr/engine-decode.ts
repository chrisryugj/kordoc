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

/** 시점마다 가장 높은 글자 번호(best)와 그 확률(p). close: 1·2위가 GPU 와 CPU 의 끝자리 차로 뒤집힐 만큼 붙은 시점이 있다 (softmax 출력만 본다) */
export interface Steps { best: Int32Array; p: Float64Array; close: boolean }

/**
 * 출력 data 의 at 부터 T 시점 × C 글자에서 시점마다 최댓값을 찾는다 — 같으면 앞 글자.
 * softmax 출력은 한 시점의 합이 1 이라 절반을 넘는 값은 하나뿐이다: 찾으면 나머지 1만여 글자를 보지 않는다(0.52 는 float32 합의 반올림과 close 몫).
 * softmax 가 아니면(로컬 모델) 확률이 아닌 시점(1 을 넘거나 음수가 섞임, ctcCandidates 와 같은 규칙)만 정규화한다.
 * close 의 1.04: 실제 줄 3,575개·35만 시점에서 1·2위 비의 로그가 GPU 와 최대 0.016 달랐다. 그 두 배 반이다.
 * 워커와 GPU 프로세스에 글로 넘겨 돌리므로(ort-pool) 이 함수 밖의 것을 쓰지 않는다
 */
export function topSteps(data: Float32Array, at: number, T: number, C: number, softmax: boolean): Steps {
  const best = new Int32Array(T), p = new Float64Array(T)
  let close = false
  for (let t = 0; t < T; t++, at += C) {
    let b = 0, v = data[at], next = -Infinity
    for (let c = 1; c < C && !(softmax && v > 0.52); c++) {
      const x = data[at + c]
      if (x > v) { next = v; v = x; b = c } else if (x > next) next = x
    }
    if (softmax && v <= next * 1.04) close = true
    let raw = v > 1.0001 || v < 0
    for (let c = 0; c < C && !softmax && !raw; c++) raw = data[at + c] < 0
    if (raw) {
      let denom = 0
      for (let c = 0; c < C; c++) denom += Math.exp(data[at + c] - v)
      v = 1 / denom
    }
    best[t] = b
    p[t] = v
  }
  return { best, p, close }
}

/** CTC greedy 디코드 — 연속 중복 붕괴 → blank(0) 제거 → 사전 매핑. spread 는 고른 확률이 흔들릴 폭 p(1-p) 의 평균이다 (engine 이 GPU 오차를 재는 데 쓴다) */
export function decodeSteps(
  { best, p }: Pick<Steps, "best" | "p">,
  dict: string[],
  /** 주면 글자(코드 포인트)마다 신뢰도와 이 함수가 고른 대안을 charScores 로 함께 낸다 (ParseOptions.ocrChars) */
  alternativesAt?: (t: number, best: number) => OcrCharAlternative[],
): { text: string; confidence: number; steps: number[]; spread: number; charScores?: CharScore[] } | null {
  let text = "", sum = 0, spread = 0, count = 0, prev = -1
  /** 글자(코드 포인트)마다 CTC 시점 구간 [첫, 끝] — 괄호 모양 판별이 글자 자리를 픽셀로 옮길 때 쓴다 */
  const runs: Array<[number, number]> = []
  let open: Array<[number, number]> = []
  const charScores: CharScore[] = []
  for (let t = 0; t < best.length; t++) {
    const b = best[t], repeat = b === prev
    prev = b
    if (repeat && b !== 0) { for (const r of open) r[1] = t; continue }
    open = []
    if (b === 0) continue
    sum += p[t]
    spread += p[t] * (1 - p[t])
    count++
    const tok = b <= dict.length ? dict[b - 1] : b === dict.length + 1 ? " " : ""
    text += tok
    // 대안은 신뢰도를 잰 시점(글자 구간의 첫 시점)에서 고른다. 고른 것이 여러 글자짜리면 대안을 달지 않는다(글자 하나를 바꿀 대안이 아니다)
    const alternatives = alternativesAt && [...tok].length === 1 ? alternativesAt(t, b) : []
    for (const _ of tok) {
      open.push([t, t])
      charScores.push({ confidence: p[t], ...(alternatives.length ? { alternatives } : {}) })
    }
    runs.push(...open)
  }
  if (!text) return null
  return { text, confidence: count > 0 ? sum / count : 0, steps: runs.map(([a, b]) => (a + b) / 2), spread: spread / count, ...(alternativesAt && { charScores }) }
}

/** 모든 확률을 받은 줄의 디코드 (테스트용 export). alternatives: 글자마다 대안 이 개수까지를 charScores 로 함께 낸다. softmax: data 가 softmax 확률이다 */
export function ctcDecode(data: Float32Array, T: number, C: number, dict: string[], alternatives?: number, softmax = false): Omit<NonNullable<ReturnType<typeof decodeSteps>>, "spread"> | null {
  const top = topSteps(data, 0, T, C, softmax)
  // 고른 글자 다음으로 확률 높은 글자들 — 공백도 글자로, 여러 글자짜리 사전 항목은 뺀다
  const alternativesAt = (t: number, best: number): OcrCharAlternative[] => {
    const off = t * C, bestV = data[off + best], logits = top.p[t] !== bestV, out: OcrCharAlternative[] = []
    for (let c = 1; c < C && alternatives! > 0; c++) {
      if (c === best) continue
      const q = logits ? Math.exp(data[off + c] - bestV) * top.p[t] : data[off + c], text = c <= dict.length ? dict[c - 1] : " "
      if (q < MIN_ALTERNATIVE_PROB || [...text].length !== 1 || (out.length === alternatives && q <= out[out.length - 1].confidence)) continue
      if (out.length === alternatives) out.pop()
      let i = out.length
      while (i > 0 && out[i - 1].confidence < q) i--
      out.splice(i, 0, { text, confidence: q })
    }
    return out
  }
  const read = decodeSteps(top, dict, alternatives === undefined ? undefined : alternativesAt)
  if (!read) return null
  const { spread: _, ...rest } = read
  return rest
}

/** 확률맵의 4-연결 성분 하나 — at 은 훑는 차례로 맨 앞 화소, n·sum 은 화소 수와 확률 합 */
interface Blob { x1: number; y1: number; x2: number; y2: number; at: number; n: number; sum: number }

/** thresh 를 넘는 화소의 4-연결 성분들. id 에는 화소마다 성분 번호(1부터)를 적는다 */
function blobs(prob: Float32Array, w: number, h: number, thresh: number, id = new Int32Array(w * h)): Blob[] {
  const out: Blob[] = [], stack: number[] = []
  for (let at = 0; at < w * h; at++) {
    if (id[at] || !(prob[at] > thresh)) continue
    const b: Blob = { x1: w, y1: h, x2: 0, y2: 0, at, n: 0, sum: 0 }, k = out.push(b)
    const add = (p: number) => { if (!id[p] && prob[p] > thresh) { id[p] = k; stack.push(p) } }
    add(at)
    while (stack.length) {
      const p = stack.pop()!, x = p % w, y = (p / w) | 0
      b.sum += prob[p]
      b.n++
      if (x < b.x1) b.x1 = x
      if (x > b.x2) b.x2 = x
      if (y < b.y1) b.y1 = y
      if (y > b.y2) b.y2 = y
      if (x > 0) add(p - 1)
      if (x < w - 1) add(p + 1)
      if (y > 0) add(p - w)
      if (y < h - 1) add(p + w)
    }
  }
  return out
}

type DetBox = Pick<Blob, "x1" | "y1" | "x2" | "y2">
const tiny = (b: DetBox) => b.x2 - b.x1 + 1 < DET_MIN_SIZE && b.y2 - b.y1 + 1 < DET_MIN_SIZE
const inOrder = (a: DetBox, b: DetBox) => (a.y1 - b.y1) || (a.x1 - b.x1)

/** 이진화 확률맵의 4-연결 성분 bbox — 평균 확률이 boxThresh 이상인 것만 (테스트용 export) */
export function componentBoxes(
  prob: Float32Array, w: number, h: number,
  thresh: number = DEFAULT_OCR_TUNING.detThresh, boxThresh: number = DEFAULT_OCR_TUNING.detBoxThresh,
): DetBox[] {
  return blobs(prob, w, h, thresh).filter(b => !tiny(b) && b.sum / b.n >= boxThresh).sort(inOrder)
}

/**
 * 화소마다 참값에서 eps 까지 어긋난 확률맵(GPU)으로, 참값에서 구한 componentBoxes 와 틀림없이 같은 상자를 낸다. 장담하지 못하면 null.
 * 문턱을 eps 낮춘 성분(넓은 것)과 높인 성분(속)을 견준다. 참 성분은 그 사이에 있으므로 넓은 것 안에 속이 하나뿐이고 상자가 같으면 참 상자도
 * 같다. 둘 사이 화소는 모두 문턱 언저리 값이라 따로 떨어진 성분은 평균이 boxThresh 에 못 미치고, 참 성분의 평균은 넓은 것과 속의 평균 사이다
 */
export function certainBoxes(prob: Float32Array, w: number, h: number, thresh: number, boxThresh: number, eps: number): DetBox[] | null {
  if (thresh + eps * 2 >= boxThresh) return null
  const id = new Int32Array(w * h), out: DetBox[] = []
  const cores = blobs(prob, w, h, thresh - eps, id).map(wide => ({ wide, inside: [] as Blob[] }))
  for (const b of blobs(prob, w, h, thresh + eps)) cores[id[b.at] - 1].inside.push(b)
  for (const { wide, inside } of cores) {
    if (tiny(wide) || inside.every(b => b.sum / b.n + eps < boxThresh)) continue
    const [b] = inside
    if (inside.length > 1 || b.x1 !== wide.x1 || b.y1 !== wide.y1 || b.x2 !== wide.x2 || b.y2 !== wide.y2 || wide.sum / wide.n - eps < boxThresh) return null
    out.push(b)
  }
  // 왼쪽 위 귀가 같은 두 상자의 순서(먼저 찾은 것이 앞)도 같다: 4-연결 성분끼리는 서로를 가로지르지 못해, 맨 윗줄에서 앞선 쪽이 뒤바뀌지 않는다
  return out.sort(inOrder)
}
