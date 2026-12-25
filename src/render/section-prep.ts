/**
 * 구역 DOM 을 짜기 전에 손보는 것 — 한 파일에 든 여러 구역 가르기, 종이·단 기준 크기 바꾸기, 쓸 수 없는 최상위 조판 캐시 알아보기.
 * svg-render 의 구역 렌더(renderSectionToPages)와 HWPX 읽기(renderHwpxInternal)가 쓴다
 */

import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { ln, elements, num, findFirst, columnGeom, buildPara, hasControl, isDeletedControl, measureTableHeight, startsColumnZone } from "./para-model.js"
import type { PageGeom } from "./svg-content.js"
import type { RenderStyles } from "./head-styles.js"
import { maxOf } from "./layout.js"
import { noteBottom } from "./reflow-tables.js"
import { imagePixelCount } from "../qr.js"
import { MAX_PIXELS } from "../image/transcode.js"
import { isEmf } from "../image/emf.js"

/**
 * 구역 파일 하나에 구역 정의(secPr)가 든 최상위 문단이 여럿이면 그 문단마다 새 구역으로 가른다 — 한 구역 스트림에 구역 나누기를 거듭한 HWP
 * (문단마다 구역 정의·구역 나누기 비트)를 HWPX 로 바꾸면 한 파일에 secPr 이 여럿 남는다. 한컴 PDF: 수식 문단 넷이 각자 새 구역이라 4쪽(첫 구역 정의만 봐 1쪽에 겹쳤다)
 */
export function splitSectionParts(root: Element): Element[] {
  const kids = Array.from(root.childNodes as unknown as Node[])
  const first = kids.findIndex(k => k.nodeType === 1 && ln(k as Element) === "p")
  // 변경 추적으로 앞 문단에 합쳐진 문단(merged="1")의 구역 정의는 앞 구역에 묻혀 구역을 나누지 않는다
  const starts = kids.map((n, i) => (n.nodeType === 1 && i > first && ln(n as Element) === "p" && (n as Element).getAttribute("merged") !== "1" &&
    elements(n as Element).some(r => ln(r) === "run" && elements(r).some(c => ln(c) === "secPr")) ? i : -1)).filter(i => i >= 0)
  if (!starts.length) return [root]
  const parts: Element[] = [root]
  for (const [k, at] of starts.entries()) {
    const part = root.cloneNode(false) as unknown as Element
    for (const n of kids.slice(at, starts[k + 1] ?? kids.length)) part.appendChild(n)
    parts.push(part)
  }
  return parts
}

/**
 * 크기를 종이·쪽·단·문단 대비로 적은 개체(sz widthRelTo·heightRelTo 가 ABSOLUTE 가 아님)는 값이 0.01% 단위 비율이다 — HWPUNIT 로 바꿔 둔다.
 * 한컴 PDF: 종이 기준 42520·22238 그림이 종이 너비 425%·높이 222%(1871pt)로 찍혀 그 그림과 뒤 빈 문단이 각각 새 쪽(3쪽).
 * 그대로 읽으면 150×78mm 그림이 돼 세 문단이 한 쪽에 들었다. 문단 기준은 단 폭으로 잰다
 */
export function absoluteSizes(root: Element, g: PageGeom): void {
  const colW = columnGeom(findFirst(root, "colPr"), g.BODY_W).w
  const base = {
    width: new Map([["PAPER", g.PW], ["PAGE", g.BODY_W], ["COLUMN", colW], ["PARA", colW]]),
    height: new Map([["PAPER", g.PH], ["PAGE", g.BODY_H], ["COLUMN", g.BODY_H], ["PARA", g.BODY_H]]),
  }
  for (const sz of Array.from(root.getElementsByTagName("*") as unknown as Element[])) {
    if (ln(sz) !== "sz") continue
    for (const dim of ["width", "height"] as const) {
      const ref = base[dim].get(sz.getAttribute(`${dim}RelTo`) ?? "ABSOLUTE")
      if (!ref) continue
      sz.setAttribute(dim, String(Math.round(num(sz, dim) * ref / 10000)))
      sz.setAttribute(`${dim}RelTo`, "ABSOLUTE")
    }
  }
}

