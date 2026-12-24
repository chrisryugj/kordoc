/**
 * DOCX 보이지 않게 적힌 글 찾기 (invisible-text.ts): 실행(w:r)에 직접 건 글자 색(w:color)이 흰색 계열이거나 글자 크기(w:sz, 반 pt)가 3pt 미만인 글.
 * 본문·머리글·바닥글·각주·미주를 본다. 흰 글자는 글에 가장 가까운 칠한 바탕이 흰색이 아니면 보이는 글이다: 형광펜(w:highlight)·실행 음영 →
 * 문단 음영 → 칸·표 음영(w:shd) → 글상자 채움(wps:spPr, VML fillcolor) → 바깥 …, 끝에 쪽 배경(w:background). 음영은 스타일이 준 것도 보지만 스타일로 물려받은
 * 글자 색·크기는 보지 않는다(직접 서식만). 숨긴 글(w:vanish)은 종전대로 출력에서 빠지므로(HIDDEN_TEXT_FILTERED) 여기서 세지 않는다
 */

import { INVISIBLE_PT, isWhitishHex, noteInvisible, type Ground, type InvisibleLog, type InvisiblePiece, type InvisibleReason } from "../invisible-text.js"
import { effectiveChildElements, findElements, getAttr, getChildElements, matchesLocal } from "./xml.js"

/** 파트 XML 에 후보(흰색 계열 w:color, 반 pt 5 이하 w:sz)가 있는가: 없으면 걷지 않는다 */
export const INVISIBLE_RUN_HINT = /<w:color\b[^<>]*\bw:val="[Ff][89a-fA-F][Ff][89a-fA-F][Ff][89a-fA-F]"|<w:sz\b[^<>]*\bw:val="[0-5]"/

const child = (el: Element | undefined, name: string): Element | undefined => el && getChildElements(el, name)[0]
const HEX = /^[0-9a-f]{6}$/i

/** 음영(w:shd)이 칠하는 바탕. 무늬(clear·nil 이 아닌 값)는 무늬 색으로 칠한다 */
function shadeGround(shd: Element | undefined): Ground | undefined {
  if (!shd) return undefined
  const fill = getAttr(shd, "fill") ?? ""
  if (!/^(?:clear|nil)$/i.test(getAttr(shd, "val") ?? "clear") && !isWhitishHex(getAttr(shd, "color"))) return "painted"
  return !HEX.test(fill) ? undefined : isWhitishHex(fill) ? "white" : "painted"
}

/** 도형 채움의 색이 흰색 계열인가: RGB 값, 또는 밝기를 바꾸지 않은 테마 바탕색(Word 글상자의 기본 채움 lt1) */
function whiteColor(fill: Element): boolean {
  const rgb = child(fill, "srgbClr"), theme = child(fill, "schemeClr")
  return rgb ? isWhitishHex(getAttr(rgb, "val")) : !!theme && /^(?:bg1|lt1)$/.test(getAttr(theme, "val") ?? "") && !theme.getElementsByTagName("*").length
}

/** 그리기 도형(wps:wsp)의 바탕: 도형 속성의 채움, 없으면 도형 스타일의 채움(fillRef, idx 0 은 채움 없음) */
function shapeGround(wsp: Element): Ground | undefined {
  const spPr = child(wsp, "spPr"), solid = child(spPr, "solidFill"), ref = child(child(wsp, "style"), "fillRef")
  if (child(spPr, "noFill")) return undefined
  if (["gradFill", "blipFill", "pattFill"].some(f => child(spPr, f))) return "painted"
  if (solid) return whiteColor(solid) ? "white" : "painted"
  return !ref || getAttr(ref, "idx") === "0" ? undefined : whiteColor(ref) ? "white" : "painted"
}

/** 묶은 도형(wpg:wgp)마다 색을 칠한 도형이나 그림이 함께 묶여 있는가: 있으면 그 위의 글로 본다 (HWPX 묶음 개체와 같다) */
const paintedInside = new WeakMap<Element, boolean>()
function groupGround(group: Element): Ground | undefined {
  let painted = paintedInside.get(group)
  if (painted === undefined) {
    painted = false
    const stack = [group]
    for (let el = stack.pop(); el && !painted; el = stack.pop()) for (const c of effectiveChildElements(el)) {
      if (matchesLocal(c, "grpSp")) stack.push(c)
      else if (matchesLocal(c, "pic") || (matchesLocal(c, "wsp") && shapeGround(c) === "painted")) painted = true
    }
    paintedInside.set(group, painted)
  }
  return painted ? "painted" : undefined
}

/** 문서 하나의 바탕 조회: 스타일이 주는 음영과 쪽 배경 */
export interface DocxGrounds { styleGround(pr: Element | undefined, ref: string): Ground | undefined; page?: Ground }

/** basedOn 으로 거슬러 볼 스타일 수: 서로를 물려받는 스타일에서 멈추게 */
const MAX_BASED_ON = 32

