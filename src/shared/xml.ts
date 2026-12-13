/**
 * XML DOM 공용 헬퍼 — hwpx(parser-shared)·hwpml(parser)·docx(equation)가 공유.
 *
 * DOM Element를 네임스페이스 접두사 무시(localName 기준)로 다루는 최소 유틸.
 * 정본은 이 모듈 — hwpx/parser-shared.ts는 하위호환 재수출만 유지한다.
 */

import type { ParseWarning } from "../types.js"

/** XML DOM 재귀 최대 깊이 — 악성 파일의 스택 오버플로 방지.
 *  좌표계가 다른 hwp5 MAX_NEST_DEPTH(8, 표 중첩 단계)·filler/소스맵 16
 *  (표 중첩 단계)과 달리 이건 "XML 요소" 깊이라 표 1단이 여러 depth를
 *  소모한다 — 상수 통일 금지 (의미가 다름) */
export const MAX_XML_DEPTH = 200

/** 깊이 상한에서 안쪽 글을 버린 XML 문서. 재귀 변환기(수식·윗주)마다 경고 목록을 넘기지 않고 문서에 표시해 두면
 *  파서가 그 파트를 다 읽은 뒤 depthCutWarning 으로 한 번 알린다 */
const DEPTH_CUT = new WeakSet<object>()

/** node 가 든 문서에 "깊이 상한에서 글을 버렸다" 표시 */
export function markDepthCut(node: Node): void {
  DEPTH_CUT.add(node.ownerDocument ?? node)
}

/** 문서(또는 그 안 노드)에 깊이 상한 표시가 있었으면 경고 하나를 넣고 표시를 지운다. where 는 "DOCX word/document.xml" 꼴 */
export function depthCutWarning(node: Node, where: string, warnings?: ParseWarning[]): void {
  const doc = node.ownerDocument ?? node
  if (!DEPTH_CUT.has(doc)) return
  DEPTH_CUT.delete(doc)
  warnings?.push({ code: "PARTIAL_PARSE", message: `${where}: 너무 깊게 겹친 수식·글의 안쪽은 읽지 않았습니다` })
}

/** 요소의 localName (네임스페이스 접두사 제거) */
export function localName(el: Element): string {
  return (el.tagName || el.localName || "").replace(/^[^:]+:/, "")
}

/** 자식 중 지정된 localName(접두사 제거)을 가진 첫 번째 Element 반환 */
export function findChildByLocalName(parent: Element, name: string): Element | null {
  const children = parent.childNodes
  if (!children) return null
  for (let i = 0; i < children.length; i++) {
    const ch = children[i] as Element
    if (ch.nodeType !== 1) continue
    if (localName(ch) === name) return ch
  }
  return null
}

/** 자식 중 지정된 localName을 가진 모든 Element (직계만) */
export function childrenByLocalName(parent: Element, name: string): Element[] {
  const out: Element[] = []
  const children = parent.childNodes
  if (!children) return out
  for (let i = 0; i < children.length; i++) {
    const ch = children[i] as Element
    if (ch.nodeType !== 1) continue
    if (localName(ch) === name) out.push(ch)
  }
  return out
}

/** 그림 a:blip 이 가리키는 그림 관계 id (r:embed). a:blip 에 없으면 확장 a:extLst > a:ext > asvg:svgBlip 의 r:embed —
 *  SVG 그림은 a:blip 의 r:embed 에 대신 그림(PNG)을 두고 svgBlip 에 SVG 를 두는데([MS-ODRAWXML] 의 Office 2016 SVG 확장 svgBlip),
 *  대신 그림 없이 svgBlip 만 있는 파일도 있다(실측). 대신 그림이 있으면 종전처럼 그것을 쓴다 */
export function blipEmbedId(blip: Element): string | null {
  const own = attrByLocalName(blip, "embed")
  if (own) return own
  const extLst = findChildByLocalName(blip, "extLst")
  if (!extLst) return null
  for (const ext of childrenByLocalName(extLst, "ext")) {
    const svg = findChildByLocalName(ext, "svgBlip")
    const id = svg ? attrByLocalName(svg, "embed") : null
    if (id) return id
  }
  return null
}

function attrByLocalName(el: Element, name: string): string | null {
  const attrs = el.attributes
  if (!attrs) return null
  for (let i = 0; i < attrs.length; i++) {
    const a = attrs[i]
    if ((a.localName || a.name.replace(/^[^:]+:/, "")) === name) return a.value
  }
  return null
}

/** 직계 자식 Element 전부 (텍스트/주석 노드 제외) */
export function elementChildren(parent: Element): Element[] {
  const out: Element[] = []
  const children = parent.childNodes
  if (!children) return out
  for (let i = 0; i < children.length; i++) {
    if (children[i].nodeType === 1) out.push(children[i] as Element)
  }
  return out
}

/** 텍스트를 담는 노드 타입 — TEXT_NODE(3)과 CDATA_SECTION_NODE(4).
 *  CDATA 를 빠뜨리면 `<hp:t><![CDATA[본문]]></hp:t>` 로 저장된 문서의 텍스트가
 *  경고 없이 통째로 사라진다 (rhwp f4c7de75 와 같은 결함). 한컴 저장본은 CDATA 를
 *  쓰지 않지만 제3자 도구 산출물·특수문자 다수 문단에서는 유효한 XML 표현이다. */
function isTextNode(node: Node): boolean {
  return node.nodeType === 3 || node.nodeType === 4
}

/** 노드 내 모든 텍스트를 재귀적으로 추출 (요소 단위 trim — hwpx 기존 시맨틱).
 *  MAX_XML_DEPTH 가드 — 악성 심층 XML 스택 오버플로 방지 */
export function extractTextFromNode(node: Node, depth: number = 0): string {
  let result = ""
  if (depth > MAX_XML_DEPTH) return result
  const children = node.childNodes
  if (!children) return result
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (isTextNode(child)) result += child.textContent || ""
    else if (child.nodeType === 1) result += extractTextFromNode(child, depth + 1)
  }
  return result.trim()
}

/** 노드 내 모든 텍스트를 공백 원형 그대로 추출 (trim 없음 — hwpml CHAR 텍스트 시맨틱) */
export function rawTextContent(node: Node, depth: number = 0): string {
  if (depth > MAX_XML_DEPTH) return ""
  const children = node.childNodes
  if (!children) return ""
  const parts: string[] = []
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (isTextNode(child)) parts.push(child.nodeValue || "")
    else if (child.nodeType === 1) parts.push(rawTextContent(child, depth + 1))
  }
  return parts.join("")
}