/**
 * 여백을 바꾸기 전 본문 폭으로 저장된 글 문단 줄이 시작하는 최상위 문단 순번, 없으면 −1. 한컴은 열 때 지금 본문 폭으로 다시 나누고 옛 쪽 경계를
 * 따르지 않는다(rhwp issue10032 stale_body_width_lines 한컴 2020·2024 PDF 14쪽: 문단 51~141 의 저장 줄 폭 42520 = 좌우 여백 30mm 때 본문 폭,
 * 지금 본문 48188. 저장 줄대로 15쪽).
 * 개체 없는 글 문단의 줄 오른쪽 끝(horzpos + horzsize)이 모두 한 값이고 지금 오른쪽 끝(본문 폭 − 문단 오른쪽 여백)보다 1000 넘게 왼쪽인 문단부터,
 * 그 뒤 개체 없는 글 문단이 모두 같은 옛 끝이고 열 개 이상일 때만. 줄 폭 0(폭을 적지 않은 저장)·지금 폭보다 넓은 줄과 다단·글 옆 개체 구역은 보지 않는다
 */
export function staleWidthStart(root: Element, BODY_W: number, styles: RenderStyles): number {
  if (Array.from(root.getElementsByTagName("*") as unknown as Element[]).some(e => ln(e) === "colPr" && num(e, "colCount") > 1)) return -1
  const ps = elements(root).filter(p => ln(p) === "p")
  for (const p of ps) for (const r of elements(p)) if (ln(r) === "run") for (const o of elements(r)) {
    const pos = findChildByLocalName(o, "pos")
    if (pos && pos.getAttribute("treatAsChar") !== "1" && /^(SQUARE|TIGHT|THROUGH)$/.test(o.getAttribute("textWrap") ?? "")) return -1
  }
  const colW = Math.floor(BODY_W / 4) * 4
  let start = -1, old = 0, count = 0
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i], lsa = findChildByLocalName(p, "linesegarray")
    const segs = lsa ? elements(lsa).filter(s => ln(s) === "lineseg") : []
    const m = buildPara(p)
    if (!segs.length || m.objs.length || !m.chars.some(c => c.ch.trim() !== "")) continue
    const right = num(segs[0], "horzpos") + num(segs[0], "horzsize")
    const exp = colW - (styles.paraGeom.get(p.getAttribute("paraPrIDRef") ?? "")?.marginRight ?? 0)
    const stale = right > 0 && right < exp - 1000 && segs.every(s => Math.abs(num(s, "horzpos") + num(s, "horzsize") - right) <= 8)
    if (start < 0) { if (stale) { start = i; old = right; count = 1 } continue }
    if (!stale || Math.abs(right - old) > 8) return -1
    count++
  }
  return count >= 10 ? start : -1
}

/** 최상위 문단 캐시가 쓸 수 없는지 — 쪽 나누기 없이 vertpos 0 인 문단이 셋 이상 잇달고, 그 앞 문단들 높이 합이 본문 높이 절반 이하.
 *  구역 중간에서 단 영역을 새로 여는 문단은 늘 0 부터 적힌다(rhwp shortcut: 한 줄짜리 두 단 영역과 소제목 영역이 번갈아 와 넷이 잇달아 0) */
