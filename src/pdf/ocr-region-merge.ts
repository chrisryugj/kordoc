import type { BoundingBox, IRBlock, IRCell, IRTable } from "../types.js"
import { FRAME_READING_UNITS, recordFrameReadingUnit } from "./frame-cell-blocks.js"
import { IMAGE_CELL_BOXES, IMAGE_CELLS } from "./table-meta.js"
import { maxOf, minOf } from "./large-arrays.js"

export interface ImageRegion { x1: number; y1: number; x2: number; y2: number }

/** 세로 괘선이 없는 그림 영역(원그래프 범례·차트 눈금)에서 OCR 글 정렬만으로 묶은 표 — 표로 받지 않고 행 문단으로 (pdf-ocr 가 적는다) */
export const UNRULED_REGION_TABLES = new WeakSet<IRBlock>()

/** 폭이나 높이가 0 으로 반올림된 상자에도 넓이를 조금 준다 — 넓이 0 은 어느 영역과도 80% 겹치고 어느 원문과도 겹치지 않는 것이 된다 */
const solid = (b: BoundingBox) => ({ ...b, width: b.width || 0.01, height: b.height || 0.01 })
const edges = (b: BoundingBox): ImageRegion => ({ x1: b.x, y1: b.y, x2: b.x + solid(b).width, y2: b.y + solid(b).height })
const overlap = (a: ImageRegion, b: ImageRegion) =>
  Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1))

/** OCR 블록 하나를 재기 쉽게 편 것: 네 변, 폭·높이, 다듬은 글과 그 안 글자·숫자 수 */
const measure = (block: IRBlock) => {
  const { width: w, height: h } = solid(block.bbox!), text = block.text?.trim() ?? ""
  return { ...edges(block.bbox!), w, h, block, text, letters: text.replace(/[^\p{L}\p{N}]/gu, "").length }
}
type Piece = ReturnType<typeof measure>

const NUMERIC = /^[\s.,%+−-]*\d[\d\s.,%+−-]*$/
const rowTexts = (t: IRTable) => t.cells.map(row => row.map(c => c.text.trim()).filter(Boolean).join(" "))
const blockText = (b: IRBlock) => b.table ? rowTexts(b.table).join("\n") : b.text ?? ""
/** 같은 글이 같은 자리(넓이 80% 넘게)에 이미 있나 — 두 번 그린 그림은 영역도 둘이라 같은 글이 영역마다 하나씩 온다 */
const hasTwin = (block: IRBlock, others: IRBlock[]) => {
  const b = solid(block.bbox!)
  return others.some(o => blockText(o) === blockText(block) && overlap(edges(o.bbox!), edges(b)) > b.width * b.height * 0.8)
}

