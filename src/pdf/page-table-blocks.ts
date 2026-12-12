/**
 * 쪽 블록 만들기의 표 블록 도우미(page-blocks.ts 에서 나눔): 패널 옆 본문 판정, 문단 번호 붙이기,
 * 클러스터 표·차트 블록, 이웃 표 블록 합치기(쌓인 클립 행·나란한 표·되풀이 제목)
 */

import type { IRBlock, IRTable, BoundingBox } from "../types.js"
import type { LineSegment } from "./line-detector.js"
import type { ClusterTableResult } from "./cluster-detector.js"
import { type NormItem, dominantStyle, groupByY, mergeLineSimple } from "./text-line.js"
import { CLIP_TABLES, CONT_PARTS, EMPTY_PARTS, TABLE_COLXS } from "./table-meta.js"
import { isChartTable, isExamLayoutTable, isFormulaTable, isTableOfContents, tocBlock } from "./table-roles.js"

/**
 * 패널 왼쪽 본문 단인가 — 패널 왼쪽 줄들, 패널 아래로 이어진 줄은 폭이 넓어도 같은 단이다. 옆에서 시작해 패널 아래로
 * 내려오며 넓어진 문단(끝줄만 패널 밑으로 삐져나감)도 밑변이 패널 밑이면 같은 단이다 (ODL 157)
 */
export function isProseBesidePanel(unit: IRBlock[], box: { x: number; y: number; width: number; height: number }): boolean {
  const beside = (b: IRBlock) => !!b.bbox && b.bbox.x + b.bbox.width <= box.x - 3 &&
    b.bbox.y + b.bbox.height >= box.y && b.bbox.y <= box.y + box.height
  return unit.some(beside) && unit.every(b => beside(b) || (!!b.bbox && b.bbox.y < box.y))
}

/** 사이드바 패널 글 — 순서 정렬이 패널을 한 덩이로 옮긴 뒤 서체 런으로 편다 (panelBlocks) */
export const SIDEBAR_ITEMS = new WeakMap<IRBlock, NormItem[]>()

/** 무괘선 표 후보를 역할대로 낸다 — 목차는 "항목 쪽번호" 줄, 차트는 영역 안 위→아래 줄 글, 나머지는 표 */
/**
 * 특허 명세서 문단 번호 — 왼쪽 여백의 "[0230]" 은 같은 줄 오른쪽 문단 첫 줄에 붙인다. 따로 두면 번호 열이 군집 표의 첫 열이 되거나(KoOCR 특허
 * 85쪽 중 21쪽이 "[0230] | 문단" 표) 단 나누기에서 한 단으로 떨어져 번호가 문단 뒤에 몰렸다. 같은 줄(기준선 글자 크기 절반 안)·틈 글자 크기 6배 안만(특허 공보 번호 열 틈 3.5배)
 */
export function attachParagraphNumbers(items: NormItem[]): NormItem[] {
  const nums = items.filter(it => /^\[\d{3,5}\]$/.test(it.text.trim()))
  if (!nums.length) return items
  const drop = new Set<NormItem>()
  for (const n of nums) {
    let next: NormItem | null = null
    for (const it of items) {
      if (it === n || drop.has(it) || Math.abs(it.y - n.y) > n.fontSize * 0.5 || it.x < n.x + n.w) continue
      if (it.x - (n.x + n.w) > n.fontSize * 6) continue
      if (!next || it.x < next.x) next = it
    }
    if (!next || nums.includes(next)) continue
    next.text = n.text.trim() + " " + next.text
    next.w = next.x + next.w - n.x
    next.x = n.x
    drop.add(n)
  }
  return drop.size ? items.filter(it => !drop.has(it)) : items
}

