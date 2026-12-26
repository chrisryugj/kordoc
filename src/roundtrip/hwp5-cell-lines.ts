/**
 * HWP 5.x 표 칸의 줄(문단) 더하기·빼기 (#249). 칸 줄은 칸 문단 하나씩이다 — 마크다운 "<br>" 으로 이어진 줄과 1:1.
 *
 * 고치기 전 줄과 고친 줄을 LCS 로 맞대어 그대로인 줄은 두고, 사이 구간은 앞에서부터 짝지어 고치고(stageParaPatch), 남는 새 줄은
 * 앞 문단(없으면 뒤 문단)의 문단 모양·첫 글자 모양으로 새 문단을 끼우고(한글에서 Enter 와 같다), 남는 옛 줄은 문단 레코드를
 * 통째로 지운다. 칸 머리(LIST_HEADER) 문단 수와 마지막 문단 표시(PARA_HEADER 글자 수 맨 윗비트)를 맞춘다.
 * 새 문단에는 줄 나눔 정보(LINE_SEG)를 넣지 않는다 — 한글이 다시 짠다(patch 가 글을 바꾼 문단과 같다).
 *
 * 중첩 표가 든 칸은 줄 계획(cell-plan)이 있을 때만 고친다. 지울 문단에 컨트롤이 든 칸, 소스맵 문단 수와 옛 줄 수가 다른 칸은
 * 손대지 않는다(null).
 */
import { TAG_PARA_TEXT, TAG_SHAPE_COMPONENT_PICTURE, TAG_TABLE } from "../hwp5/record.js"
import { CELL_TABLE, normForMatch } from "./markdown-units.js"
import type { SkipFn } from "./skip-why.js"
import { stageParaPatch } from "./hwp5-para-stage.js"
import { keptRestyled, knownFlags, type StyledText } from "./text-fallback.js"
import { EMPH_SCRIPT, EMPH_STRIKE, EMPH_UNDERLINE } from "./inline-edit.js"
import type { HwpCharBook, HwpInsertStyle } from "./hwp5-char-shape.js"
import { PICTURE, type CellPara, type CellPlan } from "./cell-plan.js"
import { headClass, likeHead, markPrinted, type CellHeads } from "./cell-heads.js"
import type { ScanCell5, ScanPara5, SectionScan5 } from "./hwp5-patch.js"

const TAG_PARA_HEADER = 0x42, TAG_CHAR_SHAPE = 0x44, TAG_CTRL_HEADER = 0x47, TAG_LIST_HEADER = 0x48
/** newParagraph 가 못 쓰는 글자 — HWP 는 탭(0x09) 등을 8 WCHAR 인라인 컨트롤로 적는데 newParagraph 는 글자를 그대로 쓴다
 *  (탭 뒤 7글자가 컨트롤 정보로 먹혔다). 고친 문단 경로(stageParaPatch)와 같은 범위 */
export const NEW_TEXT_CTRL = /[\u0000-\u0009\u000b-\u001f]|[\u{100000}-\u{10FFFD}]/u
const LAST = 0x80000000

/** 문단 레코드 묶음 끝(다음 문단·칸 경계) — header 다음부터 레벨이 더 깊은 레코드까지 */
export function groupEnd(scan: SectionScan5, headerIdx: number): number {
  const level = scan.records[headerIdx].level
  let j = headerIdx + 1
  while (j < scan.records.length && scan.records[j].level > level) j++
  return j
}

export interface NewPara { header: Buffer; recs: Array<{ tagId: number; level: number; data: Buffer }> }

/** tpl 문단 첫 글자 모양 id */
export function firstCharShape(scan: SectionScan5, tpl: ScanPara5): number {
  const d = tpl.charShapeIdx >= 0 ? scan.records[tpl.charShapeIdx].data : null
  return d && d.length >= 8 ? d.readUInt32LE(4) : 0
}

