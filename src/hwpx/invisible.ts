/**
 * HWPX 보이지 않게 적힌 글 찾기 (invisible-text.ts): 글자 모양(hh:charPr)으로 후보를 가리고, 흰 글자는 그 글 뒤의 바탕을 본다.
 * 바탕은 글에 가까운 것부터 문단 배경(paraPr 의 hh:border) → 칸(hp:tc) → 표 영역(hp:cellzone) → 표(hp:tbl) → 글상자 채움(hc:fillBrush) →
 * 바깥 문단·칸 …, 끝에 쪽 배경(hp:pageBorderFill)이다. 표 쪽 차례는 렌더러가 한컴 PDF 로 확인한 칠하는 차례(render/table-borders.ts)와 같다.
 * 묶이지 않고 글 뒤에 놓인 그림·도형, 바탕쪽, 형광펜은 보지 않는다: 자리를 조판해야 알 수 있어 그 위의 흰 글자도 알린다
 */

import { INVISIBLE_PT, isWhitishHex, noteInvisible, type Ground, type InvisiblePiece, type InvisibleReason } from "../invisible-text.js"
import { parseBrush } from "../render/head-styles.js"
import { childrenByLocalName, elementChildren, localName, rawTextContent } from "../shared/xml.js"
import { findChildByLocalName, type WalkCtx } from "./parser-shared.js"
import { PH_OPEN, runHasOnlyText } from "./section-nodes.js"
import type { HwpxCharProperty } from "./styles.js"

/** 후보 글자 모양이 있는 문서의 바탕: 칠하는 hh:borderFill id 와 문단 배경을 칠하는 hh:paraPr id */
export interface HwpxGrounds { fills: Map<string, Ground>; paraFills: Map<string, Ground> }

/** 채움(hc:fillBrush)이 칠하는 바탕: 면색·무늬·그러데이션 색이 모두 흰색 계열이면 흰 바탕, 그림은 늘 칠한 바탕 */
function brushGround(el: Element | null): Ground | undefined {
  const b = parseBrush(el)
  if (!b) return undefined
  const colors = [b.color, b.hatch?.color, ...b.grad?.colors ?? []].filter(c => c !== undefined)
  return b.image || colors.some(c => !isWhitishHex(c)) ? "painted" : "white"
}

/** 상대 크기(hh:relSz)는 언어마다 있다. 가장 큰 것으로 줄여도 작은 글자만 작은 글자로 본다 */
const LANGS = ["hangul", "latin", "hanja", "japanese", "other", "symbol", "user"]

/** 글자 모양이 보이지 않는 글 후보인가: 상대 크기까지 곱한 크기가 3pt 미만이면 "size", 흰색 계열 글자면 "color". 음영·글자 채움이 있거나
 *  색 그림자·양각·음각으로 글자 꼴이 비치는 흰 글자는 보이는 글이다 */
