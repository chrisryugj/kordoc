/**
 * 쪽 장식과 쪽 번호(svg-section 에서 나눔): 쪽 테두리·배경, 바탕쪽을 찍는 차례, 단 구분선, 머리말·꼬리말 세로 정렬, 쪽 번호와 쪽 번호 필드
 */
// slop-gate: off (svg-section.ts 의 코드를 글자 그대로 옮겼다: 주석을 바꾸지 않는다)

import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { DEFAULT_CHAR, docColor, hwpFaceToCssStack } from "./head-styles.js"
import { formatHeadNumber } from "./para-number.js"
import { ln, elements, num, findFirst, isDeletedControl, pageFieldText, cellContentExtent } from "./para-model.js"
import { bodyControls, sectionPageNumbers } from "../hwpx/running-stories.js"
import { type PageStory } from "./page-stories.js"
import { type ColumnLine } from "./column-regions.js"
import { emit, drawText, type Ctx, type PageNumDecl, type PaintJob } from "./svg-content.js"
import { textParts } from "./text-run.js"
import { EdgeLines, lineSvg } from "./line-style.js"
import { boxFillSvg } from "./fill-paint.js"
import { addBoxEdges } from "./table-borders.js"

/**
 * 쪽 테두리와 쪽 배경(secPr pageBorderFill).
 * 테두리는 textBorder="CONTENT" 면 용지 가장자리에서 오프셋만큼 안쪽(한컴 PDF 실측: 오프셋 왼쪽 1984 → x 19.84pt, 위 5669 → y 56.69pt), "PAPER" 면
 * 본문 영역에서 오프셋만큼 바깥쪽 사각형이다. 이름과 반대지만 쪽 테두리가 있는 짝 71문서가 모두 그렇다(CONTENT 51·PAPER 20). 쪽 짝·홀은 type 으로 고른다.
 * 배경은 테두리 자리와 따로 채울 영역(fillArea)을 칠한다. 돌려주는 것은 쪽마다의 배경이고, 글 뒤 개체와 바탕쪽보다 아래에 깔아야 한다.
 */
export function drawPageDecor(root: Element, paraPages: Map<Element, number[]>, ctx: Ctx, numberOf: (page: number) => number): string[] {
  const { PW, PH, ML, MT, BODY_W, BODY_H } = ctx.geom, backs: string[] = []
  const secPr = findFirst(root, "secPr"), pagePr = findFirst(root, "pagePr"), margin = pagePr ? findChildByLocalName(pagePr, "margin") : null
  const fills = secPr ? elements(secPr).filter(e => ln(e) === "pageBorderFill") : []
  // 구역 visibility 의 테두리·배경 보이기(SHOW_FIRST 는 구역 첫 쪽만, HIDE_FIRST 는 첫 쪽 빼고)와 쪽 감추기(pageHiding hideBorder·hideFill)가 든 쪽
  // (rhwp issue10071 coanchored_float_order 한컴 2020 PDF: fill="SHOW_FIRST" 구역의 남색 배경은 1쪽에만, 감춘 쪽은 배경 없음)
  const vis = secPr ? findChildByLocalName(secPr, "visibility") : null
  const shown = (mode: string | null | undefined, page: number): boolean => mode === "SHOW_FIRST" ? page === 0 : mode === "HIDE_FIRST" ? page !== 0 : true
  const hideBorder = new Set<number>(), hideFill = new Set<number>()
  const on = (el: Element, a: string): boolean => /^(1|true)$/.test(el.getAttribute(a) ?? "")
  for (const { ctrl, page } of bodyControls(root, p => paraPages.get(p)?.[0] ?? 0, isDeletedControl)) {
    const ph = findChildByLocalName(ctrl, "pageHiding")
    if (ph && on(ph, "hideBorder")) hideBorder.add(page)
    if (ph && on(ph, "hideFill")) hideFill.add(page)
  }
  for (let page = 0; page < ctx.pages.length; page++) {
    const n = numberOf(page), dx = n % 2 ? 0 : ctx.geom.mirrorDx ?? 0
    // 양쪽(BOTH) 항목이 선·배경을 가지면 그것, 아니면 그 쪽 짝·홀 항목(한컴 저장본은 세 항목을 늘 쓰고, PDF 는 BOTH 테두리를 홀·짝 쪽 모두에 그린다)
    const visible = (f: Element | undefined) => { const b = f ? ctx.styles.borderFill.get(f.getAttribute("borderFillIDRef") ?? "") : undefined; return b && (b.top || b.bottom || b.left || b.right || b.fill || b.brush) ? b : undefined }
    const both = fills.find(f => (f.getAttribute("type") ?? "BOTH") === "BOTH"), parity = fills.find(f => f.getAttribute("type") === (n % 2 ? "ODD" : "EVEN"))
    const pf = visible(both) ? both : parity
    const bf = visible(pf)
    ctx.page = page
    if (pf && bf) {
      const off = findChildByLocalName(pf, "offset"), l = num(off, "left"), r = num(off, "right"), t = num(off, "top"), b = num(off, "bottom")
      const body = { x: ML + dx, y: MT, w: BODY_W, h: BODY_H }
      const head = on(pf, "headerInside") ? num(margin, "header") : 0, foot = on(pf, "footerInside") ? num(margin, "footer") : 0
      const box = pf.getAttribute("textBorder") === "PAPER" ? { x: body.x - l, y: MT - t - head, w: BODY_W + l + r, h: BODY_H + t + b + head + foot } : { x: l, y: t, w: PW - l - r, h: PH - t - b }
      const area = pf.getAttribute("fillArea")
      if (area !== "NONE" && shown(vis?.getAttribute("fill"), page) && !hideFill.has(page)) backs[page] = boxFillSvg(bf, area === "BORDER" ? box : area === "PAGE" ? body : { x: 0, y: 0, w: PW, h: PH }, ctx.paint)
      if (shown(vis?.getAttribute("border"), page) && !hideBorder.has(page)) {
        const lines = new EdgeLines()
        addBoxEdges(lines, bf, box)
        for (const s of lines.lines()) emit(ctx, s)
      }
    }
  }
  return backs
}

