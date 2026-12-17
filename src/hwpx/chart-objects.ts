/**
 * HWPX 본문 차트·OLE 개체(hp:switch·hp:ole·hp:chart) → 미리 읽어 둔 차트·엑셀 개체 표 블록 (charts 옵션, section-walker.ts 에서 분리).
 * switch 는 한컴처럼 갈래 하나만 본다(hwpxSwitchBranch). 차트 갈래에서 표를 못 얻으면 hp:default 의 OLE 로 내려간다.
 */
import type { IRBlock } from "../types.js"
import { claimObject, findChildByLocalName, MAX_XML_DEPTH, warnDepthCut, type WalkCtx } from "./parser-shared.js"
import { markDeletedObjects, orphanDeleteBegins } from "./section-shape.js"
import { hwpxSwitchBranch } from "./chart-switch.js"
import { elementChildren, localName } from "../shared/xml.js"

function* visibleChartObjects(branch: Element, deleted: WeakSet<Element>, ctx: WalkCtx, depth: number): Generator<Element> {
  if (depth > MAX_XML_DEPTH) return warnDepthCut(branch, ctx)
  for (const child of elementChildren(branch)) {
    if (deleted.has(child)) continue
    const tag = localName(child)
    if (tag === "hiddenComment" || tag === "shapeComment" || tag === "parameters") continue
    if (tag === "switch") {
      const selected = hwpxSwitchBranch(child)
      if (selected) yield* visibleChartObjects(selected, deleted, ctx, depth + 2)
      continue
    }
    if (tag === "chart" || tag === "ole") yield child
    yield* visibleChartObjects(child, deleted, ctx, depth + 1)
  }
}

/**
 * 개체 요소 하나의 표 블록(쪽 번호를 단 것). 같은 개체를 요소 여럿이 가리키면 처음 자리에만 낸다(claimObject).
 * chartPages: 쪽을 걸친 문단에서 개체가 놓인 구역 내 0-based 쪽 (page-boundary.ts splitChartPages)
 */
export function chartObjectBlocks(el: Element, depth: number, ctx: WalkCtx, chartPages: Map<Element, number> | undefined): IRBlock[] {
  const parts = ctx.shared.chartParts
  if (!parts) return []
  const describe = (object: Element) => {
    const chart = localName(object) === "chart"
    const ref = object.getAttribute(chart ? "chartIDRef" : "binaryItemIDRef") ?? ""
    return { object, chart, name: chart ? parts.path(ref) : parts.olePath(ref) }
  }
  const read = (objects: ReturnType<typeof describe>[]) => objects.flatMap(item => {
    const { chart, name } = item
    const found = name ? parts.readBudgetedBlocks(chart, name) : undefined
    return name && found?.length ? [{ ...item, name, found }] : []
  })
  const isSwitch = localName(el) === "switch"
  const branch = isSwitch ? hwpxSwitchBranch(el) : undefined
  const primary = (isSwitch
    ? (branch ? [...visibleChartObjects(branch, ctx.shared.track.deletedObjects, ctx, depth + 2)] : [])
    : [el]).map(describe)
  const fallback = branch && primary.length && primary.every(item => item.chart)
    ? findChildByLocalName(el, "default") : null
  const canDraw = parts.canDraw
  const preferFallback = fallback && fallback !== branch && canDraw &&
    primary.every(({ name }) => !name || !canDraw(name))
  let chosen = preferFallback ? [] : read(primary)
  if (!chosen.length && fallback && fallback !== branch) {
    const deleted = new WeakSet<Element>()
    markDeletedObjects(fallback, deleted, new Set(), orphanDeleteBegins(fallback), hwpxSwitchBranch)
    chosen = read([...visibleChartObjects(fallback, deleted, ctx, depth + 2)].map(describe))
  }
  if (!chosen.length && preferFallback) chosen = read(primary)
  const out: IRBlock[] = []
  for (const { chart, name, object, found } of chosen) {
    if (!claimObject(ctx, chart ? "차트" : "OLE 개체", name, object)) continue
    const localPage = chartPages?.get(object)
    const pageNumber = localPage !== undefined && ctx.pageBase !== undefined ? ctx.pageBase + localPage + 1 : ctx.page
    for (const block of found) out.push({ ...block, pageNumber })
  }
  return out
}