/** tpl 문단에서 글이 있는 글자 모양 id (차례대로, 되풀이 없이). 글이 없으면 첫 글자 모양 */
function textShapes(scan: SectionScan5, tpl: ScanPara5): number[] {
  const d = tpl.charShapeIdx >= 0 ? scan.records[tpl.charShapeIdx].data : Buffer.alloc(0)
  const end = (scan.records[tpl.headerIdx].data.readUInt32LE(0) & ~LAST) - 1  // 문단 끝 표시 앞까지
  const ids = new Set<number>()
  for (let o = 0; o + 8 <= d.length; o += 8) {
    const to = o + 16 <= d.length ? Math.min(d.readUInt32LE(o + 8), end) : end
    if (d.readUInt32LE(o) < to) ids.add(d.readUInt32LE(o + 4))
  }
  return ids.size ? [...ids] : [firstCharShape(scan, tpl)]
}

/** tpl 문단에서 마크다운에 표지로 보이는 서식 비트: 글자마다 갈리는 비트와 늘 표지로 내는 첨자·밑줄·취소선. 통째 굵은 문단의 굵기는 칸에서 숨는다 */
function shownBits(bits: number[]): number {
  return (bits.reduce((a, b) => a | b) & ~bits.reduce((a, b) => a & b)) | EMPH_SCRIPT | EMPH_UNDERLINE | EMPH_STRIKE
}

/**
 * 새 문단 글의 글자 모양 구간 [자리, 글자 모양 id]. flags 는 글자마다 서식 비트. 바탕은 tpl 문단에서 표지로 보이는 서식(shown)이 없는 첫 글자 모양
 * (없으면 그 서식을 뺀 모양)이고, 서식을 쓴 글자는 tpl 문단에 그 서식의 모양이 있으면 그것, 없으면 바탕에 더한 모양이다. 첫 글자 모양을
 * 그대로 쓰면 "¹ 설명"·"**제목** 설명" 을 본뜬 평문이 통째로 위첨자·굵은 글이 됐다. missed 는 맞는 글자 모양을 못 구한 글자가 있는지
 */
export function newTextRuns(
  scan: SectionScan5, tpl: ScanPara5, flags: number[], book: HwpCharBook | undefined, shown?: number,
): { runs?: Array<[number, number]>; missed: boolean } {
  const ids = textShapes(scan, tpl), bits = ids.map(id => book?.flagsOf(id))
  if (!book || !bits.every(b => b !== undefined)) return { missed: flags.some(Boolean) }
  const mask = shown ?? shownBits(bits)
  const base = Math.max(0, bits.findIndex(b => !(b & mask))), plain = bits[base] & ~mask
  const idOf = new Map<number, number | undefined>()
  const runs: Array<[number, number]> = []
  let missed = false
  flags.forEach((f, at) => {
    if (!idOf.has(f)) idOf.set(f, ids[bits.indexOf(plain | f)] ?? book.variant(ids[base], plain | f))
    const id = idOf.get(f)
    if (id === undefined) missed = true
    if (runs[runs.length - 1]?.[1] !== (id ?? ids[base])) runs.push([at, id ?? ids[base]])
  })
  return { runs, missed }
}

/**
 * 새 문단 레코드: tpl 문단의 문단 모양·스타일·첫 글자 모양으로(한글에서 Enter 와 같다). 컨트롤·범위 태그 없음, 줄 나눔 정보 없음
 * (한글이 다시 짠다). 빈 글은 PARA_TEXT 없이 글자 수 1(한글 빈 문단 저장형). 마지막 문단 표시는 호출자가 맞춘다
 */