export function staleTopCache(root: Element, BODY_H: number): boolean {
  if (BODY_H <= 0) return false
  let run = 0, sum = 0, head = true
  for (const p of elements(root)) {
    if (ln(p) !== "p") continue
    const zone = !head && startsColumnZone(p)
    head = false
    const lsa = findChildByLocalName(p, "linesegarray")
    const segs = lsa ? elements(lsa).filter(e => ln(e) === "lineseg") : []
    if (!segs.length) continue
    const v = num(segs[0], "vertpos")
    if (v !== 0 || zone || p.getAttribute("pageBreak") === "1" || p.getAttribute("columnBreak") === "1") { run = 0; sum = 0; continue }
    if (run >= 2 && sum <= BODY_H / 2) return true
    const last = segs[segs.length - 1]
    // 글자처럼 놓은 개체가 줄보다 크면(종이 기준 크기 그림 — 줄 높이는 원래 크기로 저장된다) 개체 높이로 센다: 쪽을 넘는 그림 문단은 쪽 하나를 채운다
    // 글 없는 문단의 문단 기준 떠 있는 개체도 그 높이(+ 세로 오프셋)로 센다: 쪽 높이 표 하나씩 든 앵커 문단은 줄이 모두 0 이어도 쪽마다 한 문단이다
    // (rhwp mafra-local-agri-rd-rfp-2027 한컴 2020 PDF 29쪽: 문단마다 69732 과제 표, 표를 빼고 세어 구역을 다시 짜 43쪽이었다). 글 있는 문단은 줄이
    // 개체에 밀려야 하니 0 에 남은 줄은 망가진 캐시다(rhwp issue2439 page_local_float_exclusion: 글 문단이 모두 0, 다시 짜야 한다)
    const kids = elements(p).flatMap(r => ln(r) === "run" ? elements(r) : [])
    const blank = !kids.some(c => ln(c) === "t" && (c.textContent ?? "").trim() !== "")
    const tallest = maxOf(kids.map(o => {
      const pos = findChildByLocalName(o, "pos")
      if (!pos) return 0
      const h = num(findChildByLocalName(o, "sz"), "height")
      if (pos.getAttribute("treatAsChar") === "1") return h
      return blank && (pos.getAttribute("vertRelTo") ?? "PARA") === "PARA" ? Math.max(0, num(pos, "vertOffset")) + h : 0
    }), 0)
    sum += Math.max(num(last, "vertpos") + num(last, "vertsize") + num(last, "spacing"), tallest)
    run++
  }
  return false
}

/** 최상위 줄이 쪽으로 되돌아가지 않고 본문 높이를 넘는 자리까지 이어지는 캐시 — 한컴 저장본은 쪽마다 0 부터 다시 센다(쪽 바닥을 넘친 줄은
 *  쪽마다 한 줄 몫이다). 본문 높이를 넘는 줄이 연달아 셋이고 본문 높이 두 배를 넘는 줄까지 있으면 쪽 좌표가 아니다(한컴이 아닌 도구가 1600 씩 늘려 적은
 *  캐시 — 1쪽에 1740pt 까지 그렸다). 한 쪽 몫 안에서 넘친 누적 줄은 한컴이 저장 줄 그대로 다음 쪽에 잇는다 — 다시 짜지 않고 쪽 나눔(svg-section spill)
 *  (rhwp issue3798 page_end_trailing_spill 한컴 2020 PDF: 본문 70018 아래 71400 ~ 83400 에 저장된 줄이 저장 간격 2400 그대로 2쪽. 다시 짜면 간격 1600 으로 1쪽) */
export function overrunTopCache(root: Element, BODY_H: number): boolean {
  if (BODY_H <= 0) return false
  let over = 0
  for (const p of elements(root)) {
    if (ln(p) !== "p") continue
    const lsa = findChildByLocalName(p, "linesegarray")
    for (const sg of lsa ? elements(lsa) : []) if (ln(sg) === "lineseg") { const v = num(sg, "vertpos"); over = v > BODY_H ? over + 1 : 0; if (over >= 3 && v > 2 * BODY_H) return true }
  }
  return false
}

/**
 * 조판 캐시가 쪽 절대 좌표로 적혔는지 — 왼 여백 자리 이후에서 시작해 본문 폭을 넘는 최상위 줄이 셋 이상이고 줄의 1/5 이상.
 * 본문 기준 캐시의 줄은 본문 폭 안이다(쪽 기준으로 적은 문서: 줄 시작 7090·9185 = 왼 여백 6750 + 들여쓰기, 줄 끝 54110 > 본문 폭 47800)
 */
