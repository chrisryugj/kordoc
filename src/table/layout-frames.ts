/**
 * 보이지 않는 틀 표 풀기 — 한글 문서는 테두리를 없앤 표로 쪽을 짜는 일이 흔하다. 법령 별표 272건 중 103건이 본문 전체를
 * 안 보이는 틀 표에 담았고 표 381개 중 95개는 보이는 변이 하나도 없다(2026-09-29 실측). 구조대로 표로 내면 화면·LLM 이
 * 원본에 없는 격자를 본다(할부거래법 시행령 [별표 1]: 원본은 글과 분수뿐인데 5열 표 한 장).
 *
 * 칸마다 보이는 변(`CELL_EDGES` — HWPX borderFill·HWP5 BORDER_FILL·PDF 획)으로 두 가지를 한다.
 *  ① 분수 — 위아래로 붙은 두 칸 사이 가로선만 보이고 두 칸의 다른 변이 모두 안 보이는 짧은 한 줄 칸 쌍은 분수를 칸으로
 *     조립한 것이다(할부거래법 "A=P×r× (1+r)ⁿ / (1+r)ⁿ-1"). 한 칸 `$\frac{위}{아래}$` 로 합친다.
 *  ② 행 띠 — 세로선이 보이는 행과, 위아래 가로선이 온 폭에 그어진 사이에 칸이 둘 이상인 행(가로선만 긋는 표)은 표 띠다.
 *     이어진 표 띠만 새 표로 다시 짜고(띠 안에서 쓰지 않는 행·열 경계와 선 밖 빈 칸은 접음) 나머지 행은 칸 글을 문단으로
 *     푼다. 칸 안 블록(중첩표)은 재귀로 같은 처리. 표 띠 칸 안의 중첩표도 본다.
 * 테두리 정보가 하나도 없는 표(다른 포맷)는 손대지 않는다. 호출자는 파서가 마크다운을 만들기 직전 — 왕복 패치·양식 채우기처럼
 * 원 구조가 필요한 경로는 `layoutTables: "keep"` 으로 건너뛴다.
 */

import type { IRBlock, IRCell, IRTable } from "../types.js"
import { visibleText, JOINED_CELL_TEXTS } from "./builder.js"
import { mathSpan } from "../math-span.js"

/** 칸의 보이는 변 */
export interface Edges { t: boolean; b: boolean; l: boolean; r: boolean }

/** IR 칸 → 보이는 변. 공개 IR 에는 나가지 않는 곁정보 (파서가 채움) */
export const CELL_EDGES = new WeakMap<IRCell, Edges>()
export { CELL_SOFT_WRAPS, carrySoftWraps, cellParagraphs } from "./soft-wraps.js"
import { cellParagraphs } from "./soft-wraps.js"
/** 쪽 넘김으로 이은 표에서 첫 쪽 뒤에 놓인 칸 → 그 쪽 번호 (PDF 쪽 넘김 잇기가 채움, #136). 표를 풀어 낸 문단과 쪽별 마크다운이
 *  칸이 놓인 쪽을 따른다. 표시가 없는 칸은 표 블록의 쪽이다 */
export const CELL_PAGES = new WeakMap<IRCell, number>()
/** 놓인 쪽(CELL_PAGES 값, 표시가 없으면 표 블록 쪽)이 실측이 아니라 짐작인 칸 (#373). 잇기가 행 자리를 맞추지 못했거나 짐작한 쪽을
 *  물려받은 칸, 행 쪽을 세지 못한 HWP·HWPX 여러 쪽 표의 칸. 행별 쪽 범위(rowPages)가 근거를 "inferred" 로 낸다. 쪽 값은 바꾸지 않는다 */
export const PAGE_GUESSES = new WeakSet<IRCell>()
/** 칸 글이 끝나는 쪽이 놓인 쪽(CELL_PAGES)보다 뒤인 칸 → 그 쪽 (#373). HWP·HWPX 칸 나눔(CELL)으로 칸 줄이 다음 쪽까지 이어진 행.
 *  쪽별 마크다운은 행을 첫 쪽에 두고, 행별 쪽 범위(rowPages)의 끝 쪽만 이 값이다 */
export const CELL_END_PAGES = new WeakMap<IRCell, number>()
/**
 * 칸 안에서 쪽을 넘는 칸 → 직접 문단마다 글·놓인 쪽 (HWP·HWPX 칸 줄 되돌림, #373). 칸 글을 문단으로 풀 때 문단마다 그 쪽에 둔다.
 * split: 캐시가 가른 칸 안 표 행의 칸이라 쪽별 사영이 칸 글을 문단 쪽에서 가른다(pdf/table-pages.ts paraSplits)
 */
export const CELL_PARA_PAGES = new WeakMap<IRCell, Array<{ text: string; page: number; split?: true }>>()
/** 쪽 조각 표 앞에 다시 붙인 머리 행 수 (HWP·HWPX 머리 행 반복, #373). 그 행은 조각 표가 놓인 쪽에 인쇄된 되풀이 머리다 */
export const HEADER_COPIES = new WeakMap<IRTable, number>()
/** 쪽 넘김 잇기가 표에서 뺀 뒤 쪽의 반복 머리 행 — 쪽 번호 → 뺀 행 (PDF, #370). 쪽별 마크다운이 그 쪽 표 앞에 돌려놓는다.
 *  틀 풀기가 표를 접어 새로 짜면 새 표로 옮긴다 */
export const PAGE_HEADERS = new WeakMap<IRTable, Map<number, IRCell[][]>>()
/** 틀 풀기가 이은 표를 여러 띠로 나눌 때 머리 행 가운데 글 행(문단으로 풀린 행)을 뒤 쪽 띠 조각 앞에 같은 글로 놓는다 — 표 띠 → 쪽 → 문단 */
export const PAGE_LEADS = new WeakMap<IRTable, Map<number, IRBlock[]>>()
/** 글·블록 없이도 내용이 있는 칸 — PDF 는 칸 그림을 칸 글과 따로 뽑아 그림 칸의 text·blocks 가 빈다. 빈 여백 행 접기가 그림 행을
 *  접지 않게 파서가 표시한다 (경찰복제 [별표] 특수복식 도면 행) */