export function newParagraph(scan: SectionScan5, tpl: ScanPara5, text: string, level: number, runs?: Array<[number, number]>): NewPara {
  const records = scan.records
  const shapeId = firstCharShape(scan, tpl)
  const header = Buffer.from(records[tpl.headerIdx].data)
  header.writeUInt32LE((text ? text.length + 1 : 1) >>> 0, 0)  // 글 + 문단 끝(0x0d)
  header.writeUInt32LE(0, 4)                                    // 컨트롤 없음
  header.writeUInt8(0, 11)                                      // 구역·단·쪽 나누기 없음(앞 문단의 쪽 나누기를 물려받지 않는다)
  const pairs = runs?.length ? runs : [[0, shapeId] as [number, number]]
  header.writeUInt16LE(pairs.length, 12)                        // 글자 모양 구간 수
  header.writeUInt16LE(0, 14)                                   // 범위 태그 없음
  header.writeUInt16LE(0, 16)                                   // 줄 나눔 정보 없음
  const cs = Buffer.alloc(pairs.length * 8)
  pairs.forEach(([pos, id], k) => { cs.writeUInt32LE(pos >>> 0, k * 8); cs.writeUInt32LE(id >>> 0, k * 8 + 4) })
  return {
    header,
    recs: [
      ...(text ? [{ tagId: TAG_PARA_TEXT, level: level + 1, data: Buffer.concat([Buffer.from(text, "utf16le"), Buffer.from([0x0d, 0x00])]) }] : []),
      { tagId: TAG_CHAR_SHAPE, level: level + 1, data: cs },
    ],
  }
}

/** 문단을 records 의 at 자리 앞에 끼운다(같은 자리에 여럿이면 넣은 차례대로, 단 먼저 들어 있는 새 표 행보다는 앞) */
export function insertParagraph(scan: SectionScan5, at: number, level: number, p: NewPara): void {
  const list = scan.inserts.get(at) ?? []
  // 같은 자리에 새 표 행(같은 수준 LIST_HEADER 부터)이 먼저 들어 있으면 이 문단은 그 앞 칸의 끝 문단이다.
  // 뒤에 붙이면 새 행 첫 칸 문단이 되어 칸 문단 수가 어긋난다(행 더하기 + 마지막 칸 줄 더하기)
  const row = level > 0 ? list.findIndex(r => r.tagId === TAG_LIST_HEADER && r.level === level) : -1
  list.splice(row >= 0 ? row : list.length, 0, { tagId: TAG_PARA_HEADER, level, data: p.header }, ...p.recs)
  scan.inserts.set(at, list)
}

/** 문단 레코드 묶음을 지운다 */
export function deleteParagraph(scan: SectionScan5, headerIdx: number): void {
  for (let j = headerIdx; j < groupEnd(scan, headerIdx); j++) scan.repl.set(j, null)
}

/** 원본 문단 머리의 마지막 문단 표시를 맞춘다(이미 고친 머리면 그 바이트를) */
export function setLastMark(scan: SectionScan5, headerIdx: number, last: boolean): void {
  const cur = scan.repl.get(headerIdx) ?? scan.records[headerIdx].data
  if (((cur.readUInt32LE(0) & LAST) !== 0) === last) return
  const next = Buffer.from(cur)
  next.writeUInt32LE(((next.readUInt32LE(0) & ~LAST) | (last ? LAST : 0)) >>> 0, 0)
  scan.repl.set(headerIdx, next)
}
const markNew = (p: NewPara, last: boolean) => p.header.writeUInt32LE(((p.header.readUInt32LE(0) & ~LAST) | (last ? LAST : 0)) >>> 0, 0)

/**
 * 섹션 맨 위 문단(레벨 0)의 마지막 문단 표시를 최종 순서대로 다시 맞춘다 — 본문 문단을 더하거나 지운 뒤.
 * 지운 문단(repl null)은 빼고, 끼운 문단은 끼운 자리 차례로 센다
 */
export function fixTopLevelLastMark(scan: SectionScan5): void {
  const order: Array<number | Buffer> = []
  const take = (i: number) => { for (const r of scan.inserts.get(i) ?? []) if (r.tagId === TAG_PARA_HEADER && r.level === 0) order.push(r.data) }
  for (let i = 0; i < scan.records.length; i++) {
    take(i)
    const r = scan.records[i]
    if (r.tagId === TAG_PARA_HEADER && r.level === 0 && scan.repl.get(i) !== null) order.push(i)
  }
  take(scan.records.length)
  order.forEach((o, k) => {
    const last = k === order.length - 1
    if (typeof o === "number") setLastMark(scan, o, last)
    else o.writeUInt32LE(((o.readUInt32LE(0) & ~LAST) | (last ? LAST : 0)) >>> 0, 0)
  })
}

