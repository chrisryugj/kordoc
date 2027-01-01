/** HWP5 패치의 편집 대응(hwp5-patch.ts 에서 나눔): 마크다운 단위 ↔ 섹션 스캔 문단(`resolveParaMappings`)·표(`resolveTableMappings`) */

import type { IRBlock, IRTable } from "../types.js"
import { pageTextBlocks } from "./block-map.js"
import { normForMatch, noScriptTags, removeNoteMarks, noteMarksOf } from "./markdown-units.js"
import { stripCellTokens } from "./table-patch.js"
import type { ScanCell5, ScanPara5, ScanTable5, SectionScan5 } from "./hwp5-patch.js"

export interface ParaMapping5 {
  para?: ScanPara5
  /** 자동번호/글머리 접두가 IR 텍스트에 붙어 있었음 (레코드 텍스트에는 없음) */
  prefixStripped?: boolean
  /** IR 글에 파서가 끼운 각주·미주 번호 표기("1)"). 레코드 글에는 각주 제어 문자만 있다 */
  noteMarks?: string[]
  /** 파서가 본문 앞·뒤에 옮겨 낸 머리말·꼬리말 블록. 본문 문단과 짝짓지 않는다 */
  pageText?: "header" | "footer"
}


/** 문단 전체를 감싼 밑줄·취소선 표지를 뗀다 (파서가 글자 모양으로 단 것) */
export const withoutDeco = (text: string): string => text.replace(/^(?:<u>|~~)+|(?:<\/u>|~~)+$/g, "")

/**
 * 같은 정규화 텍스트끼리 등장 순서대로 페어링 (중복 문단 대응) — HWPX 패처와 동일 방식.
 * 셀 문단도 버킷에 포함 (flattenLayoutTables로 해체된 레이아웃 표 문단이 IR에선 문단 블록).
 * 단, 같은 텍스트가 여러 위치에 있고 본문 문단만으로 구성되지 않으면 모호 — 매핑 포기. 다만 칸 문단 수가 IR 표 칸 등장 수와 같고
 * 본문 문단 수가 IR 문단 등장 수와 같으면 칸은 표 경로 몫이므로 본문 문단끼리 순서대로 짝짓는다("○○소장 귀하"가 본문과 서식 표에)
 */
