/** DOCX 블록: 단락(제목·목록·번호), 글상자 문단, 표와 칸 글 (parser.ts 에서 나눔) */

import { ListCounter, checkboxBullet } from "./numbering.js"
import type { CellContext, IRBlock } from "../types.js"
import { blockTextLength } from "../text-budget.js"
import { buildTable, refusedTableParagraphs, type TableCellBudget } from "../table/builder.js"
import type { NumberingInfo, StyleInfo } from "./parts.js"
import { collectInline, isOn } from "./inline.js"
import { emitParagraphImages } from "./images.js"
import { effectiveChildElements, getAttr, getChildElements, matchesLocal } from "./xml.js"
import { MAX_TABLE_SPLITS, cellParagraphBreaks, markPageCuts, tableRowBreaks, type CellBreak, type PageCut, type PageSplitBudget } from "./page-breaks.js"
import { markRepeatHeader, markRowPages } from "../hwp-table-page.js"

// ─── 단락 파싱 ─────────────────────────────────────────

/** 문서마다 번호 카운터 하나 — 번호 정의 표(numbering)에 붙여 둔다(parseParagraph 호출 경로가 여럿이라 인자로 안 넘긴다) */
const COUNTERS = new WeakMap<Map<string, Map<number, NumberingInfo>>, ListCounter>()
function counterOf(numbering: Map<string, Map<number, NumberingInfo>>): ListCounter {
  let c = COUNTERS.get(numbering)
  if (!c) COUNTERS.set(numbering, (c = new ListCounter()))
  return c
}

/** 본문 문단 w:pPr/w:sectPr 로 절이 끝났다 — 다음 절에서 다시 세는 목록(w15:restartNumberingAfterBreak)의 번호를 비운다 */
export function endSection(numbering: Map<string, Map<number, NumberingInfo>>): void {
  counterOf(numbering).endSection()
}