/** 칸 문단마다 글 줄과 개체 (cell-plan). 중첩 표 안 그림·표는 그 표의 것이라 뺀다 */
export const cellParas5 = (scan: SectionScan5, cell: ScanCell5): CellPara[] => cell.paras.map(p => {
  const objects: string[] = []
  for (let i = p.headerIdx + 1, end = groupEnd(scan, p.headerIdx); i < end; i++) {
    const r = scan.records[i]
    if (r.tagId === TAG_SHAPE_COMPONENT_PICTURE) objects.push(PICTURE)
    else if (r.tagId === TAG_TABLE) {
      objects.push(CELL_TABLE)
      while (i + 1 < end && scan.records[i + 1].level >= r.level) i++  // 표의 칸(LIST_HEADER)은 표 레코드의 형제
    }
  }
  return { lines: p.rawText.split("\n"), objects }
})

/** 칸 줄 계획(cell-plan) → 줄 짝. 빈 줄은 j 가 -1 인 keep 이고, 개체는 문단에 딸려 있어 뺀다 */
const planOps = (plan: CellPlan, flat: string[], after: string[]): Op[] => plan.steps.flatMap((s): Op[] => {
  if (s.kind === "add") return [{ kind: "add", j: s.to, in: s.owner ?? null }]
  if (s.kind === "hold") return s.line === undefined ? [] : [{ kind: "keep", i: s.line, j: -1 }]
  if (s.to === null) return [{ kind: "del", i: s.line }]
  return [{ kind: normForMatch(flat[s.line]) === normForMatch(after[s.to]) ? "keep" : "edit", i: s.line, j: s.to }]
})

/** 머리 기호가 든 칸의 줄 짝(cell-heads) → 줄 짝. 빈 줄은 planOps 처럼 제자리에 둔다 */
function headOps(heads: CellHeads, flat: string[], after: string[]): Op[] {
  const rows = flat.flatMap((t, i) => (normForMatch(t) ? [i] : [])), ops: Op[] = []
  let at = 0
  const blanks = (upto: number) => { for (; at < upto; at++) ops.push({ kind: "keep", i: at, j: -1 }) }
  for (const [oi, j] of heads.pairs) {
    if (oi === null) { ops.push({ kind: "add", j: j! }); continue }
    const i = rows[oi]
    blanks(i)
    at = i + 1
    ops.push(j === null ? { kind: "del", i } : { kind: normForMatch(flat[i]) === normForMatch(after[j]) ? "keep" : "edit", i, j })
  }
  blanks(flat.length)
  return ops
}

/** LCS 짝 (i, j) 목록 — 줄 수가 작아(칸 줄) O(n·m) 로 충분하다 */
function lcsPairs(a: string[], b: string[]): Array<[number, number]> {
  const n = a.length, m = b.length
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out: Array<[number, number]> = []
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] === b[j]) { out.push([i, j]); i++; j++ } else if (dp[i + 1][j] >= dp[i][j + 1]) i++
    else j++
  }
  return out
}

/** add 의 in: 새 줄을 넣을 문단 번호, null 은 새 문단 (없으면 이웃한 줄로 정한다) */
type Op = { kind: "keep"; i: number; j: number } | { kind: "edit"; i: number; j: number } | { kind: "add"; j: number; in?: number | null } | { kind: "del"; i: number }

/** 짝짓기: 그대로인 줄(LCS) 사이 구간은 앞에서부터 고침, 남는 새 줄은 더함, 남는 옛 줄은 뺌 */
function pairLines(before: string[], after: string[]): Op[] {
  const ops: Op[] = []
  const anchors = [...lcsPairs(before.map(normForMatch), after.map(normForMatch)), [before.length, after.length] as [number, number]]
  let pi = 0, pj = 0
  for (const [ai, aj] of anchors) {
    const gi = ai - pi, gj = aj - pj, both = Math.min(gi, gj)
    for (let k = 0; k < both; k++) ops.push({ kind: "edit", i: pi + k, j: pj + k })
    for (let k = both; k < gj; k++) ops.push({ kind: "add", j: pj + k })
    for (let k = both; k < gi; k++) ops.push({ kind: "del", i: pi + k })
    if (ai < before.length) ops.push({ kind: "keep", i: ai, j: aj })
    pi = ai + 1; pj = aj + 1
  }
  return ops
}