export function resolveParaMappings(blocks: IRBlock[], scans: SectionScan5[], tableParas: Set<ScanPara5>): Map<number, ParaMapping5> {
  const buckets = new Map<string, ScanPara5[]>()
  for (const scan of scans) {
    for (const para of scan.paras) {
      if (para.kind === "other" || tableParas.has(para)) continue
      const key = normForMatch(para.rawText)
      if (!key) continue
      let list = buckets.get(key)
      if (!list) buckets.set(key, (list = []))
      list.push(para)
    }
  }
  // IR 문단 블록·표 칸(칸은 한 번씩, 줄마다)에 나오는 횟수
  const irParas = new Map<string, number>(), inTables = new Map<string, number>()
  const bump = (m: Map<string, number>, k: string): void => { if (k) m.set(k, (m.get(k) ?? 0) + 1) }
  for (const b of blocks) {
    if ((b.type === "paragraph" || b.type === "heading") && b.text && !b.headOnly) bump(irParas, normForMatch(b.text))
    if (b.type !== "table" || !b.table) continue
    for (const cell of new Set(b.table.cells.flat())) if (cell) for (const line of cell.text.split("\n")) bump(inTables, normForMatch(line))
  }
  /** 등장 순서로 짝지을 문단 목록 — 하나뿐이거나 전부 본문이면 그대로, 칸이 섞였으면 위 조건일 때 본문만, 아니면 null(모호) */
  const pairable = (key: string, list: ScanPara5[]): ScanPara5[] | null => {
    if (list.length === 1 || list.every(p => p.kind === "body")) return list
    const body = list.filter(p => p.kind === "body")
    return body.length && body.length === (irParas.get(key) ?? 0) && list.length - body.length === (inTables.get(key) ?? 0) ? body : null
  }

  // 머리말·꼬리말 블록(파서가 본문 앞·뒤에 옮겨 냄)은 본문 문단 순번을 쓰지 않는다. 종전엔 머리말 블록이 같은 글의 본문 문단을
  // 차지해 머리말을 고친 편집이 본문에 들어갔다 (48차 리뷰, HWPX 와 같은 규칙)
  const pageText = pageTextBlocks(blocks, scans.flatMap(s => s.headerTexts), scans.flatMap(s => s.footerTexts))
  const counters = new Map<string, number>()
  const result = new Map<number, ParaMapping5>()
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if ((b.type !== "paragraph" && b.type !== "heading") || !b.text) continue
    if (b.headOnly) { result.set(i, {}); continue } // 문서에 없는 글이다 (HWPX resolveParagraphMappings 와 같다)
    const page = pageText.get(i)
    if (page) { result.set(i, { pageText: page }); continue }
    // 첨자 태그는 파서 표기(원문 PARA_TEXT 엔 없다)라 떼고 맞댄다 (HWPX resolveParagraphMappings 와 같다)
    const text = noScriptTags(b.text)
    let key = normForMatch(text)
    let prefixStripped = false
    let noteMarks: string[] | undefined
    if (!buckets.has(key)) {
      // 자동번호/글머리 접두 제거 후 재시도 (파서가 붙인 headMarker)
      const sp = text.indexOf(" ")
      if (sp > 0) {
        const alt = normForMatch(text.slice(sp + 1))
        if (alt && buckets.has(alt)) { key = alt; prefixStripped = true }
      }
    }
    // 각주가 달린 문단: 파서가 각주 자리에 끼운 번호 표기를 빼고 재시도 (HWPX resolveParagraphMappings 의 noteMarks 와 같다. 접두 제거와도
    // 조합). 각주 글 안의 "; " 뒤 낱말도 번호 표기로 잡히므로 본문에 없는 것은 뺀다
    if (!buckets.has(key) && b.footnoteText) {
      const bare = withoutDeco(text), missing = removeNoteMarks(bare, noteMarksOf(b.footnoteText)).missing
      const marks = noteMarksOf(b.footnoteText).filter(m => !missing.includes(m)), plain = removeNoteMarks(bare, marks).text, sp = plain.indexOf(" ")
      const whole = normForMatch(plain), alt = sp > 0 ? normForMatch(plain.slice(sp + 1)) : ""
      if (marks.length && whole && buckets.has(whole)) { key = whole; noteMarks = marks }
      else if (marks.length && alt && buckets.has(alt)) { key = alt; noteMarks = marks; prefixStripped = true }
    }
    const found = buckets.get(key)
    const list = found ? pairable(key, found) : null
    if (!list) { result.set(i, {}); continue }
    const occ = counters.get(key) ?? 0
    counters.set(key, occ + 1)
    result.set(i, occ < list.length ? { para: list[occ], prefixStripped, noteMarks } : {})
  }
  return result
}

/**
 * IR 표 블록 ↔ 스캔 표 매핑. flattenLayoutTables가 일부 표를 문단으로 해체하면
 * IR 표 수 < 바이너리 표 수가 되어 단순 서수 인덱싱이 밀린다(엉뚱한 표 수정 위험).
 * 문서 순서를 보존한 채 rows×cols 시그니처로 매칭하고, 같은 시그니처 표가 여러 개면
 * 셀 텍스트 정합 점수로 택일한다. 칸 글이 안 맞는 후보는 뺀다(tableTextFits). 매핑 못 한 표는 누락(조회 시 skip → 안전).
 */
export function resolveTableMappings(blocks: IRBlock[], scanTables: ScanTable5[]): Map<number, ScanTable5> {
  const result = new Map<number, ScanTable5>()
  const textOf = new Map<ScanCell5, string[]>()
  let si = 0
  for (let i = 0; i < blocks.length; i++) {
    const table = blocks[i].table
    if (blocks[i].type !== "table" || !table) continue
    const fits = tableTextFits(table, textOf)
    // IR 은 후행 빈 열을 자른다(#47 기본 계약) — 넘는 열이 모두 빈 칸인 더 넓은 스캔 표도 같은 줄의 후보. 잘린 열은 항상 뒤쪽이라
    // (행, 열) 좌표가 그대로다. 같은 크기 표를 먼저 찾으면 앞의 빈 열 잘린 짝을 건너뛰어 뒤 표들이 줄줄이 짝을 잃는다
    const cands: number[] = []
    for (let k = si; k < scanTables.length; k++) {
      const t = scanTables[k]
      if (t.rows === table.rows && (t.cols === table.cols || (t.cols > table.cols && trailingColsEmpty(t, table.cols))) && fits(t) !== "no") cands.push(k)
    }
    if (cands.length === 0) {
      for (let k = si; k < scanTables.length; k++) {
        if (scanTables[k].rows === table.rows && scanTables[k].cols > table.cols && fits(scanTables[k]) === "text") cands.push(k)
      }
    }
    if (cands.length === 0) continue
    let pick = cands[0]
    if (cands.length > 1) {
      let best = tableContentScore(table, scanTables[cands[0]])
      for (let ci = 1; ci < cands.length; ci++) {
        const sc = tableContentScore(table, scanTables[cands[ci]])
        if (sc > best) { best = sc; pick = cands[ci] }
      }
    }
    result.set(i, scanTables[pick])
    si = pick + 1
  }
  return result
}