export const CONTENT_CELLS = new WeakSet<IRCell>()

/** 칸 글 줄마다의 기준선 y (위→아래, 칸 text 의 줄과 같은 수일 때만 쓴다) — PDF 가 칸 글줄 기하로 채운다. 목차 행의 제목 줄과
 *  쪽 번호 줄을 짝짓는다 (textRow) */
export const CELL_BASELINES = new WeakMap<IRCell, number[]>()

/** 분수 칸 글 상한(자) — 분자·분모는 식 조각이다. 문장 칸이 가로선 하나로 나뉜 것과 가른다 */
const FRACTION_MAX_CHARS = 40

interface Anchor { r: number; c: number; rs: number; cs: number; cell: IRCell }

/** 칸 앵커(병합에 덮인 자리 제외, 행 우선). limit: 앞 limit 행만 본다(칸의 rs 는 표 끝까지로만 자른다) */
function anchorsOf(t: IRTable, limit = t.rows): Anchor[] {
  const out: Anchor[] = []
  const rows = Math.min(limit, t.rows)
  let covered: Uint8Array | undefined
  for (let r = 0; r < rows; r++) for (let c = 0; c < t.cols; c++) {
    if (covered?.[r * t.cols + c]) continue
    const cell = t.cells[r]?.[c]
    if (!cell) continue
    const rs = Math.max(1, Math.min(cell.rowSpan, t.rows - r)), cs = Math.max(1, Math.min(cell.colSpan, t.cols - c))
    if (rs > 1 || cs > 1) {
      covered ??= new Uint8Array(rows * t.cols)
      const maxDr = Math.min(rs, rows - r)
      for (let dr = 0; dr < maxDr; dr++) for (let dc = 0; dc < cs; dc++) covered[(r + dr) * t.cols + c + dc] = 1
    }
    out.push({ r, c, rs, cs, cell })
  }
  return out
}

/** 시작 행별 칸 (행 안은 원래 순서). 행마다 칸 목록 전체를 거르면 큰 표에서 제곱 시간이다(16,000행×5열 11초) */
function startsByRow(anchors: Anchor[], rows: number): Anchor[][] {
  const out: Anchor[][] = Array.from({ length: rows }, () => [])
  for (const a of anchors) out[a.r].push(a)
  return out
}

/** 행 글 열쇠 — 쪽 넘김 반복 머리 판정과 같은 기준(밑줄·취소선 표지·공백 무시), 빈 칸은 뺀다 */
const rowKey = (row: Anchor[]): string => row.map(a => a.cell.text.replace(/<\/?u>|~~/g, "").replace(/\s+/g, "")).filter(Boolean).join("|")

/** 행마다 글 열쇠 (rowKey) */
export function rowTextKeys(t: IRTable): string[] {
  return startsByRow(anchorsOf(t), t.rows).map(rowKey)
}

/** 글 열쇠가 keys 와 같은 연속 행 묶음의 첫 행 — end 앞에서, 묶음 밖으로 걸친 세로 병합 칸이 없는 첫 자리. 없으면 -1 */
// 묶음과 그 위 행만 보니 end 앞 행만 푼다 (쪽마다 되풀이 머리를 찾을 때 큰 표를 통째로 풀지 않게)
export function findRowBlock(t: IRTable, keys: string[], end = t.rows): number {
  const n = keys.length
  const limit = Math.min(end, t.rows)
  if (!n || n > limit) return -1
  const starts = startsByRow(anchorsOf(t, limit), limit)
  const have = starts.map(rowKey)
  for (let o = 0; o + n <= limit; o++) {
    let matched = true
    for (let i = 0; i < n; i++) if (have[o + i] !== keys[i]) { matched = false; break }
    if (!matched) continue
    let clean = true
    for (let r = 0; r < o + n && clean; r++) {
      for (const a of starts[r]) {
        if (!(r + a.rs <= o || (r >= o && r + a.rs <= o + n))) { clean = false; break }
      }
    }
    if (clean) return o
  }
  return -1
}

/** 단위 격자의 보이는 가로선 H[r][c](행 r 윗변)·세로선 V[r][c](열 c 왼변) — 맞닿은 두 칸 가운데 하나라도 그으면 보인다 */
function ruleGrids(t: IRTable, anchors: Anchor[]): { H: boolean[][]; V: boolean[][] } {
  const H = Array.from({ length: t.rows + 1 }, () => new Array<boolean>(t.cols).fill(false))
  const V = Array.from({ length: t.rows }, () => new Array<boolean>(t.cols + 1).fill(false))
  for (const a of anchors) {
    // 테두리 정보가 없는 칸은 보이는 칸으로 둔다 — 모르면 표를 지키는 쪽이다
    const e = CELL_EDGES.get(a.cell) ?? { t: true, b: true, l: true, r: true }
    for (let c = a.c; c < a.c + a.cs; c++) { if (e.t) H[a.r][c] = true; if (e.b) H[a.r + a.rs][c] = true }
    for (let r = a.r; r < a.r + a.rs; r++) { if (e.l) V[r][a.c] = true; if (e.r) V[r][a.c + a.cs] = true }
  }
  return { H, V }
}