/**
 * 문서 줄(flat)에는 있고 마크다운 줄에는 없는 빈 줄(그림만 든 문단, 빈 문단)을 옛 줄·새 줄에 넣은 차례. 번호는 줄 번호, -1 은 빈 줄이다.
 * 새 줄에서는 빈 줄 다음에 오던 옛 줄의 짝 바로 앞에, 그런 줄이 없으면 맨 끝에 둔다. 글 있는 문서 줄 수가 옛 줄 수와 다르면 null
 */
function withBlankLines(flat: string[], before: string[], after: string[]): { before: number[]; after: number[] } | null {
  let k = 0
  const was = flat.map(t => (normForMatch(t) ? k++ : -1))
  if (k !== before.length) return null
  const to = new Map(pairLines(before, after).flatMap(op => (op.kind === "keep" || op.kind === "edit" ? [[op.i, op.j] as const] : [])))
  const now = after.map((_, j) => j)
  let at = after.length
  for (let i = flat.length - 1; i >= 0; i--) {
    if (was[i] >= 0) at = to.get(was[i]) ?? at
    else now.splice(at < after.length ? now.indexOf(at) : now.length, 0, -1)
  }
  return { before: was, after: now }
}

/** 칸 줄(before·after 와 같은 차례)마다 마크다운 서식. 못 옮긴 서식이 있으면 missed (호출자가 부분 적용으로 알린다) */
export interface CellLineStyles { before: StyledText[]; after: StyledText[]; book: HwpCharBook; missed?: boolean }
const NO_TEXT: StyledText = { plain: "", flags: [] }

/**
 * 칸 줄 편집을 스테이징한다. 적용하면 1, 손대지 않고 건너뛰면 0(skip 사유를 남긴다), 이 경로로 못 다루는 칸이면 null(호출자가 종전 처리).
 * styles 를 주면 고친 줄의 새 글과 더한 줄을 마크다운 서식대로 넣는다.
 *
 * 칸 문단은 강제 줄바꿈("\n")으로 여러 줄일 수 있다 — 줄로 펴서 맞댄다(before = 펴진 줄, 칸 문단 글과 정규화 일치해야 한다).
 * 한 문단의 두 줄 사이에 더한 줄은 그 문단 안 강제 줄바꿈 줄로, 문단 사이·끝에 더한 줄은 새 문단으로 넣는다. 줄이 다 빠진 문단은 지운다.
 * before 에 빈 줄이 빠져 있으면(HTML 표 칸의 마크다운) 문서의 빈 줄 자리에 채워 넣고 그대로 둔다. plan 을 주면(그림·중첩 표가 든 칸) 그 짝대로
 */