/** 열 from 이상에서 시작하는 셀이 모두 빈 글인가 */
function trailingColsEmpty(t: ScanTable5, from: number): boolean {
  for (const [key, cell] of t.cells) {
    if (Number(key.slice(key.indexOf(",") + 1)) >= from && normForMatch(cell.paras.map(p => p.rawText).join(" "))) return false
  }
  return true
}

/** 공백을 뺀 a 의 글자가 b 에 차례대로 모두 있는가 */
function isSubsequence(a: string, b: string): boolean {
  let at = -1
  for (let i = 0; i < a.length; i++) if ((at = b.indexOf(a[i], at + 1)) < 0) return false
  return true
}

/**
 * IR 표와 스캔 표의 칸 글이 맞는가: "text" 맞는 칸 글이 있음, "bare" 견줄 글이 없음(개체만 든 칸·빈 표), "no" 다른 표. IR 칸 글은 레코드 글에
 * 파서 표기(각주 번호·수식·중첩 표 글)를 더한 것이라 칸 문단마다 그 글자가 차례대로 들어 있으면 맞는 칸이다. 어긋난 칸(글이 안 들었거나,
 * IR 에만 글이 있고 그 글을 낼 개체도 없는 칸)이 맞는 칸보다 많으면 다른 표다. 종전엔 크기만 같으면 짝지어, 최상위 목록에 짝이 없는 표(다른
 * 표 안 제목 상자)가 뒤쪽 표를 차지하고 그 사이 표들의 짝을 잃거나 밀었다(코퍼스 HWP 1,580건 중 6건, 65차 리뷰)
 */
function tableTextFits(table: IRTable, textOf: Map<ScanCell5, string[]>): (t: ScanTable5) => "text" | "bare" | "no" {
  const squeeze = (s: string): string => normForMatch(s).replace(/\s+/g, "")
  const irText = new Map<string, string>()
  return t => {
    let hit = 0, miss = 0
    for (const [key, cell] of t.cells) {
      const comma = key.indexOf(",")
      const irCell = table.cells[Number(key.slice(0, comma))]?.[Number(key.slice(comma + 1))]
      if (!irCell) continue
      let ir = irText.get(key)
      if (ir === undefined) irText.set(key, (ir = squeeze(noScriptTags(stripCellTokens(irCell.text)))))
      let own = textOf.get(cell)
      if (!own) textOf.set(cell, (own = cell.paras.map(p => squeeze(p.rawText)).filter(Boolean)))
      const whole = ir
      if (own.length) own.every(x => isSubsequence(x, whole)) ? hit++ : miss++
      // 글이 없는 문단의 체크 상자("☐")는 문단 모양이 찍는 글이라 빈칸과 맞는다. 종전엔 상자 칸이 글 칸보다 많은 표를 다른 표로 보았다
      else if (ir && !cell.tables.length && cell.paras.every(p => p.ctrlMask === 0) && !(ir.length <= cell.paras.length && /^[^\p{L}\p{N}]+$/u.test(ir))) miss++
    }
    return miss > hit ? "no" : hit ? "text" : "bare"
  }
}

/** 앵커 셀 좌표가 겹치는 셀들의 정규화 텍스트 일치 개수 (표 디스앰비규에이션용) */
function tableContentScore(irTable: IRTable, scanTable: ScanTable5): number {
  let matched = 0
  for (const [key, scanCell] of scanTable.cells) {
    const comma = key.indexOf(",")
    const r = Number(key.slice(0, comma)), c = Number(key.slice(comma + 1))
    const irCell = irTable.cells[r]?.[c]
    if (!irCell) continue
    const a = normForMatch(scanCell.paras.map(p => p.rawText).join(" "))
    const b = normForMatch(stripCellTokens(irCell.text))
    if (a && a === b) matched++
  }
  return matched
}

// ─── 변경 처리 ───────────────────────────────────────