export function absoluteTopCache(root: Element, ML: number, BODY_W: number): boolean {
  let tot = 0, over = 0
  for (const p of elements(root)) {
    if (ln(p) !== "p") continue
    const lsa = findChildByLocalName(p, "linesegarray")
    for (const sg of lsa ? elements(lsa) : []) {
      if (ln(sg) !== "lineseg" || num(sg, "horzsize") <= 0) continue
      tot++
      const hp = num(sg, "horzpos")
      if (hp >= ML - 500 && hp + num(sg, "horzsize") > BODY_W + 500) over++
    }
  }
  return over >= 3 && over * 5 >= tot
}

/**
 * 구역 끝의 빈 문단만 든 쪽은 찍지 않는다(한컴 PDF: 쪽 나누기 걸린 빈 끝 문단이 있는 서식 14개가 그 쪽 없이 끝난다). 글·개체가 있는
 * 마지막 쪽(이어지는 표 포함)까지만 두고, 그 뒤 빈 문단은 그 쪽에 남긴다. 다만 쪽 나누기 없이 그 쪽 줄이 넘쳐 넘어간 빈 문단은 그 쪽을 찍는다 —
 * 그 쪽 줄(글자처럼 놓은 개체 포함)이 본문 안에 들고, 줄 끝에 빈 문단 줄을 더하면 본문을 넘을 때(한컴 PDF: 본문 67918 에 든 인라인 표 66698 뒤
 * 빈 문단 → 2쪽, 가운데 구역 끝 줄 64860 뒤 빈 문단 → 빈 쪽 다음 구역. 본문보다 큰 인라인 표 76123 뒤 → 1쪽, 쪽 높이 떠 있는 표 뒤에 저장 vertpos 0
 * 으로 넘어간 빈 문단 → 그 쪽 없이 다음 구역: 쪽마다 표 하나인 구역 열 15 → 10쪽). 가운데 구역의 나누기 문단 쪽은 찍는다(편람 양면 간지)
 * 단 설정 말고 다른 컨트롤이 든 빈 문단은 내용이 있는 문단이다(parse page-trail-break 와 같다. hwpspec 한컴 2020 PDF 178쪽: 판권 표 쪽 뒤 쪽 나누기 빈 문단에
 * 머리말·쪽 번호 감추기만 있고 그 빈 쪽을 찍는다)
 * 쪽 수를 돌려준다(줄인 쪽에 든 빈 문단은 마지막 쪽으로 옮긴다)
 */
