/**
 * 차트 표를 문서 표 칸 예산(table/builder claimTableCells) 안에서 낸다: HWPX·HWP OLE 차트·DOCX·PPTX·XLSX 공용.
 * chartBlock 이 칸을 만들기 전에 (항목 + 머리 행) × (계열 + 항목 열) 격자를 예산에 묻는다. 격자가 글 있는 칸의 64배를 넘거나 문서 누계가
 * 200만 칸을 넘으면 표 대신 캡션과 칸 글을 문단으로 낸다(글 손실 없음). 종전엔 차트마다 항목 1만 × 계열 199 칸까지 만들 수 있었고
 * 문서의 차트 수만큼 곱해졌다
 */
import { chartBlock, type ChartData } from "./chart-xml.js"
import { claimTableCells, type TableCellBudget } from "../table/builder.js"
import type { IRBlock } from "../types.js"

export function budgetedChartBlocks(c: ChartData, budget: TableCellBudget | undefined, pageNumber?: number): IRBlock[] {
  if (!budget) return [chartBlock(c, pageNumber)]
  let n = c.categories.length
  for (const s of c.series) n = Math.max(n, s.values.length)
  let filled = c.series.length
  for (const v of c.categories) if (v) filled++
  for (const s of c.series) for (const v of s.values) if (v) filled++
  if (claimTableCells(budget, (n + 1) * (c.series.length + 1), filled)) return [chartBlock(c, pageNumber)]
  const page = pageNumber ? { pageNumber } : {}
  const out: IRBlock[] = [{ type: "paragraph", text: `차트${c.title ? `: ${c.title}` : ""}${c.kinds.length ? ` (${c.kinds.join("·")})` : ""}`, ...page }]
  const push = (t: string | undefined): void => { if (t) out.push({ type: "paragraph", text: t, ...page }) }
  for (const s of c.series) push(s.name)
  for (let i = 0; i < n; i++) {
    push(c.categories[i])
    for (const s of c.series) push(s.values[i])
  }
  return out
}
