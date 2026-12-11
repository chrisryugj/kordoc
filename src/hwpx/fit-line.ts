/**
 * 한 줄 강제·문단 압축 (v5) — 한컴 조판을 재현(실글꼴 폭·어절 줄바꿈)해 판정한다.
 *
 * 실측(서울 결재문서 □ 150건): 한 줄 95%, 장평 96/95·자간 -4/-5로 줄여 넣는 관행.
 * 폭은 font-metrics.ts 실측표(한글 2024 실렌더 본문 154줄 줄바꿈 전부 재현) — 표가 없는 글꼴만
 * 근사 클래스라 여유를 더 둔다.
 */

import { measureTextWidth, faceClassForGen, simulateWrap, prepareWrap, type FaceClass, type WrapResult } from "./text-metrics.js"

export interface FitResult {
  pt: number
  ratio: number
  spacing: number
  /** 마지막 조합으로도 한 줄에 못 담음 */
  overflow: boolean
}

const RATIOS = [100, 97, 95, 92, 90, 87, 85]
const SPACINGS = [0, -3, -5]

/**
 * 가용폭 안전계수 — 실폭표도 한컴 조판과 줄마다 조금씩 어긋난다(코퍼스 한컴 저장본 대조: 모델이 틀린 문단 대부분이 폭 ±0.2~3%
 * 보정으로 맞음, 한컴이 더 넓게 잡는 쪽이 최대 +3%). "한 줄에 들어간다"는 판단은 2% 여유를 둔다(여유 0.6% 로 한 줄에 맞춘
 * 압축 문단이 한컴에서 넘친 실사고, 2026-09-23). 근사 클래스는 호출부 값(2~5%).
 */
function safety(faceClass: FaceClass, approx: number, limit?: number): number {
  const k = faceClass.startsWith("font:") ? 0.98 : approx
  // limit(autoFit.safety): 다른 조판기(rhwp 등)로도 그리는 문서가 여유를 더 두게. 기본보다 엄격하게만
  return limit === undefined ? k : Math.min(k, limit)
}

/**
 * @param minPt    글자 크기 하한 — pt 와 같으면 크기는 줄이지 않는다(□ 항목: 형제끼리 크기가 달라 들쭉날쭉해 보이는 것 방지)
 * @param minRatio 장평 하한(기본 85) — □ 는 90 (실측 96/95 관행, 85 는 눈에 띄게 납작함)
 */
export function fitOneLine(text: string, font: string, pt: number, availHu: number, minPt: number = Math.max(pt - 3, 10), minRatio = 85, safetyLimit?: number): FitResult {
  const faceClass = faceClassForGen(font)
  const avail = availHu * safety(faceClass, 0.98, safetyLimit)
  const fits = (p: number, r: number, s: number) => measureTextWidth(text, p * 100, r, { spacingPct: s, faceClass }) <= avail
  if (fits(pt, 100, 0)) return { pt, ratio: 100, spacing: 0, overflow: false }
  const ratios = RATIOS.filter((r) => r >= minRatio)
  for (let p = pt; p >= minPt; p--) {
    for (const r of ratios) for (const s of SPACINGS) {
      if (fits(p, r, s)) return { pt: p, ratio: r, spacing: s, overflow: false }
    }
  }
  return { pt: minPt, ratio: ratios[ratios.length - 1], spacing: SPACINGS[SPACINGS.length - 1], overflow: true }
}

/** 고아 줄·한 줄 근접용 압축 사다리 — 자간 -1…-12(실무 Shift+Alt+N 반복) → 장평 97~88 조합 */
const SQUEEZE: Array<[number, number]> = (() => {
  const out: Array<[number, number]> = []
  for (let sp = -1; sp >= -12; sp--) out.push([100, sp])
  for (const r of [97, 95, 92, 90, 88]) for (let sp = 0; sp >= -12; sp--) out.push([r, sp])
  return out
})()

