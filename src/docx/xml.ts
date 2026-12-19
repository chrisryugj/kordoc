/** DOCX XML 헬퍼: 네임스페이스 무시 이름 비교, sdt 펼친 자식, 하이퍼링크 안 실행, 요소 찾기, 속성, XML 읽기 (parser.ts 에서 나눔) */

import { DOMParser, warnInto } from "../xml/dom.js"
import type { ParseWarning } from "../types.js"
import { stripDtd } from "../utils.js"
import { childrenByLocalName, findChildByLocalName } from "../shared/xml.js"

// ─── XML 헬퍼 ──────────────────────────────────────────

export function matchesLocal(el: Element, localName: string): boolean {
  return el.localName === localName || (el.tagName?.endsWith(`:${localName}`) ?? false)
}

/** 변경 추적에서 지운 글·이동 전 자리. 행 삭제 표지는 trPr 안에 있고 칸 글은 그대로 남는다. */
export function isRemoved(el: Element): boolean {
  const tag = el.localName || el.tagName?.split(":").pop()
  if (tag === "del" || tag === "moveFrom") return true
  if (tag !== "tr") return false
  for (let i = 0; i < el.childNodes.length; i++) {
    const prop = el.childNodes[i] as Element
    if (prop.nodeType !== 1 || !matchesLocal(prop, "trPr")) continue
    for (let j = 0; j < prop.childNodes.length; j++) {
      const op = prop.childNodes[j] as Element
      if (op.nodeType === 1 && matchesLocal(op, "del")) return true
    }
  }
  return false
}

/**
 * 아직 채우지 않은 콘텐츠 컨트롤의 안내문을 걷는다: sdtPr > showingPlcHdr(ECMA-376 §17.5.2.39)는 sdtContent 가
 * 사용자가 적은 글이 아니라 안내문("텍스트를 입력하려면 여기를 클릭하세요." 같은 글)이라는 표지다. 한글 문서의 미기입 누름틀
 * 안내문과 같이 빼고(ParseOptions.includeFieldPlaceholders 로 남긴다), 안내문만 든 문단은 빈 문단이 되어 빠진다.
 * 문서를 한 번 훑어 sdtContent 를 떼므로, 이 뒤 모든 걸음(본문·표 칸·글상자)이 같은 결과를 본다
 */
export function dropPlaceholderContent(doc: Document): void {
  // 문서 차례대로 쌓기 위해 스택으로(콘텐츠 컨트롤 수천 겹도 호출 스택을 넘지 않게)
  const stack: Node[] = doc.documentElement ? [doc.documentElement] : []
  while (stack.length) {
    const node = stack.pop()!
    if (node.nodeType !== 1) continue
    const el = node as Element
    if (matchesLocal(el, "sdt") && showsPlaceholder(el)) {
      // sdtContent 째로 뗀다(자식을 하나씩 떼면 자식 수의 제곱)
      for (const c of getChildElements(el, "sdtContent")) el.removeChild(c)
      continue
    }
    for (let i = el.childNodes.length - 1; i >= 0; i--) stack.push(el.childNodes[i])
  }
}

/** sdt 의 sdtPr 에 showingPlcHdr 가 켜져 있나 (val 이 없으면 켬, "0"·"false"·"off" 면 끔: ST_OnOff) */
function showsPlaceholder(sdt: Element): boolean {
  for (const pr of getChildElements(sdt, "sdtPr")) {
    for (const flag of getChildElements(pr, "showingPlcHdr")) {
      const val = getAttr(flag, "val")
      if (val === null || !/^(?:0|false|off)$/i.test(val)) return true
    }
  }
  return false
}

/**
 * sdt(콘텐츠 컨트롤)를 투명하게 평탄화한 직속 자식 엘리먼트.
 * `<w:sdt>`는 `<w:sdtContent>`로 실제 내용을 감싸므로(Google Docs 익스포트가
 * 본문 거의 전체를 sdt로 래핑), sdt를 만나면 sdtContent의 자식으로 펼쳐 본다.
 * 블록 sdt(문단/표 래핑)와 인라인 sdt(run 래핑) 모두 동일하게 처리.
 */