/** 쪽 page 의 바탕쪽 하나를 본문과 같은 차례로 찍는다: 글 뒤 개체, 글, 나머지 개체(같은 층은 zOrder 차례) */
export function drawStacked(ctx: Ctx, page: number, draw: () => void): void {
  const out = ctx.pages, text: string[][] = [], jobs: PaintJob[] = []
  text[page] = []
  ctx.pages = text
  ctx.paintJobs = jobs
  draw()
  ctx.pages = out
  ctx.paintJobs = null
  jobs.sort((a, b) => a.layer - b.layer || a.z - b.z)
  for (const job of jobs) if (job.layer < 0) job.draw()
  text.forEach((parts, at) => { for (const s of parts) (out[at] ??= []).push(s) })
  for (const job of jobs) if (job.layer >= 0) job.draw()
}

/** 단 구분선. (x0, y0) 는 단 영역이 든 본문·바탕쪽 영역의 왼쪽 위(HWPUNIT), 쪽마다 맞쪽 이동은 부르는 쪽이 준다 */
export function drawColumnLines(lines: ColumnLine[], ctx: Ctx, x0: (page: number) => number, y0: number): void {
  for (const { page, x, top, bottom, style } of lines) {
    const type = style.getAttribute("type") ?? "SOLID", w = (Number.parseFloat(style.getAttribute("width") ?? "0.12") || 0.12) * 2.834645, color = docColor(style.getAttribute("color"), "#000000")!
    ctx.page = page
    emit(ctx, lineSvg(x0(page) + x, y0 + top, x0(page) + x, y0 + bottom, type === "CIRCLE" ? { type, widthPt: 1.52 * w, color, dotStep: 3.64 * w } : { type, widthPt: w, color }))
  }
}

/** 머리말·꼬리말 목록의 세로 정렬: 영역에서 내용 높이를 뺀 만큼 내린다. 내용이 영역보다 크면 그대로다
 *  (한컴 PDF 꼬리말 13문서: 영역 4819 에 마지막 줄 바닥 3500 이면 13.19pt 아래. 내용 높이에는 문단에 걸린 어울림 그림도 든다) */