export function trimTrailingBlankPages(root: Element, paraSegPages: Map<Element, number[]>, nPages: number, tableEndPage: number, BODY_H: number, lastSection: boolean): number {
  let lastContent = -1
  /** 내용 있는 마지막 최상위 문단 바로 뒤 문단(끝 빈 문단 줄의 첫 문단) */
  let blankHead: Element | undefined
  /** 내용 있는 마지막 최상위 문단 */
  let lastPara: Element | undefined
  for (const p of elements(root)) {
    if (ln(p) !== "p") continue
    const pg = paraSegPages.get(p)
    if (!pg?.length) continue
    const pm = buildPara(p)
    if (hasControl(p) || pm.objs.length || pm.chars.some(c => c.ch.trim() !== "" || !!c.ctrlText)) { lastContent = maxOf(pg, lastContent); blankHead = undefined; lastPara = p }
    else blankHead ??= p
  }
  const contentOnly = lastContent
  lastContent = Math.max(lastContent, tableEndPage)
  const trail = elements(root).filter(p => ln(p) === "p" && (paraSegPages.get(p) ?? []).some(x => x > lastContent))
  const breaks = trail.some(p => p.getAttribute("pageBreak") === "1" || p.getAttribute("columnBreak") === "1")
  // 끝 쪽 내용 뒤 빈 문단에 이어 쪽 나누기 빈 문단이 오면 그 쪽을 찍는다 — 40% 판정은 끝 빈 문단 줄이 쪽 나누기 문단으로 시작할 때만(parse trailBreakPages 와 같다.
  // rhwp issue8688 심결 보고서·issue8480 한컴 PDF: 끝 쪽 목차(본문 80%) 아래 빈 문단 뒤 쪽 나누기 빈 문단, 쪽 번호만 든 끝 쪽을 찍는다)
  let keepTrail = (!lastSection && breaks) || (lastSection && !!trail.length && trail[0].getAttribute("pageBreak") === "1" && !!blankHead &&
    blankHead.getAttribute("pageBreak") !== "1" && !trail.includes(blankHead))
  // 쪽 나누기 빈 끝 문단도 앞 쪽 내용이 본문 위 40% 안에서 끝났으면(개체 바닥 포함) 그 쪽을 찍는다 — 한컴 PDF: 쪽 나누기 제목 문단(본문 70014 의
  // 15000~22508, 32%) 뒤 쪽 나누기 빈 문단이 빈 쪽(미주 문서는 그 쪽에 미주). 서식 표가 47% 이상 채운 법령 서식 여섯은 그 쪽 없이 끝난다
  if (!keepTrail && lastSection && trail.length && trail[0].getAttribute("pageBreak") === "1" && lastContent >= 0 && nPages - 1 > lastContent && tableEndPage <= contentOnly) {
    let bottom = 0
    for (const p of elements(root)) {
      if (ln(p) !== "p") continue
      const pg = paraSegPages.get(p)
      if (!pg?.includes(lastContent)) continue
      const pm = buildPara(p)
      pm.segs.forEach((sg, k) => {
        if (pg[k] !== lastContent) return
        let h = sg.textheight
        for (const o of pm.objs) {
          const pos = findChildByLocalName(o.el, "pos"), oh = Math.max(o.height, o.tag === "tbl" ? measureTableHeight(o.el) : 0)
          // 종이·쪽 기준 개체는 정렬대로 — 아래 정렬은 본문 바닥, 가운데는 쪽 가운데(한컴 PDF: 종이 가운데 판권 표 뒤 쪽 나누기 빈 문단 쪽 없음)
          const rel = pos?.getAttribute("vertRelTo") ?? "PARA", va = pos?.getAttribute("vertAlign") ?? "TOP"
          if (!o.inline && rel !== "PARA") { bottom = Math.max(bottom, va === "BOTTOM" ? BODY_H : va === "CENTER" ? (BODY_H + oh) / 2 : num(pos, "vertOffset") + oh); continue }
          h = Math.max(h, o.inline ? o.height : num(pos, "vertOffset") + oh)
        }
        bottom = Math.max(bottom, sg.vertpos + h)
      })
    }
    // 앞 쪽이 개체 없는 글 문단으로 끝났으면 얼마나 찼든 그 쪽을 찍는다. 찍지 않는 것은 서식 표로 끝난 쪽뿐이다(한컴 2024 PDF: rhwp 80250_regulatory_analysis
    // 본문 66% 에서 끝난 글 뒤 쪽 나누기 빈 문단이 쪽 번호만 든 17쪽, docs1198 fund-forms 93% 에서 끝난 「귀하」 줄 뒤 빈 6쪽. 40% 판정으로 그 쪽을 떼어
    // 16·5쪽이었다. 한컴 PDF 짝에서 끝 쪽 나누기 빈 문단이 새 쪽에 놓인 문서 11개: 글로 끝난 넷은 모두 찍고, 표로 끝난 법령 서식 다섯(47 ~ 146%)은 안 찍는다)
    // 근거의 한계: 이 갈림은 PDF 를 만든 프로그램과 겹친다. 찍은 문서는 모두 한글 프로그램이 낸 PDF(Creator 가 Hwp 2020 11.0.0.9172 · Hwp 2022 12.0.0.4426 ·
    // Hwp 2024 13.0.0.564 · 13.0.0.4225)이고, 안 찍은 법령 서식은 모두 법령 서식 변환기가 낸 PDF(Creator 가 Hwp 2020 1.0.0.0)다. 글로 끝났는데 변환기 PDF 인
    // 문서와 표가 40% 넘게 채웠는데 한글 프로그램 PDF 인 문서는 짝 4,692쌍에 없다(판권 표 뒤 hwpspec 은 빈 문단에 감추기 컨트롤이 있어 내용 문단이다).
    // 문서에 적힌 저장 판으로도 못 가른다: 찍는 master-number 와 안 찍는 법령 서식의 HWPX 가 같은 11.0.0.3524 저장본이고, HWP 판 5.0.3.4 도 양쪽에 있다.
    // 표로 끝난 문서의 한글 프로그램 PDF 가 생기면 「표냐 글이냐」가 아니라 「변환기가 빈 끝 쪽을 떼는 것」인지 다시 본다
    const lastPm = lastPara && paraSegPages.get(lastPara)!.includes(lastContent) ? buildPara(lastPara) : undefined
    keepTrail = bottom <= BODY_H * 0.4 || (!!lastPm && !lastPm.objs.length && lastPm.chars.some(c => c.ch.trim() !== ""))
  }
  // 내용 문단이 하나도 없는 구역(contentOnly −1)은 표도 없다: tableEndPage 0 은 첫 쪽일 뿐이니 빈 문단이 채운 쪽도 같은 판정을 받는다
  // (rhwp issue7486 pr7487 한컴 2020 PDF: 빈 문단 91개뿐인 구역이 줄 간격 160% 3쪽·200% 3쪽·300% 5쪽. 첫 쪽만 남겨 1쪽이었다)
  if (!keepTrail && trail.length && lastContent >= 0 && nPages - 1 > lastContent && (tableEndPage <= contentOnly || contentOnly < 0) && trail[0].getAttribute("pageBreak") !== "1") {
    let fits = true, lineEnd = 0, oversized = false
    /** 그 쪽에 온전히 든 문단들의 각주 높이(글자처럼 놓은 표의 칸·글상자 안 각주 포함). 쪽 바닥의 각주 영역은 본문 줄이 쓰지 못한다.
     *  지운 각주와 내용 없는 각주는 영역이 없고(page-stories footNoteStories 와 같다), 쪽에서 갈리는 떠 있는 표 칸의 각주는 어느 쪽 것인지 몰라 뺀다 */
    const noteHs: number[] = []
    const pageNote = (fn: Element, p: Element): boolean => {
      if (isDeletedControl(fn) || !findChildByLocalName(fn, "subList")) return false
      for (let a = fn.parentNode as Element | null; a && a !== p; a = a.parentNode as Element | null) {
        if (ln(a) === "tbl" && /^(CELL|TABLE)$/.test(a.getAttribute("pageBreak") ?? "") && findChildByLocalName(a, "pos")?.getAttribute("treatAsChar") !== "1") return false
      }
      return true
    }
    for (const p of elements(root)) {
      if (ln(p) !== "p") continue
      const pg = paraSegPages.get(p)
      if (!pg?.includes(lastContent)) continue
      if (pg.every(x => x === lastContent)) for (const fn of Array.from(p.getElementsByTagName("hp:footNote") as unknown as Element[])) if (pageNote(fn, p)) noteHs.push(noteBottom(fn))
      const pm = buildPara(p)
      // 쪽 바닥 아래에 감춰 저장된 빈 문단 줄(첫 빈 줄 감추기)은 그 쪽 내용이 넘친 것이 아니다(rhwp issue10066 고용동향 2021.12 한컴 2020 PDF 4쪽:
      // 본문 72850 에 든 목차 표 줄 뒤 빈 문단 둘이 73683 에 감춰지고 쪽 번호 감추기 빈 문단이 다음 쪽 0, 빈 쪽을 찍는다)
      const blank = !pm.objs.length && !pm.chars.some(c => c.ch.trim() !== "" || !!c.ctrlText)
      pm.segs.forEach((sg, k) => {
        if (pg[k] !== lastContent) return
        let h = sg.textheight
        for (const o of pm.objs) if (o.inline) h = Math.max(h, o.height)
        if (sg.vertpos + h > BODY_H && !blank) fits = false
        lineEnd = Math.max(lineEnd, sg.vertpos + h + (sg.spacing ?? 0))
      })
      // 글자처럼 놓은 그림 같은 개체가 본문 높이보다 크면 그 쪽을 혼자 채운다(넘친 아래는 잘린다): 뒤 빈 문단은 다음 쪽에 찍힌다
      // (한컴 PDF: 본문 65764 보다 큰 187217 그림 문단 뒤 빈 문단이 빈 3쪽). 표는 쪽을 넘어 갈리므로 뺀다(한 쪽 법령 서식 표)
      if (pm.objs.some(o => o.inline && o.tag !== "tbl" && o.height > BODY_H)) oversized = true
    }
    // 각주가 있는 쪽은 본문 바닥이 각주 영역(구분선 위·아래 간격 + 각주들 + 각주 사이 간격, reflow noteAreas 와 같은 셈)만큼 올라온다: 빈 문단이 그 위에
    // 들지 않으면 넘어간 것이다(rhwp issue6034 2912735_court_report_form 한컴 2022 PDF 2쪽: 본문 67918 의 51516 에서 끝난 글 아래 각주 넷이 y 600 ~ 760pt 를
    // 채워 끝 빈 문단이 새 쪽 0 에 저장됐다. 각주를 빼고 재어 그 쪽을 떼 1쪽이었다)
    const notePr = root.getElementsByTagName("hp:footNotePr")[0] as unknown as Element | undefined
    const noteSp = notePr ? findChildByLocalName(notePr, "noteSpacing") : null
    const noteArea = noteHs.length ? num(noteSp, "aboveLine", 850) + num(noteSp, "belowLine", 567) + noteHs.reduce((a, b) => a + b, 0) + num(noteSp, "betweenNotes", 283) * (noteHs.length - 1) : 0
    keepTrail = (fits && lineEnd + (buildPara(trail[0]).segs[0]?.textheight ?? 0) > BODY_H - noteArea) || oversized
  }
  if (lastContent >= 0 && nPages - 1 > lastContent && !keepTrail) {
    for (const p of trail) paraSegPages.set(p, paraSegPages.get(p)!.map(x => Math.min(x, lastContent)))
    nPages = lastContent + 1
  }
  return nPages
}