export function parseParagraph(
  p: Element,
  styles: Map<string, StyleInfo>,
  numbering: Map<string, Map<number, NumberingInfo>>,
  footnotes: Map<string, string>,
  rels: Map<string, string>,
): IRBlock | null {
  // 스타일 확인
  const pPrEls = getChildElements(p, "pPr")
  let styleId = ""
  let numId = ""
  let directLevel: number | undefined
  // 문단에 직접 건 개요 수준 — 스타일보다 앞선다(Word 탐색 창과 같다). 9 는 본문 수준
  let directOutline: number | undefined

  if (pPrEls.length > 0) {
    const pStyleEls = getChildElements(pPrEls[0], "pStyle")
    if (pStyleEls.length > 0) styleId = getAttr(pStyleEls[0], "val") ?? ""
    const outlineEls = getChildElements(pPrEls[0], "outlineLvl")
    if (outlineEls.length > 0) {
      const val = parseInt(getAttr(outlineEls[0], "val") ?? "", 10)
      if (!isNaN(val)) directOutline = val
    }

    const numPrEls = getChildElements(pPrEls[0], "numPr")
    if (numPrEls.length > 0) {
      const numIdEls = getChildElements(numPrEls[0], "numId")
      const ilvlEls = getChildElements(numPrEls[0], "ilvl")
      numId = numIdEls.length > 0 ? (getAttr(numIdEls[0], "val") ?? "") : ""
      if (ilvlEls.length > 0) directLevel = parseInt(getAttr(ilvlEls[0], "val") ?? "0", 10)
    }
  }

  const { text, bold: hasBold, italic: hasItalic, footnoteText } = collectInline(p, footnotes, rels)
  const style = styles.get(styleId)
  // 번호 — 문단에 직접 건 numPr, 없으면 스타일의 numPr. 글 없는 문단도 번호는 센다(Word 와 같다)
  // 스타일 numPr 에 ilvl 이 없으면 abstractNum 에서 이 스타일에 묶인 수준(w:lvl/w:pStyle)을 쓴다 — kats 부속서 "A.1".
  // 문단에 수준(ilvl)만 직접 적었으면 목록은 스타일 것, 수준은 문단 것이다(종전엔 스타일 수준으로 세어 "가." 가 "2." 였다)
  let ilvl = directLevel ?? 0
  if (!numId && style?.numId) {
    numId = style.numId
    ilvl = directLevel ?? style.ilvl ?? [...(numbering.get(numId)?.values() ?? [])].find(l => l.pStyle === styleId)?.level ?? 0
  }
  const numDef = numId && numId !== "0" ? numbering.get(numId) : undefined
  const label = numDef ? counterOf(numbering).next(numId, ilvl, numDef) : undefined
  // 글 없이 각주·미주만 단 문단(그림이나 표 칸에 단 출처 각주)은 각주만 든 빈 문단으로(ODT 와 같다): 각주 글이 경고 없이 빠졌다
  if (!text) return footnoteText ? { type: "paragraph", text: "", footnoteText } : null

  // Heading 판별 — 번호 매긴 제목은 번호째("5.1 개요"). 문단에 직접 건 개요 수준은 스타일이 제목 수준을 주지 않는 문단을 제목으로 올리거나
  // 본문 수준(9)으로 내릴 때만 쓴다. 스타일이 수준을 주는 문단에 직접 수준 0 을 일괄로 건 서식(KS 표준안 부속서 A.1·A.5.1·조항 6.4.3.1)에서
  // 직접 수준을 따르면 스타일 위계가 모두 1수준으로 무너진다
  const styleOutline = style?.outlineLevel !== undefined && style.outlineLevel >= 0 && style.outlineLevel <= 5 ? style.outlineLevel : undefined
  const outlineLevel = directOutline === 9 ? 9 : styleOutline ?? directOutline ?? style?.outlineLevel
  if (outlineLevel !== undefined && outlineLevel >= 0 && outlineLevel <= 5) {
    // 제목에 단 각주도 싣는다 (렌더러가 제목 각주를 낸다): 제목 각주 글이 경고 없이 빠졌다
    return {
      type: "heading",
      text: label ? `${label} ${text}` : text,
      level: outlineLevel + 1,
      ...(footnoteText ? { footnoteText } : {}),
    }
  }

  // 리스트 판별 — 글머리표는 종전대로, 번호는 실제 라벨로("[3] ISO 233"). "N." 꼴이면 순서 목록, 다른 꼴은 라벨을 글에 붙인 목록,
  // 번호 모양이 빈 수준은 번호 없는 문단
  if (numId && numId !== "0" && label !== "") {
    // 체크 상자 글머리표(할 일 목록)는 상자 글자를 항목 글 앞에 남긴다: "- ☐ 할 일"·"- ☑ 한 일" (ODT·PPTX 는 상자가 글에 있어 이미 이 꼴)
    const box = label == null ? checkboxBullet(numDef?.get(ilvl)) : ""
    const block: IRBlock = label == null ? { type: "list", text: box ? `${box} ${text}` : text, listType: "unordered" }
      : { type: "list", text: `${label} ${text}`, listType: /^\d+\.$/.test(label) ? "ordered" : "unordered" }
    if (label == null) bulletItems.add(block)
    listLevels.set(block, Number.isFinite(ilvl) ? Math.min(Math.max(ilvl, 0), MAX_LIST_LEVEL) : 0)
    if (footnoteText) block.footnoteText = footnoteText
    return block
  }

  // 일반 단락
  const block: IRBlock = { type: "paragraph", text }
  if (hasBold || hasItalic) {
    block.style = { bold: hasBold || undefined, italic: hasItalic || undefined }
  }
  if (footnoteText) block.footnoteText = footnoteText
  return block
}

// ─── 테이블 파싱 ────────────────────────────────────────

/**
 * 문단 하위 텍스트박스(w:txbxContent) 문단 수집.
 * mc:AlternateContent는 Choice(drawing)와 Fallback(pict)이 같은 텍스트박스를
 * 이중으로 담으므로 Fallback 서브트리는 스킵한다. 한 번의 워크로 중첩
 * 텍스트박스·텍스트박스 안 표 셀 문단까지 문서 순서대로 수집한다.
 */