/** 분자·분모 글 → LaTeX. 첨자 태그는 ^{}·_{}, 한글 낱말은 \text{} */
export function toTex(s: string): string {
  // IR 이스케이프(리터럴 \$, 태그 꼴 글자 \<sub>)는 먼저 원래 글자로 — 그대로 두면 역슬래시가 다시 이스케이프돼 "\\\$5"(LaTeX 줄바꿈)가
  // 되고, 글자 "<sub>" 가 아래첨자가 됐다. 태그 꼴 글자는 첨자 변환이 끝난 뒤 되돌린다
  return s
    .replace(/\\\$/g, "$")
    .replace(/\\</g, "\u0001")
    .replace(/<\/?u>/g, "")
    .replace(/([\\{}%#&_$])/g, "\\$1")
    .replace(/<sup>(.*?)<\/sup>/g, "^{$1}")
    .replace(/<sub>(.*?)<\/sub>/g, "_{$1}")
    .replace(/\u0001/g, "<")
    .replace(/[가-힣ㄱ-ㅎㅏ-ㅣ][가-힣ㄱ-ㅎㅏ-ㅣ\s·ㆍ]*/g, m => `\\text{${m.trim()}}`)
    .trim()
}

/** 분수 조각 칸 — 한 줄 짧은 글, 블록 없음 */
function fractionPart(cell: IRCell): boolean {
  const t = cell.text.trim()
  return !!t && !t.includes("\n") && !cell.blocks?.length && t.replace(/<\/?(?:u|sup|sub)>/g, "").length <= FRACTION_MAX_CHARS
    && !/(?<!\\)\$/.test(t)
}

/** ① 칸으로 조립한 분수를 한 칸으로 합친다. 합친 쌍이 있으면 true (anchors·격자는 새로 만들어야 함) */
function mergeFractions(t: IRTable, anchors: Anchor[], H: boolean[][], V: boolean[][]): boolean {
  const at = new Map<number, Anchor>()
  for (const a of anchors) at.set(a.r * t.cols + a.c, a)
  // 행마다 글 있는 칸 수(병합 칸은 덮은 행마다). 칸마다 표 전체를 훑으면 제곱 시간이라 먼저 센다. 아래 합치기는 글 유무를 바꾸지 않는다
  const textInRow = new Array<number>(t.rows).fill(0)
  let textCells = 0
  for (const a of anchors) {
    if (!a.cell.text.trim()) continue
    textCells++
    for (let r = a.r; r < a.r + a.rs; r++) textInRow[r]++
  }
  let merged = false
  for (const u of anchors) {
    const d = at.get((u.r + u.rs) * t.cols + u.c)
    if (!d || d.cs !== u.cs || u.rs !== 1 || d.rs !== 1 || !fractionPart(u.cell) || !fractionPart(d.cell)) continue
    // 표 온 폭을 차지하는 두 칸은 칸 두 개짜리 표(2×1 분수 표)일 때만 — 서식 끝 "…귀하"·"210mm×297mm" 칸, 제목과 본문 줄이
    // 가로선 하나로 나뉜 모양이 분수로 잡혔다 (정답 그림 대조: 오탐 10건 → 0, 진짜 분수 9개 유지)
    // 옆 열이 빈 여백 칸뿐이어도 온 폭과 같다 (임금채권보장법 시행규칙 재산목록: 왼쪽 빈 열 하나 때문에 "…장 귀하"·"210mm×297mm" 가 분수로)
    // 두 칸 행(u.r·d.r)을 덮는 다른 글 칸이 있나. u·d 는 글 있는 한 행 칸이라 각 행 수에서 하나씩 뺀다
    const besideText = textInRow[u.r] > 1 || textInRow[d.r] > 1
    if (!besideText && textCells !== 2) continue
    const bar = d.r, c1 = u.c, c2 = u.c + u.cs
    // 막대: 두 칸 사이 가로선이 두 칸 폭에만 — 옆 칸까지 이어지면 가로선만 긋는 표의 행 구분이다
    let ok = true
    for (let c = c1; c < c2 && ok; c++) if (!H[bar][c]) ok = false
    if (!ok || (c1 > 0 && H[bar][c1 - 1]) || (c2 < t.cols && H[bar][c2])) continue
    // 두 칸의 나머지 변은 모두 안 보여야 한다 (위·아래·좌·우)
    for (let c = c1; c < c2 && ok; c++) if (H[u.r][c] || H[d.r + d.rs][c]) ok = false
    for (let r = u.r; r < d.r + d.rs && ok; r++) if (V[r][c1] || V[r][c2]) ok = false
    if (!ok) continue
    u.cell.text = mathSpan(`\\frac{${toTex(u.cell.text)}}{${toTex(d.cell.text)}}`)
    u.cell.rowSpan = u.rs + d.rs
    t.cells[d.r][d.c] = { text: "", colSpan: 1, rowSpan: 1 }
    at.delete(d.r * t.cols + d.c)
    merged = true
  }
  return merged
}

/** 표 띠 행 — 세로선이 보이거나, 온 폭 가로선 사이에 칸이 둘 이상.
 *  병합 칸으로 묶인 여러 행(행 묶음)은 묶음 위아래에 온 폭 가로선이 있고 묶음 전체를 덮는 칸이 둘 이상이면 함께 표 띠다 — 가로선만
 *  긋는 표에서 한 열만 두 줄로 나눈 행(장비 현황 "KIMM | X | X | O⏎· Vicon 12대 | …", 나머지 열은 2행 병합)은 묶음 안 경계에 온 폭
 *  선이 없어 행마다 보면 글로 풀렸다. 덮는 칸이 하나뿐인 묶음(왼쪽 "비고" 칸 옆에 문단 줄들)은 종전대로 행마다 본다 */
function ruledRows(t: IRTable, anchors: Anchor[], starts: Anchor[][], H: boolean[][], V: boolean[][]): boolean[] {
  const inRow = new Array<number>(t.rows).fill(0)
  for (const a of anchors) for (let r = a.r; r < a.r + a.rs; r++) inRow[r]++
  const ruled = Array.from({ length: t.rows }, (_, r) =>
    V[r].some(Boolean) || (inRow[r] >= 2 && H[r].every(Boolean) && H[r + 1].every(Boolean)))
  // crossed[r] — 어떤 병합 칸이 r-1 행과 r 행 사이 경계를 건넌다 (두 행은 같은 묶음)
  const crossed = new Array<boolean>(t.rows + 1).fill(false)
  for (const a of anchors) for (let r = a.r + 1; r < a.r + a.rs; r++) crossed[r] = true
  for (let r0 = 0; r0 < t.rows;) {
    let r1 = r0
    while (r1 + 1 < t.rows && crossed[r1 + 1]) r1++
    const n = r1 - r0 + 1
    if (n > 1 && H[r0].every(Boolean) && H[r1 + 1].every(Boolean) && starts[r0].filter(a => a.rs === n).length >= 2) {
      for (let r = r0; r <= r1; r++) ruled[r] = true
    }
    r0 = r1 + 1
  }
  return ruled
}

/** 표 띠 [r0, r1] → 새 표. 띠 안에서 시작하는 칸만, 띠 밖으로 나가는 병합은 자른다. 선 밖 빈 칸·안 쓰는 경계는 접는다 */
function bandTable(t: IRTable, starts: Anchor[][], V: boolean[][], H: boolean[][], r0: number, r1: number, keepEmptyCols: boolean): IRTable | null {
  let list: Anchor[] = []
  for (let r = r0; r <= r1; r++) for (const a of starts[r]) list.push({ ...a, rs: Math.min(a.rs, r1 - a.r + 1) })
  const blank = (a: Anchor): boolean => {
    if (CONTENT_CELLS.has(a.cell)) return false
    if (!a.cell.blocks?.length) return !a.cell.text.trim()
    return a.cell.blocks.every(b => (b.type === "paragraph" || b.type === "heading") && !visibleText(b).trim() && !b.footnoteText)
  }
  // 선이 닿는 열 범위 — 선 밖 빈 들여쓰기 칸부터 빼야 그 칸을 표 행의 시작으로 세지 않는다.
  let lo = Infinity, hi = -Infinity
  for (let r = r0; r <= r1; r++) {
    for (let c = 0; c <= t.cols; c++) if (V[r][c]) { lo = Math.min(lo, c); hi = Math.max(hi, c) }
    for (const rr of [r, r + 1]) for (let c = 0; c < t.cols; c++) if (H[rr][c]) { lo = Math.min(lo, c); hi = Math.max(hi, c + 1) }
  }
  // 한쪽 세로선만 있는 입력 항목도 경계가 알려져 있다(lo === hi). 선 밖 글·그림은 보존한다.
  if (Number.isFinite(lo)) list = list.filter(a => a.c < hi && a.c + a.cs > lo || !blank(a))
  if (!list.length) return null
  // 선 없이 붙은 빈 여백 행 — 그 행에서 시작하는 칸이 모두 비었고 윗선이나 아랫선이 표 폭 어디에도 없으면 그림에서 이웃 행과
  // 한 행이다. 접는다 (양곡관리법·에너지이용 합리화법 별표 여백 행, 근로기준법 [별표 6] 여백 행 10개 — 정답 그림 대조 42→48/50.
  // 윗선·아랫선 둘 다 없을 때만 접으면 에너지이용 합리화법 두 표가 안 접힌다)
  const drop = new Set<number>()
  const corners = new Set<Anchor>()
  const listByRow: Anchor[][] = Array.from({ length: r1 - r0 + 1 }, () => [])
  for (const a of list) listByRow[a.r - r0].push(a)
  for (let r = r0; r <= r1; r++) {
    const starts = listByRow[r - r0]
    // 시작 칸이 없는 행은 위 칸의 병합 덮개다. 실제 빈 여백 칸이 있는 행만 접는다.
    if (!starts.length || H[r].some(Boolean) && H[r + 1].some(Boolean) || !starts.every(blank)) continue
    drop.add(r)
    // 빈 경계는 접되 다음 행까지 덮는 모서리 칸은 남긴다(할당관세 별표의 공동 한계수량).
    for (const a of starts) {
      const e = CELL_EDGES.get(a.cell)
      const placeholder = a.cell.blocks?.some(b => b.spans?.some(s => s.placeholder))
      if (a.rs > 1 && !placeholder && e && (e.t || e.b) && (e.l || e.r)) corners.add(a)
    }
  }
  if (drop.size) {
    // before[y - r0]: y 보다 앞에서 접은 행 수 (y 는 r0…r1+1)
    const before = new Array<number>(r1 - r0 + 2).fill(0)
    for (let y = r0 + 1; y <= r1 + 1; y++) before[y - r0] = before[y - 1 - r0] + (drop.has(y - 1) ? 1 : 0)
    const shift = (y: number): number => y - before[y - r0]
    const kept = list.filter(a => !drop.has(a.r))
    const knownRows = new Set(kept.flatMap(a => [shift(a.r), shift(a.r + a.rs)]))
    const knownCols = new Set(kept.flatMap(a => [a.c, a.c + a.cs]))
    // 기존 격자의 빈 한 칸을 차지하는 모서리만 옮긴다. 넓거나 높게 남는 빈 병합틀은 새 논리 경계를 만들지 않는다.
    list = list.filter(a => !drop.has(a.r) || corners.has(a) && a.cs === 1 && shift(a.r + a.rs) - shift(a.r) === 1
      && knownRows.has(shift(a.r)) && knownRows.has(shift(a.r + a.rs)) && knownCols.has(a.c) && knownCols.has(a.c + a.cs))
      .map(a => ({ ...a, r: shift(a.r), rs: shift(a.r + a.rs) - shift(a.r) }))
      .filter(a => a.rs > 0)
  }
  // 후행 빈 열 — 띠에서 오른쪽 끝 열이 비면 자른다. 원래 표를 만들 때 builder 가 하는 트림(마크다운 가독성)을 띠 표에도 똑같이:
  // 표 전체로는 글이 있어 남은 열이 한 띠에서만 비는 경우다(결재문서 점검표 "□ | ■ | (빈 칸)" — 생성 → 재파싱 왕복이 어긋났다).
  // keepTrailingEmptyCols(#47 서식 입력란)면 builder 처럼 두고
  // 빈 띠도 HTML로 남긴다. 후행 열 정리는 마지막 앵커를 지우기 전에 멈춘다.
  const emptyBand = list.every(blank)
  let rightEnd = 0 // 펼침 인자 Math.max(...) 는 칸 약 12만 개부터 스택 넘침
  if (!keepEmptyCols) for (const a of list) rightEnd = Math.max(rightEnd, a.c + a.cs)
  // 열마다 그 열에서 시작하는 칸 수·글 있는 칸 수를 한 번 세고 오른쪽 끝에서 한 번 훑는다. 종전엔 접는 열마다 칸 목록 전체를
  // 걸러 열 수 × 칸 수였다(2,500×400 표 5.6초). 접는 열에서 시작한 칸은 빼고, 그 열까지 걸친 칸은 남은 폭으로 줄인다
  const startsAt = new Array<number>(rightEnd).fill(0), filledAt = new Array<number>(rightEnd).fill(0)
  if (rightEnd) for (const a of list) { startsAt[a.c]++; if (!blank(a)) filledAt[a.c]++ }
  let right = rightEnd, removed = 0
  while (right > 1 && startsAt[right - 1] && !filledAt[right - 1] && startsAt[right - 1] !== list.length - removed) removed += startsAt[--right]
  if (right < rightEnd) list = list.filter(a => a.c < right).map(a => (a.c + a.cs > right ? { ...a, cs: right - a.c } : a))
  const colB = new Set<number>(), rowB = new Set<number>()
  for (const a of list) { colB.add(a.c); colB.add(a.c + a.cs); rowB.add(a.r); rowB.add(a.r + a.rs) }
  const cx = [...colB].sort((x, y) => x - y), rx = [...rowB].sort((x, y) => x - y)
  const cols = cx.length - 1, rows = rx.length - 1
  if (cols < 1 || rows < 1) return null
  const cells: IRCell[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ text: "", colSpan: 1, rowSpan: 1 })))
  const ri = new Map(rx.map((y, i) => [y, i])), ci = new Map(cx.map((x, i) => [x, i])) // 칸마다 indexOf 는 행 수 × 칸 수
  for (const a of list) {
    const r = ri.get(a.r)!, c = ci.get(a.c)!
    a.cell.rowSpan = ri.get(a.r + a.rs)! - r
    a.cell.colSpan = ci.get(a.c + a.cs)! - c
    cells[r][c] = a.cell
  }
  return { rows, cols, cells, hasHeader: t.hasHeader, ...(emptyBand ? { renderAsTable: true } : {}) }
}

