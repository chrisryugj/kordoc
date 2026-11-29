/**
 * 칸 영역(HWPX hp:cellzone · HWP5 TABLE 레코드 영역 목록) 테두리: 한/글은 영역의 테두리를 영역 둘레 변에만 긋고, 영역 쪽 선이
 * 있는 변만 칸 테두리를 덮는다(안쪽 칸 사이 변은 칸 테두리 그대로). 끝 주소는 칸 주소라 끝 칸이 병합이면 그 span 끝까지가 영역이다.
 * 같은 문서 한/글 PDF 의 점선 바깥 틀(156782521 모기 그림 표)과 rhwp 렌더 규칙이 같다.
 */
import type { Edges } from "./layout-frames.js"

export interface CellZone { sr: number; sc: number; er: number; ec: number; edges: Edges }
interface ZoneCell { rowAddr?: number; colAddr?: number; rowSpan: number; colSpan: number; edges?: Edges }

/** 영역 둘레에 놓인 칸의 edges 에 영역 쪽 보이는 변을 더한다 (제자리) */
export function applyZoneEdges(cells: ZoneCell[], zones: CellZone[] | undefined): void {
  if (!zones?.length) return
  const spans = zones.map(z => {
    const last = cells.find(c => c.rowAddr === z.er && c.colAddr === z.ec)
    return { ...z, er: z.er + (last ? last.rowSpan : 1), ec: z.ec + (last ? last.colSpan : 1) }
  })
  for (const c of cells) {
    if (c.rowAddr === undefined || c.colAddr === undefined) continue
    const r0 = c.rowAddr, c0 = c.colAddr, r1 = r0 + c.rowSpan, c1 = c0 + c.colSpan
    for (const z of spans) {
      if (r0 < z.sr || c0 < z.sc || r1 > z.er || c1 > z.ec) continue
      const e = c.edges ?? { t: false, b: false, l: false, r: false }
      c.edges = { t: e.t || (r0 === z.sr && z.edges.t), b: e.b || (r1 === z.er && z.edges.b), l: e.l || (c0 === z.sc && z.edges.l), r: e.r || (c1 === z.ec && z.edges.r) }
    }
  }
}