export function effectiveChildElements(parent: Element | Document): Element[] {
  const result: Element[] = []
  // 재귀 대신 스택으로 (차례는 같다): 콘텐츠 컨트롤 4000겹쯤에서 호출 스택이 넘쳐 문서 전체가 실패했다
  const stack: Array<{ list: ArrayLike<Node>; i: number }> = [{ list: parent.childNodes as unknown as ArrayLike<Node>, i: 0 }]
  while (stack.length) {
    const top = stack[stack.length - 1]
    if (top.i >= top.list.length) { stack.pop(); continue }
    const node = top.list[top.i++]
    if (node.nodeType !== 1) continue
    const el = node as Element
    if (isRemoved(el)) continue
    if (matchesLocal(el, "sdt")) {
      // sdtContent 안으로 평탄화 (중첩 sdt 도). 여럿이면 앞 것부터 펼치게 거꾸로 쌓는다
      const contents: Element[] = []
      for (let j = 0; j < el.childNodes.length; j++) {
        const c = el.childNodes[j]
        if (c.nodeType === 1 && matchesLocal(c as Element, "sdtContent")) contents.push(c as Element)
      }
      for (let k = contents.length - 1; k >= 0; k--) stack.push({ list: contents[k].childNodes as unknown as ArrayLike<Node>, i: 0 })
    } else if (matchesLocal(el, "ins") || matchesLocal(el, "moveTo") || matchesLocal(el, "customXml") || matchesLocal(el, "smartTag")
      || matchesLocal(el, "dir") || matchesLocal(el, "bdo")) {
      // w:ins(변경추적 삽입)·w:moveTo(변경추적 이동의 새 자리)·w:customXml(사용자 XML, 문단 안·본문 모두)·w:smartTag·w:dir·w:bdo(양방향
      // 글 조각, #107)도 자식 run·문단을 그대로 노출 — 안 펼치면 전량 소실.
      // w:del·w:moveFrom(이동의 옛 자리)은 지운 글이므로 계속 제외.
      stack.push({ list: el.childNodes as unknown as ArrayLike<Node>, i: 0 })
    } else {
      result.push(el)
    }
  }
  return result
}

/**
 * 문단의 인라인 자식: effectiveChildElements 에 더해 mc:AlternateContent 는 첫 mc:Choice(없으면 mc:Fallback)의 자식으로 펼친다
 * (그림·글상자·수식을 읽는 다른 걸음과 같이 Choice 쪽). 펼치지 않으면 문단 안 Choice 에 든 실행 글이 빠졌다. 겹쳐도 스택으로
 */
export function inlineChildElements(p: Element): Element[] {
  const out: Element[] = []
  const stack: Array<{ list: Element[]; i: number }> = [{ list: effectiveChildElements(p), i: 0 }]
  while (stack.length) {
    const top = stack[stack.length - 1]
    if (top.i >= top.list.length) { stack.pop(); continue }
    const el = top.list[top.i++]
    if (!matchesLocal(el, "AlternateContent")) { out.push(el); continue }
    let branch: Element | undefined
    for (let j = 0; j < el.childNodes.length; j++) {
      const c = el.childNodes[j] as Element
      if (c.nodeType !== 1) continue
      if (matchesLocal(c, "Choice")) { branch = c; break }
      if (!branch && matchesLocal(c, "Fallback")) branch = c
    }
    if (branch) stack.push({ list: effectiveChildElements(branch), i: 0 })
  }
  return out
}

/** 네임스페이스 무시 + sdt 투명 처리 직속 자식 검색 — DOCX는 네임스페이스가 많음 */
export function getChildElements(parent: Element | Document, localName: string): Element[] {
  return effectiveChildElements(parent).filter(el => matchesLocal(el, localName))
}