/** 구역 하나의 페이지 지오메트리 (HWPUNIT) */
export function readSectionGeom(root: Element): PageGeom {
  const pagePr = findFirst(root, "pagePr")
  const margin = pagePr ? findChildByLocalName(pagePr, "margin") : null
  let PW = num(pagePr, "width", 59528), PH = num(pagePr, "height", 84188)
  // 용지 방향 — width/height는 용지 원방향(세로) 치수로 저장되고 landscape="NARROWLY"가
  // 가로(90° 회전)를 뜻한다(WIDELY=세로). 무시하면 가로 문서의 오른쪽이 잘린다
  // (실측: 가로 A4 문서 lineseg 줄폭 78520 = 84188 − 좌우마진, 세로폭 59528 초과).
  // 저장 폭이 높이보다 커도 바꾼다(rhwp issues/2809 주보 한컴 2020 PDF: NARROWLY 59528 × 42236 이 422 × 595pt 세로 쪽, 저장 줄 폭 34300 =
  // 42236 − 좌우 여백 3968×2. 바꾸지 않아 가로 쪽에 7쪽, PDF 6쪽)
  if (pagePr?.getAttribute("landscape") === "NARROWLY") {
    const t = PW; PW = PH; PH = t
  }
  // 제본 여백(gutter) — 왼쪽(LEFT_ONLY·맞쪽 홀수 쪽) 또는 위(TOP_BOTTOM)에 더해 본문을 줄인다
  // (한컴 PDF: 왼쪽 5669 + 제본 500 문서의 본문 그림 x 61.7pt, 저장 줄 폭 47688 = 59528 − 5669×2 − 500 을 4 단위로)
  const gutterType = pagePr?.getAttribute("gutterType") ?? "LEFT_ONLY", gutter = num(margin, "gutter", 0)
  const gL = gutterType === "TOP_BOTTOM" ? 0 : gutter, gT = gutterType === "TOP_BOTTOM" ? gutter : 0
  const ML = num(margin, "left", 8504) + gL
  const MT = num(margin, "top", 5668) + num(margin, "header", 0) + gT
  const BODY_H = PH - MT - num(margin, "bottom", 4252) - num(margin, "footer", 0)
  const BODY_W = PW - ML - num(margin, "right", 8504)
  // 맞쪽 — 짝수 쪽은 좌우 여백이 바뀐다(제본 여백은 안쪽 = 짝수 쪽 오른쪽). 한컴 PDF: 왼쪽 7086·오른쪽 14173 교재의 짝수 쪽 그림이 70.9pt 오른쪽
  const mirrorDx = gutterType === "LEFT_RIGHT" ? num(margin, "right", 8504) - ML : 0
  return { PW, PH, ML, MT, BODY_W, BODY_H, ...(mirrorDx ? { mirrorDx } : {}) }
}