export function storyShift(story: PageStory, ctx: Ctx): number {
  const va = story.sub.getAttribute("vertAlign")
  if (story.area === undefined || (va !== "BOTTOM" && va !== "CENTER")) return 0
  const free = Math.max(0, story.area - cellContentExtent({ el: story.sub, ca: 0, ra: 0, cs: 1, rs: 1, w: 0, h: 0, bfId: null, sub: story.sub, marginL: 0, marginR: 0, marginT: 0, marginB: 0 }, ctx.extentMemo))
  return va === "CENTER" ? free / 2 : free
}

interface PageNumbering { decls: PageNumDecl[]; hidden: Set<number>; numberOf: (page: number) => number }

/** 구역의 쪽 번호 위치·감춘 쪽과, 구역 안 쪽(0부터) → 쪽 번호. 쪽 번호 위치(pageNum)가 없는 구역도 새 번호는 센다 */
export function pageNumbering(root: Element, paraPages: Map<Element, number[]>, ctx: Ctx): PageNumbering {
  // 위치 컨트롤이 없는 구역은 앞 구역 위치를 잇는다(같은 판 한컴 PDF: 첫 구역에만 pageNum 이 든 문서가 다음 구역 쪽에도 번호를 찍는다).
  // 위치가 여럿이면 그 쪽까지 나온 마지막 것이 이긴다(한컴 PDF: 첫 문단에 없음(NONE), 이어 아래 가운데가 든 문서가 번호를 찍는다)
  const decls: PageNumDecl[] = ctx.pageNumDecl ? [{ ...ctx.pageNumDecl, page: 0 }] : []
  const hidden = new Set<number>()
  const pageOf = (p: Element): number => paraPages.get(p)?.[0] ?? 0
  for (const { ctrl, run, page } of bodyControls(root, pageOf, isDeletedControl)) {
    const pn = findChildByLocalName(ctrl, "pageNum"), ph = findChildByLocalName(ctrl, "pageHiding")
    if (pn) decls.push({ el: pn, page, prId: run?.getAttribute("charPrIDRef") ?? null })
    if (ph && num(ph, "hidePageNum")) hidden.add(page)
  }
  // 새 번호(hp:newNum)로 다시 세고, 없으면 앞 구역 번호를 잇는다(sectionPageNumbers, 파서 머리말 차트와 같은 셈)
  return { decls, hidden, numberOf: sectionPageNumbers(root, pageOf, isDeletedControl, ctx.pageNumBase) }
}

/** 머리말·꼬리말·바탕쪽 안 쪽 번호 필드(autoNum numType="PAGE")에 그 쪽 번호를 적는다. 빈 글이면 "○○고등학교 [쪽 번호]" 꼬리말이 이름만 찍혔다.
 *  전체 쪽 수 필드(numType="TOTAL_PAGE")에는 문서 쪽 수 total(rhwp issue9873 master-number 한컴 2020 PDF: 바탕쪽 "1/2"·"2/2", 비워 "1/" 로 찍었다) */
export function setPageFields(el: Element, n: number, total: number): void {
  const type = ln(el) === "autoNum" ? el.getAttribute("numType") : null
  if (type === "PAGE" || type === "TOTAL_PAGE") {
    const f = findChildByLocalName(el, "autoNumFormat")
    pageFieldText.set(el, (f?.getAttribute("prefixChar") ?? "") + formatHeadNumber(type === "PAGE" ? n : total, f?.getAttribute("type") ?? "DIGIT") + (f?.getAttribute("suffixChar") ?? ""))
  }
  for (const c of elements(el)) setPageFields(c, n, total)
}

/** 구역 안 요소에 쪽 번호·전체 쪽 수 필드가 있나 */
export function pageFieldsIn(root: Element, total = false): Element[] {
  return Array.from(root.getElementsByTagName("*") as unknown as Element[]).filter(e => ln(e) === "autoNum" && (e.getAttribute("numType") === "TOTAL_PAGE" || (!total && e.getAttribute("numType") === "PAGE")))
}

/** 본문·칸·글상자 문단 안 쪽 필드를 그 문단을 그릴 때 채우는 함수(필드가 없으면 undefined). 비워 두어 칸 글이 "-  /  -" 로 찍혔다
 *  (rhwp issue6986 cell-page-and-total-page 한컴 2020 PDF "- 1 / 1 -") */