/** 목차 행 — 제목 칸과 쪽 번호 칸("1. 직업계고 현장실습의 이해⏎2. 현장실습 운영지원 | 2⏎8")을 기준선으로 짝지은 줄들. 칸 글을 통째로
 *  이으면 제목을 다 읽은 뒤 쪽 번호만 몰렸다(현장실습 매뉴얼 목차 "…운영지원 2 8"). 쪽 번호 없는 줄(장 제목)은 홀로 선다. 짝이 안 맞으면 null */
function tocLines(cells: IRCell[]): string[] | null {
  if (cells.length !== 2) return null
  const [titles, pages] = cells.map(c => c.text.trim().split("\n").map(l => l.trim()))
  const [ty, py] = cells.map(c => CELL_BASELINES.get(c))
  if (!ty || !py || ty.length !== titles.length || py.length !== pages.length || titles.length < 2 ||
      !pages.every(l => /^\d{1,4}$/.test(l)) || titles.some(l => !l || /^\d{1,4}$/.test(l))) return null
  const lines = [...titles], taken = new Set<number>()
  for (let j = 0; j < pages.length; j++) {
    const i = ty.findIndex(y => Math.abs(y - py[j]) <= 3)
    if (i < 0 || taken.has(i)) return null
    taken.add(i)
    lines[i] += " " + pages[j]
  }
  return lines
}

