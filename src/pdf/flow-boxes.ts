/** Keep connected closed boxes together when sorting a horizontal procedure band. */
import type { IRBlock, IRTable } from "../types.js"
import type { TableGrid, LineSegment } from "./line-types.js"
import type { ImageRegion } from "./image-regions.js"
import { ImageKind } from "./ops.js"
import { smallVisibleImagePaints, resolveImagePixels, type PageObjects, type Pixels } from "./image-bullets.js"
import { maxOf, minOf } from "./large-arrays.js"

const contains = (outer: ImageRegion, inner: ImageRegion, tolerance = 1) =>
  inner.x1 >= outer.x1 - tolerance && inner.x2 <= outer.x2 + tolerance &&
  inner.y1 >= outer.y1 - tolerance && inner.y2 <= outer.y2 + tolerance

function closed(grid: TableGrid, hs: LineSegment[], vs: LineSegment[]): boolean {
  const b = grid.bbox
  return [b.y1, b.y2].every(y => hs.some(h => Math.abs(h.y1 - y) <= 1 && h.x1 <= b.x1 + 1 && h.x2 >= b.x2 - 1)) &&
    [b.x1, b.x2].every(x => vs.some(v => Math.abs(v.x1 - x) <= 1 && v.y1 <= b.y1 + 1 && v.y2 >= b.y2 - 1))
}

/** OCR 이 글자로 읽은 오른쪽 화살표: 그림 화살표가 없는 래스터 쪽에서 상자를 잇는 증거로 쓴다 */
const ARROW_TEXT = /^[→➔➜➝➞➡⇒⇨]$/

/** Only four or more closed, equal-height boxes connected by matching small central images.
 * Each connector must already have verified right-pointing pixel evidence.
 * 글자 화살표(arrows)는 인식기가 낸 잉크 상자라 크기(정수 좌표라 4·5pt 로 흔들린다) 대신 자리로 본다: 두 상자 틈 안, 틈 가운데, 상자 높이 가운데 */
function flowBands(
  grids: TableGrid[], hs: LineSegment[], vs: LineSegment[], images: ImageRegion[], arrows: ImageRegion[],
): { row: TableGrid[]; connectors: ImageRegion[] }[] {
  const candidates = grids.filter(g => g.bbox.y2 - g.bbox.y1 >= 30 && closed(g, hs, vs) &&
    !grids.some(other => other !== g && contains(other.bbox, g.bbox, 0) &&
      (other.bbox.x2 - other.bbox.x1) * (other.bbox.y2 - other.bbox.y1) >
      (g.bbox.x2 - g.bbox.x1) * (g.bbox.y2 - g.bbox.y1) + 1))
  const bands: { row: TableGrid[]; connectors: ImageRegion[] }[] = [], visited = new Set<TableGrid>()
  for (const first of candidates) {
    if (visited.has(first)) continue
    const row = candidates.filter(g => Math.abs(g.bbox.y1 - first.bbox.y1) <= 1 && Math.abs(g.bbox.y2 - first.bbox.y2) <= 1)
      .sort((a, b) => a.bbox.x1 - b.bbox.x1)
    row.forEach(g => visited.add(g))
    if (row.length < 4 || row.filter(g => g.rowYs.length === 2 && g.colXs.length === 2).length < 3) continue
    const connectors: ImageRegion[] = []
    for (let i = 1; i < row.length; i++) {
      const left = row[i - 1].bbox, right = row[i].bbox, gap = right.x1 - left.x2
      if (gap < 4 || gap > Math.min(left.x2 - left.x1, right.x2 - right.x1) * 0.6) break
      const centerX = (left.x2 + right.x1) / 2, centerY = (left.y1 + left.y2) / 2
      const connector = images.find(p => {
        const w = p.x2 - p.x1, h = p.y2 - p.y1
        return p.x1 >= left.x2 && p.x2 <= right.x1 && w >= gap * 0.4 && w <= gap * 0.9 &&
          h >= 3 && h <= (left.y2 - left.y1) * 0.2 && w / h >= 0.8 && w / h <= 1.6 &&
          Math.abs((p.x1 + p.x2) / 2 - centerX) <= gap * 0.15 &&
          Math.abs((p.y1 + p.y2) / 2 - centerY) <= (left.y2 - left.y1) * 0.1
      }) ?? arrows.find(p => p.x1 >= left.x2 && p.x2 <= right.x1 && p.y2 - p.y1 <= (left.y2 - left.y1) * 0.4 &&
        Math.abs((p.x1 + p.x2) / 2 - centerX) <= gap * 0.25 &&
        Math.abs((p.y1 + p.y2) / 2 - centerY) <= (left.y2 - left.y1) * 0.15)
      if (!connector) break
      connectors.push(connector)
    }
    const drawn = connectors.filter(p => images.includes(p))
    if (connectors.length !== row.length - 1 || drawn.some(p =>
      Math.abs((p.x2 - p.x1) - (drawn[0].x2 - drawn[0].x1)) > (drawn[0].x2 - drawn[0].x1) * 0.2 ||
      Math.abs((p.y2 - p.y1) - (drawn[0].y2 - drawn[0].y1)) > (drawn[0].y2 - drawn[0].y1) * 0.2)) continue
    bands.push({ row, connectors })
  }
  return bands
}