/** Add OCR evidence only inside image regions with no PDF text layer. */
export function mergeOcrImageRegions(
  blocks: IRBlock[], page: number, regions: ImageRegion[], ocrBlocks: IRBlock[],
): number {
  let added = 0
  const inCells: IRBlock[] = [], read: IRBlock[] = []
  for (const b of ocrBlocks) if (b.bbox?.page === page && !hasTwin(b, read)) read.push(b)
  const all = read.map(measure)
  for (const region of regions) {
    const pieces = all.filter(p => overlap(p, region) >= p.w * p.h * 0.8), paragraphs = pieces.filter(p => p.block.type === "paragraph")
    const small = paragraphs.filter(p => p.h <= 24), labels = small.filter(p => p.letters >= 2), axisFragments = rotatedAxisFragments(small)
    const selected = new Set(pieces.flatMap((p): IRBlock[] => {
      const { block, block: { table: t, pageNumber } } = p
      // 그림 속 글(차트 축·범례·로고 글) — 텍스트층이 없는 그림 영역의 OCR 문단
      if (!t) return block.type === "paragraph" && (p.letters >= 2 || !axisFragments.has(p) && (supportedDiagramLabel(p, labels, region) || axisTick(p, paragraphs))) ? [block] : []
      // 원그래프 범례가 머리 있는 표로 받아들여졌다(ODL 124·140) — 그림 속 진짜 표(110 점도 표·122 실험 표)는 영역 안 세로 괘선 5·8개, 범례는 0개
      if (!UNRULED_REGION_TABLES.has(block) && isFigureTable(t)) return [block]
      // 표 모양이 아닌 OCR 표(머리 행 없는 화면 캡처 글줄 — ODL 072 유튜브 채널)는 버리지 않고 행마다 문단으로 — 그림 속 문단과 같은 대우
      const height = p.h / t.rows
      return rowTexts(t).flatMap((text, r) => /[\p{L}\p{N}]{2}/u.test(text) ? [{ type: "paragraph", pageNumber, text, bbox: { ...block.bbox!, y: p.y1 + height * (t.rows - 1 - r), height } }] : [])
    }))
    // 원문 겹침은 이 영역을 넣기 전 블록(텍스트층 + 앞 영역)과만 잰다 — 같은 영역에서 방금 넣은 이웃 OCR 줄과 상자가 겹친다고
    // 다음 줄을 버리면 글이 사라졌다(ODL 102 "342 334"). 겹치는 두 그림 영역이 같은 글을 두 번 넣는 것은 그대로 막는다
    const native = blocks.filter(b => b.pageNumber === page && b.bbox && b.type !== "image").map(b => edges(b.bbox!))
    const seen = new Set<IRBlock>(), placedHere = new Set<IRBlock>()
    for (const block of selected) {
      if (seen.has(block)) continue
      const frame = FRAME_READING_UNITS.get(block)
      const source = frame?.blocks.every(member => selected.has(member)) ? frame.blocks : [block]
      const available = source.filter(member => {
        seen.add(member)
        // 표 칸 안 그림의 글은 표와 겹친다고 버리지 않고 그 칸에 넣는다 — 레이아웃 표 칸에 든 차트(#225).
        // HWP·HWPX 칸 안 그림 글(#143)과 같은 자리. 겹친 두 영역에 든 글도 칸에 한 번만
        const b = solid(member.bbox!), cell = imageCellAt(blocks, page, b)
        if (cell && !hasTwin(member, inCells)) { addToCell(cell, { ...member, style: undefined, bbox: undefined }); inCells.push(member); added++ }
        return !cell && !native.some(e => overlap(e, edges(b)) > b.width * b.height * 0.2)
      })
      // A partial accepted or native-covered frame cannot reintroduce omitted text.
      const whole = frame && source === frame.blocks && available.length === source.length
      for (const unit of whole ? [available] : available.map(member => [member])) {
        // Source frame bounds keep later axis labels outside the whole legend,
        // including when the frame's paragraphs were already placed by this pass.
        const b = whole ? frame.bbox : unit[0].bbox!
        const index = blocks.findIndex(existing => {
          const e = FRAME_READING_UNITS.get(existing)?.bbox ?? existing.bbox
          if (existing.pageNumber !== page || !e) return false
          // 이 영역에서 방금 넣은 같은 줄 조각(세로 중심이 낮은 쪽 높이의 0.25 안)과는 왼→오 — 아래 끝만 보면 XY-Cut 이 가른 눈금 행 조각이
          // 처리 순서대로 이어져 "5 6 7 8 9 / 0 / 1 …" 이 됐다(ODL 128, 어긋남 0). 범례 라벨과 먼 축 눈금(0.33~0.42, 057)은 위→아래 그대로
          if (placedHere.has(existing) && Math.abs(e.y + e.height / 2 - b.y - b.height / 2) <= Math.min(e.height, b.height) * 0.25) return e.x > b.x
          return e.y < b.y || e.y < region.y2 && e.y + e.height > region.y1 && e.x >= region.x2 - 1
        })
        // OCR image text is not typographic heading evidence.
        const placed = unit.map(member => member.table ? member : { ...member, style: undefined })
        if (whole) recordFrameReadingUnit(placed, b)
        // 뒤에 올 글이 그 쪽에 없으면 다음 쪽 앞에 — 문서 끝에 붙이면 뒤 쪽들 다음에 읽힌다
        const next = blocks.findIndex(b => (b.pageNumber ?? 0) > page)
        blocks.splice(index >= 0 ? index : next < 0 ? blocks.length : next, 0, ...placed)
        for (const member of placed) placedHere.add(member)
        added += placed.length
      }
    }
  }
  return added
}

/** 상자 가운데가 든 그림 칸 — 쪽의 표와 그 칸 안 중첩 표에서 찾는다. 칸 사각형은 표를 만들 때 남긴 것(IMAGE_CELL_BOXES)만 쓴다 */
function imageCellAt(blocks: IRBlock[], page: number, b: BoundingBox, depth = 0): IRCell | undefined {
  const cx = b.x + b.width / 2, cy = b.y + b.height / 2
  for (const { table, pageNumber = page } of blocks) for (const cell of pageNumber === page && table?.cells.flat() || []) {
    const box = IMAGE_CELL_BOXES.get(cell), hit = box && IMAGE_CELLS.has(cell) && cx > box.x1 && cx < box.x2 && cy > box.y1 && cy < box.y2
    const found = hit ? cell : cell.blocks && depth < 8 ? imageCellAt(cell.blocks, page, b, depth + 1) : undefined
    if (found) return found
  }
}

/** 칸 blocks 끝에 붙이고 text(blocks 의 평탄화 글)를 맞춘다. blocks 없이 글만 있던 칸은 그 글을 첫 문단으로 남긴다 */
function addToCell(cell: IRCell, block: IRBlock): void {
  const had: IRBlock[] = cell.blocks?.length || !cell.text.trim() ? cell.blocks ?? [] : [{ type: "paragraph", text: cell.text }]
  cell.blocks = [...had, block]
  cell.text = [cell.text, blockText(block)].filter(t => t.trim()).join("\n")
}