/** 스타일(w:pStyle·w:rStyle·w:tblStyle)이 주는 음영. 표 스타일은 머리 행처럼 일부만 칠해도 표 전체를 칠한 것으로 본다. basedOn 으로 물려받은 것까지 */
export function docxGrounds(doc: Document, styles?: Document): DocxGrounds {
  const byId = new Map<string, { ground?: Ground; base: string }>()
  for (const style of styles ? findElements(styles, "style") : []) {
    const shades = findElements(style, "shd").map(shadeGround), base = child(style, "basedOn")
    byId.set(getAttr(style, "styleId") ?? "", { ground: shades.includes("painted") ? "painted" : shades.find(g => g), base: (base && getAttr(base, "val")) ?? "" })
  }
  // 쪽 배경을 칠한 문서는 흰 글자가 보인다
  const bg = findElements(doc, "background")[0], color = bg ? getAttr(bg, "color") ?? "" : ""
  return {
    styleGround: (pr, ref) => {
      const el = child(pr, ref)
      let style = byId.get((el && getAttr(el, "val")) ?? "")
      for (let n = 0; style && !style.ground && n < MAX_BASED_ON; n++) style = byId.get(style.base)
      return style?.ground
    },
    ...(HEX.test(color) && !isWhitishHex(color) ? { page: "painted" as const } : {}),
  }
}

/** 문단 뒤의 바탕 */
function paraGround(para: Element, { styleGround, page }: DocxGrounds): Ground | undefined {
  let ground: Ground | undefined
  for (let n = para as Element | null; n && n.nodeType === 1 && !ground; n = n.parentNode as Element | null) {
    if (matchesLocal(n, "p")) ground = shadeGround(child(child(n, "pPr"), "shd")) ?? styleGround(child(n, "pPr"), "pStyle")
    else if (matchesLocal(n, "tc")) ground = shadeGround(child(child(n, "tcPr"), "shd"))
    else if (matchesLocal(n, "tbl")) ground = shadeGround(child(child(n, "tblPr"), "shd")) ?? styleGround(child(n, "tblPr"), "tblStyle")
    else if (matchesLocal(n, "wsp")) ground = shapeGround(n)
    else if (matchesLocal(n, "wgp")) ground = groupGround(n)
    // VML 도형(w:pict): 채움 기본값은 흰색이다
    else if (/(?:^|:)(?:shape|rect|roundrect|oval)$/.test(n.tagName) && !/^(?:f|false)$/i.test(n.getAttribute("filled") ?? "")) {
      ground = /^(?:white|window|#fff(?:fff)?)\b/i.test(n.getAttribute("fillcolor") ?? "white") ? "white" : "painted"
    }
  }
  return ground ?? page
}

/** 실행이 보이지 않는 글 후보인가: 형광펜·실행 음영 위의 흰 글자와 숨긴 글(w:vanish)은 아니다 */
function runInvisibility(rPr: Element | undefined, { styleGround }: DocxGrounds): InvisibleReason | undefined {
  const vanish = child(rPr, "vanish"), size = child(rPr, "sz"), color = child(rPr, "color"), highlight = child(rPr, "highlight")
  if (!rPr || (vanish && !/^(?:0|false|off)$/i.test(getAttr(vanish, "val") ?? ""))) return undefined
  if (size && parseInt(getAttr(size, "val") ?? "", 10) < INVISIBLE_PT * 2) return "size"
  if (!color || !isWhitishHex(getAttr(color, "val"))) return undefined
  if (highlight && !/^(?:none|white)$/i.test(getAttr(highlight, "val") ?? "none")) return undefined
  return (shadeGround(child(rPr, "shd")) ?? styleGround(rPr, "rStyle")) === "painted" ? undefined : "color"
}

/** 파트(본문·머리글·각주 …)의 실행을 걸어 보이지 않는 글을 모은다. 지운 글과 mc:Fallback(mc:Choice 의 사본)은 결과에 없으니 뺀다 */
export function collectDocxInvisible(part: Document, grounds: DocxGrounds, log: InvisibleLog): void {
  // 글상자 문단은 바깥 문단의 실행 사이에 끼어 있다: 문단마다 따로 모은다
  const paras = new Map<Element, { pieces: InvisiblePiece[]; context: string; apart: boolean; painted?: boolean }>()
  for (const run of findElements(part, "r", true)) {
    const text = getChildElements(run, "t").map(t => t.textContent ?? "").join("")
    let p = run.parentNode as Element | null
    while (p && p.nodeType === 1 && !matchesLocal(p, "p")) p = p.parentNode as Element | null
    if (!text || !p) continue
    let own = paras.get(p)
    if (!own) paras.set(p, own = { pieces: [], context: "", apart: false })
    own.context += text
    const last = own.pieces[own.pieces.length - 1]
    if (!text.trim()) { if (last && !own.apart) last.text += text; continue }
    let reason = runInvisibility(child(run, "rPr"), grounds)
    if (reason === "color" && (own.painted ??= paraGround(p, grounds) === "painted")) reason = undefined
    if (reason) own.pieces.push({ text, reason, apart: own.apart })
    own.apart = !reason
  }
  for (const { pieces, context } of paras.values()) if (pieces.length) noteInvisible(log, pieces, context, undefined)
}