/**
 * OCR 쪽의 처리 절차 띠를 잇는 화살표 글자. 닫힌 같은 높이 상자 넷 이상을 빠짐없이 잇는 것만 돌려준다.
 * 부르는 쪽이 이 글자를 상자 사이 문단으로 두고 groupFlowBoxUnits 의 arrows 로 넘긴다
 */
export function flowArrowItems<T extends { text: string; x: number; y: number; w: number; h: number }>(
  items: T[], grids: TableGrid[], hs: LineSegment[], vs: LineSegment[],
): T[] {
  const regions = new Map<ImageRegion, T>()
  for (const it of items) if (ARROW_TEXT.test(it.text.trim())) regions.set({ x1: it.x, y1: it.y, x2: it.x + it.w, y2: it.y + it.h }, it)
  if (regions.size < 3) return []
  return flowBands(grids, hs, vs, [], [...regions.keys()]).flatMap(b => b.connectors.map(c => regions.get(c)!))
}

/**
 * 띠 화살표만 든 행을 클러스터 표에서 뺀다. 그 행들의 화살표 수가 표가 가져간 띠 화살표 수(count)와 같을 때만: 다른 글과 한 행에 섞였으면
 * 손대지 않고 false 를 돌려준다(부르는 쪽이 그 화살표를 표 글로 둔다). 행 병합이 있는 표도 그대로 둔다
 */
export function dropFlowArrowRows(table: IRTable, count: number): boolean {
  if (table.cells.some(row => row.some(c => c.rowSpan !== 1))) return false
  const arrows = (row: IRTable["cells"][number]) => row.flatMap(c => c.text.split(/\s+/)).filter(Boolean)
  const arrowsOnly = (row: IRTable["cells"][number]) => { const ts = arrows(row); return ts.length > 0 && ts.every(t => ARROW_TEXT.test(t)) }
  const keep = table.cells.filter(row => !arrowsOnly(row))
  if (table.cells.filter(arrowsOnly).reduce((n, row) => n + arrows(row).length, 0) !== count) return false
  table.cells = keep
  table.rows = keep.length
  return true
}

/** Inner table shapes and every source block are retained without text changes.
 * arrows: 상자 사이에 둔 화살표 글자 문단(OCR 쪽). 띠 안에서 두 상자 사이 제자리에 넣는다 */
export function groupFlowBoxUnits(
  blocks: IRBlock[], grids: TableGrid[], hs: LineSegment[], vs: LineSegment[], images: ImageRegion[], arrows: IRBlock[] = [],
): IRBlock[][] {
  const arrowAt = new Map<ImageRegion, IRBlock>()
  for (const b of arrows) if (b.bbox) arrowAt.set({ x1: b.bbox.x, y1: b.bbox.y, x2: b.bbox.x + b.bbox.width, y2: b.bbox.y + b.bbox.height }, b)
  const members = new Map<IRBlock, IRBlock[]>()
  for (const { row, connectors } of flowBands(grids, hs, vs, images, [...arrowAt.keys()])) {
    const columns = row.map(g => blocks.filter(b => b.bbox && contains(g.bbox, {
      x1: b.bbox.x, y1: b.bbox.y, x2: b.bbox.x + b.bbox.width, y2: b.bbox.y + b.bbox.height,
    })).sort((a, b) => b.bbox!.y + b.bbox!.height - a.bbox!.y - a.bbox!.height || a.bbox!.x - b.bbox!.x))
    if (columns.some(column => !column.length)) continue
    const unit = columns.flatMap((column, i) => {
      const arrow = i > 0 ? arrowAt.get(connectors[i - 1]) : undefined
      return arrow ? [arrow, ...column] : column
    })
    for (const block of unit) members.set(block, unit)
  }
  const units: IRBlock[][] = [], emitted = new Set<IRBlock[]>()
  for (const block of blocks) {
    const unit = members.get(block)
    if (!unit) units.push([block])
    else if (!emitted.has(unit)) { units.push(unit); emitted.add(unit) }
  }
  return units
}