/**
 * XML 요소 깊이가 maxDepth 를 넘는 요소를 뺀다(뺐으면 true). 파서(section-walker)도 같은 깊이 MAX_XML_DEPTH 에서 자른다.
 * 묶음 개체·표·글상자가 수만 겹인 문서는 그리기·다시 짜기의 재귀(칸·글상자 안 흐름, 묶음 개체)가 호출 스택을 넘어 렌더 전체가 실패했다.
 * 손으로 쌓는 스택으로 한 번 훑는다
 */
export function pruneDeepElements(root: Element, maxDepth: number): boolean {
  let cut = false
  const stack: Array<[Element, number]> = [[root, 0]]
  while (stack.length) {
    const [el, d] = stack.pop()!
    for (const ch of elements(el)) {
      if (d >= maxDepth) { el.removeChild(ch); cut = true }
      else stack.push([ch, d + 1])
    }
  }
  return cut
}

/**
 * 그림 머리에 적힌 화소 수가 limit 을 넘으면 경고 글, 아니면 undefined. PNG IHDR·JPEG SOF·BMP 는 imagePixelCount,
 * BMP 옛 머리(12바이트, 16비트 가로·세로)와 GIF 논리 화면은 여기서 읽는다
 */
export function pixelLimitWarning(name: string, bytes: Uint8Array, limit: number): string | undefined {
  const le16 = (i: number) => bytes[i] | (bytes[i + 1] << 8)
  const px = bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 ? le16(6) * le16(8)
    : bytes.length >= 22 && bytes[0] === 0x42 && bytes[1] === 0x4d && le16(14) === 12 && le16(16) === 0 ? le16(18) * le16(20)
    : imagePixelCount(bytes)
  if (px <= limit) return undefined
  // 기본 상한에서는 압축 크기에 걸맞은 실제 사진은 그린다: 사진은 화소 100개당 1바이트를 넘게 쓰고(코퍼스 보도자료 5,937만·1억 2,402만
  // 화소 JPEG 가 0.03·0.1바이트), 폭탄은 그보다 훨씬 작다(48KB 에 4억 화소 1비트 PNG). 직접 준 maxImagePixels 는 그대로 지킨다
  if (limit === MAX_PIXELS && px <= DENSE_PHOTO_MAX_PIXELS && bytes.length * 100 >= px) return undefined
  return `이미지 ${name} 화소 ${Math.round(px / 10_000)}만: 한도 ${Math.round(limit / 10_000)}만 초과로 생략`
}

/** 압축 크기가 화소 수에 걸맞은 사진이어도 넘으면 빼는 화소 수 */
const DENSE_PHOTO_MAX_PIXELS = 300_000_000

/** BinData 그림의 MIME — 확장자, 없으면 머리 바이트로 */
export function sniffMime(name: string, bytes: Uint8Array): string {
  const lower = name.toLowerCase()
  if (lower.endsWith(".png") || (bytes.length > 4 && bytes[0] === 0x89 && bytes[1] === 0x50)) return "image/png"
  if (lower.endsWith(".bmp") || (bytes.length > 2 && bytes[0] === 0x42 && bytes[1] === 0x4d)) return "image/bmp"
  if (lower.endsWith(".gif") || (bytes.length > 3 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46)) return "image/gif"
  if (lower.endsWith(".svg")) return "image/svg+xml"
  if (isEmf(bytes)) return "image/emf"
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg"
  return "image/jpeg"
}
