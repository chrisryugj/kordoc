/**
 * 구역 중간 단 영역(다단 설정 나누기): 줄 좌표를 쪽 좌표로.
 *
 * 구역 첫 문단이 아닌 본문 문단에 단 정의(colPr)가 있으면 그 문단부터 새 단 영역이다. 한컴은 그 영역 줄의 vertpos 를 영역 위부터 0 으로 다시 세고,
 * 단 안 horzpos 를 단 기준(오른쪽 단도 0)으로 저장한다(한컴 저장본: 제목 1단 뒤 2단 영역 첫 줄 vertpos 0, 단 나누기 뒤 오른쪽 단도 0·0).
 * 쪽 나눔 앞 패스는 구역의 첫 단 정의만 보고 vertpos 가 되돌아가면 새 쪽으로 읽어 단마다 쪽이 하나씩 늘었다(한컴 PDF 2쪽 문서가 4쪽).
 * 여기서 그런 영역의 줄을 쪽 좌표(영역 위 + vertpos, 단 오프셋 + horzpos)로 옮긴다. 영역 줄이 이미 쪽 좌표로 저장됐으면(되돌아가지 않음) 그대로 둔다.
 */
import { elements, findFirst, ln, num, startsColumnZone } from "./para-model.js"
import { findChildByLocalName } from "../hwpx/parser-shared.js"

interface Zone { nCol: number; colW: number; gap: number }

function zoneOf(colPr: Element | null, BODY_W: number): Zone {
  const nCol = Math.max(1, num(colPr, "colCount", 1))
  const gap = nCol > 1 ? num(colPr, "sameGap", 0) : 0
  return { nCol, colW: (BODY_W - gap * (nCol - 1)) / nCol, gap }
}

/** 문단 run 의 단 정의 (칸 안 문단 것은 아니다: 최상위 문단만 부른다) */
function ownColPr(p: Element): Element | null {
  for (const run of elements(p)) if (ln(run) === "run") for (const c of elements(run)) if (ln(c) === "ctrl") { const cp = findChildByLocalName(c, "colPr"); if (cp) return cp }
  return null
}

/** 구역 중간 단 영역이 있으면 줄 좌표를 옮기고, 다음 단으로 넘어간 줄(쪽 나눔이 아닌 되돌아감)과 다단 영역 문단의 단 폭·간격을 돌려준다.
 *  단 폭은 그리기가 개체를 앵커 줄이 든 단에 놓는 데 쓴다(줄만 옮기면 단 안 표가 첫 단 자리에 겹쳐 그려졌다). 없으면 null */
export function globalizeColumnRegions(root: Element, BODY_W: number, BODY_H: number): { colSwitch: Set<Element>; paraCols: Map<Element, { w: number; gap: number }> } | null {
  const paras = elements(root).filter(p => ln(p) === "p")
  // 구역 첫 문단 뒤에 단 정의가 있고, 그 단 수가 앞 영역과 다를 때만
  let zone = zoneOf(findFirst(root, "colPr"), BODY_W)
  let any = false
  for (let i = 1; i < paras.length; i++) {
    if (!startsColumnZone(paras[i])) continue
    const z = zoneOf(ownColPr(paras[i]), BODY_W)
    if (z.nCol !== zone.nCol) { any = true; break }
    zone = z
  }
  if (!any) return null

  zone = zoneOf(findFirst(root, "colPr"), BODY_W)
  const colSwitch = new Set<Element>()
  const paraCols = new Map<Element, { w: number; gap: number }>()
  /** 지금 영역의 위(쪽 좌표)와 단 */
  let top = 0, col = 0
  /** 지금 쪽에서 내려온 가장 아래(모든 단 중): 다음 영역 위 */
  let pageBottom = 0
  /** 앞 줄 vertpos: 영역 좌표(되돌아감 판정)와 쪽 좌표(영역이 지역 좌표로 저장됐나) */
  let prevV = Number.NEGATIVE_INFINITY, prevPageV = Number.NEGATIVE_INFINITY
  paras.forEach((p, i) => {
    const lsa = findChildByLocalName(p, "linesegarray")
    const segs = lsa ? elements(lsa).filter(s => ln(s) === "lineseg") : []
    if (!segs.length) return
    const pb = p.getAttribute("pageBreak") === "1"
    if (i > 0 && startsColumnZone(p)) {
      zone = zoneOf(ownColPr(p), BODY_W)
      col = 0
      const v0 = num(segs[0], "vertpos")
      if (pb) top = 0
      else if (v0 <= prevPageV) {
        // 영역 첫 줄이 앞 줄 자리나 그 위로 되돌아갔다: 영역 기준으로 저장된 것. 앞 내용 아래부터, 쪽에 안 들면 다음 쪽 맨 위
        top = pageBottom + v0 + num(segs[0], "vertsize") > BODY_H ? 0 : pageBottom
      } else top = 0
      if (top === 0) pageBottom = 0
      // 영역 첫 줄은 단을 넘기지 않는다
      prevV = Number.NEGATIVE_INFINITY
    }
    if (zone.nCol > 1) paraCols.set(p, { w: zone.colW, gap: zone.gap })
    segs.forEach((s, k) => {
      const v = num(s, "vertpos"), h = num(s, "horzpos")
      // 단 나누기 문단은 앞 줄과 같은 높이(둘 다 단 맨 위 0)로 저장돼도 다음 단이다
      if (v < prevV || (k === 0 && v === prevV && p.getAttribute("columnBreak") === "1")) {
        // 되돌아감: 다단이면 다음 단, 마지막 단 다음(또는 1단)이면 새 쪽: 쪽 나누기 문단은 남은 단을 건넌다
        if (zone.nCol > 1 && !(k === 0 && pb) && col + 1 < zone.nCol) { col++; colSwitch.add(s) }
        else { col = 0; top = 0; pageBottom = 0 }
      }
      prevV = v
      if (top > 0) s.setAttribute("vertpos", String(top + v))
      if (zone.nCol > 1 && col > 0 && h < zone.colW) s.setAttribute("horzpos", String(h + Math.round(col * (zone.colW + zone.gap))))
      prevPageV = top + v
      pageBottom = Math.max(pageBottom, top + v + num(s, "vertsize") + num(s, "spacing"))
    })
  })
  return { colSwitch, paraCols }
}
