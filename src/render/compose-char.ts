/**
 * 글자 겹치기(hp:compose): 한 글자 칸에 도형과 글자를 겹쳐 찍는다. 렌더가 폭만 잡고 비워 두어 서식의 ⑯·⑰ 같은 두 자리 번호(licbyl 17703131
 * 1쪽)와 네모 안 숫자가 빠졌다. 크기·자리는 rhwp 표본 hancom-mac-shapes 의 한컴 PDF 를 잰 값이다
 */

import type { RenderCharStyle, RenderLangStyle } from "./head-styles.js"
import { elements, ln, num } from "./para-model.js"
import { puaDisplay } from "./pua-display.js"
import { drawnWidth } from "./reflow-glyph.js"
import { missingFamily } from "./text-run.js"
import { nameTable } from "../shared/name-table.js"

/** 두르는 도형 글자와 그 도형 안 글(70%)의 기준선 올림(em). HWP5 에서 옮긴 글은 도형 글자가 맨 앞에 들어 있다 */
const SHAPES = nameTable<{ ch: string; up: number; reverse?: boolean }>({
  SHAPE_CIRCLE: { ch: "◯", up: 0.12 }, SHAPE_REVERSAL_CIRCLE: { ch: "●", up: 0.096, reverse: true },
  SHAPE_RECTANGLE: { ch: "□", up: 0.096 }, SHAPE_REVERSAL_RECTANGLE: { ch: "■", up: 0.096, reverse: true },
  SHAPE_TRIANGLE: { ch: "△", up: 0.084 }, SHAPE_REVERSAL_TIRANGLE: { ch: "▲", up: 0.084, reverse: true },
  SHAPE_LIGHT: { ch: "☼", up: 0.096 }, SHAPE_RHOMBUS: { ch: "◇", up: 0.096 }, SHAPE_REVERSAL_RHOMBUS: { ch: "◆", up: 0.096, reverse: true },
  SHAPE_ROUNDED_RECTANGLE: { ch: "▢", up: 0.096 }, SHAPE_EMPTY_CIRCULATE_TRIANGLE: { ch: "♲", up: 0.12 },
  SHAPE_THIN_CIRCULATE_TRIANGLE: { ch: "♺", up: 0.12 }, SHAPE_THICK_CIRCULATE_TRIANGLE: { ch: "♻", up: 0.12 },
})
const SHAPE_CHARS = new Set(["○", ...Object.values(SHAPES).map(s => s.ch)])

/** 도형 안 번호 조각(원·네모, 흰·검은, 한~세 자리) 묶음의 첫 코드. 묶음마다 0~9 가 이어진다(십의 자리 네모는 1~9) */
const DIGIT_BASES = [0xf0288, 0xf0292, 0xf029c, 0xf02a6, 0xf02b0, 0xf02b9, 0xf02c3, 0xf02cd, 0xf02d6, 0xf02e0, 0xf0490, 0xf049a, 0xf04a4]
/** 도형은 circleType 이 그리므로 그 안의 번호 조각은 맨 숫자로 */
function plainDigit(ch: string): string {
  const cp = ch.codePointAt(0)!
  if (cp >= 0x2460 && cp <= 0x2473) return String(cp - 0x245f)
  let base = 0
  for (const b of DIGIT_BASES) if (cp >= b) base = b
  return base && cp - base < 10 ? String(cp - base) : ch
}

/** 겹치기 하나를 칸 왼쪽 x, 기준선 y 에 그린다. draw 는 글을 그리고 폭을 돌려준다 */
export function drawCompose(el: Element, x: number, y: number, run: RenderCharStyle, styles: Map<string, RenderCharStyle>, draw: (text: string, x: number, y: number, st: RenderCharStyle) => number): void {
  // 글자 모양 번호 0 은 "정하지 않음"이다: 한컴 PDF 는 그 자리 글자 모양으로 찍는다(issue9228 18쪽 "13", rda-care-farming 37쪽)
  const own = elements(el).map(e => ln(e) === "charPr" ? e.getAttribute("prIDRef") ?? "" : "").find(id => id !== "0" && styles.has(id))
  const st: RenderCharStyle = { ...(own ? styles.get(own)! : run), underline: false, strike: undefined, shade: undefined }
  const shape = SHAPES[el.getAttribute("circleType") ?? ""], text = [...(el.getAttribute("composeText") ?? "")]
  const wOf = (ch: string, s: RenderCharStyle): number => { const g = drawnWidth(ch, s); return g.w - g.sp }
  const cell = wOf("가", st)
  if (shape) {
    if (text.length && SHAPE_CHARS.has(text[0])) text.shift()
    draw(shape.ch, x, y, { ...st, fontFamily: missingFamily(st.face ?? "") ?? st.fontFamily, symbol: undefined })
  }
  // 두 조각이 한 기호(십의 자리 + 일의 자리 번호)면 하나로
  const items: string[] = []
  for (let i = 0; i < text.length; i++) {
    if (shape) items.push(...plainDigit(text[i]))
    else if (puaDisplay(text[i].codePointAt(0)!, text[i + 1]?.codePointAt(0))?.pair) { items.push(text[i] + text[i + 1]); i++ }
    else items.push(text[i])
  }
  // 도형이 없으면 첫 글자가 바탕(제 크기)이고 나머지가 그 위에 겹친다
  if (!shape && items.length) draw(items.shift()!, x, y, st)
  if (!items.length) return
  // 안 글자 크기 단계: −3 = 70%, 3 = 120%. 도형이 없으면 크기를 줄이지 않는다
  const step = num(el, "charSz"), k = shape ? Math.max(0.1, 1 + (step > 0 ? step - 1 : step) / 10) : 1
  const inner: RenderCharStyle = { ...st, height: Math.round(st.height * k), ...(shape?.reverse ? { color: "#FFFFFF" } : {}) }
  const by = y + (shape ? Math.round(st.height * (0.385 * (k - 0.7) - shape.up)) : 0)
  if (el.getAttribute("composeType") === "OVERLAP") {
    for (const ch of items) draw(ch, x + (cell - wOf(ch, inner)) / 2, by, inner)
    return
  }
  // 펼침: 칸 폭의 79.5% 안에 나란히 놓는다. 넘치면 글자 폭을 줄인다
  const total = items.reduce((a, ch) => a + wOf(ch, inner), 0), f = total > 0 ? Math.min(1, cell * 0.795 / total) : 1
  const lang = (l?: RenderLangStyle): RenderLangStyle | undefined => l && { ...l, spacing: 0, ratio: l.ratio * f }
  const fit: RenderCharStyle = { ...inner, spacing: 0, ratio: inner.ratio * f, latin: lang(inner.latin), hanja: lang(inner.hanja), japanese: lang(inner.japanese), symbol: lang(inner.symbol) }
  let cx = x + (cell - total * f) / 2
  for (const ch of items) cx += draw(ch, cx, by, fit)
}
