/** DOCX XML 헬퍼: 네임스페이스 무시 이름 비교, sdt 펼친 자식, 하이퍼링크 안 실행, 요소 찾기, 속성, XML 읽기 (parser.ts 에서 나눔) */

import { DOMParser, warnInto } from "../xml/dom.js"
import type { ParseWarning } from "../types.js"
import { stripDtd } from "../utils.js"
import { childrenByLocalName, findChildByLocalName } from "../shared/xml.js"

// ─── XML 헬퍼 ──────────────────────────────────────────

export function matchesLocal(el: Element, localName: string): boolean {
  return el.localName === localName || (el.tagName?.endsWith(`:${localName}`) ?? false)
}

/** 지운 문단 표지 때문에 앞 문단으로 글을 옮겼거나 통째로 지운 문단(joinDeletedParagraphs), 뒤 문단으로 글을 옮긴 장식 첫 글자 문단(joinDropCaps) */
const GONE_PARAGRAPHS = new WeakSet<Element>()

/** 변경 추적에서 지운 글·이동 전 자리. 행 삭제 표지는 trPr 안에 있고 칸 글은 그대로 남는다. */
export function isRemoved(el: Element): boolean {
  const tag = el.localName || el.tagName?.split(":").pop()
  if (tag === "del" || tag === "moveFrom") return true
  if (tag === "p") return GONE_PARAGRAPHS.has(el)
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

/** 문단 사이에 끼는 표지 요소(책갈피·메모 범위·맞춤법): 문단을 잇거나 쪽 표지에서 가를 때 건너뛴다 */
export const MARKER_RE = /^(?:bookmark|commentRange|perm|proofErr|moveFromRange|moveToRange|customXml\w+Range)/

/** from 부터(from 포함) 표지 요소를 건너뛴 첫 요소 */
function nextElement(from: Node | null): Element | null {
  let n = from
  while (n && (n.nodeType !== 1 || MARKER_RE.test((n as Element).localName))) n = n.nextSibling
  return n as Element | null
}

/** 문단 속성(스키마에서 문단의 첫 요소) */
function propsOf(p: Element): Element | undefined {
  const first = nextElement(p.firstChild)
  return first && matchesLocal(first, "pPr") ? first : undefined
}

/**
 * 변경 추적으로 문단 표지를 지운(w:pPr > w:rPr > w:del, 옮긴 자리는 w:moveFrom) 문단을 다음 문단과 한 문단으로 잇는다(ECMA-376 17.13.5.15:
 * 그 문단의 글은 뒤 문단과 합쳐진다). 문단 속성은 표지가 남은 뒤 문단 것이다. 글까지 다 지웠으면 문단이 없어진다: 종전엔 빈 문단으로 남아
 * 번호를 하나 먹었고("2. 둘" 이 "3. 둘") 표지만 지운 두 문단은 나뉜 채였다. 구역 끝(sectPr)을 든 문단과 바로 뒤가 표인 문단은 그대로 둔다
 */
export function joinDeletedParagraphs(doc: Document): void {
  const markGone = (pPr: Element | undefined): boolean => {
    const rPr = pPr && findChildByLocalName(pPr, "rPr")
    return !!rPr && !!(findChildByLocalName(rPr, "del") ?? findChildByLocalName(rPr, "moveFrom")) && !findChildByLocalName(pPr, "sectPr")
  }
  for (const p of findElements(doc, "p")) {
    if (GONE_PARAGRAPHS.has(p)) continue
    let props = propsOf(p)
    if (!markGone(props)) continue
    if (props) p.removeChild(props)
    for (let next = nextElement(p.nextSibling); markGone(props) && next && matchesLocal(next, "p"); next = nextElement(next.nextSibling)) {
      props = propsOf(next)
      if (props) next.removeChild(props)
      while (next.firstChild) p.appendChild(next.firstChild)
      GONE_PARAGRAPHS.add(next)
    }
    if (props) p.insertBefore(props, p.firstChild)
    if (markGone(props) && !effectiveChildElements(p).some(c => c !== props && !MARKER_RE.test(c.localName))) GONE_PARAGRAPHS.add(p)
  }
}

/**
 * 장식 첫 글자(w:framePr w:dropCap="drop"·"margin", ECMA-376 1부 §17.3.1.11)를 뒤 문단 첫머리에 잇는다. Word 는 크게 그릴 첫 글자를 제 문단에 떼어
 * 두고 바로 뒤 문단이 그 글자를 둘러싸게 그리므로 화면에서는 한 문단이다: "대" 와 "한민국은 …" 이 두 문단으로 갈라졌다. 문단 속성은 뒤 문단 것.
 * 글이 없거나(그림만) 구역 끝(sectPr)을 든 것, 바로 뒤가 문단이 아닌 것은 그대로 둔다
 */
export function joinDropCaps(doc: Document): void {
  const isDropCap = (p: Element): boolean => {
    const pPr = propsOf(p)
    const frame = pPr && findChildByLocalName(pPr, "framePr")
    return !!frame && /^(?:drop|margin)$/.test(getAttr(frame, "dropCap") ?? "") && !findChildByLocalName(pPr, "sectPr")
      && findElements(p, "t", true).some(t => t.textContent)
  }
  const left = new Set<Element>() // 이을 문단이 없어 그대로 둔 것
  for (const p of findElements(doc, "p")) {
    if (GONE_PARAGRAPHS.has(p) || left.has(p) || !isDropCap(p)) continue
    // 줄지어 온 것은 한꺼번에 옮긴다: 하나씩 다음 것에 넘기면 옮기는 횟수가 문단 수의 제곱이다
    const caps = [p]
    let body = nextElement(p.nextSibling)
    for (; body && matchesLocal(body, "p") && (isRemoved(body) || isDropCap(body)); body = nextElement(body.nextSibling)) {
      if (!isRemoved(body)) caps.push(body)
    }
    if (!body || !matchesLocal(body, "p")) {
      for (const cap of caps) left.add(cap)
      continue
    }
    const at = propsOf(body)?.nextSibling ?? (propsOf(body) ? null : body.firstChild)
    for (const cap of caps) {
      const props = propsOf(cap)
      for (let node = cap.firstChild; node; node = cap.firstChild) {
        if (node === props) cap.removeChild(node)
        else body.insertBefore(node, at)
      }
      GONE_PARAGRAPHS.add(cap)
    }
  }
}

/**
 * 아직 채우지 않은 콘텐츠 컨트롤의 안내문을 걷는다: sdtPr > showingPlcHdr(ECMA-376 §17.5.2.39)는 sdtContent 가
 * 사용자가 적은 글이 아니라 안내문("텍스트를 입력하려면 여기를 클릭하세요." 같은 글)이라는 표지다. 한글 문서의 미기입 누름틀
 * 안내문과 같이 빼고(ParseOptions.includeFieldPlaceholders 로 남긴다), 안내문만 든 문단은 빈 문단이 되어 빠진다.
 * 문서를 한 번 훑어 sdtContent 를 떼므로, 이 뒤 모든 걸음(본문·표 칸·글상자)이 같은 결과를 본다.
 * placeholderText(글로서리 docPart 이름 → 안내문 글)에서 그 컨트롤의 안내문을 찾았는데 글이 다르면 떼지 않는다:
 * 프로그램으로 내용을 채우고 표지를 지우지 않은 문서는 채운 글이 화면과 인쇄에 그대로 나온다. 안내문을 모르면 표지를 믿는다
 */
export function dropPlaceholderContent(doc: Document, placeholderText?: Map<string, string>): void {
  // 문서 차례대로 쌓기 위해 스택으로(콘텐츠 컨트롤 수천 겹도 호출 스택을 넘지 않게)
  const stack: Node[] = doc.documentElement ? [doc.documentElement] : []
  while (stack.length) {
    const node = stack.pop()!
    if (node.nodeType !== 1) continue
    const el = node as Element
    if (matchesLocal(el, "sdt") && showsPlaceholder(el) && !filledDespiteFlag(el, placeholderText)) {
      // sdtContent 째로 뗀다(자식을 하나씩 떼면 자식 수의 제곱). 칸·행 단위 컨트롤은 빈 칸·행으로 바꿔 끼운다
      for (const c of getChildElements(el, "sdtContent")) {
        const grid = blankGrid(c)
        if (grid) el.insertBefore(grid, c)
        el.removeChild(c)
      }
      continue
    }
    for (let i = el.childNodes.length - 1; i >= 0; i--) stack.push(el.childNodes[i])
  }
}

/**
 * 칸·행 단위 컨트롤(sdtContent > tc·tr, 스키마 CT_SdtCell·CT_SdtRow)의 안내문만 뺀 새 sdtContent: 칸·행과 그 속성(tcPr·trPr·tblPrEx)만 둔다.
 * 칸째 떼면 그 줄 뒤 칸이 앞 열로 당겨졌다. 표 모양이 아니면 null
 */
function blankGrid(content: Element): Element | null {
  const kids = effectiveChildElements(content)
  if (!kids.some(k => matchesLocal(k, "tc") || matchesLocal(k, "tr"))) return null
  // 칸은 tcPr 만, 행은 trPr·tblPrEx 와 빈 칸만 (칸 안으로는 더 내려가지 않는다)
  const cell = (tc: Element) => {
    const to = tc.cloneNode(false) as Element
    for (const c of effectiveChildElements(tc)) if (matchesLocal(c, "tcPr")) to.appendChild(c.cloneNode(true))
    return to
  }
  const out = content.cloneNode(false) as Element
  for (const k of kids) {
    if (matchesLocal(k, "tc")) out.appendChild(cell(k))
    else if (matchesLocal(k, "tr")) {
      const row = out.appendChild(k.cloneNode(false) as Element)
      for (const c of effectiveChildElements(k)) {
        if (matchesLocal(c, "tc")) row.appendChild(cell(c))
        else if (matchesLocal(c, "trPr") || matchesLocal(c, "tblPrEx")) row.appendChild(c.cloneNode(true))
      }
    }
  }
  return out
}

/** 요소 안 w:t 글을 공백 없이 이어 붙인 것 (안내문 대조용) */
function squashedText(el: Element): string {
  return findElements(el, "t").map(t => t.textContent ?? "").join("").replace(/\s+/g, "")
}

/** 글로서리 문서(word/glossary/document.xml)의 docPart 이름 → 그 안내문 글(공백 없이). sdtPr > placeholder > docPart 가 이 이름을 가리킨다(§17.5.2.25) */
export function glossaryPlaceholderText(glossary: Document): Map<string, string> {
  const out = new Map<string, string>()
  for (const part of findElements(glossary, "docPart")) {
    const name = getChildElements(part, "docPartPr").flatMap(pr => getChildElements(pr, "name")).map(n => getAttr(n, "val"))[0]
    const body = getChildElements(part, "docPartBody")[0]
    if (name && body && !out.has(name)) out.set(name, squashedText(body))
  }
  return out
}

/** showingPlcHdr 가 켜진 컨트롤의 글이 그 안내문(docPart)과 다른가. 안내문을 모르면 false(표지를 믿는다) */
function filledDespiteFlag(sdt: Element, placeholderText: Map<string, string> | undefined): boolean {
  if (!placeholderText?.size) return false
  const name = getChildElements(sdt, "sdtPr").flatMap(pr => getChildElements(pr, "placeholder")).flatMap(ph => getChildElements(ph, "docPart")).map(d => getAttr(d, "val"))[0]
  const expected = name ? placeholderText.get(name) : undefined
  if (expected === undefined) return false
  return getChildElements(sdt, "sdtContent").map(squashedText).join("") !== expected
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
 * 하이퍼링크·단순 필드(w:fldSimple) 안의 실행(w:r)과 수식(m:oMath·m:oMathPara)을 문서 순서로: 본문 문단과 같은 규칙으로 고른다.
 * w:del·w:moveFrom(변경 추적으로 지운 글·옮기기 전 자리)과 mc:Fallback(mc:Choice 의 사본)은 건너뛰고, 실행 안으로는
 * 내려가지 않는다(윗주 w:ruby 의 rt·rubyBase 실행은 extractRun 이 맡는다). findElements 로 모두 모으면 이 글들이 링크 글에 섞였다.
 * 수식 안으로도 내려가지 않는다: 수식의 실행(m:r)도 이름이 r 이라 수식 글자가 링크 글에 그대로 섞였다
 */
export function inlineItems(parent: Element): Element[] {
  const items: Element[] = []
  // 재귀 대신 스택으로(차례는 같다): 하이퍼링크 5,000겹 문단이 호출 스택을 넘겨 문서 전체가 실패했다
  const stack: Array<{ list: Element[]; i: number }> = [{ list: effectiveChildElements(parent), i: 0 }]
  while (stack.length) {
    const top = stack[stack.length - 1]
    if (top.i >= top.list.length) { stack.pop(); continue }
    const el = top.list[top.i++]
    if (matchesLocal(el, "r") || matchesLocal(el, "oMath") || matchesLocal(el, "oMathPara")) items.push(el)
    else if (!matchesLocal(el, "Fallback")) stack.push({ list: effectiveChildElements(el), i: 0 })
  }
  return items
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
