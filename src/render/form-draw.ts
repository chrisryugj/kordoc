/**
 * 양식 개체(선택 상자·라디오 단추·명령 단추·콤보 상자·입력 상자)의 모양과 글. 한컴은 96dpi 화소에 맞춘 두 줄 입체 테두리로 찍는다.
 * 값은 rhwp 표본 form-01(2024)·form-002·request·Textmail·calendar_year 의 한컴 PDF 를 잰 것이다. 목록 상자와 이동 막대는 표본이 없어 자리만 둔다
 */

import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { formCaption } from "../shared/form-object.js"
import { elements, ln, type ParaObj } from "./para-model.js"
import { DEFAULT_CHAR, docColor, type RenderCharStyle, type RenderLangStyle } from "./head-styles.js"
import { drawnWidth } from "./reflow-glyph.js"

const pt = (u: number): string => String(Math.round(u) / 100)
/** 화소 하나(96dpi): 입체 테두리 한 줄 */
const PX = 75
/** 콤보 상자의 펼침 단추 폭 17화소, 선택 상자·라디오 표시와 이름표 사이 2.4pt */
const DROP_W = 17 * PX, MARK_GAP = 240

/** 두 줄 테두리의 색: 바깥 왼쪽 위, 바깥 오른쪽 아래, 안쪽 왼쪽 위, 안쪽 오른쪽 아래 */
type Edges = [string, string, string, string]

function bevel(x: number, y: number, w: number, h: number, u: number, edges: Edges): string {
  return edges.map((color, i) => {
    const e = u * (i >> 1), p = e + u / 2
    const d = i % 2 ? `M${pt(x + w - p)} ${pt(y + e)}V${pt(y + h - p)}H${pt(x + e)}` : `M${pt(x + p)} ${pt(y + h - e)}V${pt(y + p)}H${pt(x + w - e)}`
    return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${pt(u)}"/>`
  }).join("")
}

/** 바탕색에서 나온 입체 색: 밝은 쪽 둘은 흰색에 가깝게, 어두운 쪽은 색상을 둔 채 명도만 2/3 로(#ECE9D8 → #B9AE71) */
function tones(base: string): { outer: string; inner: string; dark: string } {
  const c = [1, 3, 5].map(i => parseInt(base.slice(i, i + 2), 16) / 255)
  const hex = (f: (v: number) => number): string => "#" + c.map(v => Math.round(f(v) * 255).toString(16).padStart(2, "0")).join("")
  const max = Math.max(...c), min = Math.min(...c), l = (max + min) / 2, to = l * 2 / 3
  const range = (v: number): number => 1 - Math.abs(2 * v - 1), k = max > min ? range(to) / range(l) : 0
  return { outer: hex(v => v + (1 - v) * 0.72), inner: hex(v => v + (1 - v) * 0.46), dark: hex(v => to + (v - l) * k) }
}

/** 테두리 종류(borderTypeIDRef)마다 두 줄의 색. 솟은 것 4(단추), 들어간 것 5(콤보·입력 상자), 바깥은 솟고 안은 들어간 것 2(Textmail 입력 상자) */
function frame(x: number, y: number, w: number, h: number, type: string | null, back: string): string {
  const t = tones(back), black = "#404040"
  const edges: Edges | undefined = type === "4" ? [t.outer, black, t.inner, t.dark] : type === "5" ? [t.dark, t.outer, black, t.inner] : type === "2" ? [t.outer, black, black, t.inner] : undefined
  return edges ? bevel(x, y, w, h, PX, edges) : ""
}

const fillRect = (x: number, y: number, w: number, h: number, color: string): string => `<rect x="${pt(x)}" y="${pt(y)}" width="${pt(w)}" height="${pt(h)}" fill="${color}"/>`

/** 선택 상자·라디오 표시: 한 변 m 을 열다섯 칸으로 나눈 그림 */
function markSvg(x: number, y: number, m: number, radio: boolean, on: boolean): string {
  const u = m / 15, at = (c: number, r: number): string => `${pt(x + c * u)} ${pt(y + r * u)}`
  if (!radio) {
    return fillRect(x, y, m, m, "#ffffff") + bevel(x, y, m, m, u, ["#a0a0a0", "#ffffff", "#696969", "#e3e3e3"])
      + (on ? `<path d="M${at(3.75, 5.2)}L${at(6.1, 7.6)}L${at(10.3, 3.3)}V${pt(y + 6.1 * u)}L${at(6.1, 10.4)}L${at(3.75, 8)}Z" fill="#000000"/>` : "")
  }
  // 왼쪽 위 반원은 어둡게 두 줄, 오른쪽 아래 반원은 안쪽 한 줄
  const arc = (r: number, color: string, far: boolean): string => {
    const k = r * Math.SQRT1_2, a = at(7.5 - k, 7.5 + k), b = at(7.5 + k, 7.5 - k)
    return `<path d="M${far ? b : a}A${pt(r * u)} ${pt(r * u)} 0 0 1 ${far ? a : b}" fill="none" stroke="${color}" stroke-width="${pt(u)}"/>`
  }
  const disc = (r: number, color: string): string => `<circle cx="${pt(x + 7.5 * u)}" cy="${pt(y + 7.5 * u)}" r="${pt(r * u)}" fill="${color}"/>`
  return disc(6.5, "#ffffff") + arc(6.1, "#a0a0a0", false) + arc(5.1, "#696969", false) + arc(5.1, "#e3e3e3", true) + (on ? disc(2.85, "#000000") : "")
}

/** clip: 글 상자를 넘는 글을 자를 [x, y, 폭, 높이] */
export interface FormLabel { text: string; x: number; y: number; st: RenderCharStyle; clip?: [number, number, number, number] }