export function collectTextboxParagraphs(node: Element): Element[] {
  const out: Element[] = []
  // 깊이 상한(40) 대신 스택으로 걷는다(차례는 같다): 그룹 도형 30겹 안 글상자처럼 깊은 글이 경고 없이 빠졌다
  const stack: Array<{ list: Element[]; i: number; inTxbx: boolean }> = [{ list: effectiveChildElements(node), i: 0, inTxbx: false }]
  while (stack.length) {
    const top = stack[stack.length - 1]
    if (top.i >= top.list.length) { stack.pop(); continue }
    const el = top.list[top.i++]
    if (matchesLocal(el, "Fallback")) continue
    const nowIn = top.inTxbx || matchesLocal(el, "txbxContent")
    if (nowIn && matchesLocal(el, "p")) out.push(el)
    stack.push({ list: effectiveChildElements(el), i: 0, inTxbx: nowIn })
  }
  return out
}

interface RawDocxCell {
  /** 그리드 열 주소 — gridSpan 누적 합 (배열 인덱스는 span 앞에서 어긋난다) */
  col: number
  colSpan: number
  vMerge: "restart" | "continue" | null
  text: string
  /** 칸 글 줄과 그림의 차례(문단·그림 블록): 설명 있는 그림이 든 칸만 IR 칸 blocks 로 단다 */
  flow: IRBlock[]
  /** colSpan 끝쪽에서 바로 뒤의 지운 칸(w:cellDel)이 넘겨준 열 수 */
  taken?: number
}

/** 어느 행에도 남은 칸이 없고 지운 칸(w:cellDel)만 있는 열을 뺀다: 표 비교에서 열을 통째로 지운 자리다. gone 은 앞 칸이 없는 지운 칸의 열 범위 */
function dropDeletedColumns(rows: RawDocxCell[][], gone: Array<[number, number]>): void {
  let width = 0
  for (const [, to] of gone) width = Math.max(width, to)
  for (const row of rows) for (const c of row) width = Math.max(width, c.col + c.colSpan)
  if (rows.length * width > 2_000_000) return // 칸 예산을 넘어 문단으로 푸는 표
  const live = new Uint8Array(width), deleted = new Uint8Array(width), at = new Int32Array(width + 1)
  for (const [from, to] of gone) deleted.fill(1, from, to)
  for (const row of rows) for (const c of row) {
    const end = c.col + c.colSpan, own = end - (c.taken ?? 0)
    live.fill(1, c.col, own)
    deleted.fill(1, own, end)
  }
  for (let x = 0; x < width; x++) at[x + 1] = at[x] + (deleted[x] && !live[x] ? 0 : 1)
  for (const row of rows) for (const c of row) {
    const end = at[c.col + c.colSpan]
    c.col = at[c.col]
    c.colSpan = end - c.col
  }
}

/** 본문 표 칸 안 그림: 관계 id → 그림 이름, 본문에 이미 넣은 그림(문서 끝 참조에서 뺀다), 그림 설명(imageAlt) */
export interface CellImages {
  imageMap: Map<string, string>
  linked: Set<string>
  withAlt: boolean
}

