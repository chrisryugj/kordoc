/**
 * 분류된 표 ↔ 렌더 region 조인 (#76 Task 6·7). bbox 는 여기서 계산하지 않는다 — #75 의 RenderRegion.sourceId 로 IRTable.sourceId 를 잇는다
 * (HWPX 는 `hp:tbl id`, HWP5 는 table-ids.ts 의 문서 순번 `t{N}` — 파서·렌더 어댑터가 같은 프리패스를 쓴다).
 */

import { readInputFile } from "../shared/input-file.js"
import { parse } from "../index.js"
import type { IRBlock, IRTable, TableClassificationSummary } from "../types.js"
import type { PageBBox } from "../render/scene.js"
import { renderDocumentToScene } from "../render/document.js"
import { extractRenderedRegions } from "../render/regions.js"
import { KordocError, toArrayBuffer } from "../utils.js"
import { collectTableBlocks } from "./classifier.js"

export type TableVisualPolicy = "none" | "non-tabular" | "non-tabular-and-uncertain" | "all"

export interface ExtractTableVisualOptions {
  /** 어떤 분류에 crop 을 만들지 — 기본 non-tabular-and-uncertain. none 이면 분류·region 만 */
  policy?: TableVisualPolicy
  format?: "png" | "jpeg"
  paddingPt?: number
  /** 페이지 래스터 최대 폭 px */
  maxWidthPx?: number
}

export interface ExtractedTableCrop { page: number; bbox: PageBBox; mimeType: "image/png" | "image/jpeg"; data: Buffer }

export interface ExtractedTable {
  /** sourceId(HWPX `hp:tbl id` · HWP5 `t{N}`) 또는 문서 순서 `tbl-N` */
  id: string
  page: number
  table: IRTable
  classification: TableClassificationSummary
  sourceId?: string
  regions: PageBBox[]
  crops: ExtractedTableCrop[]
  /** 표별 경고 — region 미매칭·중복 매칭·렌더 미지원 형식 */
  warnings: string[]
}

function wantsCrop(kind: TableClassificationSummary["kind"], policy: TableVisualPolicy): boolean {
  if (policy === "none") return false
  if (policy === "all") return true
  if (kind === "non-tabular-layout") return true
  return policy === "non-tabular-and-uncertain" && kind === "uncertain"
}

/** 문서 → 분류된 표 목록(+HWPX·HWP 는 region·crop). 정상 parse 는 래스터하지 않는다 — 이 API 만 명시적으로 */
export async function extractTables(input: string | ArrayBuffer | Buffer, options: ExtractTableVisualOptions = {}): Promise<ExtractedTable[]> {
  const policy = options.policy ?? "non-tabular-and-uncertain"
  const buffer = typeof input === "string" ? toArrayBuffer(await readInputFile(input)) : Buffer.isBuffer(input) ? toArrayBuffer(input) : input
  const parsed = await parse(buffer, { classifyTables: true, layoutTables: "keep" }) // region 조인 키(sourceId)가 원본 표 단위
  if (!parsed.success) throw new KordocError(`파싱 실패: ${parsed.error}`)
  const blocks: IRBlock[] = collectTableBlocks(parsed.blocks)
  const out: ExtractedTable[] = blocks.map((b, i) => ({
    id: b.table!.sourceId ?? `tbl-${i + 1}`, page: b.pageNumber ?? 1, table: b.table!, classification: b.table!.classification!,
    sourceId: b.table!.sourceId, regions: [], crops: [], warnings: [],
  }))
  if (out.length === 0) return out
  // 형식은 파서가 컨테이너 안까지 보고 정한 것으로: 머리 바이트(detectFormat)는 XLS 를 hwp, DOCX·XLSX·PPTX 를 hwpx 로 보아
  // 렌더를 시도하고 "렌더 실패 … FileHeader 스트림 없음" 경고를 냈다
  const format = parsed.fileType
  if (format !== "hwpx" && format !== "hwp") {
    for (const t of out) t.warnings.push(`${format} 은 렌더 미지원 — region·crop 없음`)
    return out
  }
  // region 조인 — sourceId 1:1. 중복·미매칭은 경고
  let scene
  try { scene = (await renderDocumentToScene(buffer, { reflow: true })).scene } catch (e) {
    for (const t of out) t.warnings.push(`렌더 실패 — region 없음: ${e instanceof Error ? e.message : String(e)}`)
    return out
  }
  const bySource = new Map<string, typeof scene.regions>()
  for (const r of scene.regions) if (r.type === "table" && r.sourceId) (bySource.get(r.sourceId) ?? bySource.set(r.sourceId, []).get(r.sourceId)!).push(r)
  // 한 sourceId 를 여러 표가 쓰는 문서(hp:tbl id 가 모두 "0" 인 HWPX)는 파서·렌더 모두 문서 순서라 같은 id 안에서 나온 차례로 짝짓는다.
  // 종전엔 모든 표가 첫 영역의 쪽·자리·조각을 받았다
  const sameSource = new Map<string, number>()
  for (const t of out) if (t.sourceId) sameSource.set(t.sourceId, (sameSource.get(t.sourceId) ?? 0) + 1)
  const nth = new Map<string, number>()
  const regionOf = new Map<ExtractedTable, string>()
  const cropIds = new Set<string>()
  for (const t of out) {
    if (!t.sourceId) { t.warnings.push("sourceId 없음 — region 조인 불가"); continue }
    const all = bySource.get(t.sourceId) ?? []
    const tables = sameSource.get(t.sourceId)!
    const k = nth.get(t.sourceId) ?? 0
    nth.set(t.sourceId, k + 1)
    if (tables > 1 && all.length !== tables) t.warnings.push(`sourceId ${t.sourceId} 를 표 ${tables}개가 함께 쓰고 렌더 region 은 ${all.length}개라 나온 차례로 짝지음`)
    const hits = tables > 1 ? all.slice(k, k + 1) : all
    if (hits.length === 0) { t.warnings.push(`렌더 region 미매칭(sourceId ${t.sourceId})`); continue }
    if (hits.length > 1) { t.warnings.push(`렌더 region 중복 매칭(sourceId ${t.sourceId}, ${hits.length}개) — 첫 개체만`) }
    t.regions = hits[0].regions.map(b => ({ ...b }))
    t.page = hits[0].page
    t.table.regions = t.regions.map(b => ({ page: b.page, x: b.x, y: b.y, width: b.width, height: b.height }))
    regionOf.set(t, hits[0].id)
    if (wantsCrop(t.classification.kind, policy)) cropIds.add(hits[0].id)
  }
  if (cropIds.size === 0) return out
  const assets = await extractRenderedRegions(buffer, { types: ["table"], format: options.format, paddingPt: options.paddingPt, maxWidthPx: options.maxWidthPx, reflow: true, filter: r => cropIds.has(r.id) })
  for (const t of out) {
    const id = regionOf.get(t)
    if (!id) continue
    for (const a of assets) if (a.region.id === id) t.crops.push({ page: a.page, bbox: a.bbox, mimeType: a.mimeType, data: a.data })
  }
  return out
}