function charInvisibility(charPr: Element): InvisibleReason | undefined {
  const height = parseInt(charPr.getAttribute("height") ?? "", 10), rel = findChildByLocalName(charPr, "relSz")
  const scale = rel ? Math.max(...LANGS.map(k => Number(rel.getAttribute(k)) || 100)) : 100
  if (height > 0 && height * scale < INVISIBLE_PT * 100 * 100) return "size"
  if (!isWhitishHex(charPr.getAttribute("textColor"))) return undefined
  const shade = charPr.getAttribute("shadeColor"), shadow = findChildByLocalName(charPr, "shadow")
  if (shade && /^#/.test(shade) && !isWhitishHex(shade)) return undefined
  if (/^(?:DROP|CONTINUOUS)$/.test(shadow?.getAttribute("type") ?? "") && !isWhitishHex(shadow!.getAttribute("color"))) return undefined
  return findChildByLocalName(charPr, "emboss") || findChildByLocalName(charPr, "engrave") ? undefined : "color"
}

const byTag = (doc: Document, name: string): Element[] => {
  const els = doc.getElementsByTagName(`hh:${name}`)
  return Array.from(els.length ? els : doc.getElementsByTagName(name))
}

/** 보이지 않는 글 후보인 글자 모양에 표시하고(HwpxCharProperty.invisible) 바탕 표를 돌려준다. 후보가 없는 문서는 undefined: 본문을 걸으며 아무것도 모으지 않는다 */
export function markFaintChars(doc: Document, props: Map<string, HwpxCharProperty>): HwpxGrounds | undefined {
  const found: Array<[Element, InvisibleReason]> = []
  for (const el of byTag(doc, "charPr")) { const reason = charInvisibility(el); if (reason) found.push([el, reason]) }
  if (!found.length) return undefined
  const fills = new Map<string, Ground>(), paraFills = new Map<string, Ground>()
  for (const el of byTag(doc, "borderFill")) {
    const ground = brushGround(findChildByLocalName(el, "fillBrush"))
    if (ground) fills.set(el.getAttribute("id") ?? "", ground)
  }
  for (const el of byTag(doc, "paraPr")) {
    const ground = fills.get(findChildByLocalName(el, "border")?.getAttribute("borderFillIDRef") ?? "")
    if (ground) paraFills.set(el.getAttribute("id") ?? "", ground)
  }
  for (const [el, reason] of found) {
    const prop = props.get(el.getAttribute("id") ?? "")
    if (prop && !(reason === "color" && fills.get(el.getAttribute("borderFillIDRef") ?? "") === "painted")) prop.invisible = reason
  }
  return { fills, paraFills }
}

/** 문단을 걸으며 적어 둔 후보 실행(hp:run): 문단 글에서 그 실행이 더한 자리 [from, to) */
export interface FaintRun { run: Element; reason: InvisibleReason; from: number; to: number }

/**
 * 후보 실행의 글을 문단 글(걷기를 막 끝낸 것)에서 떼어 낸다. 실행마다 떼면 글을 이어 붙이는 문자열이 그때마다 펴져 실행 수의 제곱 시간이 든다.
 * 수식·양식 단추 같은 개체는 제 색과 크기로 그려지므로 개체가 든 실행은 hp:t 글만 센다(개체만 담은 실행의 글자 모양은 화면에 드러나지 않아
 * 흰 글자나 1pt 여도 글쓴이가 모른다). 누름틀 안내문 표지가 끼어 자리가 밀린 문단도 hp:t 글로 센다
 */
export function faintPieces(runs: FaintRun[], text: string): InvisiblePiece[] {
  const out: InvisiblePiece[] = [], shifted = text.includes(PH_OPEN)
  let end = 0, apart = false
  for (const { run, reason, from, to } of runs) {
    const plain = runHasOnlyText(run), gap = text.slice(end, from), last = out[out.length - 1]
    const own = plain && !shifted ? text.slice(from, to) : childrenByLocalName(run, "t").map(t => rawTextContent(t)).join("")
    if (gap.trim()) apart = true
    else if (last && !apart) last.text += gap
    if (own.trim()) { out.push({ text: own, reason, apart }); apart = false } else if (last && !apart) last.text += own
    if (!plain && text.slice(from, to).trim() !== own.trim()) apart = true // 개체가 낸 글은 보이는 글이다
    end = to
  }
  return out
}

/** 표마다 색을 칠하거나 흰색으로 칠한 영역(hp:cellzone): 시작 행·열, 끝 행·열, 바탕 */
const zonesOf = new WeakMap<Element, Array<[number, number, number, number, Ground]>>()
/** 칸(tc)이 든 표 영역의 바탕. 겹친 영역은 뒤 것이 위에 칠해진다. 끝 칸이 병합이어도 칸 주소는 영역 안에 든다 */
function zoneGround(tbl: Element, tc: Element, fills: Map<string, Ground>): Ground | undefined {
  const num = (e: Element | null, k: string) => Number(e?.getAttribute(k) ?? NaN)
  let zones = zonesOf.get(tbl)
  if (!zones) {
    zonesOf.set(tbl, zones = [])
    // 영역 목록은 행보다 앞에 있다: 행이 나오면 그만 본다
    for (let c = tbl.firstChild; c && !(c.nodeType === 1 && localName(c as Element) === "tr"); c = c.nextSibling) {
      if (c.nodeType !== 1 || localName(c as Element) !== "cellzoneList") continue
      for (const z of elementChildren(c as Element)) {
        const fill = fills.get(z.getAttribute("borderFillIDRef") ?? "")
        if (fill) zones.push([num(z, "startRowAddr"), num(z, "startColAddr"), num(z, "endRowAddr"), num(z, "endColAddr"), fill])
      }
    }
  }
  if (!zones.length) return undefined
  const addr = findChildByLocalName(tc, "cellAddr"), row = num(addr, "rowAddr"), col = num(addr, "colAddr")
  let ground: Ground | undefined
  for (const [r0, c0, r1, c1, fill] of zones) if (row >= r0 && row <= r1 && col >= c0 && col <= c1) ground = fill
  return ground
}

const SHAPES = new Set(["rect", "ellipse", "arc", "polygon", "curve"])
/** 묶음 개체에 색을 칠한 도형이나 그림이 있는가, 구역의 쪽 배경이 색을 칠하는가: 요소마다 한 번만 본다 */
const paintedInside = new WeakMap<Element, boolean>()
function holdsPaint(el: Element, look: (el: Element) => boolean): Ground | undefined {
  let painted = paintedInside.get(el)
  if (painted === undefined) paintedInside.set(el, painted = look(el))
  return painted ? "painted" : undefined
}
/** 묶음 개체: 안에서 도형끼리 겹친 자리는 재지 않고, 색을 칠한 도형이나 그림이 함께 묶여 있으면 그 위의 글로 본다(행정업무운영 편람의 쪽 머리띠) */
function groupPaints(group: Element): boolean {
  const stack = [group] // 묶음 수천 겹에서 호출 스택이 넘치지 않게
  for (let el = stack.pop(); el; el = stack.pop()) for (const c of elementChildren(el)) {
    const tag = localName(c)
    if (tag === "container") stack.push(c)
    else if (tag === "pic" || (SHAPES.has(tag) && brushGround(findChildByLocalName(c, "fillBrush")) === "painted")) return true
  }
  return false
}

/** 문단 글 뒤의 바탕과, 쪽마다 되풀이하는 머리말·꼬리말인가. 메모 글은 본문이 아니라 null */
function placeOf(para: Element, { fills, paraFills }: HwpxGrounds): { ground?: Ground; running: boolean } | null {
  const fillOf = (el: Element) => fills.get(el.getAttribute("borderFillIDRef") ?? "")
  let ground: Ground | undefined, running = false, ownPlace = false, cell: Element | undefined, root = para
  for (let n = para as Element | null; n && n.nodeType === 1; n = n.parentNode as Element | null) {
    root = n
    const tag = localName(n)
    if (tag === "fieldBegin") return null
    if (tag === "header" || tag === "footer") running = true
    // 머리말·각주는 쪽의 제자리에 찍힌다: 그것을 단 칸·문단의 바탕과 상관없다
    if (running || tag === "footNote" || tag === "endNote") ownPlace = true
    if (ground || ownPlace) continue
    if (tag === "p") ground = paraFills.get(n.getAttribute("paraPrIDRef") ?? "")
    else if (tag === "tc") ground = fillOf(cell = n)
    else if (tag === "tbl") ground = (cell && zoneGround(n, cell, fills)) ?? fillOf(n)
    else if (SHAPES.has(tag)) ground = brushGround(findChildByLocalName(n, "fillBrush"))
    else if (tag === "container") ground = holdsPaint(n, groupPaints)
  }
  ground ??= holdsPaint(root, r => ["hp:pageBorderFill", "pageBorderFill"].some(t => Array.from(r.getElementsByTagName(t)).some(e => fillOf(e) === "painted")))
  return { ground, running }
}

/** 문단을 다 읽었다: 모은 후보의 바탕을 보고 보이지 않는 글만 문서 모음에 넣는다. 같은 문단을 두 번 읽어도 한 번만. text 는 블록에 실리는 문단 글 */
export function noteFaint(para: Element, pieces: InvisiblePiece[], text: string, ctx: WalkCtx): void {
  const { log, seen } = ctx.shared.invisible, grounds = ctx.styleMap?.grounds
  if (!pieces.length || !grounds || seen.has(para)) return
  seen.add(para)
  const place = placeOf(para, grounds)
  if (!place) return
  let hidden = pieces
  if (place.ground === "painted") {
    // 칠한 바탕 위의 흰 글자는 보이는 글이다
    hidden = []
    let apart = false
    for (const p of pieces) if (p.reason === "color") apart = true; else { hidden.push({ ...p, apart: p.apart || apart }); apart = false }
  }
  noteInvisible(log, hidden, text, place.running ? undefined : ctx.page)
}