/**
 * 하이퍼링크·단순 필드(w:fldSimple) 안의 실행(w:r)을 문서 순서로 — 본문 문단과 같은 규칙으로 고른다.
 * w:del·w:moveFrom(변경 추적으로 지운 글·옮기기 전 자리)과 mc:Fallback(mc:Choice 의 사본)은 건너뛰고, 실행 안으로는
 * 내려가지 않는다(윗주 w:ruby 의 rt·rubyBase 실행은 extractRun 이 맡는다). findElements 로 모두 모으면 이 글들이 링크 글에 섞였다
 */
export function inlineRuns(parent: Element): Element[] {
  const runs: Element[] = []
  // 재귀 대신 스택으로(차례는 같다): 하이퍼링크 5,000겹 문단이 호출 스택을 넘겨 문서 전체가 실패했다
  const stack: Array<{ list: Element[]; i: number }> = [{ list: effectiveChildElements(parent), i: 0 }]
  while (stack.length) {
    const top = stack[stack.length - 1]
    if (top.i >= top.list.length) { stack.pop(); continue }
    const el = top.list[top.i++]
    if (matchesLocal(el, "r")) runs.push(el)
    else if (!matchesLocal(el, "Fallback")) stack.push({ list: effectiveChildElements(el), i: 0 })
  }
  return runs
}

/** 재귀적으로 localName 매칭(getElementsByTagName 대안). skipFallback 이면 mc:Fallback(mc:Choice 의 사본) 아래로 내려가지 않는다 */
export function findElements(parent: Element | Document, localName: string, skipFallback = false): Element[] {
  const result: Element[] = []
  // 문서 차례(앞 순회)를 스택으로: 재귀로 걸으면 4000겹 중첩에서 호출 스택이 넘쳐 문서 전체가 실패했다
  const stack: Array<{ list: ArrayLike<Node>; i: number }> = [{ list: parent.childNodes as unknown as ArrayLike<Node>, i: 0 }]
  while (stack.length) {
    const top = stack[stack.length - 1]
    if (top.i >= top.list.length) { stack.pop(); continue }
    const child = top.list[top.i++]
    if (child.nodeType !== 1) continue
    const el = child as Element
    if (isRemoved(el) || (skipFallback && matchesLocal(el, "Fallback"))) continue
    if (el.localName === localName || el.tagName?.endsWith(`:${localName}`)) result.push(el)
    stack.push({ list: el.childNodes as unknown as ArrayLike<Node>, i: 0 })
  }
  return result
}

export function getAttr(el: Element, localName: string): string | null {
  // w:val, r:id 등 네임스페이스 포함 속성
  const attrs = el.attributes
  for (let i = 0; i < attrs.length; i++) {
    const attr = attrs[i]
    if (attr.localName === localName || attr.name === localName) return attr.value
  }
  return null
}

/** 그림 a:blip 이 가리키는 그림 관계 id (r:embed). a:blip 에 없으면 확장 a:extLst > a:ext > asvg:svgBlip 의 r:embed:
 *  SVG 그림은 a:blip 의 r:embed 에 대신 그림(PNG)을 두고 svgBlip 에 SVG 를 두는데([MS-ODRAWXML] 의 Office 2016 SVG 확장 svgBlip),
 *  대신 그림 없이 svgBlip 만 있는 파일도 있다(실측). 대신 그림이 있으면 종전처럼 그것을 쓴다. DOCX·PPTX 가 같이 쓴다 */
export function blipEmbedId(blip: Element): string | null {
  const own = getAttr(blip, "embed")
  if (own) return own
  const extLst = findChildByLocalName(blip, "extLst")
  if (!extLst) return null
  for (const ext of childrenByLocalName(extLst, "ext")) {
    const svg = findChildByLocalName(ext, "svgBlip")
    const id = svg ? getAttr(svg, "embed") : null
    if (id) return id
  }
  return null
}

export function parseXml(text: string, warnings?: ParseWarning[], part = ""): Document {
  return new DOMParser(warnInto(warnings, `DOCX ${part}`)).parseFromString(stripDtd(text), "text/xml") as unknown as Document
}