export function parseTable(
  tbl: Element,
  styles: Map<string, StyleInfo>,
  numbering: Map<string, Map<number, NumberingInfo>>,
  footnotes: Map<string, string>,
  rels: Map<string, string>,
  keepEmptyCols?: boolean,
  budget?: TableCellBudget,
  images?: CellImages,
  paged?: TablePages,
): IRBlock[] {
  const trElements = getChildElements(tbl, "tr")
  if (trElements.length === 0) return []
  // 쪽을 넘는 표: 가르는 모양이면 행마다 시작 쪽, 그리고 칸 글 안에서 쪽이 바뀌는 칸
  const marked = trElements.findIndex(tr => !isOn(getChildElements(tr, "trPr")[0], "tblHeader"))
  const head = marked < 0 ? trElements.length : marked
  const rowBreaks = paged && tableRowBreaks(trElements, head)
  const rowPages: number[] = []
  const crossing: Array<{ cell: RawDocxCell; row: number; text: string; cuts: PageCut[] | undefined }> = []
  let page = paged?.page ?? 0

  const rawRows: RawDocxCell[][] = []
  /** 머리 행 반복(w:trPr/w:tblHeader)으로 표시한 행 — rawRows 와 같은 차례. Word 는 첫 행부터 이어진 행만 되풀이한다 */
  const headerRows: boolean[] = []
  const gone: Array<[number, number]> = []
  let anyDeleted = false
  for (const tr of trElements) {
    const row: RawDocxCell[] = []
    // w:trPr/w:gridBefore — 행 앞에서 건너뛴 그리드 열 수. 안 읽으면 그리드가 왼쪽으로
    // 밀려 셀이 다른 열에 무음 오배치된다(병합·들여쓴 행에서 흔함).
    let col = 0
    const trPrEls = getChildElements(tr, "trPr")
    if (trPrEls.length > 0) {
      const gridBeforeEls = getChildElements(trPrEls[0], "gridBefore")
      if (gridBeforeEls.length > 0) {
        // 음수 gridBefore(기형 docx) 클램프 — colAddr=-1 로 첫 셀이 무음 탈락하던 것 방지
        col = Math.max(0, parseInt(getAttr(gridBeforeEls[0], "val") ?? "0", 10) || 0)
      }
    }
    const breaks = rowBreaks?.[rawRows.length]
    if (breaks) rowPages.push(page += breaks.before)
    let merging = false // 열려 있는 가로 병합 묶음(w:hMerge)이 있나
    for (const tc of getChildElements(tr, "tc")) {
      let colSpan = 1
      let vMerge: RawDocxCell["vMerge"] = null
      let joins = false
      const tcPrEls = getChildElements(tc, "tcPr")
      if (tcPrEls.length > 0) {
        const gridSpanEls = getChildElements(tcPrEls[0], "gridSpan")
        if (gridSpanEls.length > 0) {
          // 음수·0 은 1 로 (음수 gridSpan 이 뒤 칸 글을 지웠다. gridBefore 는 이미 막는다)
          colSpan = Math.max(1, parseInt(getAttr(gridSpanEls[0], "val") ?? "1", 10) || 1)
        }
        const vMergeEls = getChildElements(tcPrEls[0], "vMerge")
        if (vMergeEls.length > 0) {
          // val 없는 <w:vMerge/>는 계속 셀 (OOXML 기본값)
          vMerge = getAttr(vMergeEls[0], "val") === "restart" ? "restart" : "continue"
        }
        // 옛 가로 병합(w:hMerge, ECMA-376 4부 §14.4.13): 칸을 합치지 않고 줄 세워 두고 restart 로 시작, 그 뒤 값 없는(continue) 칸이 이어진다.
        // 이 속성이 없는 칸은 묶음을 닫는다. 종전엔 읽지 않아 병합한 머리 칸이 글 칸 하나와 빈칸으로 갈라졌다
        const hMerge = getChildElements(tcPrEls[0], "hMerge")[0]
        joins = merging && !!hMerge && getAttr(hMerge, "val") !== "restart"
        merging = !!hMerge && (joins || getAttr(hMerge, "val") === "restart")
        // 변경 추적으로 지운 칸(w:cellDel)은 글을 빼고 그 열은 바로 앞 칸이 차지한다. 뒤 칸은 제 열에 남는다(변경을 받아들이는 방법을 적은
        // Microsoft 문서 ee836138: 이어진 지운 칸들의 너비만큼 앞 칸의 gridSpan 을 늘린다). 행 맨 앞이면 빈자리로 둔다
        if (getChildElements(tcPrEls[0], "cellDel").length > 0) {
          const prev = row[row.length - 1]
          if (prev) { prev.colSpan += colSpan; prev.taken = (prev.taken ?? 0) + colSpan }
          else gone.push([col, col + colSpan])
          anyDeleted = true
          col += colSpan
          continue
        }
      } else merging = false
      // continue 셀도 텍스트를 수집한다 — 정상 Word는 빈 문단이지만 손상·타 생성기
      // docx는 내용이 있을 수 있고, 버리면 무음 소실 (리뷰 #18)
      const flow: IRBlock[] = []
      const at: Array<CellBreak | undefined> = []
      const inside = breaks?.cell === tc ? breaks.inside : 0
      const lines = collectCellText(tc, styles, numbering, footnotes, rels, 0, images, flow, inside ? { at, budget: paged!.budget } : undefined)
      const open = joins ? row[row.length - 1] : undefined
      if (open) {
        // 이어지는 칸은 시작 칸에 합친다. 보통 빈 문단이지만 글이 있으면 버리지 않는다(세로 병합과 같게). 쪽 표지가 든 행은 여기 오지 않는다
        open.colSpan += colSpan
        const more = lines.join("\n")
        if (more) open.text = open.text ? `${open.text}\n${more}` : more
        for (const b of flow) open.flow.push(b)
        col += colSpan
        continue
      }
      row.push({ col, colSpan, vMerge, text: lines.join("\n"), flow })
      if (inside) {
        const starts = [0]
        for (const l of lines) starts.push(starts[starts.length - 1] + l.length + 1)
        const cell = row[row.length - 1]
        const cuts = at.slice(-inside).flatMap(x => x ? [{ at: starts[x.line] + x.col, page: ++page }] : [])
        crossing.push({ cell, row: rawRows.length, text: cell.text, cuts: cuts.length === inside ? cuts : undefined })
      }
      col += colSpan
    }
    rawRows.push(row)
    headerRows.push(headerRows.at(-1) !== false && isOn(trPrEls[0], "tblHeader"))
  }
  if (anyDeleted) dropDeletedColumns(rawRows, gone)

  // 내용 있는 continue 셀 보존: 위쪽 시작 셀이 있으면 텍스트 합류, 없으면(restart
  // 없는 고아 continue) 일반 셀로 승격해 병합 흡수에서 제외
  // 열마다 위에서 가장 가까운 시작 칸을 기억하며 내려간다: 칸마다 위 행을 거슬러 찾으면 글 든 continue 칸이 많은 표가 제곱 시간이었다(4000행 20초)
  const lastStart = new Map<number, RawDocxCell>()
  for (let r = 0; r < rawRows.length; r++) {
    for (const cell of rawRows[r]) {
      if (cell.vMerge !== "continue") { lastStart.set(cell.col, cell); continue }
      if (!cell.text) continue
      const start = lastStart.get(cell.col)
      if (start) {
        start.text = start.text ? `${start.text}\n${cell.text}` : cell.text
        for (const b of cell.flow) start.flow.push(b)
        cell.text = ""
        cell.flow = []
      } else {
        cell.vMerge = null
        lastStart.set(cell.col, cell)
      }
    }
  }

  // vMerge 계속 셀은 같은 그리드 열의 시작 셀 rowSpan으로 흡수
  const cellRows: CellContext[][] = rawRows.map((row, r) =>
    row
      .filter(cell => cell.vMerge !== "continue")
      .map(cell => {
        let rowSpan = 1
        if (cell.vMerge === "restart") {
          for (let nr = r + 1; nr < rawRows.length; nr++) {
            if (!rawRows[nr].some(nc => nc.col === cell.col && nc.vMerge === "continue")) break
            rowSpan++
          }
        }
        return { text: cell.text, colSpan: cell.colSpan, rowSpan, colAddr: cell.col, rowAddr: r }
      })
  )

  // 문서 표 칸 예산(HWP·HWPX 와 같은 claimTableCells): 격자가 칸 수의 64배를 넘거나 문서 누계가 200만 칸을 넘는 표는 칸 글을 문단으로.
  // 종전엔 첫 행만 칸 200개이고 나머지 9,999행이 칸 하나인 표가 칸 10,200개로 200만 칸 격자를 깔았고 표마다 되풀이됐다(59KB 표 32개 RSS 2.85GB)
  const refused = budget?.refused ?? 0
  const table = buildTable(cellRows, { keepAnchoredEmptyCols: keepEmptyCols, budget })
  if (budget && budget.refused > refused) return refusedTableParagraphs(cellRows)
  if (table.rows === 0 || table.cols === 0) return []
  // Word 가 쪽마다 되풀이하는 머리 행의 칸은 머리 칸이다(HWPX tc header 와 같은 뜻)
  rawRows.forEach((row, r) => {
    if (!headerRows[r]) return
    for (const cell of row) {
      const target = cell.vMerge === "continue" ? undefined : table.cells[r]?.[cell.col]
      if (target) target.isHeader = true
    }
  })
  // 글상자·그림뿐인 첫 행은 파서가 매긴 표의 시작 쪽보다 앞 쪽에 있다. 표를 통째로 둔다
  if (paged && rowBreaks && table.rows === rowPages.length && rowPages[0] === paged.first) {
    // 머리 행은 쪽마다 다시 실리고, 칸 글을 가를 때마다 표를 다시 깔고 행이 하나씩 는다. 그 양이 예산을 넘는 표는 가르지 않는다
    const copies = page - paged.page
    const headText = blockTextLength({ type: "table", table: { ...table, cells: table.cells.slice(0, head) } })
    // 그림 설명은 칸 글에 없고 칸 blocks 로만 그려진다(아래 withAlt)
    const headAlt = rawRows.slice(0, head).flat().reduce((n, cell) => cell.flow.reduce((m, b) => m + (b.alt?.length ?? 0), n), 0)
    const splits = crossing.reduce((n, x) => n + (x.cuts?.length ?? 0), 0)
    // 자리는 칸 글이 모은 그대로일 때만 맞는다(같은 자리에 겹친 칸은 글이 합쳐진다)
    const marks = crossing.map(({ cell, row, text, cuts }) => ({ target: table.cells[row]?.[cell.col], text, cuts }))
    if (splits <= MAX_TABLE_SPLITS && marks.every(m => m.target?.text === m.text)
      && paged.budget.spend(copies * head * table.cols + splits * (table.rows + splits) * table.cols, copies * (headText + headAlt))
      && markPageCuts(marks, paged.budget)) {
      // 쪽별 마크다운(pages)이 표를 행이 놓인 쪽마다 가른다(HWP·HWPX 와 같다). Word 는 머리 행 반복 행을 이어진 쪽마다 다시 찍는다
      markRowPages(table, rowPages)
      markRepeatHeader(table)
      paged.approximate = false
    }
  }
  // 그림 설명은 칸 글(평문)에 실으면 기울임 표지가 글자가 된다: 설명 있는 그림이 든 칸만 칸 blocks(문단·그림 블록)로 그린다(HWPX 칸과 같은 꼴)
  if (images?.withAlt) {
    rawRows.forEach((row, r) => {
      for (const cell of row) {
        if (cell.vMerge === "continue" || !cell.flow.some(b => b.type === "image" && b.alt)) continue
        const target = table.cells[r]?.[cell.col]
        if (target && target.text === cell.text.trim()) target.blocks = cell.flow
      }
    })
  }
  return [{ type: "table", table }]
}