const squash = (s: string): string => s.replace(/<[^>]+>|\*\*|~~|\\|\s/g, "")

/**
 * 칸 문단이 여러 쪽에 놓인 칸(CELL_PARA_PAGES): 꺼낸 글을 원문 문단과 차례로 맞춰 그 문단이 놓인 쪽을 낸다. 못 맞춘 글은 앞 문단 쪽과
 * own(블록이 이미 가진 쪽, 안쪽 틀 표 풀기·글자처럼 놓은 중첩 표가 단 쪽) 중 뒤 쪽으로 두고, 커서도 그 쪽으로 민다
 */
export function paraPager(cell: IRCell, pageNumber: number | undefined): (text: string, own?: number) => number | undefined {
  const pages = CELL_PARA_PAGES.get(cell)
  let at = 0, page = pageNumber
  return (text, own) => {
    const full = squash(text)
    const key = full.slice(0, 12)
    let k = pages && key ? pages.findIndex((p, i) => i >= at && squash(p.text).startsWith(key)) : -1
    // 자동번호·글머리표 접두가 붙어 앞부분이 어긋난 문단(원문 문단 글이 꼬리와 일치하거나 짧은 접두 바로 뒤에 시작)
    if (k < 0 && pages && full.length >= 2) {
      k = pages.findIndex((p, i) => {
        if (i < at) return false
        const raw = squash(p.text)
        if (raw.length < 2) return false
        if (full.endsWith(raw) && full.length - raw.length <= 12) return true
        if (raw.length >= 4) {
          const pos = full.indexOf(raw.slice(0, 12))
          if (pos > 0 && pos <= 12) return true
        }
        return false
      })
    }
    if (k >= 0) { page = Math.max(page ?? 0, pages![k].page); at = k + 1; return page }
    if (own !== undefined && (page === undefined || own > page)) page = own
    return page
  }
}

/**
 * 칸 문단 쪽(CELL_PARA_PAGES)이 있는 칸에서 꺼낸 블록들에 원문 문단·중첩 표·개체 쪽을 복원한다. 칸 문단 쪽이 없는 칸은 꺼낸 블록을 칸이 놓인
 * 쪽(CELL_PAGES)보다 앞에 두지 않는다(liftCellPages 와 같은 규칙): 칸 블록은 표가 시작하는 쪽을 달고 나온다(한성숙 국무총리 경제 협·단체
 * 간담회 보도자료 한컴 PDF 9쪽: 8쪽에서 시작한 붙임2 틀 표의 "5. 연구개발용 수소용품" 행 아래 칸 글)
 */
export function applyCellParaPages(cell: IRCell, blocks: IRBlock[], pageNumber: number | undefined, out: IRBlock[]): void {
  const at = CELL_PARA_PAGES.has(cell) ? paraPager(cell, pageNumber) : undefined
  const cp = at ? undefined : CELL_PAGES.get(cell)
  if (cp !== undefined) liftPages(blocks, cp)
  for (const b of blocks) {
    // 칸 문단이 여러 쪽에 놓인 칸: 글 블록(문단·제목·목록)은 원문 문단 쪽, 표는 첫 행 칸이 놓인 쪽(CELL_PAGES)·ctrlPages, 그림 등은 현재 쪽
    if (at && (b.type === "paragraph" || b.type === "heading" || b.type === "list") && b.text) {
      out.push({ ...b, pageNumber: at(b.text, b.pageNumber) })
    } else if (at && b.type === "table" && b.table) {
      const first = (b.table.cells[0] ?? []).map(c => c && CELL_PAGES.get(c)).filter((p): p is number => p !== undefined)
      const tp = first.length ? Math.min(...first) : b.pageNumber
      out.push({ ...b, pageNumber: at("", tp) })
    } else if (at) {
      out.push({ ...b, pageNumber: at("", b.pageNumber) })
    } else out.push(b) // 펼침 인자는 블록 약 12만 개부터 스택 넘침
  }
}

