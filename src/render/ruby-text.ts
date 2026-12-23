/**
 * 덧말(hp:dutmal): 본말은 그 자리 글자 모양으로 제자리에, 덧말은 그 위나 아래에 작은 글로 찍는다. 줄에서는 본말 폭만 차지한다.
 * 크기·자리·줄 높이는 rhwp 표본 dutmal/hancom-mac-dutmal(함초롬바탕 10pt 다섯 줄)의 한컴 PDF 와 저장된 줄을 잰 값이다
 */

import type { RenderCharStyle, RenderLangStyle, RenderStyles } from "./head-styles.js"
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { num } from "./para-model.js"
import { textParts } from "./text-run.js"

/** 덧말 크기 가운데 기준선 위 몫. 나머지가 아래 몫이다(hancom-mac-dutmal: 아래 덧말 줄 높이 1408 = 1000 + 500 × 0.816, 위 덧말 기준선은 본말 위 9.42pt = 8.5 + 5 × 0.184) */
const ASCENT = 0.816

const below = (el: Element): boolean => el.getAttribute("posType") === "BOTTOM"

/** 덧말 글자 크기: 본말 크기의 szRatio%(0 이면 절반)를 4 단위로 버린다(opengov 36389301: 1300 → 648). 상한은 글자 상대 크기와 같은 250% */
function rubySize(el: Element, main: number): number {
  const ratio = num(el, "szRatio")
  return 4 * Math.trunc(main * (ratio > 0 ? Math.min(ratio, 250) : 50) / 400)
}

/** 덧말이 든 글의 [높이, 기준선]. 줄 간격도 이 높이의 비율이다 */
export function rubyBox(el: Element, main: number): [number, number] {
  const size = rubySize(el, main), base = Math.round(main * 0.85)
  return below(el) ? [main + Math.round(size * ASCENT), base] : [main + size, base + size]
}

/** 덧말 하나를 본말 왼쪽 x, 기준선 y 에 그리고 본말 폭을 돌려준다. draw 는 글을 그리고 폭을 돌려준다 */
export function drawRuby(el: Element, main: string, x: number, y: number, run: RenderCharStyle, styles: RenderStyles, draw: (text: string, x: number, y: number, st: RenderCharStyle) => number): number {
  const width = draw(main, x, y, run), sub = findChildByLocalName(el, "subText")?.textContent ?? ""
  if (!sub) return width
  // option 의 셋째 비트(4)는 덧말 스타일을 고른 표시다. 스타일의 글자 모양으로 찍되 크기는 본말을 따른다(같은 문서 5줄)
  const own = num(el, "option") & 4 ? styles.charPr.get(styles.styleCharPr?.get(el.getAttribute("styleIDRef") ?? "") ?? "") : undefined
  const st: RenderCharStyle = { ...(own ?? run), height: rubySize(el, run.height), underline: false, strike: undefined, shade: undefined }
  const widthOf = (s: RenderCharStyle): number => textParts(sub, s).reduce((a, p) => a + p.w, 0)
  // 본말보다 길면 장평을 절반까지 줄이고, 그래도 넘치면 본말 왼쪽에서 시작한다(같은 문서 2줄)
  const k = Math.max(0.5, Math.min(1, width / widthOf(st)))
  const lang = (l?: RenderLangStyle): RenderLangStyle | undefined => l && { ...l, ratio: l.ratio * k }
  const fit: RenderCharStyle = { ...st, ratio: st.ratio * k, latin: lang(st.latin), hanja: lang(st.hanja), japanese: lang(st.japanese), symbol: lang(st.symbol) }
  const room = Math.max(0, width - widthOf(fit)), align = el.getAttribute("align")
  draw(sub, x + (align === "LEFT" ? 0 : align === "RIGHT" ? room : room / 2), below(el) ? y + Math.round(run.height * 0.15 + st.height * ASCENT) : y - Math.round(run.height * 0.85 + st.height * (1 - ASCENT)), fit)
  return width
}