export function clusterTableBlock(cr: ClusterTableResult, source: NormItem[], pageNum: number, horizontals: LineSegment[] = []): IRBlock {
  // 목차 역할은 괘선 증거가 없는 후보에만 — 폭 대부분을 가로지르는 괘선이 행을 가르는 목차는 원문에서도 표다(한컴 목차 표를 OCR 로 읽은 쪽).
  // 라벨 밑 짧은 밑줄은 증거가 아니다. 괘선이 행 절반도 못 가르면 장 제목 밑줄이다(교육청 학교 매뉴얼 목차: 장마다 제목 밑 색 괘선 하나 —
  // 16행 목차가 3열 표로 남았다)
  const b = cr.bbox
  const rules = horizontals.filter(h => h.y1 > b.y && h.y1 < b.y + b.height &&
    Math.min(h.x2, b.x + b.width) - Math.max(h.x1, b.x) >= b.width * 0.6).length
  const ruled = rules >= 3 && rules >= (cr.table.rows - 1) * 0.5
  if (!ruled && isTableOfContents(cr.table)) return tocBlock(cr.table, pageNum, cr.bbox, dominantStyle(source))
  if (isChartTable(cr.table, source.length > 0 && source.every(it => it.fontName === "ocr"))) return chartBlock(source, pageNum, cr.bbox)
  if (isFormulaTable(cr.table)) return chartBlock(source, pageNum, cr.bbox)
  // 시험지 선택지·수식 배치는 줄 글 — 줄 경계는 남긴다("① $1$ ② $2$ ③ $3$" / "④ $4$ ⑤ $5$")
  if (isExamLayoutTable(cr.table)) return { ...chartBlock(source, pageNum, cr.bbox), text: groupByY(source).map(line => mergeLineSimple(line).trim()).filter(Boolean).join("\n") }
  return { type: "table", table: cr.table, pageNumber: pageNum, bbox: cr.bbox }
}

export function chartBlock(source: NormItem[], pageNum: number, bbox: BoundingBox): IRBlock {
  // 값만 있는 줄이 쪽번호 줄 제거(cleanPdfText)에 지워지지 않게 한 문단 글로 잇는다 — 위→아래 줄 순서는 그대로
  const text = groupByY(source).map(line => mergeLineSimple(line).replace(/\s+/g, " ").trim()).filter(Boolean).join(" ")
  return { type: "paragraph", text, pageNumber: pageNum, bbox, style: dominantStyle(source) }
}

/** 같은 열 수의 연속 테이블 블록을 하나로 합침 — 선 기반 그리드 파편 재조립용. 클립 표는 변을 공유하지 않는
 *  별개 표라 합치지 않는다(행정업무운영 편람 Q&A 상자 두 개가 4×1 로 뭉개지고 안쪽 6×5 표가 사라지던 것) */
/** 행마다 클립 격자를 따로 깐 표를 이어 만든 표 */
const STACKED_ROWS = new WeakSet<IRTable>()

/** 같은 쪽에서 1행 클립 표들이 셀 간격 수준의 틈으로 열 경계가 모두 같게 이어지면 한 표의 행이다.
 *  여러 행을 가진 클립 표끼리는 잇지 않는다 — 한컴 PDF 는 열 경계가 같은 별개 표를 좁은 틈으로 쌓는다(행정업무운영 편람 −40표 실측) */
function isStackedClipRow(upper: IRTable, ub: BoundingBox, lower: IRTable, lb: BoundingBox): boolean {
  if (!CLIP_TABLES.has(upper) || !CLIP_TABLES.has(lower) || upper.cols < 2 || upper.cols !== lower.cols ||
      lower.rows !== 1 || !STACKED_ROWS.has(upper) && upper.rows !== 1 ||
      CONT_PARTS.has(upper) || CONT_PARTS.has(lower) || EMPTY_PARTS.has(upper) || EMPTY_PARTS.has(lower) ||
      ub.page !== lb.page) return false
  const ux = TABLE_COLXS.get(upper), lx = TABLE_COLXS.get(lower)
  if (!ux || !lx || ux.length !== lx.length || ux.some((x, i) => Math.abs(x - lx[i]) > 1)) return false
  const gap = ub.y - (lb.y + lb.height)
  return gap >= -1 && gap <= Math.min(12, Math.min(ub.height, lb.height) * 0.5)
}