/**
 * 표로 남는 칸도 칸 안 글 블록(문단·제목·목록)에 놓인 쪽을 단다: 칸 문단이 여러 쪽에 놓인 칸(CELL_PARA_PAGES)의 글 블록 쪽을 원문 문단 쪽으로
 * 고쳐 둔다(제자리). 종전엔 칸 블록이 모두 표가 시작하는 쪽이었다(rhwp issue6718 한컴 2020 PDF: 6쪽에서 시작한 틀 칸의 "* 60일 기간산정의 예외"
 * 문단은 7쪽). 표·그림 같은 개체는 제 쪽(ctrlPages·행 쪽)을 둔다: 떠 있는 개체의 앵커 줄은 개체 아래 다음 쪽에 저장되기도 한다(rhwp issue5884
 * 한컴 PDF: 틀 칸 끝 2×2 표는 1쪽, 앵커 줄 12941 은 2쪽). 틀 표 풀기·레이아웃 표 해체 전에 건다(그 둘은 칸 블록을 꺼낼 때 같은 쪽을 다시 낸다)
 */
export function stampCellParaPages(blocks: IRBlock[]): void {
  for (const b of blocks) if (b.type === "table" && b.table) for (const row of b.table.cells) for (const cell of row ?? []) {
    if (!cell?.blocks?.length) continue
    stampCellParaPages(cell.blocks)
    const at = CELL_PARA_PAGES.has(cell) ? paraPager(cell, CELL_PAGES.get(cell) ?? b.pageNumber) : undefined
    if (at) for (const x of cell.blocks) {
      if ((x.type === "paragraph" || x.type === "heading" || x.type === "list") && x.text) x.pageNumber = at(x.text, x.pageNumber)
      // 칸 안 표는 앞 글 문단 쪽보다 앞에 두지 않는다(칸 글 위치 기준): 떠 있는 표는 글자처럼 놓은 표와 달리 제 쪽(ctrlPages)이 없어 바깥 표가 시작한
      // 쪽을 달고 나왔다(rhwp issue5782 방호장치 시험방법 별표 한컴 PDF 7쪽: 1쪽에서 시작한 표 7행 칸의 "<표 2>" 떠 있는 표가 1쪽). 앞 글 문단보다
      // 뒤 쪽이면 제 쪽 그대로다(issue5884: 앵커 줄이 다음 쪽인 2×2 표는 1쪽)
      else if (x.type === "table" && x.pageNumber !== undefined) {
        const cur = at("", undefined)
        if (cur !== undefined && x.pageNumber < cur) liftPages([x], cur)
      }
    }
  }
}

/**
 * 틀 표 풀기 뒤 표로 남은 칸(띠로 나눈 표 포함): 칸 블록은 그 칸이 놓인 쪽(행 쪽, CELL_PAGES)보다 앞일 수 없다. 칸 블록은 원 표가 시작한 쪽을
 * 달고 나온다(2025 행정업무운영 편람 한컴 PDF 50쪽: 한글 맞춤법 표 셋째 행. licbyl 허용물질 별표 한컴 PDF 5쪽: 1쪽에서 시작한 193행 틀 표를 띠로
 * 나눈 5쪽 표의 "제충국" 칸 글이 1쪽에 남았다). 칸 문단 쪽이 있으면 그 쪽이 낫다. 푼 틀 표의 문단은 applyCellParaPages 가 같은 규칙으로 올린다
 */
export function liftCellPages(blocks: IRBlock[], nested = false): void {
  for (const b of blocks) if (b.type === "table" && b.table) {
    // 칸 안 중첩 표는 첫 행 쪽이 표 블록 쪽과 같을 때만(표가 시작하는 쪽 = 첫 행 쪽). 어긋나면 그 행 쪽은 믿지 않는다
    // (rhwp issue5884 한컴 PDF: 표 블록 1쪽인 2×2 중첩 표의 행 쪽이 [2, 2] — 첫 행 "예1)" 은 1쪽)
    const first = (b.table.cells[0] ?? []).map(c => c && CELL_PAGES.get(c)).filter((p): p is number => p !== undefined)
    if (nested && first.length && Math.min(...first) !== b.pageNumber) continue
    for (const row of b.table.cells) for (const cell of row ?? []) {
      if (!cell?.blocks?.length) continue
      const cp = CELL_PAGES.get(cell)
      if (cp !== undefined && !CELL_PARA_PAGES.has(cell)) liftPages(cell.blocks, cp)
      // 칸 안 중첩 표도 제 행 쪽으로(바깥 칸 쪽을 먼저 올린 뒤). 종전엔 바깥 칸 쪽만 내려가 두 쪽에 걸친 중첩 표 뒤 행 칸 글이 앞 쪽에 남았다
      // (rhwp issue6776 78494 reflowPages: 틀 칸 안 4행 표 셋째·넷째 행이 렌더러 37쪽인데 36쪽, 한컴 2020 PDF 37쪽)
      liftCellPages(cell.blocks, true)
    }
  }
}

/** 블록(칸 안 표의 칸 블록까지) 쪽을 page 아래로 내려가지 않게 올린다 */
function liftPages(blocks: IRBlock[], page: number): void {
  for (const x of blocks) {
    if (x.pageNumber !== undefined && x.pageNumber < page) x.pageNumber = page
    if (x.table) for (const row of x.table.cells) for (const c of row ?? []) if (c?.blocks?.length) liftPages(c.blocks, page)
  }
}