/** page: 쪽을 넘는 표가 시작하는 쪽(표 첫 글자 앞 표지를 세기 전), first: 첫 글자가 놓인 쪽. 행·칸 글이 놓인 쪽을 다 달았을 때만 approximate 를 끈다 */
export interface TablePages { page: number; first: number; approximate: boolean; budget: PageSplitBudget }

/** 글머리표(numFmt bullet) 항목: 번호 라벨이 없어 글에 표지가 붙지 않은 목록 블록 */
const bulletItems = new WeakSet<IRBlock>()

/** 목록 블록 → 그 문단의 목록 수준(w:ilvl, 0~MAX_LIST_LEVEL). 블록에는 수준 칸이 없어 본문 중첩(nestBulletItems)이 여기서 읽는다 */
const listLevels = new WeakMap<IRBlock, number>()
/** OOXML 목록 수준은 0~8. 더 큰 값은 8 로 묶는다: 수준이 하나씩 커지는 문서가 자식 사슬을 수만 단으로 만들어 마크다운·청크 재귀가 넘치지 않게 */
const MAX_LIST_LEVEL = 8

/**
 * 본문 블록열에서 글머리표 항목을 바로 앞의 더 낮은 수준 목록 항목의 children 으로 옮긴다(ODT·PPTX 하위 목록과 같은 꼴 — 마크다운이 들여 쓴다).
 * 번호 항목은 옮기지 않는다. 목록이 아닌 블록을 만나면 중첩을 끊는다. 쪽 범위로 거른 뒤에 불러야 걸러지는 블록이 자식 안에 숨지 않는다.
 * 자식에 목록 표지 "-" 를 단다: 한 줄 자식 경로는 각주(footnoteText)를 버리지만 표지 목록 경로(listToMarkdown)는 싣는다
 */
