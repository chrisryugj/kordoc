/**
 * HWP 5.x 표 칸의 줄(문단) 더하기·빼기 (#249). 칸 줄은 칸 문단 하나씩이다 — 마크다운 "<br>" 으로 이어진 줄과 1:1.
 *
 * 고치기 전 줄과 고친 줄을 LCS 로 맞대어 그대로인 줄은 두고, 사이 구간은 앞에서부터 짝지어 고치고(stageParaPatch), 남는 새 줄은
 * 앞 문단(없으면 뒤 문단)의 문단 모양·첫 글자 모양으로 새 문단을 끼우고(한글에서 Enter 와 같다), 남는 옛 줄은 문단 레코드를
 * 통째로 지운다. 칸 머리(LIST_HEADER) 문단 수와 마지막 문단 표시(PARA_HEADER 글자 수 맨 윗비트)를 맞춘다.
 * 새 문단에는 줄 나눔 정보(LINE_SEG)를 넣지 않는다 — 한글이 다시 짠다(patch 가 글을 바꾼 문단과 같다).
 *
 * 개체(표·그림·각주 등)가 든 칸, 지울 문단에 컨트롤이 든 칸, 소스맵 문단 수와 옛 줄 수가 다른 칸은 손대지 않는다(null).
 */
import { TAG_PARA_TEXT } from "../hwp5/record.js"
import { normForMatch } from "./markdown-units.js"
import { stageParaPatch } from "./hwp5-para-stage.js"
import type { ScanCell5, ScanPara5, SectionScan5 } from "./hwp5-patch.js"

const TAG_PARA_HEADER = 0x42, TAG_CHAR_SHAPE = 0x44, TAG_CTRL_HEADER = 0x47, TAG_LIST_HEADER = 0x48
/** newParagraph 가 못 쓰는 글자 — HWP 는 탭(0x09) 등을 8 WCHAR 인라인 컨트롤로 적는데 newParagraph 는 글자를 그대로 쓴다
 *  (탭 뒤 7글자가 컨트롤 정보로 먹혔다). 고친 문단 경로(stageParaPatch)와 같은 범위 */
export const NEW_TEXT_CTRL = /[\u0000-\u0009\u000b-\u001f]/
const LAST = 0x80000000

/** 문단 레코드 묶음 끝(다음 문단·칸 경계) — header 다음부터 레벨이 더 깊은 레코드까지 */
export function groupEnd(scan: SectionScan5, headerIdx: number): number {
  const level = scan.records[headerIdx].level
  let j = headerIdx + 1
  while (j < scan.records.length && scan.records[j].level > level) j++
  return j
}

export interface NewPara { header: Buffer; recs: Array<{ tagId: number; level: number; data: Buffer }> }

/**
 * 새 문단 레코드 — tpl 문단의 문단 모양·스타일·첫 글자 모양으로(한글에서 Enter 와 같다). 컨트롤·범위 태그 없음, 줄 나눔 정보 없음
 * (한글이 다시 짠다). 빈 글은 PARA_TEXT 없이 글자 수 1(한글 빈 문단 저장형). 마지막 문단 표시는 호출자가 맞춘다
 */
/** tpl 문단 첫 글자 모양 id */
export function firstCharShape(scan: SectionScan5, tpl: ScanPara5): number {
  const d = tpl.charShapeIdx >= 0 ? scan.records[tpl.charShapeIdx].data : null
  return d && d.length >= 8 ? d.readUInt32LE(4) : 0
}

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

/**
 * 칸 줄 편집을 스테이징한다. 적용하면 1, 손대지 않고 건너뛰면 0(skip 사유를 남긴다), 이 경로로 못 다루는 칸이면 null(호출자가 종전 처리).
 *
 * 칸 문단은 강제 줄바꿈("\n")으로 여러 줄일 수 있다 — 줄로 펴서 맞댄다(before = 펴진 줄, 칸 문단 글과 정규화 일치해야 한다).
 * 한 문단의 두 줄 사이에 더한 줄은 그 문단 안 강제 줄바꿈 줄로, 문단 사이·끝에 더한 줄은 새 문단으로 넣는다. 줄이 다 빠진 문단은 지운다
 */