/** 양쪽 정렬 공백 한 칸이 원래 폭의 몇 배 넘게 늘어나면 "벌어진 줄"인가 (1.0 = 두 배) */
const LOOSE_LIMIT = 1.0

/**
 * 짧은 꼬리 줄 올리기 — 마지막 줄이 가용폭의 절반 이하이고 압축 15% 이내로 줄 수가 하나 줄면 가장 적은 압축으로 줄인다(실무: 짧은
 * 꼬리 줄은 자간·장평을 줄여 올린다. "…안양 / AI전략국(2026. 1.)" 은 11.7% 면 한 줄). 단 줄인 결과에 벌어진 줄이 생기면 안 한다
 * (묶음 빈칸으로 묶은 긴 날짜 덩어리가 다음 줄로 밀려 앞 줄이 벌어지는 경우).
 */
const PULL_TAIL = 0.5
const PULL_MAX = 0.15
const squeezeOf = (r: number, sp: number): number => 1 - (r / 100) * (1 + sp / 100)

/**
 * 고아 줄 — 마지막 줄이 가용폭의 이 비율 이하. 종전 "한 줄 근접 122%"(글자 단위에선 둘째 줄 = 넘친 양)를
 * 어절 단위 조판에 맞춰 마지막 줄 길이로 판정한다(긴 어절이 통째로 넘어가 둘째 줄이 넉넉하면 고아가 아니다).
 */
const ORPHAN_RATIO = 0.22

/**
 * 조판 비용 — 벌어짐(두 배 초과분) + 고아 줄 + 압축량. 고아 줄 하나 = 압축 15%(실무 요청 관행: 고아 줄은
 * 자간·장평을 꽤 줄여서라도 올린다), 공백이 세 배로 벌어진 줄 하나 = 압축 10%.
 */
const ORPHAN_COST = 1.5
const COMPRESS_COST = 10

/**
 * 줄마다 양쪽 정렬로 공백이 늘어나는 정도 — (가용폭 − 자연폭) / (공백 수 × 공백폭), 마지막 줄 제외.
 * 공백 없는 줄은 글자 사이로 벌어지므로 여유를 반각 공백 1칸 기준으로 본다.
 */
function worstLooseness(text: string, starts: number[], firstW: number, contW: number, h: number, ratio: number, spacing: number, faceClass: FaceClass): number {
  const spaceW = 0.5 * h * (ratio / 100) * (1 + spacing / 100)
  let worst = 0
  for (let i = 0; i + 1 < starts.length; i++) {
    const seg = text.slice(starts[i], starts[i + 1]).replace(/ +$/, "")
    const slack = (i === 0 ? firstW : contW) - measureTextWidth(seg, h, ratio, { faceClass, spacingPct: spacing })
    const spaces = (seg.match(/ /g) ?? []).length
    worst = Math.max(worst, slack / (Math.max(spaces, 1) * spaceW))
  }
  return worst
}

/**
 * 문단 압축 결정 (본문·항목 문단) — 어절 줄바꿈(BREAK_WORD)으로 조판을 재현하고, 무압축과 압축 사다리
 * (자간 -1…-12 → 장평 97~88, 실무 Shift+Alt+N 관행) 가운데 조판 비용이 가장 낮은 조합을 고른다.
 * 비용 = 벌어진 줄(양쪽 정렬로 공백이 두 배 넘게 늘어나는 줄 — 긴 어절이 통째로 넘어간 자리)의 초과분
 *      + 고아 줄(마지막 줄 ≤ 가용폭 22%) + 압축량. 줄 수는 늘리지 않는다. 무압축이 최선이면 null.
 * @param minRatio 장평 하한 — 공문서 `autoFit.minRatio`(기본 90). 사다리에서 이보다 납작한 장평은 쓰지 않는다
 */