/** 칸 글이 강조가 든 한 문단뿐이면 그 문단. 여러 칸 행에서 보통 칸처럼 옆 칸 글과 잇는다 */
const styledLine = (cell: IRCell): IRBlock | undefined => {
  const b = cell.blocks?.length === 1 ? cell.blocks[0] : undefined
  return b?.type === "paragraph" && b.spans?.length && cell.text.trim() && !b.footnoteText && !b.href && !b.quote ? b : undefined
}

/** 글 띠 행 → 문단. 칸이 하나면 칸 안 줄마다, 여럿이면 칸 글을 공백으로 이은 한 문단(목차 행은 줄마다 "제목 쪽").
 *  강조가 든 칸도 한 문단이면 잇는다(종전엔 "**환경부장관** | 귀하" 가 두 문단으로 갈라졌다). 그 밖의 칸 블록은 재귀로 푼다 */
function textRow(row: Anchor[], out: IRBlock[], pageNumber: number | undefined, keepEmptyCols: boolean): void {
  const parts: string[] = []
  const cells: IRCell[] = []
  const unfold = (cell: IRCell): void => applyCellParaPages(cell, unframeLayoutTables(cell.blocks!, keepEmptyCols), pageNumber, out)
  const flush = (): void => {
    if (!parts.length) return
    const toc = tocLines(cells)
    if (toc) {
      for (const line of toc) out.push({ type: "paragraph", text: line, pageNumber })
    } else if (parts.length === 1 && styledLine(cells[0])) {
      unfold(cells[0]) // 이을 옆 칸이 없다: 글자 모양을 지닌 문단 그대로(제목 판정이 본다)
    } else if (parts.length === 1) {
      const at = paraPager(cells[0], pageNumber)
      for (const text of cellParagraphs(cells[0], parts[0])) out.push({ type: "paragraph", text, pageNumber: at(text) })
    } else {
      // 칸 글은 공백 하나로 잇고 이은 칸 글을 곁에 둔다: 마크다운 균등배분 접기가 칸 사이 공백은 지우지 않게 (JOINED_CELL_TEXTS)
      const texts = parts.map(p => p.replace(/\s*\n\s*/g, " ").trim()).filter(Boolean)
      const block: IRBlock = { type: "paragraph", text: texts.join(" "), pageNumber }
      if (texts.length > 1) JOINED_CELL_TEXTS.set(block, texts)
      if (cells.some(styledLine)) block.spans = cells.flatMap((c, i) => [...(i ? [{ text: " " }] : []),
        ...(styledLine(c)?.spans ?? [{ text: parts[i] }]).map(s => ({ ...s, text: s.text.replace(/\s*\n\s*/g, " ") }))])
      if (block.text) out.push(block)
    }
    parts.length = 0
    cells.length = 0
  }
  for (const a of row) {
    if (a.cell.blocks?.length && !styledLine(a.cell)) {
      flush()
      unfold(a.cell)
      continue
    }
    if (a.cell.text.trim()) { parts.push(a.cell.text.trim()); cells.push(a.cell) }
  }
  flush()
}

/** 표 하나 → 풀어낸 블록. 바꿀 게 없으면 null (원래 표 그대로) */
function unframeTable(t: IRTable, pageNumber: number | undefined, keepEmptyCols: boolean): IRBlock[] | null {
  let anchors = anchorsOf(t)
  if (!anchors.some(a => CELL_EDGES.has(a.cell))) return null
  let { H, V } = ruleGrids(t, anchors)
  if (mergeFractions(t, anchors, H, V)) {
    anchors = anchorsOf(t)
    ;({ H, V } = ruleGrids(t, anchors))
  }
  const starts = startsByRow(anchors, t.rows)
  const ruled = ruledRows(t, anchors, starts, H, V)
  if (ruled.every(Boolean)) {
    // 표 전체가 표 띠여도 안 쓰는 격자선·선 밖 빈 칸·빈 여백 행은 접는다(한글 편집기 격자에만 있는 선, 86712 규제영향분석서 10×8 → 10×5).
    // 모양이 그대로면 원래 표 객체(sourceId·캡션·곁정보)를 둔다
    const whole = bandTable(t, starts, V, H, 0, t.rows - 1, keepEmptyCols)
    if (!whole) return null
    if (whole.rows === t.rows && whole.cols === t.cols) {
      if (whole.renderAsTable) t.renderAsTable = true
      return null
    }
    const table: IRTable = { ...t, rows: whole.rows, cols: whole.cols, cells: whole.cells, ...(whole.renderAsTable ? { renderAsTable: true } : {}) }
    const headers = PAGE_HEADERS.get(t)
    if (headers) PAGE_HEADERS.set(table, headers)
    return [{ type: "table", table, pageNumber }]
  }
  const out: IRBlock[] = []
  // 캡션은 원문 자리대로 — 표 아래 캡션(captionBelow)은 푼 글 뒤
  const caption: IRBlock[] = t.captionBlocks?.length ? t.captionBlocks : t.caption ? [{ type: "paragraph", text: t.caption, pageNumber }] : []
  if (!t.captionBelow) for (const b of caption) out.push(b)
  // 쪽 넘김으로 이은 표는 행이 놓인 쪽을 칸 표시로 안다 (CELL_PAGES) — 풀어 낸 띠·문단도 그 쪽에
  const rowPage = (r: number): number | undefined => {
    const marks = starts[r].map(a => CELL_PAGES.get(a.cell)).filter((p): p is number => p !== undefined)
    return marks.length ? Math.max(...marks) : pageNumber
  }
  // 표 띠마다 원 표 행 범위, 글 행마다 풀어 낸 문단 — 뒤 쪽 반복 머리 행을 띠에 옮긴다 (bandHeaders)
  const bandRows: Band[] = [], texts = new Map<number, IRBlock[]>()
  for (let r = 0; r < t.rows;) {
    if (ruled[r]) {
      let r1 = r
      while (r1 + 1 < t.rows && ruled[r1 + 1]) r1++
      const sub = bandTable(t, starts, V, H, r, r1, keepEmptyCols)
      if (sub) {
        const block: IRBlock = { type: "table", table: sub, pageNumber: rowPage(r) }
        bandRows.push({ block, r0: r, r1 })
        out.push(block)
      }
      r = r1 + 1
      continue
    }
    const at = out.length
    textRow([...starts[r]].sort((x, y) => x.c - y.c), out, rowPage(r), keepEmptyCols)
    texts.set(r, out.slice(at))
    r++
  }
  if (t.captionBelow) for (const b of caption) out.push(b)
  // 풀고 남은 표 띠가 있으면 캡션은 그 표의 캡션이다(위 캡션은 첫 띠, 아래 캡션은 마지막 띠) — 문단으로 두면 칸 안 중첩표의
  // 캡션이 부모 칸 글에 섞였다(규제영향분석서 "<장애인건강검진기관(5개소) 탈의실 및 공용면적 현황>")
  const bands = out.filter(b => b.type === "table" && b.table && !caption.includes(b))
  const host = t.captionBelow ? bands[bands.length - 1] : bands[0]
  if (host && caption.length) {
    host.table = { ...host.table!, ...(t.caption ? { caption: t.caption } : {}), ...(t.captionBlocks ? { captionBlocks: t.captionBlocks } : {}), ...(t.captionBelow ? { captionBelow: true } : {}) }
  }
  const headers = PAGE_HEADERS.get(t)
  if (headers?.size && pageNumber !== undefined) bandHeaders(t, pageNumber, headers, ruled, rowPage, bandRows, texts)
  return host && caption.length ? out.filter(b => !caption.includes(b)) : out
}

