import { elementChildren, findChildByLocalName, localName } from "../shared/xml.js"

type RunningKind = "header" | "footer"
type HiddenKind = "Header" | "Footer" | "MasterPage"
const HIDDEN_KINDS: HiddenKind[] = ["Header", "Footer", "MasterPage"]

function isSet(el: Element | null, attribute: string): boolean {
  const value = el?.getAttribute(attribute)
  return value === "true" || Boolean(Number.parseFloat(value ?? ""))
}

/**
 * 구역 본문의 컨트롤과 그 쪽. 표 칸·글상자 안 문단의 컨트롤도 낸다(쪽은 그 표가 달린 최상위 문단의 첫 줄): 보도자료는 첫 머리 표 칸에
 * 쪽 번호 위치가 든 문서가 많아 최상위 문단만 보면 모든 쪽에 번호가 없었다. 머리말·각주 같은 컨트롤과 구역 정의(secPr 에 든 꼬리말) 안은 따로 된 이야기라
 * 들어가지 않는다
 */
export function bodyControls(root: Element, pageOf: (paragraph: Element) => number, deleted: (el: Element) => boolean): Array<{ ctrl: Element; run: Element | null; page: number }> {
  const out: Array<{ ctrl: Element; run: Element | null; page: number }> = []
  const walk = (el: Element, run: Element | null, page: number): void => {
    for (const c of elementChildren(el)) {
      const tag = localName(c)
      if (tag === "ctrl") out.push({ ctrl: c, run, page })
      else if (tag !== "t" && tag !== "linesegarray" && tag !== "secPr" && !deleted(c)) walk(c, tag === "run" ? c : run, page)
    }
  }
  for (const p of elementChildren(root)) if (localName(p) === "p") walk(p, null, pageOf(p))
  return out
}

/** 정수 속성(부호 없는 32비트로 저장된 음수 포함). 없거나 수가 아니면 fallback */
function intAttr(el: Element, name: string, fallback: number): number {
  const value = el.getAttribute(name)
  const n = value == null || value === "" ? Number.NaN : Number(value)
  return Number.isFinite(n) ? (n > 0x7fffffff ? n - 0x100000000 : n) : fallback
}

/**
 * 구역 안 쪽(0부터) → 찍는 쪽 번호. 새 번호(hp:newNum numType PAGE)가 든 쪽부터 그 번호로 다시 세고, 없으면 앞 구역 끝 번호(base)를 잇는다
 * (표지·목차 뒤 본문 "- 1 -". 쪽 수 누계로 세면 표지 뒤 1 부터 다시 센 본문 다음 구역이 2 대신 3 이 됐다. 한컴 PDF 는 잇는다).
 * 렌더(쪽 번호·홀짝 머리말)와 파서(머리말 차트의 쪽)가 같이 쓴다
 */
export function sectionPageNumbers(root: Element, pageOf: (paragraph: Element) => number, deleted: (el: Element) => boolean, base: number): (page: number) => number {
  // 구역의 시작 쪽 번호(startNum page, 0 이면 앞 구역에 이어)도 구역 첫 쪽의 새 번호다(rhwp unmunsan_ch5 188쪽부터, b5-adjacent 5쪽부터)
  const startNum = Array.from(root.getElementsByTagName("*")).find(el => localName(el) === "startNum"), start = startNum ? intAttr(startNum, "page", 0) : 0
  const restarts: Array<{ page: number; num: number }> = start > 0 ? [{ page: 0, num: start }] : []
  for (const { ctrl, page } of bodyControls(root, pageOf, deleted)) {
    const nn = findChildByLocalName(ctrl, "newNum")
    if (nn && (nn.getAttribute("numType") ?? "PAGE") === "PAGE") restarts.push({ page, num: intAttr(nn, "num", 1) })
  }
  return page => {
    const restart = restarts.filter(r => r.page <= page).pop()
    return restart ? restart.num + page - restart.page : base + page + 1
  }
}

/**
 * 구역의 머리말·꼬리말 정의와 감춘 쪽. 렌더(쪽 장식)와 파서(머리말 차트의 쪽)가 같이 쓴다.
 * inherited: 앞 구역들에서 이어지는 머리말·꼬리말 정의(앞 구역 runningStories 의 carry). 구역 첫 쪽부터 걸리고, 구역이 새로 정한 것이 뒤에서 이긴다
 * (rhwp issue10455 cheonan-waste-plan 한컴 2020 PDF: 홀수 쪽 머리말만 새로 정한 셋째 구역의 짝수 쪽 251쪽이 첫 구역 짝수 쪽 머리말, 정하기 전 246쪽이
 * 첫 구역 홀수 쪽 머리말).
 * printed: active 가 받는 쪽 → 그 쪽에 찍는 쪽 번호(sectionPageNumbers). 홀짝 머리말·꼬리말은 이 번호의 홀짝으로 고른다(없으면 쪽 차례)
 * (같은 PDF: 새 번호 뒤 23쪽(번호 4)·25쪽(번호 6)이 짝수 쪽 머리말, 24쪽(번호 5)이 홀수 쪽 머리말)
 */
