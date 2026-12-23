/**
 * 칸 저장 높이보다 긴 번호 문단 칸 줄 캐시: 한컴이 칸 높이를 다시 잰 뒤 줄 캐시를 고쳐 쓰지 않은 칸이다.
 *
 * rhwp task2287 교육과정 지도(한컴 2022 PDF 415쪽): 칸 높이 3265 에 번호 문단 둘, 둘째 문단 캐시는 "…순서에 맞게 시연하" / "기" 두 줄(캐시 바닥
 * 4000 + 칸 위아래 여백 282). PDF 는 두 문단을 한 줄씩 찍어 칸 높이 그대로다. 캐시대로 그리면 "기" 를 따로 한 줄 그려 행이 자랐다.
 * 한컴 PDF 짝 HWP 칸 전수(PDF·다시 짠 줄 수를 다 잰 1,987칸)에서 "저장 높이 < 캐시 바닥 + 여백 − 50" 칸 가운데 다시 짠 줄이 캐시보다 적고
 * 저장 높이가 품는 캐시 줄 수 안인 칸은 번호 문단 칸이면 18칸 모두 PDF 가 다시 짠 줄 수다. 머리 없는 문단 칸(시험지 등)과 글머리표 칸은
 * PDF 가 캐시 줄 수를 찍었다(칸이 자랐다). HWPX 한컴 저장본 931칸에는 그런 번호 문단 칸이 없다.
 */

import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { reflowPara } from "./reflow-para.js"
import { ln, elements, num } from "./para-model.js"
import type { RenderStyles } from "./head-styles.js"
import type { WrapMode } from "../hwpx/text-metrics.js"
import { overfullCacheFit } from "../hwp-table-lines.js"

const lineSegs = (p: Element): Element[] => {
  const lsa = findChildByLocalName(p, "linesegarray")
  return lsa ? elements(lsa).filter(e => ln(e) === "lineseg") : []
}

/** 칸(tc) 문단 줄 캐시를 버리고 다시 짤 칸인가: 한 행 칸, 글만 든 번호 문단 칸, 줄 되돌림 없음, 두 줄 이상 문단이 있음 */
export function staleNumberCellCache(tc: Element, doc: Document, styles: RenderStyles, mode: WrapMode): boolean {
  const sub = findChildByLocalName(tc, "subList")
  const paras = sub ? elements(sub).filter(q => ln(q) === "p") : []
  if (!paras.length || num(findChildByLocalName(tc, "cellSpan"), "rowSpan", 1) !== 1) return false
  if (!paras.some(q => styles.paraGeom.get(q.getAttribute("paraPrIDRef") ?? "")?.number)) return false
  if (paras.some(q => elements(q).some(r => ln(r) === "run" && elements(r).some(c => ln(c) !== "t")))) return false
  const segs = paras.flatMap(lineSegs)
  if (!segs.length || paras.some(q => !lineSegs(q).length) || !paras.some(q => lineSegs(q).length >= 2)) return false
  const v = segs.map(s => num(s, "vertpos")), vs = segs.map(s => num(s, "vertsize"))
  const tbl = tc.parentNode?.parentNode as Element | null
  const cm = tc.getAttribute("hasMargin") === "0" ? null : findChildByLocalName(tc, "cellMargin")
  const inM = tbl ? findChildByLocalName(tbl, "inMargin") : null
  const side = (s: string): number => { const d = num(inM, s, 141), x = cm ? num(cm, s, d) : d; return x >= 0x8000 ? d : x }
  const csz = findChildByLocalName(tc, "cellSz")
  // 저장 높이가 캐시 줄을 다 품지 못하고(50 넘게) 끝 줄 하나는 품는 칸(parse staleNumberCell 과 같은 판정)
  const mTB = side("top") + side("bottom")
  if (overfullCacheFit(num(csz, "height"), mTB, v, vs) < 0) return false
  // 같은 행 다른 칸의 저장 높이가 더 크면 행 높이는 그 값이다(같은 문서 PDF 220쪽: 칸 5633, 옆 칸 6482 인 행에 캐시 여섯 줄 대신 다섯 줄, 행은 6482)
  const rowH = Math.max(...elements(tc.parentNode as Element).filter(c => ln(c) === "tc" && num(findChildByLocalName(c, "cellSpan"), "rowSpan", 1) === 1).map(c => num(findChildByLocalName(c, "cellSz"), "height")))
  const fit = v.filter((x, i) => x + vs[i] + mTB <= rowH + 50).length
  // 사본을 칸 글 폭으로 다시 짜 줄 수가 캐시보다 적고 저장 높이가 품는 줄 수 안이면 낡은 캐시다
  const areaW = num(csz, "width") - side("left") - side("right")
  let n = 0
  for (const q of paras) {
    const c = q.cloneNode(true) as Element
    const lsa = findChildByLocalName(c, "linesegarray")
    if (lsa) c.removeChild(lsa)
    reflowPara(c, doc, styles, areaW, 0, mode, [], new Map(), false, 0)
    n += lineSegs(c).length
  }
  return n > 0 && n < segs.length && n <= fit
}