/** 그림 속 진짜 표: 머리 행 칸 3/4 이상이 이름표이고 아래에 두 칸 넘게 찬 행이 있거나, 숫자가 많은 여섯 줄 넘는 한 칸 */
function isFigureTable({ rows, cols, cells }: IRTable): boolean {
  const filled = (row: IRCell[]) => row.filter(c => c.text.trim()).length
  if (rows * cols < 2) return cells.flat().some(({ text }) => text.split("\n").length > 5 && text.replace(/\D/g, "").length >= text.length * 0.25)
  return cells[0].filter(c => /[A-Za-z가-힣][^]*[A-Za-z가-힣]/.test(c.text)).length >= cols * 0.75 && cells.slice(1).some(row => filled(row) > 1) &&
    // 행 절반 이상이 전폭 한 칸에 든 글 한 덩이면 표가 아니라 선 위에 놓인 글이다 — 격자 도로 지도의 길 이름(ODL 098: 10행 중 6행).
    // ODL 그림 영역 OCR 표 16개 중 이 꼴은 그 하나, 그림 속 진짜 표(110·122)는 0행
    cells.filter(row => filled(row) === 1 && row.some(c => c.colSpan === cols)).length * 2 < rows
}

/** 숫자 한 글자 라벨이 차트 눈금인지 — 같은 행(가로 축: 세로 중심이 작은 쪽 높이의 0.35 안)이나 오른끝을 맞춘 열(세로 축)에 숫자 라벨이
 *  둘 이상 더 있으면 눈금이다. 한 글자라 잡음으로 버리면 1~6·0~8 처럼 한 자리 눈금이 통째로 빠졌다(ODL 027). 눈금 열 옆 회전 축 이름 조각은
 *  숫자가 아니거나(a·t·S) 숫자 열과 오른끝이 어긋나 받지 않는다 */
function axisTick(p: Piece, paragraphs: Piece[]): boolean {
  const peers = paragraphs.filter(o => o !== p && NUMERIC.test(o.text) && Math.max(o.h, p.h) <= Math.min(o.h, p.h) * 2)
  return /^\d$/.test(p.text) && (peers.filter(o => Math.abs(o.y1 + o.h / 2 - (p.y1 + p.h / 2)) <= Math.min(o.h, p.h) * 0.35).length >= 2 ||
    peers.filter(o => Math.abs(o.x2 - p.x2) <= Math.max(o.h, p.h) * 0.5).length >= 2)
}

/** A small one-character node label can be meaningful inside a numeric diagram.
 * Require several stronger labels, a word, two numeric rows and nearby aligned
 * labels both above and below; isolated OCR specks still have no such context. */
function supportedDiagramLabel(p: Piece, labels: Piece[], region: ImageRegion): boolean {
  const near = (gap: (label: Piece) => number) => labels.some(l => {
    const em = Math.max(p.h, l.h)
    return p.x2 >= l.x1 - em * 2 && p.x1 <= l.x2 + em * 2 && gap(l) >= 0 && gap(l) <= em * 4
  })
  return /^[\p{L}\p{N}]$/u.test(p.text) && p.h >= 4 && p.w >= 1 && p.w <= p.h * 2 &&
    p.x1 >= region.x1 && p.y1 >= region.y1 && p.x2 <= region.x2 && p.y2 <= region.y2 &&
    p.w * p.h <= (region.x2 - region.x1) * (region.y2 - region.y1) * 0.005 &&
    labels.some(l => /\p{L}{3}/u.test(l.text)) && labels.filter(l => !/\p{L}/u.test(l.text)).length > 1 &&
    near(l => l.y1 - p.y2) && near(l => p.y1 - l.y2)
}

/** Rotated axis words can become a tight vertical stack of OCR fragments.
 * Require both a right-aligned numeric tick column and adjacent letter fragments
 * within six tick heights to its left; unrelated diagram nodes retain their context. */
function rotatedAxisFragments(small: Piece[]): Set<Piece> {
  const axes: Piece[][] = []
  for (const p of small) {
    if (!NUMERIC.test(p.text) || p.w > p.h * 6) continue
    const axis = axes.find(([a]) => Math.abs(a.x2 - p.x1 - p.w) <= Math.max(a.h, p.h) * 0.5)
    if (axis) axis.push(p)
    else axes.push([p])
  }
  const aligned = (a: Piece, b: Piece) => Math.min(Math.abs(a.x1 - b.x1), Math.abs(a.x2 - b.x1 - b.w)) <= Math.max(a.h, b.h) * 0.5
  return new Set(axes.flatMap(axis => {
    const bottom = minOf(axis.map(a => a.y1)), top = maxOf(axis.map(a => a.y2)), em = maxOf(axis.map(a => a.h)), right = axis[0].x2
    if (axis.length < 3 || top - bottom < em * 6) return []
    const beside = small.filter(p => p.y1 >= bottom && p.y2 <= top && p.x2 >= right - em * 6 && p.x2 <= right - Math.max(em, p.h))
    const left = beside.filter(p => /\p{Script=Latin}/u.test(p.text) && p.letters <= 3 && p.w <= p.h * 3)
    const stack = left.filter(a => left.some(b => {
      const gap = Math.max(a.y1, b.y1) - Math.min(a.y2, b.y2)
      return a !== b && aligned(a, b) && gap >= -Math.min(a.h, b.h) * 0.5 && gap <= Math.max(a.h, b.h)
    }))
    return stack.length > 1 ? beside.filter(p => stack.some(s => aligned(s, p))) : []
  }))
}
