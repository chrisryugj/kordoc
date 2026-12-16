/**
 * 본문 표(hp:tbl)의 쪽별 사영 정보 (#369). 섹션 워커가 표 상태(TableState)에 얹는다.
 * rowPages: 쪽 프리패스가 행 사이에서 쪽을 넘는다고 본 표의 행마다 쪽(1-based),
 * repeatHeader: 머리 행 반복(repeatHeader="1"). 칸 안 중첩 표는 쪽에서 따로 가르지 않아 본문 표만
 */

import type { TableState, WalkCtx } from "./parser-shared.js"

export function tablePageMeta(el: Element, tableCtx: TableState | null, ctx: WalkCtx): Pick<TableState, "rowPages" | "rowEnds" | "repeatHeader"> {
  // 칸 안 중첩 표는 프리패스가 행 쪽을 센 표(캐시가 담지 않은 중첩 표로 칸을 키운 표, #373)만
  if (tableCtx && !ctx.rowPages?.has(el)) return {}
  const rowPages = ctx.rowPages?.get(el), rowEnds = ctx.rowEnds?.get(el)
  const toPage = (p: number): number => ctx.pageBase! + p + 1
  return {
    ...(rowPages && ctx.pageBase !== undefined ? { rowPages: rowPages.map(toPage) } : {}),
    ...(rowEnds && ctx.pageBase !== undefined ? { rowEnds: rowEnds.map(toPage) } : {}),
    ...(el.getAttribute("repeatHeader") === "1" ? { repeatHeader: true } : {}),
  }
}