/** 양식 개체를 (x, y) 에 그린 도형과 글. 인쇄하지 않는 개체(printable 0)는 비운다 */
export function formDrawing(o: ParaObj, x: number, y: number, styles: Map<string, RenderCharStyle>): { svg: string; label?: FormLabel } {
  const el = o.el, w = o.width, h = o.height, attr = (k: string): string => el.getAttribute(k) ?? ""
  if (attr("printable") === "0" || !(w > 0 && h > 0)) return { svg: "" }
  const back = docColor(attr("backColor"), "#ffffff")!, border = attr("drawFrame") === "0" ? null : attr("borderTypeIDRef")
  const base = styles.get(findChildByLocalName(el, "formCharPr")?.getAttribute("charPrIDRef") ?? "") ?? DEFAULT_CHAR, fore = docColor(attr("foreColor"))
  // 글은 글꼴 제 폭으로 찍힌다: 자간이 걸리지 않고(request 의 자간 −7% 글자 모양) 빈칸도 글꼴의 빈칸 폭이다(form-01 "명령 단추" 43.2pt)
  const lang = (l?: RenderLangStyle): RenderLangStyle | undefined => l && { ...l, spacing: 0 }
  const st: RenderCharStyle = {
    ...base, spacing: 0, fontSpace: true, latin: lang(base.latin), hanja: lang(base.hanja), japanese: lang(base.japanese), symbol: lang(base.symbol),
    color: fore === "#000000" ? undefined : fore ?? base.color,
  }
  const widthOf = (s: string): number => [...s].reduce((a, ch) => a + drawnWidth(ch, st).w, 0)
  /** 글 상자는 개체의 위아래에서 pad 안쪽, 오른쪽은 right 까지다. 상자 밖에서 시작하는 글자는 없다(issue2470: 폭 1,297 선택 상자는 이름표가 없다).
   *  기준선은 개체 가운데에서 글꼴의 위아래 높이 차의 절반만큼 아래: 함초롬 글꼴은 단추에서 0.5em, 표시 옆에서 0.31em, 다른 글꼴은 0.36em */
  const label = (text: string, lx: number, right: number, pad: number): FormLabel | undefined => {
    let end = 0, to = lx
    for (const ch of text) { if (to >= right) break; to += drawnWidth(ch, st).w; end += ch.length }
    const drop = /^함초롬/.test(st.face ?? "") ? (o.tag === "btn" ? 0.5 : 0.31) : 0.36, room = h - 2 * pad
    if (!end || room <= 0) return undefined
    return { text: text.slice(0, end), x: lx, y: y + h / 2 + st.height * drop, st, ...(to > right || st.height > room ? { clip: [lx, y + pad, right - lx, room] as FormLabel["clip"] } : {}) }
  }
  if (o.tag === "checkBtn" || o.tag === "radioBtn") {
    // 표시는 글자 크기의 1.055배를 화소로 버린 크기로(10pt 14화소, 9pt 12화소, 8.5pt 11화소) 개체 왼쪽 끝, 높이 가운데에
    const m = Math.min(Math.floor(st.height * 1.055 / PX) * PX, w, h)
    const svg = (attr("backStyle") === "OPAQUE" ? fillRect(x, y, w, h, back) : "") + (m > 0 ? markSvg(x, y + (h - m) / 2, m, o.tag === "radioBtn", attr("value") === "CHECKED") : "")
    return { svg, label: label(formCaption(attr("caption")), x + m + MARK_GAP, x + w - 3 * PX, 3 * PX) }
  }
  const box = fillRect(x, y, w, h, back) + frame(x, y, w, h, border, back)
  if (o.tag === "btn") {
    const text = formCaption(attr("caption")), pad = 5 * PX
    return { svg: box, label: label(text, x + Math.max(pad, (w - widthOf(text)) / 2), x + w - pad, pad) }
  }
  const edge = 2 * PX
  if (o.tag === "edit") {
    // 암호 칸은 글자 대신 암호 문자를 보인다
    const raw = (findChildByLocalName(el, "text")?.textContent ?? "").replace(/\s+/g, " "), mask = [...attr("passwordChar")][0], text = mask ? mask.repeat([...raw].length) : raw
    const free = Math.max(0, w - 2 * edge - widthOf(text))
    return { svg: box, label: label(text, x + edge + (attr("alignText") === "CENTER" ? free / 2 : attr("alignText") === "RIGHT" ? free : 0), x + w - edge, edge) }
  }
  if (o.tag === "comboBox") {
    // 고른 값이 없으면 첫 항목이 보이는 글이다(한글은 콤보 상자의 글을 항목 하나로 적는다). 펼침 단추는 테두리 안 오른쪽 끝
    const item = elements(el).find(e => ln(e) === "listItem"), text = attr("selectedValue") || item?.getAttribute("displayText") || item?.getAttribute("value") || ""
    const bx = Math.max(x + edge, x + w - edge - DROP_W), bw = x + w - edge - bx, bh = h - 2 * edge, cx = bx + bw / 2, cy = y + h / 2
    const drop = bw > 0 && bh > 0 ? fillRect(bx, y + edge, bw, bh, back) + frame(bx, y + edge, bw, bh, "4", back) + `<path d="M${pt(cx - 155)} ${pt(cy - 165)}H${pt(cx + 155)}L${pt(cx)} ${pt(cy - 10)}Z" fill="#000000"/>` : ""
    return { svg: box + drop, label: label(text, x + 3 * PX, bx - PX, 3 * PX) }
  }
  return { svg: "" }
}