export function fitParagraph(text: string, font: string, pt: number, firstW: number, contW: number, minRatio = 88, orphanRatio = ORPHAN_RATIO, safetyLimit?: number): { ratio: number; spacing: number } | null {
  const faceClass = faceClassForGen(font)
  const h = pt * 100
  const k = safety(faceClass, 0.95, safetyLimit)
  const f = firstW * k, c = contW * k
  const ladder: Array<[number, number]> = [[100, 0], ...SQUEEZE.filter(([r]) => r >= minRatio)]
  const base = simulateWrap(text, f, c, h, 100, "keep", { faceClass })
  if (base.lines < 2) return null
  const prepared = prepareWrap(text, "keep", { faceClass })
  // 꼬리 줄 탐색과 비용 탐색은 같은 후보를 본다 — 문단 한 번 안에서만 조판 결과를 재사용한다.
  const wraps = new Map<string, WrapResult>([["100:0", base]])
  const looseness = new Map<string, number>()
  const wrap = (r: number, sp: number): WrapResult => {
    const key = `${r}:${sp}`
    let w = wraps.get(key)
    if (!w) { w = simulateWrap(text, f, c, h, r, "keep", { faceClass, spacingPct: sp, prepared }); wraps.set(key, w) }
    return w
  }
  const looseAt = (r: number, sp: number, w: WrapResult): number => {
    const key = `${r}:${sp}`
    let loose = looseness.get(key)
    if (loose === undefined) { loose = worstLooseness(text, w.starts, f, c, h, r, sp, faceClass); looseness.set(key, loose) }
    return loose
  }
  if (base.lastLineWidth <= c * PULL_TAIL) {
    let pull: { r: number; sp: number; amt: number } | null = null
    for (const [r, sp] of ladder) {
      const amt = squeezeOf(r, sp)
      if (amt > PULL_MAX + 1e-9 || (pull && amt >= pull.amt - 1e-9)) continue
      const w = wrap(r, sp)
      if (w.lines < base.lines && looseAt(r, sp, w) <= LOOSE_LIMIT) pull = { r, sp, amt }
    }
    if (pull) return { ratio: pull.r, spacing: pull.sp }
  }
  let baseLines = 0
  let best: { r: number; sp: number; cost: number } | null = null
  // 고아 줄은 여유 폭과 실폭(한컴이 폭표대로 짠 경우) 둘 다에서 본다. 여유 폭에서만 보면 실폭에서 마지막 줄이 짧아지는 조합
  // (여유 폭 24% → 실폭 7%, 조판 예측 도구는 실폭으로 잰다)을 고아 줄 없는 것으로 골랐다
  const orphanAtFull = (r: number, sp: number): boolean => {
    if (k >= 1) return false
    const w = simulateWrap(text, firstW, contW, h, r, "keep", { faceClass, spacingPct: sp, prepared })
    return w.lines > 1 && w.lastLineWidth <= contW * orphanRatio
  }
  for (const [r, sp] of ladder) {
    const w = wrap(r, sp)
    if (!best) { if (w.lines < 2) return null; baseLines = w.lines }
    if (w.lines > baseLines) continue
    const orphan = (w.lines > 1 && w.lastLineWidth <= contW * orphanRatio) || orphanAtFull(r, sp)
    const loose = looseAt(r, sp, w)
    const cost = Math.max(0, loose - LOOSE_LIMIT) + (orphan ? ORPHAN_COST : 0) + squeezeOf(r, sp) * COMPRESS_COST
    // 꼬리 줄 올리기보다 뒤에서만: 비용은 음수가 없으므로 무압축 비용 0은 이미 최선이다.
    if (r === 100 && sp === 0 && cost === 0) return null
    if (!best || cost < best.cost - 1e-9) best = { r, sp, cost }
  }
  return best && (best.r !== 100 || best.sp !== 0) ? { ratio: best.r, spacing: best.sp } : null
}