export function bodyPageFields(root: Element, numberOf: (page: number) => number, total: number): ((p: Element, page: number) => void) | undefined {
  const byPara = new Map<Element, Element[]>()
  for (const f of pageFieldsIn(root)) {
    let p = f.parentNode as Element | null
    while (p && ln(p) !== "p") p = p.parentNode as Element | null
    if (p) byPara.set(p, [...(byPara.get(p) ?? []), f])
  }
  return byPara.size ? (p, page) => { for (const f of byPara.get(p) ?? []) setPageFields(f, numberOf(page), total) } : undefined
}

/** "쪽 번호" 스타일이 없는 문서의 쪽 번호 글자 모양: 한컴 기본 함초롬돋움 10pt */
const PAGE_NUM_DEFAULT = { ...DEFAULT_CHAR, face: "함초롬돋움", fontFamily: hwpFaceToCssStack("함초롬돋움") }

export function drawPageNumbers(root: Element, { decls, hidden, numberOf }: PageNumbering, ctx: Ctx): void {
  if (!decls.length) return
  const { PH, BODY_W } = ctx.geom
  const pagePr = findFirst(root, "pagePr"), margin = pagePr ? findChildByLocalName(pagePr, "margin") : null
  for (let page = 0; page < ctx.pages.length; page++) {
    const decl = decls.filter(d => d.page <= page).pop()
    if (!decl || hidden.has(page)) continue
    const pos = decl.el.getAttribute("pos") ?? "BOTTOM_CENTER"
    if (pos === "NONE") continue
    const side = decl.el.getAttribute("sideChar") ?? ""
    // 글꼴·크기는 "쪽 번호" 스타일의 글자 모양(한컴 PDF: 그 스타일이 굴림이면 굴림, 함초롬돋움이면 함초롬돋움 — 컨트롤이 든 글자 모양과 무관).
    // 크기도 그 스타일 것이다(같은 판 짝: 12pt 스타일 두 문서 모두 PDF 12pt, 10pt 스타일 291문서 10pt).
    // 스타일이 없으면 한컴 기본인 함초롬돋움 10pt 보통 굵기다(한컴 PDF: 스타일 없는 생성 보고서 네 개 모두 HCRDotum 10pt, "- 1 -" 빈칸 0.5em).
    // 컨트롤이 든 글자 모양을 빌리면 제목 글꼴(HY헤드라인M 진하게)로 굵고 붙게 찍혔다
    const st = ctx.styles.pageNumCharPr != null ? ctx.styles.charPr.get(ctx.styles.pageNumCharPr) ?? DEFAULT_CHAR : PAGE_NUM_DEFAULT
    const n = numberOf(page)
    const text = side ? `${side} ${formatHeadNumber(n, decl.el.getAttribute("formatType") ?? "DIGIT")} ${side}` : formatHeadNumber(n, decl.el.getAttribute("formatType") ?? "DIGIT")
    const w = textParts(text, st).reduce((a, p) => a + p.w, 0)
    // 가운데는 본문 영역 가운데(같은 판 한컴 PDF: 왼 5669·오른 6028 여백 쪽의 "- 1 -" 이 용지 가운데보다 1.8pt 왼쪽).
    // 바깥쪽은 홀수 쪽 오른쪽·짝수 쪽 왼쪽이고 안쪽은 그 반대다(rhwp hwpspec 20·21쪽)
    const odd = n % 2 !== 0, ML = ctx.geom.ML + (odd ? 0 : ctx.geom.mirrorDx ?? 0)
    const right = /RIGHT/.test(pos) || /^OUTSIDE/.test(pos) && odd || /^INSIDE/.test(pos) && !odd
    const x = right ? ML + BODY_W - w : /LEFT|SIDE/.test(pos) ? ML : ML + (BODY_W - w) / 2
    // 아래쪽 번호는 꼬리말 영역 바닥(아래 여백 위)에 놓인다 — 꼬리말 영역이 0 이면 아래 여백 가운데 위(한컴 PDF: 아래 2834·꼬리말 0 쪽 번호 기준선 쪽 위에서 825.3pt)
    const y = /TOP/.test(pos) ? num(margin, "top", 5668) - 225 : num(margin, "footer", 0) > 0 ? PH - num(margin, "bottom", 4252) - 225 : PH - Math.round(num(margin, "bottom", 4252) / 2) - 243
    ctx.page = page
    drawText(ctx, text, x, y, st)
  }
}
