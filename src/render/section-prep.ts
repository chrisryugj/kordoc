/**
 * 구역 DOM 을 짜기 전에 손보는 것 — 한 파일에 든 여러 구역 가르기, 종이·단 기준 크기 바꾸기, 쓸 수 없는 최상위 조판 캐시 알아보기.
 * svg-render 의 구역 렌더(renderSectionToPages)와 HWPX 읽기(renderHwpxInternal)가 쓴다
 */

import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { ln, elements, num, findFirst, buildPara } from "./para-model.js"
import type { PageGeom } from "./svg-content.js"

/**
 * 구역 파일 하나에 구역 정의(secPr)가 든 최상위 문단이 여럿이면 그 문단마다 새 구역으로 가른다 — 한 구역 스트림에 구역 나누기를 거듭한 HWP
 * (문단마다 구역 정의·구역 나누기 비트)를 HWPX 로 바꾸면 한 파일에 secPr 이 여럿 남는다. 한컴 PDF: 수식 문단 넷이 각자 새 구역이라 4쪽(첫 구역 정의만 봐 1쪽에 겹쳤다)
 */
export function splitSectionParts(root: Element): Element[] {
  const kids = Array.from(root.childNodes as unknown as Node[])
  const starts = kids.map((n, i) => (n.nodeType === 1 && i > 0 && ln(n as Element) === "p" && kids.slice(0, i).some(k => k.nodeType === 1 && ln(k as Element) === "p") &&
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
  const nCol = Math.max(1, num(findFirst(root, "colPr"), "colCount", 1))
  const colW = (g.BODY_W - (nCol - 1) * num(findFirst(root, "colPr"), "sameGap", 0)) / nCol
  const base: Record<string, Record<string, number>> = {
    width: { PAPER: g.PW, PAGE: g.BODY_W, COLUMN: colW, PARA: colW },
    height: { PAPER: g.PH, PAGE: g.BODY_H, COLUMN: g.BODY_H, PARA: g.BODY_H },
  }
  for (const sz of Array.from(root.getElementsByTagName("*") as unknown as Element[])) {
    if (ln(sz) !== "sz") continue
    for (const dim of ["width", "height"] as const) {
      const ref = base[dim][sz.getAttribute(`${dim}RelTo`) ?? "ABSOLUTE"]
      if (!ref) continue
      sz.setAttribute(dim, String(Math.round(num(sz, dim) * ref / 10000)))
      sz.setAttribute(`${dim}RelTo`, "ABSOLUTE")
    }
  }
}

/** 최상위 문단 캐시가 쓸 수 없는지 — 쪽 나누기 없이 vertpos 0 인 문단이 셋 이상 잇달고, 그 앞 문단들 높이 합이 본문 높이 절반 이하 */
export function staleTopCache(root: Element, BODY_H: number): boolean {
  if (BODY_H <= 0) return false
  let run = 0, sum = 0
  for (const p of elements(root)) {
    if (ln(p) !== "p") continue
    const lsa = findChildByLocalName(p, "linesegarray")
    const segs = lsa ? elements(lsa).filter(e => ln(e) === "lineseg") : []
    if (!segs.length) continue
    const v = num(segs[0], "vertpos")
    if (v !== 0 || p.getAttribute("pageBreak") === "1" || p.getAttribute("columnBreak") === "1") { run = 0; sum = 0; continue }
    if (run >= 2 && sum <= BODY_H / 2) return true
    const last = segs[segs.length - 1]
    // 글자처럼 놓은 개체가 줄보다 크면(종이 기준 크기 그림 — 줄 높이는 원래 크기로 저장된다) 개체 높이로 센다: 쪽을 넘는 그림 문단은 쪽 하나를 채운다
    const tallest = Math.max(0, ...elements(p).flatMap(r => ln(r) === "run" ? elements(r) : [])
      .filter(o => findChildByLocalName(o, "pos")?.getAttribute("treatAsChar") === "1").map(o => num(findChildByLocalName(o, "sz"), "height")))
    sum += Math.max(num(last, "vertpos") + num(last, "vertsize") + num(last, "spacing"), tallest)
    run++
  }
  return false
}

/** 최상위 줄이 쪽으로 되돌아가지 않고 본문 높이를 넘는 자리까지 이어지는 캐시 — 한컴 저장본은 쪽마다 0 부터 다시 센다(쪽 바닥을 넘친 줄은
 *  쪽마다 한 줄 몫이다). 본문 높이를 넘는 줄이 연달아 셋이면 쪽 좌표가 아니다(한컴이 아닌 도구가 1600 씩 늘려 적은 캐시 — 1쪽에 1740pt 까지 그렸다) */
export function overrunTopCache(root: Element, BODY_H: number): boolean {
  if (BODY_H <= 0) return false
  let over = 0
  for (const p of elements(root)) {
    if (ln(p) !== "p") continue
    const lsa = findChildByLocalName(p, "linesegarray")
    for (const sg of lsa ? elements(lsa) : []) if (ln(sg) === "lineseg") { over = num(sg, "vertpos") > BODY_H ? over + 1 : 0; if (over >= 3) return true }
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
 * 쪽 수를 돌려준다(줄인 쪽에 든 빈 문단은 마지막 쪽으로 옮긴다)
 */
export function trimTrailingBlankPages(root: Element, paraSegPages: Map<Element, number[]>, nPages: number, tableEndPage: number, BODY_H: number, lastSection: boolean): number {
  let lastContent = -1
  for (const p of elements(root)) {
    if (ln(p) !== "p") continue
    const pg = paraSegPages.get(p)
    if (!pg?.length) continue
    const pm = buildPara(p)
    if (pm.objs.length || pm.chars.some(c => c.ch.trim() !== "" || !!c.ctrlText)) lastContent = Math.max(lastContent, ...pg)
  }
  const contentOnly = lastContent
  lastContent = Math.max(lastContent, tableEndPage)
  const trail = elements(root).filter(p => ln(p) === "p" && (paraSegPages.get(p) ?? []).some(x => x > lastContent))
  const breaks = trail.some(p => p.getAttribute("pageBreak") === "1" || p.getAttribute("columnBreak") === "1")
  let keepTrail = !lastSection && breaks
  if (!keepTrail && trail.length && lastContent >= 0 && nPages - 1 > lastContent && tableEndPage <= contentOnly && trail[0].getAttribute("pageBreak") !== "1") {
    let fits = true, lineEnd = 0
    for (const p of elements(root)) {
      if (ln(p) !== "p") continue
      const pg = paraSegPages.get(p)
      if (!pg?.includes(lastContent)) continue
      const pm = buildPara(p)
      pm.segs.forEach((sg, k) => {
        if (pg[k] !== lastContent) return
        let h = sg.textheight
        for (const o of pm.objs) if (o.inline) h = Math.max(h, o.height)
        if (sg.vertpos + h > BODY_H) fits = false
        lineEnd = Math.max(lineEnd, sg.vertpos + h + (sg.spacing ?? 0))
      })
    }
    keepTrail = fits && lineEnd + (buildPara(trail[0]).segs[0]?.textheight ?? 0) > BODY_H
  }
  if (lastContent >= 0 && nPages - 1 > lastContent && !keepTrail) {
    for (const p of trail) paraSegPages.set(p, paraSegPages.get(p)!.map(x => Math.min(x, lastContent)))
    nPages = lastContent + 1
  }
  return nPages
}