/**
 * 글자 단위에서 줄을 끊어도 되는 자리 — 공백 뒤, 또는 목록 구분자(· , 、 /) 뒤. 낱말 가운데는 안 된다.
 * 가운뎃점은 원고마다 글자가 달라 ㆍ(U+318D, 시행규칙 넷째 특수기호)·‧(U+2027)·․(U+2024)·∙(U+2219)도 같이 본다
 */
const LIST_BREAK = new Set([..."·,、/ㆍ‧․∙"])

/**
 * 한 줄보다 긴 어절(공백 없는 가운뎃점 목록 "구(강남·강서·…·종로)가" 등)이 있는 문단 — 어절 단위면 한컴이 그 어절을 다음 줄로
 * 넘긴 뒤 쪼개 앞 줄이 크게 벌어진다. 글자 단위로 조판하되 모든 줄 끝이 공백이나 목록 구분자 뒤에 오고, 폭 오차 ±1% 에서도 같은
 * 자리에서 끊기며, 벌어진 줄이 없는 가장 적은 압축(15% 이내, 장평 하한 minRatio)을 고른다. 해당 없거나 그런 압축이 없으면 null
 * (어절 단위 유지). 반환값이 있으면 문단을 글자 단위(keepWord false)로 낸다.
 * ±1% 인 까닭: 글자 단위는 한 글자(1em ≈ 줄폭 3%)만 어긋나도 끊는 자리가 바뀐다. ±2% 면 허용 구간이 한 글자 폭보다 넓어
 * 후보가 거의 없다(서울시 11개 구 목록 문단 실측: ±2% 0건, ±1% 자간 -12 에서 "서초·|성동").
 */
export function fitCharBreaks(text: string, font: string, pt: number, firstW: number, contW: number, minRatio = 88, safetyLimit?: number): { ratio: number; spacing: number } | null {
  const faceClass = faceClassForGen(font)
  const h = pt * 100
  const k = safety(faceClass, 0.95, safetyLimit)
  // 한 줄보다 긴 어절의 [시작, 끝)
  const longWords: Array<[number, number]> = []
  for (const m of text.matchAll(/[^ ]+/g)) if (measureTextWidth(m[0], h, 100, { faceClass }) > contW * k) longWords.push([m.index, m.index + m[0].length])
  if (!longWords.length) return null
  const prepared = prepareWrap(text, "charAll", { faceClass })
  // 먼저 모든 줄 끝이 공백·목록 구분자 뒤인 조합을 찾고, 없으면 긴 어절 안에서 끊는 것도 받는다. 한 줄보다 긴 어절은 어절 단위에서도
  // 다음 줄로 넘어간 뒤 쪼개지므로(앞 줄은 크게 벌어진다: "□⇥市‧대학‧민간이" 공백 42배) 그 안에서 끊는 것은 잃는 것이 없다.
  // 다른 어절은 여전히 쪼개지 않는다
  for (const relaxed of [false, true]) {
    const breakOk = (s: number) => text[s - 1] === " " || LIST_BREAK.has(text[s - 1]) || (relaxed && longWords.some(([a, b]) => s > a && s < b))
    let best: { r: number; sp: number; amt: number } | null = null
    for (const [r, sp] of [[100, 0] as [number, number], ...SQUEEZE.filter(([r]) => r >= minRatio)]) {
      const amt = squeezeOf(r, sp)
      if (amt > PULL_MAX + 1e-9 || (best && amt >= best.amt - 1e-9)) continue
      const wrapAt = (s: number) => simulateWrap(text, firstW * s, contW * s, h, r, "charAll", { faceClass, spacingPct: sp, prepared }).starts
      const starts = wrapAt(1)
      if (wrapAt(0.99).join() !== starts.join() || wrapAt(1.01).join() !== starts.join()) continue
      if (!starts.slice(1).every(breakOk)) continue
      if (worstLooseness(text, starts, firstW, contW, h, r, sp, faceClass) > LOOSE_LIMIT) continue
      best = { r, sp, amt }
    }
    if (best) return { ratio: best.r, spacing: best.sp }
  }
  return null
}