/** White-backed raster arrow: thin central tail, broad head and a central tip. */
function arrowDirection(image: Pixels | null): -1 | 0 | 1 {
  if (!image?.data || image.width < 16 || image.width > 128 || image.height < 16 || image.height > 128) return 0
  const { width, height, data } = image
  const stride = image.kind === ImageKind.RGB_24BPP ? 3 : image.kind === ImageKind.RGBA_32BPP ? 4 : 0
  if (!stride || data.length < width * height * stride) return 0
  const ink: { x: number; y: number }[] = []; let white = 0
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const offset = (y * width + x) * stride
    if (stride === 4 && data[offset + 3] < 240) return 0
    const min = Math.min(data[offset], data[offset + 1], data[offset + 2])
    if (min >= 235) white++
    if (min < 230) ink.push({ x, y })
  }
  if (white < width * height * 0.55 || !ink.length) return 0
  const x0 = minOf(ink.map(p => p.x)), x1 = maxOf(ink.map(p => p.x))
  const y0 = minOf(ink.map(p => p.y)), y1 = maxOf(ink.map(p => p.y))
  const w = x1 - x0 + 1, h = y1 - y0 + 1, centerY = (y0 + y1) / 2
  if (w < width * 0.5 || h < height * 0.5 || x0 < width * 0.04 || y0 < height * 0.04 ||
      x1 >= width * 0.96 || y1 >= height * 0.96) return 0
  const pointsRight = (mirror: boolean) => {
    const points = ink.map(p => ({ x: mirror ? x0 + x1 - p.x : p.x, y: p.y }))
    const tail = points.filter(p => p.x <= x0 + w * 0.25), tip = points.filter(p => p.x >= x1 - w * 0.1)
    if (!tail.length || !tip.length) return false
    const span = (points: { y: number }[]) => maxOf(points.map(p => p.y)) - minOf(points.map(p => p.y)) + 1
    if (span(tail) > h * 0.4 || span(tip) > h * 0.45 ||
        Math.abs((maxOf(tail.map(p => p.y)) + minOf(tail.map(p => p.y))) / 2 - centerY) > h * 0.1 ||
        Math.abs((maxOf(tip.map(p => p.y)) + minOf(tip.map(p => p.y))) / 2 - centerY) > h * 0.1) return false
    // A broad arrowhead sits beyond the tail and converges to the tip.
    let head = 0
    for (let x = Math.ceil(x0 + w * 0.45); x <= x0 + w * 0.75; x++) {
      const column = points.filter(p => p.x === x)
      if (column.length) head = Math.max(head, span(column))
    }
    const middle = new Set(points.filter(p => Math.abs(p.y - centerY) <= 1).map(p => p.x))
    return head >= h * 0.8 && middle.size >= w * 0.9
  }
  return pointsRight(false) ? 1 : pointsRight(true) ? -1 : 0
}

export async function detectRightArrowRegions(
  page: PageObjects, fnArray: ArrayLike<number>, argsArray: unknown[][],
  directions = new Map<string, -1 | 0 | 1>(),
): Promise<ImageRegion[]> {
  const regions: ImageRegion[] = []
  const paints = smallVisibleImagePaints(fnArray, argsArray)
  for (const paint of paints) {
    // No decode for isolated icons or vertical bullet runs: a four-box band
    // needs at least three repeated, horizontally separated connectors.
    const row = paints.filter(other => other.id === paint.id &&
      Math.abs(other.box.y1 - paint.box.y1) <= 1 && Math.abs(other.box.y2 - paint.box.y2) <= 1 &&
      Math.abs((other.box.x2 - other.box.x1) - (paint.box.x2 - paint.box.x1)) <= 1)
    const positions = new Set(row.map(other => Math.round(other.box.x1)))
    if (positions.size < 3) continue
    if (!directions.has(paint.id)) directions.set(paint.id, arrowDirection(await resolveImagePixels(page, paint.id)))
    const direction = directions.get(paint.id) ?? 0
    if (direction && (paint.mirrored ? -direction : direction) === 1) regions.push(paint.box)
  }
  return regions
}