type Band = { block: IRBlock; r0: number; r1: number }

/**
 * 띠로 나눈 이은 표 — 쪽 넘김 잇기가 뺀 뒤 쪽 반복 머리 행을 그 쪽 첫 행이 든 표 띠에 단다(쪽별 마크다운, #370). 머리 행은 첫 쪽에서 글이
 * 같은 행 묶음을 문서와 같은 모양으로 쓴다: 표 띠에 든 행은 그 띠의 행(PAGE_HEADERS — 다른 띠면 두 띠와 원 표의 열 수가 같을 때만, 접힌
 * 열이 없어야 칸 자리가 같다), 글 행은 풀어 낸 문단(PAGE_LEADS). 글 행이 표 행 뒤에 오거나, 표 행이 두 띠에 걸치거나, 그 쪽이 글 행으로
 * 시작하면(머리 행을 붙일 표 조각이 없다) 달지 않는다
 */
function bandHeaders(t: IRTable, pageNumber: number, headers: Map<number, IRCell[][]>, ruled: boolean[], rowPage: (r: number) => number | undefined, bands: Band[], texts: Map<number, IRBlock[]>): void {
  let end = 0
  while (end < t.rows && (rowPage(end) ?? pageNumber) <= pageNumber) end++
  const bandOf = (r: number): Band | undefined => bands.find(b => b.r0 <= r && r <= b.r1)
  for (const [page, raw] of headers) {
    // 빈 글 행(풀어도 아무것도 안 나온 여백 행)은 없는 행으로 본다
    const shown = (r: number): boolean => ruled[r] || !!texts.get(r)?.length
    let first = -1
    for (let r = end; r < t.rows && first < 0; r++) if (rowPage(r) === page && shown(r)) first = r
    const target = first >= 0 && ruled[first] ? bandOf(first) : undefined
    if (!target?.block.table) continue
    const keys = rowTextKeys({ rows: raw.length, cols: raw[0]?.length ?? 0, cells: raw, hasHeader: false })
    const o = findRowBlock(t, keys, end)
    if (o < 0) continue
    const rows = keys.map((_, i) => o + i).filter(shown)
    const tableRows = rows.filter(r => ruled[r]), textRows = rows.filter(r => !ruled[r])
    if (tableRows.length && textRows.some(r => r > tableRows[0])) continue
    let cells: IRCell[][] | undefined
    if (tableRows.length) {
      const src = bandOf(tableRows[0]), st = src?.block.table, tt = target.block.table
      if (!src || !st || tableRows.some(r => bandOf(r) !== src) || (src !== target && !(st.cols === tt.cols && tt.cols === t.cols))) continue
      const want = tableRows.map(r => keys[r - o])
      const k = findRowBlock(st, want)
      if (k < 0) continue
      cells = st.cells.slice(k, k + want.length)
    }
    const leads = textRows.flatMap(r => texts.get(r) ?? []).map(b => {
      const copy: IRBlock = { ...b, pageNumber: page }
      const joined = JOINED_CELL_TEXTS.get(b)
      if (joined) JOINED_CELL_TEXTS.set(copy, joined)
      return copy
    })
    if (cells) PAGE_HEADERS.set(target.block.table, (PAGE_HEADERS.get(target.block.table) ?? new Map()).set(page, cells))
    if (leads.length) PAGE_LEADS.set(target.block.table, (PAGE_LEADS.get(target.block.table) ?? new Map()).set(page, leads))
  }
}

/** 블록 목록의 보이지 않는 틀 표를 푼다 (표 띠에 남은 칸 안 블록까지). 새 배열을 돌려준다.
 *  keepEmptyCols = ParseOptions.keepTrailingEmptyCols (띠 표의 후행 빈 열을 자르지 않는다) */
export function unframeLayoutTables(blocks: IRBlock[], keepEmptyCols = false): IRBlock[] {
  const out: IRBlock[] = []
  for (const b of blocks) {
    if (b.type !== "table" || !b.table) {
      // 주석 안 표(#149)도 본문 표와 같이 — 보이지 않는 틀은 글로
      if (b.footnoteBlocks?.length) b.footnoteBlocks = unframeLayoutTables(b.footnoteBlocks, keepEmptyCols)
      out.push(b)
      continue
    }
    if (b.table.captionBlocks?.length) b.table.captionBlocks = unframeLayoutTables(b.table.captionBlocks, keepEmptyCols)
    const flat = unframeTable(b.table, b.pageNumber, keepEmptyCols)
    const kept = flat ?? [b]
    for (const k of kept) {
      if (k.type === "table" && k.table) {
        for (const row of k.table.cells) for (const cell of row) if (cell.blocks?.length) cell.blocks = unframeLayoutTables(cell.blocks, keepEmptyCols)
      }
      out.push(k)
    }
  }
  return out
}