export function mergeAdjacentTableBlocks(blocks: IRBlock[]): IRBlock[] {
  if (blocks.length <= 1) return blocks
  const result: IRBlock[] = [blocks[0]]
  for (let i = 1; i < blocks.length; i++) {
    const prev = result[result.length - 1]
    const curr = blocks[i]
    const clipRows = prev.type === "table" && curr.type === "table" && prev.table && curr.table &&
      prev.bbox && curr.bbox && isStackedClipRow(prev.table, prev.bbox, curr.table, curr.bbox)
    if (clipRows) {
      // 행마다 클립 격자를 따로 깐 표(셀 간격만 둔 틈·열 경계 동일)는 한 표의 행들이다
      const merged: IRTable = { rows: prev.table!.rows + curr.table!.rows, cols: prev.table!.cols,
        cells: [...prev.table!.cells, ...curr.table!.cells], hasHeader: prev.table!.hasHeader }
      CLIP_TABLES.add(merged)
      STACKED_ROWS.add(merged)
      TABLE_COLXS.set(merged, TABLE_COLXS.get(prev.table!)!)
      const pb = prev.bbox!, cb = curr.bbox!
      result[result.length - 1] = { ...prev, table: merged,
        bbox: { ...pb, y: cb.y, height: pb.y + pb.height - cb.y } }
    } else if (prev.type === "table" && curr.type === "table" && prev.table && curr.table &&
        prev.table.cols === curr.table.cols && prev.table.renderAsTable === curr.table.renderAsTable &&
        !CLIP_TABLES.has(prev.table) && !CLIP_TABLES.has(curr.table) && !separateRepeatedHeadings(prev, curr) && !sideBySide(prev, curr)) {
      // 합치기: prev의 cells에 curr의 cells 추가
      const merged: IRTable = {
        rows: prev.table.rows + curr.table.rows,
        cols: prev.table.cols,
        cells: [...prev.table.cells, ...curr.table.cells],
        hasHeader: prev.table.hasHeader,
        ...(prev.table.renderAsTable ? { renderAsTable: true } : {}),
      }
      result[result.length - 1] = { ...prev, table: merged }
    } else {
      result.push(curr)
    }
  }
  return result
}

/** 좌우로 나란히 놓인 두 표(가로 범위가 안 겹치고 세로로 절반 넘게 겹침)는 행으로 잇지 않는다 — 읽기 순서로 연달아 와도
 *  오른쪽 표가 왼쪽 표 아래 행으로 쌓였다(지역별 혼인 건수 두 표·소관부처 목록 두 표, 스캔 쪽) */
function sideBySide(a: IRBlock, b: IRBlock): boolean {
  const ab = a.bbox, bb = b.bbox
  if (!ab || !bb || ab.page !== bb.page) return false
  const xOverlap = Math.min(ab.x + ab.width, bb.x + bb.width) - Math.max(ab.x, bb.x)
  const yOverlap = Math.min(ab.y + ab.height, bb.y + bb.height) - Math.max(ab.y, bb.y)
  return xOverlap <= 1 && yOverlap > Math.min(ab.height, bb.height) * 0.5
}

/** 같은 쪽에서 간격을 두고 자기 머리행을 다시 시작한 표는 독립 표다. 붙은 한 격자와 머리 없는 파편은 그대로 잇는다. */
function separateRepeatedHeadings(upper: IRBlock, lower: IRBlock): boolean {
  const u = upper.table!, d = lower.table!, ub = upper.bbox, db = lower.bbox
  if (!ub || !db || ub.page !== db.page || u.rows < 2 || d.rows < 2 || !u.hasHeader || !d.hasHeader ||
      ub.y - (db.y + db.height) <= 1 || Math.abs(ub.x - db.x) > 1 || Math.abs(ub.width - db.width) > 1) return false
  const a = u.cells[0], b = d.cells[0], norm = (text: string) => text.replace(/<\/?u>|~~|\s+/g, "")
  return a.filter(cell => norm(cell.text)).length >= 2 && a.length === b.length && a.every((cell, c) =>
    cell.colSpan === b[c].colSpan && cell.rowSpan === b[c].rowSpan && norm(cell.text) === norm(b[c].text))
}