export function nestBulletItems(blocks: IRBlock[]): void {
  const top: IRBlock[] = []
  // 지금 열린 항목들: 수준이 오르는 사슬(맨 뒤가 바로 앞 항목)
  let open: Array<{ block: IRBlock; level: number }> = []
  for (const block of blocks) {
    const level = listLevels.get(block)
    if (level === undefined) { top.push(block); open = []; continue }
    while (open.length && open[open.length - 1].level >= level) open.pop()
    const parent = open[open.length - 1]?.block
    if (parent && bulletItems.has(block)) {
      block.listMarker = "-"
      parent.children ??= []
      parent.children.push(block)
      open.push({ block, level })
    } else {
      // 옮기지 않은 항목은 맨 위에 남는다: 뒤 항목이 그 앞 부모의 자식으로 끼어 순서가 바뀌지 않게 사슬을 이 항목 하나로 다시 시작
      top.push(block)
      open = [{ block, level }]
    }
  }
  blocks.length = 0
  for (const b of top) blocks.push(b)
}

/** 칸 글 한 줄: 글머리표 항목은 본문 목록과 같은 "- " 를 앞에 둔다(번호 항목은 라벨이 이미 글 앞에 있다).
 *  칸은 평문이라 목록 블록의 표지가 빠져 글머리표 항목이 보통 문단과 구별되지 않았다.
 *  각주는 HWPX 와 같은 꼴 "(주: …)" 로 글 뒤에 (글만 담아 각주가 경고 없이 빠졌다). 글도 각주도 없으면 빈 글 */