export function stageCellLines(
  scan: SectionScan5, cell: ScanCell5, before: string[], after: string[],
  skip: (reason: string) => number, keepLineseg: boolean,
): number | null {
  if (!scan.safe || cell.tables.length > 0 || after.length === 0 || !cell.paras.length) return null
  // 칸 문단 → 줄(주인 문단 번호)
  const owner: number[] = []
  cell.paras.forEach((p, k) => { for (const _ of p.rawText.split("\n")) owner.push(k) })
  const flat = cell.paras.flatMap(p => p.rawText.split("\n"))
  if (flat.length !== before.length || flat.some((t, i) => normForMatch(t) !== normForMatch(before[i]))) return null
  const records = scan.records
  const level = records[cell.paras[0].headerIdx].level
  const hasCtrl = (h: number) => { for (let j = h + 1; j < groupEnd(scan, h); j++) if (records[j].tagId === TAG_CTRL_HEADER) return true; return false }

  // 짝짓기: 그대로인 줄(LCS) 사이 구간은 앞에서부터 고침, 남는 새 줄은 더함, 남는 옛 줄은 뺌
  type Op = { kind: "keep" | "edit"; i: number; j: number } | { kind: "add"; j: number } | { kind: "del"; i: number }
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

  // 문단마다 새 줄 · 문단 뒤에 붙일 새 문단
  const lines: string[][] = cell.paras.map(() => [])
  const touched = new Set<number>()
  const newAfter = new Map<number, string[]>()  // -1 = 첫 문단 앞
  let cur = -1
  ops.forEach((op, x) => {
    if (op.kind === "keep" || op.kind === "edit") { cur = owner[op.i]; lines[cur].push(op.kind === "keep" ? flat[op.i] : after[op.j]); if (op.kind === "edit") touched.add(cur); return }
    if (op.kind === "del") { cur = owner[op.i]; touched.add(cur); return }
    // 더한 줄: 다음 옛 줄이 같은 문단이면 그 문단 안 줄, 아니면 새 문단
    const next = ops.slice(x + 1).find(o => o.kind !== "add") as { i: number } | undefined
    if (cur >= 0 && next && owner[next.i] === cur) { lines[cur].push(after[op.j]); touched.add(cur); return }
    newAfter.set(cur, [...(newAfter.get(cur) ?? []), after[op.j]])
  })
  for (const k of touched) if (!lines[k].length && (hasCtrl(cell.paras[k].headerIdx) || cell.paras[k].guides.length)) return skip("지울 칸 줄에 개체·누름틀이 있어 미지원")
  for (const texts of newAfter.values()) if (texts.some(t => NEW_TEXT_CTRL.test(t))) return skip("새 칸 줄에 제어문자(탭 등)가 있어 미지원")

  // 1) 고친 문단 — 줄은 강제 줄바꿈으로 잇는다
  for (const k of touched) {
    if (!lines[k].length) continue
    const was = cell.paras[k].rawText.split("\n").map(normForMatch).join("\n")
    if (lines[k].map(normForMatch).join("\n") === was) continue
    if (!stageParaPatch(scan, cell.paras[k], lines[k].join("\n"), skip, keepLineseg, cell.paras[k].rawText)) return 0
  }
  // 2) 줄이 다 빠진 문단 — 레코드 묶음을 지운다
  for (const k of touched) if (!lines[k].length) deleteParagraph(scan, cell.paras[k].headerIdx)
  // 3) 새 문단 — 앞 문단 뒤(없으면 첫 문단 앞)에. 문단 모양·글자 모양은 앞 문단(없으면 첫 문단)에서
  const finalOrder: Array<number | NewPara> = []
  const addNew = (k: number) => {
    for (const text of newAfter.get(k) ?? []) {
      const p = newParagraph(scan, cell.paras[k >= 0 ? k : 0], text, level)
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