export function stageCellLines(
  scan: SectionScan5, cell: ScanCell5, before: string[], after: string[],
  skip: SkipFn, keepLineseg: boolean, styles?: CellLineStyles, plan?: CellPlan, heads?: CellHeads,
): number | null {
  if (heads && heads.news.length !== after.length) return null
  if (!scan.safe || (cell.tables.length > 0 || after.length === 0) && !plan || !cell.paras.length) return null
  // 칸 문단 → 줄(주인 문단 번호)
  const owner: number[] = []
  cell.paras.forEach((p, k) => { for (const _ of p.rawText.split("\n")) owner.push(k) })
  const flat = cell.paras.flatMap(p => p.rawText.split("\n"))
  if (flat.length !== before.length) {
    let k = 0
    const rows = plan || heads ? { before: flat.map(t => (normForMatch(t) ? k++ : -1)), after: after.map((_, j) => j) } : withBlankLines(flat, before, after)
    if (!rows) return null
    const fill = <T>(order: number[], lines: T[], blank: T): T[] => order.map(i => (i < 0 ? blank : lines[i]))
    before = fill(rows.before, before, "")
    after = fill(rows.after, after, "")
    if (styles) {
      styles.before = fill(rows.before, styles.before, NO_TEXT)
      styles.after = fill(rows.after, styles.after, NO_TEXT)
    }
  }
  if (flat.some((t, i) => normForMatch(t) !== normForMatch(before[i]))) return null
  const records = scan.records
  const level = records[cell.paras[0].headerIdx].level
  const hasCtrl = (h: number) => { for (let j = h + 1; j < groupEnd(scan, h); j++) if (records[j].tagId === TAG_CTRL_HEADER) return true; return false }

  const ops = plan ? planOps(plan, flat, after) : heads ? headOps(heads, flat, after) : pairLines(before, after)
  const isText = (p: ScanPara5): boolean => normForMatch(p.rawText) !== ""
  /** 글 있는 칸 문단. 머리 기호(heads.olds)와 같은 차례다 */
  const written = cell.paras.filter(isText)
  if (heads && ops.some(op => (op.kind === "keep" || op.kind === "edit") && op.j >= 0 && headClass(heads.news[op.j]) !== headClass(heads.olds[written.indexOf(cell.paras[owner[op.i]])]))) return null

  // 문단마다 새 줄 · 문단 뒤에 붙일 새 문단
  const lines: string[][] = cell.paras.map(() => [])
  /** lines 와 같은 모양: 새 판 줄 번호 (그대로 둔 줄은 -1) */
  const from: number[][] = cell.paras.map(() => [])
  const touched = new Set<number>()
  const newAfter = new Map<number, number[]>()  // -1 = 첫 문단 앞, 값은 새 판 줄 번호
  let cur = -1
  const put = (k: number, text: string, j: number): void => { lines[k].push(text); from[k].push(j) }
  /** 문단 안에 더하는 줄: 앞 줄 끝 공백(그림 앞 공백 등)은 줄 끝에 남아 보이므로 뺀다 */
  const putNext = (k: number, text: string, j: number): void => { const at = lines[k].length - 1; if (at >= 0) lines[k][at] = lines[k][at].trimEnd(); put(k, text, j) }
  ops.forEach((op, x) => {
    if (op.kind === "keep" || op.kind === "edit") { cur = owner[op.i]; put(cur, op.kind === "keep" ? flat[op.i] : after[op.j], op.kind === "keep" ? -1 : op.j); if (op.kind === "edit") touched.add(cur); return }
    if (op.kind === "del") { cur = owner[op.i]; touched.add(cur); return }
    // 더한 줄: 다음 옛 줄이 같은 문단이면 그 문단 안 줄, 아니면 새 문단
    const next = ops.slice(x + 1).find((o): o is Exclude<Op, { kind: "add" }> => o.kind !== "add")
    if (op.in === undefined ? cur >= 0 && next && owner[next.i] === cur : op.in !== null) { putNext(cur, after[op.j], op.j); touched.add(cur); return }
    newAfter.set(cur, [...(newAfter.get(cur) ?? []), op.j])
  })
  // 그림·중첩 표가 든 문단은 글만 비우고 남긴다
  for (const k of touched) if (!lines[k].length && plan?.objects[k]) put(k, "", -1)
  for (const k of touched) if (!lines[k].length && (hasCtrl(cell.paras[k].headerIdx) || cell.paras[k].guides.length)) return skip("CELL_LINE_CHANGE", "지울 칸 줄에 개체·누름틀이 있어 미지원")
  for (const added of newAfter.values()) if (added.some(j => NEW_TEXT_CTRL.test(after[j]))) return skip("CONTROL_CHAR", "새 칸 줄에 제어문자(탭 등)가 있어 미지원")

  /** 그 문단 줄들의 마크다운에 보이던 서식 비트. 통째 굵은 문단은 표지가 없어 새 글도 굵게 둔다 */
  const known = (k: number): number => styles!.before.reduce((f, b, i) => (owner[i] === k ? f | knownFlags(b) : f), EMPH_SCRIPT)
  // 1) 고친 문단 — 줄은 강제 줄바꿈으로 잇는다
  for (const k of touched) {
    if (!lines[k].length) continue
    const was = cell.paras[k].rawText.split("\n").map(normForMatch).join("\n")
    if (lines[k].map(normForMatch).join("\n") === was) continue
    const style: HwpInsertStyle | undefined = styles && {
      flags: lines[k].flatMap((l, n) => [...(n ? [0] : []), ...(styles.after[from[k][n]]?.plain === l ? styles.after[from[k][n]].flags : new Array<number>(l.length).fill(0))]),
      known: known(k), book: styles.book,
    }
    if (!stageParaPatch(scan, cell.paras[k], lines[k].join("\n"), skip, keepLineseg, cell.paras[k].rawText, style)) return 0
    if (style?.missed) styles!.missed = true
  }
  // 그대로인 줄과 고친 줄의 남은 글에서 강조를 바꿨으면 못 옮긴 것이다
  if (styles && ops.some(op => (op.kind === "keep" || op.kind === "edit") && op.j >= 0 && keptRestyled(styles.before[op.i].plain, styles.after[op.j].plain, styles.before[op.i].flags, styles.after[op.j].flags))) styles.missed = true
  // 2) 줄이 다 빠진 문단 — 레코드 묶음을 지운다
  for (const k of touched) if (!lines[k].length) deleteParagraph(scan, cell.paras[k].headerIdx)
  /** 머리 기호가 든 칸: 새 줄과 같은 기호를 찍는(기호를 안 썼으면 안 찍는) 가까운 글 문단 */
  const headTemplate = (k: number, j: number): ScanPara5 | undefined => {
    if (!heads) return undefined
    const near = cell.paras.slice(0, k + 1).filter(isText).length - 0.5, i = likeHead(heads.olds, heads.news[j], near)
    if (i < 0) markPrinted(heads)
    return written[i]
  }
  // 3) 새 문단: 앞 문단 뒤(없으면 첫 문단 앞)에. 문단 모양·글자 모양은 앞 문단(없으면 첫 문단)에서. 그림이 든 칸은 자리를 옮긴 줄이면 그 줄이
  // 있던 문단, 아니면 앞 글 문단(없으면 뒤 글 문단)에서: 그림 문단의 가운데 정렬 등을 물려받지 않게
  const template = (k: number, j: number): ScanPara5 => headTemplate(k, j) ?? ((plan && (cell.paras.find(p => isText(p) && normForMatch(p.rawText) === normForMatch(after[j]))
    ?? cell.paras.slice(0, k + 1).reverse().find(isText) ?? cell.paras.find(isText))) || cell.paras[Math.max(k, 0)])
  const finalOrder: Array<number | NewPara> = []
  const addNew = (k: number) => {
    for (const j of newAfter.get(k) ?? []) {
      const tpl = template(k, j)
      const styled = styles && newTextRuns(scan, tpl, styles.after[j].flags, styles.book)
      if (styled?.missed) styles!.missed = true
      const p = newParagraph(scan, tpl, after[j], level, styled?.runs)
      finalOrder.push(p)
      insertParagraph(scan, k >= 0 ? groupEnd(scan, cell.paras[k].headerIdx) : cell.paras[0].headerIdx, level, p)
    }
  }
  addNew(-1)
  cell.paras.forEach((p, k) => { if (lines[k].length || !touched.has(k)) finalOrder.push(p.headerIdx); addNew(k) })
  // 4) 마지막 문단 표시·칸 문단 수
  finalOrder.forEach((p, k) => (typeof p === "number" ? setLastMark(scan, p, k === finalOrder.length - 1) : markNew(p, k === finalOrder.length - 1)))
  const lh = Buffer.from(scan.repl.get(cell.listHeaderIdx) ?? records[cell.listHeaderIdx].data)
  lh.writeUInt16LE(finalOrder.length, 0)
  scan.repl.set(cell.listHeaderIdx, lh)
  return 1
}