function cellItemText(block: IRBlock | null): string {
  if (!block) return ""
  const text = bulletItems.has(block) ? `- ${block.text}` : block.text ?? ""
  return block.footnoteText ? `${text} (주: ${block.footnoteText})`.trim() : text
}

/** 셀 내용 수집 — 문단 + 셀 안 중첩 표 텍스트 평탄화 (hml과 동일 규약, 문서 순서 유지).
 *  breaks: 쪽 표지마다 뒤 쪽 글이 시작하는 줄 자리를 at 에 담는다. flow 는 줄마다 하나씩 쌓여 그 길이가 줄 수다 */
function collectCellText(
  tc: Element,
  styles: Map<string, StyleInfo>,
  numbering: Map<string, Map<number, NumberingInfo>>,
  footnotes: Map<string, string>,
  rels: Map<string, string>,
  depth: number,
  images?: CellImages,
  flow?: IRBlock[],
  breaks?: { at: Array<CellBreak | undefined>; budget: PageSplitBudget },
): string[] {
  const parts: string[] = []
  const line = (text: string) => { parts.push(text); flow?.push({ type: "paragraph", text }) }
  // 칸 안 그림은 그 문단 글 뒤에 칸 글 줄 "![image](이름)" 으로(HWPX·ODT 칸과 같은 꼴). 종전엔 문서 끝 참조로 가서 어느 칸의 그림인지 잃었다
  const pictures = (p: Element) => {
    if (!images || images.imageMap.size === 0) return
    const found: IRBlock[] = []
    emitParagraphImages(p, images.imageMap, images.linked, found, undefined, images.withAlt)
    for (const b of found) { parts.push(`![image](${b.text})`); flow?.push(b) }
  }
  // 더 깊은 표는 읽지 않는다: 그 자리에 생략 표시를 남긴다 (글이 경고 없이 빠졌다)
  if (depth > 20) { line("…(표 중첩이 깊어 생략)"); return parts }
  for (const el of effectiveChildElements(tc)) {
    if (matchesLocal(el, "p")) {
      const first = flow?.length ?? 0
      const block = parseParagraph(el, styles, numbering, footnotes, rels)
      const text = cellItemText(block)
      if (block?.text) line(text)
      pictures(el)
      if (text && !block?.text) line(text)
      for (const tp of collectTextboxParagraphs(el)) {
        const boxed = cellItemText(parseParagraph(tp, styles, numbering, footnotes, rels))
        if (boxed) line(boxed)
        pictures(tp)
      }
      if (breaks) for (const x of cellParagraphBreaks(el, block?.text ? text : "", first, footnotes, rels, breaks.budget)) breaks.at.push(x)
    } else if (matchesLocal(el, "tbl")) {
      for (const tr of getChildElements(el, "tr")) {
        for (const nestedTc of getChildElements(tr, "tc")) {
          for (const t of collectCellText(nestedTc, styles, numbering, footnotes, rels, depth + 1, images, flow)) parts.push(t)
        }
      }
    }
  }
  return parts
}