export function runningStories(
  root: Element,
  firstPage: number,
  pageOf: (paragraph: Element) => number = () => firstPage,
  deleted: (el: Element) => boolean = () => false,
  inherited: Element[] = [],
  printed: (page: number) => number = page => page,
) {
  const secPr = Array.from(root.getElementsByTagName("*")).find(el => localName(el) === "secPr")
  const declarations: Record<RunningKind, Array<{ el: Element; page: number }>> = { header: [], footer: [] }
  for (const el of inherited) { const tag = localName(el); if (tag === "header" || tag === "footer") declarations[tag].push({ el, page: firstPage }) }
  const hidden = new Map<number, Set<HiddenKind>>()
  for (const { ctrl, page } of bodyControls(root, pageOf, deleted)) {
    for (const el of elementChildren(ctrl)) {
      if (deleted(el)) continue
      const tag = localName(el)
      if (tag === "header" || tag === "footer") declarations[tag].push({ el, page })
      else if (tag === "pageHiding") {
        const kinds = hidden.get(page) ?? new Set<HiddenKind>()
        for (const kind of HIDDEN_KINDS) if (isSet(el, `hide${kind}`)) kinds.add(kind)
        hidden.set(page, kinds)
      }
    }
  }

  const pageHiding = (from: number, properties: Element | undefined) => {
    const visibility = properties ? findChildByLocalName(properties, "visibility") : null
    return (kind: HiddenKind, page: number) =>
      hidden.get(page)?.has(kind) === true || (page === from && isSet(visibility, `hideFirst${kind}`))
  }
  const hides = pageHiding(firstPage, secPr)

  return {
    hides,
    pageHiding,
    active(kind: RunningKind, page: number): Element | undefined {
      if (hides(kind === "header" ? "Header" : "Footer", page)) return undefined
      const parity = printed(page) % 2 ? "ODD" : "EVEN"
      const entries = declarations[kind]
      for (let index = entries.length - 1; index >= 0; index--) {
        const { el, page: from } = entries[index]
        const type = el.getAttribute("applyPageType") || "BOTH"
        if (from <= page && (type === "BOTH" || type === parity)) return el
      }
      return undefined
    },
    /** 다음 구역에 이을 정의: 갈래(머리말·꼬리말)마다 뒤 정의에 가리지 않는 것만 차례대로(양쪽 정의 앞 것은 가려진다) */
    carry(): Element[] {
      const out: Element[] = []
      for (const kind of ["header", "footer"] as const) {
        const kept: Element[] = [], seen = new Set<string>()
        for (let index = declarations[kind].length - 1; index >= 0 && !seen.has("BOTH"); index--) {
          const { el } = declarations[kind][index], type = el.getAttribute("applyPageType") || "BOTH"
          if (!seen.has(type)) { seen.add(type); kept.unshift(el) }
        }
        out.push(...kept)
      }
      return out
    },
  }
}

const masterType = (master: Element) => master.getAttribute("type") || "BOTH"

export function masterPageIds(secPr: Element | null | undefined, deleted: (el: Element) => boolean = () => false): string[] {
  return secPr ? elementChildren(secPr)
    .filter(el => localName(el) === "masterPage" && !deleted(el))
    .map(el => el.getAttribute("idRef") || "").filter(Boolean) : []
}

/** A section defining one parity can inherit the other from the preceding sections. */
export function inheritMasterParity(masters: Element[], previous: Map<string, Element>): Element[] {
  const has = (type: string) => masters.some(master => masterType(master) === type)
  if (has("BOTH")) {
    previous.clear()
    return masters
  }
  for (const [type, other] of [["EVEN", "ODD"], ["ODD", "EVEN"]] as const) {
    const inherited = previous.get(type)
    if (inherited && !has(type) && has(other)) masters.unshift(inherited)
  }
  for (const master of masters) {
    const type = masterType(master)
    if (type === "EVEN" || type === "ODD") previous.set(type, master)
  }
  return masters
}

/** 쪽(문서 차례) → 그 쪽 바탕쪽들. printed: 쪽 → 그 쪽에 찍는 쪽 번호. 홀짝 바탕쪽은 이 번호로 고른다(없으면 쪽 차례. rhwp unmunsan_ch5 한컴 2020 PDF:
 *  188쪽부터 세는 문서의 첫 쪽이 짝수 바탕쪽) */
export function masterStories(masters: Element[], firstPage: number, lastPage: number, printed: (page: number) => number = page => page) {
  const regular = new Map<string, Element>()
  const special = new Map<number, Element>()
  for (const master of masters) {
    const type = masterType(master)
    if (type === "LAST_PAGE") special.set(lastPage, master)
    else if (type === "OPTIONAL_PAGE") special.set(firstPage + Number(master.getAttribute("pageNumber")) - 1, master)
    else regular.set(type, master)
  }
  return (page: number): Element[] => {
    const normal = regular.get(printed(page) % 2 ? "ODD" : "EVEN") ?? regular.get("BOTH")
    const specific = special.get(page)
    if (specific && (!normal || !isSet(specific, "pageDuplicate"))) return [specific]
    if (normal && specific) return [normal, specific]
    return normal ? [normal] : []
  }
}
