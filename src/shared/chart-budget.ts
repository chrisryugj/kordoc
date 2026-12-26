/**
 * 차트 표를 문서 표 칸 예산(table/builder claimTableCells) 안에서 낸다: HWPX·HWP OLE 차트·DOCX·PPTX·XLSX·ODT 공용.
 * chartBlock 이 칸을 만들기 전에 (항목 + 머리 행) × (계열 + 항목 열) 격자를 예산에 묻는다. 격자가 글 있는 칸의 64배를 넘거나 문서 누계가
 * 200만 칸을 넘으면 표 대신 캡션과 칸 글을 문단으로 낸다(글 손실 없음). 종전엔 차트마다 항목 1만 × 계열 199 칸까지 만들 수 있었고
 * 문서의 차트 수만큼 곱해졌다
 */
import { chartBlock, chartTables, type ChartData } from "./chart-xml.js"
import { claimTableCells, markNonLayoutTable, type TableCellBudget } from "../table/builder.js"
import type { IRBlock } from "../types.js"

/** 차트 표 블록. 나눠 낸 표는 레이아웃 표로 풀지 않게 표시한다: 점 하나에 이름이 긴 계열의 두 행짜리 표가 HWP 에서 문단으로 풀린다 */
function tableBlocks(c: ChartData, pageNumber?: number): IRBlock[] {
  const blocks = chartTables(c).map(t => chartBlock(t, pageNumber))
  if (blocks.length > 1) for (const b of blocks) if (b.table) markNonLayoutTable(b.table)
  return blocks
}

export function budgetedChartBlocks(c: ChartData, budget: TableCellBudget | undefined, pageNumber?: number): IRBlock[] {
  // 예산은 나누기 전의 격자로 한 번만 묻는다: 묻는 양이 달라지면 뒤따르는 본문 표가 예산에서 밀린다(나눈 표들은 그보다 작다)
  if (!budget) return tableBlocks(c, pageNumber)
  let n = c.categories.length
  for (const s of c.series) n = Math.max(n, s.values.length)
  let filled = c.series.length
  for (const v of c.categories) if (v) filled++
  for (const s of c.series) for (const v of s.values) if (v) filled++
  if (claimTableCells(budget, (n + 1) * (c.series.length + 1), filled)) return tableBlocks(c, pageNumber)
  // 캡션, 계열 이름 줄, 항목마다 한 줄(항목과 값을 빈칸으로 잇는다). 줄 수는 항목 상한(1만) 안이라 부른 쪽이 펼쳐 넣어도 된다
  const page = pageNumber ? { pageNumber } : {}
  const out: IRBlock[] = [{ type: "paragraph", text: `차트${c.title ? `: ${c.title}` : ""}${c.kinds.length ? ` (${c.kinds.join("·")})` : ""}`, ...page }]
  const push = (parts: Array<string | undefined>): void => {
    const text = parts.filter(Boolean).join(" ")
    if (text) out.push({ type: "paragraph", text, ...page })
  }
  push(c.series.map(s => s.name))
  for (let i = 0; i < n; i++) push([c.categories[i], ...c.series.map(s => s.values[i])])
  return out
}
