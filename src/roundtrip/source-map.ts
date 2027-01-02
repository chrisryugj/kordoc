/**
 * HWPX 라운드트립 소스맵 — section XML 문자열에서 문단/표 셀의 문자 범위를 추적.
 *
 * DOM 재직렬화를 거치지 않고(속성 순서·공백·자기닫힘 표기까지 보존하기 위해)
 * 정규식 토크나이저로 태그를 순회하며, 각 <hp:p>가 소유한 <hp:t> 콘텐츠 범위를
 * 기록한다. 패치는 이 범위에 대한 문자열 splice로만 수행되어
 * 변경 문단 외 XML 바이트가 그대로 보존된다 (filler-hwpx.ts 패턴의 오프셋 버전).
 */

import { isDatePlaceholder } from "../form/recognize.js"
import { composeText, mapPuaText, pairedNumberAt } from "../shared/pua.js"
import { hwpEquationToLatex } from "../hwp5/equation.js"
import { MATH_MARK } from "../math-span.js"
import { DOMParser } from "../xml/dom.js"
import { formButtonText, formFieldText } from "../hwpx/section-nodes.js"
import { clampSpan } from "../hwpx/parser-shared.js"
import { MAX_COLS, MAX_ROWS } from "../table/builder.js"
import { tooManyRows } from "../hwp-table-lines.js"
import { findChildByLocalName, MAX_XML_DEPTH } from "../shared/xml.js"
import { firstIndex } from "../shared/first-index.js"

// ─── 타입 ───────────────────────────────────────────

/** <hp:t> 콘텐츠 범위 — [contentStart, contentEnd) 가 여는/닫는 태그 사이 */
export interface TRange {
  contentStart: number
  contentEnd: number
  /** 자기닫힘 <hp:t/> — 범위가 태그 전체이며, 치환 시 태그째 교체 */
  selfClosing?: boolean
  /** 자기닫힘 치환용 네임스페이스 프리픽스 (예: "hp") */
  prefix?: string
  /** 변경 추적 표지에서 끊긴 조각(최종본 훑기)이 든 hp:t 의 여는 태그. 조각 바로 앞 태그는 표지라 여는 태그로 쓰지 못한다 */
  open?: string
}

/** 글 범위가 든 hp:t 의 여는 태그 */
export function tOpenTag(xml: string, t: Pick<TRange, "contentStart" | "open">): string {
  return t.open ?? xml.slice(xml.lastIndexOf("<", t.contentStart - 1), t.contentStart)
}

/** 파서가 낸 글과 맞댈 문단 글: 개체가 그리는 글을 제자리에 넣는다. 수식은 파서처럼 앞뒤 빈칸을 둔 MATH_MARK (maskMath 를 거친 IR 글과 같은 꼴) */
export function shownText(p: ScanParagraph): string {
  let out = "", from = 0
  for (const e of p.drawn ?? []) { out += p.text.slice(from, e.textAt) + (e.text ?? ` ${MATH_MARK} `); from = e.textAt }
  return out + p.text.slice(from)
}

/** 파서가 글로 내는 수식인가 (section-walker 의 equation 과 같은 조건) */
function printsEquation(xml: string): boolean {
  const script = /<(?:[\w-]+:)?script\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?script>/.exec(xml)
  if (!script) return false
  try { return hwpEquationToLatex(tContentToText(script[1])).trim() !== "" } catch { return false }
}

/** 겹친 글자·덧말·양식 개체가 그리는 글. 파서(section-walker)와 같은 글이고, 덧말 앞 빈칸은 앞 글(before)에 달렸다 */
function objectText(local: string, xml: string, before: string): string {
  const el = new DOMParser().parseFromString(xml, "text/xml").documentElement as unknown as Element | null
  if (!el) return ""
  if (local === "compose") return mapPuaText(composeText(el.getAttribute("composeText") ?? "", (el.getAttribute("circleType") ?? "CHAR") !== "CHAR"))
  if (local !== "dutmal") return local === "checkBtn" || local === "radioBtn" ? formButtonText(el, local === "radioBtn") : formFieldText(el, local)
  const main = findChildByLocalName(el, "mainText")?.textContent ?? "", sub = findChildByLocalName(el, "subText")?.textContent ?? "", lead = main || before
  return main + (sub && lead && !/\s$/.test(lead) ? " " : "") + sub
}

export type ScanParaKind = "body" | "cell" | "draw" | "excluded"

/** 스캔된 문단 — 소유한 hp:t 범위와 합산 텍스트 */
export interface ScanParagraph {
  sectionIndex: number
  kind: ScanParaKind
  /** <hp:p ...> 여는 태그 시작 위치 (문서 순서 정렬용) */
  start: number
  /** 소유 hp:t 콘텐츠 범위 (문서 순서) */
  tRanges: TRange[]
  /** hp:t 텍스트 합산 (엔티티 디코딩, 내부 태그는 공백화) */
  text: string
  /** hp:t가 하나도 없을 때 텍스트 삽입 가능한 위치 (첫 run 닫는 태그 앞) */
  runInsertPos?: number
  /** runInsertPos에 삽입할 때 쓸 t 태그 prefix (예: "hp") */
  runPrefix?: string
  /** 자기닫힘 <hp:run/> 태그 범위 — t 삽입 시 펼쳐서 사용 (한컴 빈 문단 패턴) */
  selfCloseRun?: { start: number; end: number }
  /** 글상자(drawText) 경유 문단 — 셀 라벨 판정 등에서 본문과 구분 (v3.1) */
  inTextbox?: boolean
  /**
   * 이 문단에 달린 각주·미주마다 그 본문 문단(문서 순서, 주석 안 표·글상자 속 문단 제외). 주석 본문 문단은 kind "excluded" 라
   * 문단 매핑에 들지 않고, 달린 문단을 거쳐서만 고친다 (#240)
   */
  notes?: ScanParagraph[][]
  /**
   * 글이 모두 변경 추적 삭제 구간(deleteBegin~deleteEnd) 안인 문단. 파서는 최종본처럼 이 글을 내지 않으므로 패치·세션의 문단
   * 매핑과 글 찾기 대상에서 뺀다 (삭제 표시된 표 deleted 와 같은 규칙, #287)
   */
  deleted?: boolean
  /**
   * 글 사이에서 글을 그리는 개체: 수식(파서가 `$…$` 로 내는 것만), 겹친 글자, 덧말, 양식 개체. [start, end) 는 요소 범위, at 은 앞에 있는
   * tRanges 수, textAt 은 문단 text 안 자리, prefix 는 네임스페이스 접두("hp:"), text 는 그리는 글(수식은 없음).
   * 문단 text 에는 이 글이 없다. 이 글까지 든 글은 shownText
   */
  drawn?: Array<{ start: number; end: number; at: number; textAt: number; prefix: string; text?: string }>
  /** 머리말·꼬리말 안 문단. 파서는 이 글을 본문 앞·뒤 블록으로 옮겨 내므로 그 블록만 이 문단을 고친다 */
  pageText?: "header" | "footer"
}

/** 스캔된 표 셀 — 앵커 좌표와 셀 내부 문단 */
export interface ScanCell {
  rowAddr?: number
  colAddr?: number
  colSpan: number
  rowSpan: number
  paragraphs: ScanParagraph[]
  /** 셀 내부 중첩표 (문서 순서) */
  tables: ScanTable[]
  /** <hp:cellAddr> 태그 범위 (자기닫힘=태그 전체, 펼친형=여는 태그) — rowAddr 재작성용 */
  addrTagRange?: { start: number; end: number }
  /** <hp:cellSpan> 태그 범위: rowSpan 재작성용 */
  spanTagRange?: { start: number; end: number }
  /** <hp:tc name="…"> — kordoc 생성기의 왕복 마커(`__kordoc_h1` 등) 판독용 */
  name?: string
  /** 글상자를 뺀 칸 글. 스캔이 채우지 않고 filler-hwpx 가 처음 볼 때 적어 둔다 */
  text?: string
}

/** 스캔된 표 */
export interface ScanTable {
  sectionIndex: number
  start: number
  /** 최상위 표 여부 (다른 표/ctrl/캡션 내부가 아님) */
  topLevel: boolean
  /** 비어있지 않은 행들 (tr 순서) */
  rows: ScanCell[][]
  /** rows[i]의 <hp:tr>...</hp:tr> XML 범위 (행 추가/삭제 splice용, rows와 정렬) */
  rowRanges: { start: number; end: number }[]
  /** 앵커 좌표 → 셀 ("r,c") */
  cellByAnchor: Map<string, ScanCell>
  /**
   * kordoc 생성기의 장식표(제목 틀·장 띠·요약 상자·목차) — 파서가 표 대신 heading·인용문으로 내거나 건너뛰므로
   * 패치의 표 서수에서 빠지고, heading·quote 면 표시 칸(channelCell)의 문단이 문단 매핑 대상이 된다.
   * 최상위 표만 판독 (파서 section-walker kordocTableChannel 과 같은 규칙)
   */
  channel?: "heading" | "quote" | "skip"
  channelCell?: ScanCell
  /** 변경 추적 삭제 구간(deleteBegin~deleteEnd) 안의 표. 파서는 최종본처럼 이 표를 내지 않으므로 패치 표 서수에서 뺀다 (#287) */
  deleted?: boolean
}

/** 섹션 하나의 스캔 결과 */
export interface SectionScan {
  sectionIndex: number
  xml: string
  /** body + draw 문단 (문서 순서) — 본문 텍스트 매핑 대상 */
  bodyParagraphs: ScanParagraph[]
  /** 최상위 표 (문서 순서) */
  tables: ScanTable[]
  /** 머리말/꼬리말 문단 텍스트 (OB 앞/뒤 배치 블록 식별용) */
  headerTexts: string[]
  footerTexts: string[]
  /**
   * 파서 비가시 영역(머리말/꼬리말/각주/캡션/메모 등 ctrl 내부) 문단 — v3.1.
   * patcher 매핑 대상이 아니며, filler가 이 영역의 인라인 패턴을 채울 때 사용.
   */
  excludedParagraphs: ScanParagraph[]
  /**
   * 어느 셀에도 속하지 않는 비최상위 표(머리말/꼬리말 등 ctrl 내부) — v3.1.
   * filler 전용. patcher의 표 서수 매핑(tables)에는 포함되지 않는다.
   */
  orphanTables: ScanTable[]
  /** 변경 추적으로 지운 구간 안의 위치인가. final 로 훑었고 추적 표지가 있을 때만 */
  inDeleted?: (pos: number) => boolean
}

/** 문자열 splice 편집 — [start, end) 를 replacement로 치환 */
export interface SpliceEdit {
  start: number
  end: number
  replacement: string
}

// ─── XML 텍스트 유틸 ─────────────────────────────────

/** XML 1.0 이 받지 않는 글자: C0 제어문자(\t \n \r 빼고), U+FFFE·U+FFFF, 짝 없는 대리 쌍 반쪽 */
const XML_ILLEGAL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/** XML 텍스트 노드 이스케이프 (속성 아님 — & < > 만).
 *  XML 1.0 이 받지 않는 글자는 지운다(문서를 못 여는 손상 방지). 종전엔 C0 제어문자만 지워 채운 값의 U+FFFF·짝 없는 대리 쌍이
 *  섹션 XML 을 깨뜨렸다 */
export function escapeXmlText(text: string): string {
  return text.replace(XML_ILLEGAL_RE, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

/** XML 엔티티 디코딩 */
export function decodeXmlEntities(text: string): string {
  return text.replace(/&(lt|gt|amp|quot|apos|#x?[0-9a-fA-F]+);/g, (m, ent: string) => {
    switch (ent) {
      case "lt": return "<"
      case "gt": return ">"
      case "amp": return "&"
      case "quot": return '"'
      case "apos": return "'"
    }
    try {
      const code = ent[1] === "x" || ent[1] === "X"
        ? parseInt(ent.slice(2), 16)
        : parseInt(ent.slice(1), 10)
      if (!isNaN(code) && code >= 0 && code <= 0x10ffff) return String.fromCodePoint(code)
    } catch { /* 잘못된 참조는 원본 유지 */ }
    return m
  })
}

/** hp:t 콘텐츠에서 텍스트 추출 — 파서가 공백류로 취급하는 태그(tab/fwSpace/hwSpace/nbSpace/
 *  br/lineBreak)만 공백, 나머지 태그(markpen 등 파서가 무시)는 제거 (파서 모델 정합) */
function tContentToText(raw: string): string {
  return decodeXmlEntities(
    raw
      .replace(/<\/?(?:[A-Za-z0-9_]+:)?(?:tab|fwSpace|hwSpace|nbSpace|br|lineBreak)(?:\s[^>]*)?\/?>/g, " ")
      .replace(/<[^>]*>/g, ""),
  )
}

// ─── 토크나이저 ──────────────────────────────────────

const TAG_RE = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!(?:"[^"]*"|'[^']*'|[^>"'])*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g

/** hp:t 소유권을 끊는 컨테이너 — 이 안의 t는 호스트 문단 텍스트가 아님 */
const T_BARRIER = new Set([
  "tbl", "ctrl", "caption", "pic", "shape", "drawingObject", "drawText",
  "shapeComment", "memogroup", "memo", "hiddenComment", "equation",
  "parameters", "subList", "p",
])

/** 문단 분류용 컨테이너 (가장 가까운 것 기준) */
const PARA_CONTAINER = new Set([
  "tc", "ctrl", "caption", "drawText", "pic", "shape", "drawingObject",
  "memogroup", "memo", "hiddenComment",
  "footNote", "endNote", "fn", "en", // 각주/미주 — 파서는 호스트 블록 footnoteText로만 흡수
])

/** 각주·미주 요소 — 본문 문단을 달린 문단의 notes 로 모은다 */
const NOTE_ELEMENT = new Set(["footNote", "endNote", "fn", "en"])
/** 글 사이에서 제 글을 그리는 개체 (ScanParagraph.drawn) */
const DRAWN_OBJECT = new Set(["equation", "compose", "dutmal", "checkBtn", "radioBtn", "btn", "comboBox", "edit"])

/** 표 분류 시 "최상위"가 아니게 만드는 조상 */
const TABLE_BARRIER = new Set([
  "tbl", "ctrl", "caption", "memogroup", "memo", "hiddenComment",
])

function localOf(qname: string): string {
  const i = qname.indexOf(":")
  return i >= 0 ? qname.slice(i + 1) : qname
}

function prefixOf(qname: string): string {
  const i = qname.indexOf(":")
  return i >= 0 ? qname.slice(0, i) : ""
}

interface StackFrame {
  local: string
  qname: string
  /** 여는 태그가 끝나는 위치 (콘텐츠 시작) */
  contentStart: number
}

interface OpenCtrlSub { kind: "header" | "footer"; texts: string[] }

/** 짝 deleteEnd 가 있는 변경 추적 Id. 짝이 없는 deleteBegin 은 지운 구간으로 세지 않는다 (파서 markDeletedObjects 와 같은 규칙) */
const deleteEndIds = (xml: string): Set<string> =>
  new Set(xml.includes("deleteEnd") ? [...xml.matchAll(/<(?:[\w-]+:)?deleteEnd\b[^>]*?\bId="([^"]*)"/g)].map(x => x[1]) : [])

/** 변경 추적으로 지운 구간 안의 위치인가 */
export function deletedAt(xml: string): (pos: number) => boolean {
  if (!xml.includes("deleteBegin")) return () => false
  const ended = deleteEndIds(xml), spans: Array<[number, number]> = []
  let depth = 0, from = 0
  for (const m of xml.matchAll(/<(?:[\w-]+:)?delete(Begin|End)\b([^>]*)>/g)) {
    if (m[1] === "Begin") {
      const id = getAttr(m[2], "Id")
      if ((!id || ended.has(id)) && depth++ === 0) from = m.index!
    } else if (depth > 0 && --depth === 0) spans.push([from, m.index!])
  }
  if (depth > 0) spans.push([from, xml.length])
  return pos => spans.some(([a, b]) => a < pos && pos <= b)
}

const TRACK_MARK = new Set(["deleteBegin", "deleteEnd", "insertBegin", "insertEnd"])

/**
 * section XML 한 개를 스캔하여 소스맵을 만든다.
 * 토크나이저는 xmldom과 무관하게 동작하며, 위치(오프셋) 정보가 핵심이다.
 *
 * final 이면 변경 추적을 반영한 최종본만 담는다(파서가 읽는 글과 같다): 지운 구간의 표·문단·글은 빼고, hp:t 는 추적 표지에서 끊어
 * 그 표지를 건드리지 않고 살아 있는 글만 고칠 수 있게 한다. 채우기·도장·메모·patch 가 쓴다. 가림은 지운 글도 보아야 하므로 쓰지 않는다.
 * 파서가 읽지 않는 깊이(MAX_XML_DEPTH 넘게 겹친 글상자·각주)의 문단도 담지 않는다: 문단마다 제 안쪽을 훑어 겹 수의 제곱이었다
 */
export function scanSectionXml(xml: string, sectionIndex: number, final = false): SectionScan {
  const live = final && /<(?:[\w-]+:)?(?:delete|insert)Begin\b/.test(xml)
  const stack: StackFrame[] = []
  const bodyParagraphs: ScanParagraph[] = []
  const tables: ScanTable[] = []
  const headerTexts: string[] = []
  const footerTexts: string[] = []
  const excludedParagraphs: ScanParagraph[] = []
  const orphanTables: ScanTable[] = []

  // 진행 상태
  const paraStack: ScanParagraph[] = []
  const tableStack: ScanTable[] = []
  const rowStack: ScanCell[][] = []     // 테이블별 currentRow
  const trStartStack: number[] = []     // 테이블별 진행 중 <hp:tr> 시작 위치 (-1 = 없음)
  const cellStack: ScanCell[] = []
  let pendingT: { para: ScanParagraph; contentStart: number; open?: string } | null = null
  let pendingObj: { local: string; para: ScanParagraph; start: number; prefix: string } | null = null
  const ctrlSubStack: OpenCtrlSub[] = []
  const noteStack: ScanParagraph[][] = [] // 열린 각주·미주마다 본문 문단 목록

  /** 지금 열리는 문단이 각주·미주 본문 직속인가 — 가장 가까운 문단 컨테이너가 주석 요소 (글상자·표 칸을 거치면 아님) */
  const directlyInNote = (): boolean => {
    for (let i = stack.length - 1; i >= 0; i--) {
      const l = stack[i].local
      if (NOTE_ELEMENT.has(l)) return true
      if (l === "drawText" || PARA_CONTAINER.has(l)) return false
    }
    return false
  }

  /** 스택 위에서 아래로 보며 가장 가까운 PARA_CONTAINER/장벽 판별.
   *  drawText는 투과 — 바깥에 tc가 있으면(셀 안 글상자) 파서의 mergeBlocksIntoCell과
   *  동일하게 cell로 귀속, 아니면 draw(본문 글상자). */
  const classifyPara = (): { kind: ScanParaKind; inTextbox: boolean } => {
    let sawDrawText = false
    for (let i = stack.length - 1; i >= 0; i--) {
      const l = stack[i].local
      if (l === "tc") return { kind: "cell", inTextbox: sawDrawText }
      if (l === "drawText") { sawDrawText = true; continue }
      if (PARA_CONTAINER.has(l)) return { kind: "excluded", inTextbox: sawDrawText }
    }
    return sawDrawText ? { kind: "draw", inTextbox: true } : { kind: "body", inTextbox: false }
  }

  /** 현재 위치의 t/tab 등이 최상위 열린 문단 소유인지 (사이에 장벽 없음) */
  const owningPara = (): ScanParagraph | null => {
    if (paraStack.length === 0) return null
    for (let i = stack.length - 1; i >= 0; i--) {
      const l = stack[i].local
      if (l === "p") return paraStack[paraStack.length - 1]
      if (T_BARRIER.has(l)) return null
    }
    return null
  }

  const isTableTopLevel = (): boolean => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (TABLE_BARRIER.has(stack[i].local)) return false
    }
    return true
  }

  /** 글을 그리는 개체를 그 문단에 적는다 (파서가 글을 내지 않는 것은 뺀다) */
  const addDrawn = ({ local, para, start, prefix }: { local: string; para: ScanParagraph; start: number; prefix: string }, end: number): void => {
    const el = xml.slice(start, end), text = local === "equation" ? undefined : objectText(local, el, shownText(para))
    if (text ?? printsEquation(el)) (para.drawn ??= []).push({ start, end, at: para.tRanges.length, textAt: para.text.length, prefix, text })
  }

  /** ctrl 내부 header/footer 수집 컨텍스트 */
  const currentCtrlSub = (): OpenCtrlSub | null =>
    ctrlSubStack.length > 0 ? ctrlSubStack[ctrlSubStack.length - 1] : null

  // 변경 추적 삭제 구간 깊이
  const endedIds = deleteEndIds(xml)
  let deleteDepth = 0
  /** 최종본에 없는 자리인가 */
  const gone = (): boolean => live && deleteDepth > 0
  /** 열린 hp:t 의 글을 여기까지 한 조각으로 적는다 */
  const takeText = (t: NonNullable<typeof pendingT>, end: number): void => {
    if (gone()) return
    t.para.tRanges.push({ contentStart: t.contentStart, contentEnd: end, ...(t.open ? { open: t.open } : {}) })
    t.para.text += tContentToText(xml.slice(t.contentStart, end))
  }
  // 문단마다 삭제 구간 밖·안 글자를 보았는지. 글이 모두 삭제 구간 안인 문단은 deleted (파서가 내지 않는 글)
  const liveText = new Set<ScanParagraph>(), deadText = new Set<ScanParagraph>()
  let lastTagEnd = 0
  /** 최종본 훑기에서 글을 쓸 살아 있는 자리가 없는 문단 */
  const goneParas = new Set<ScanParagraph>()

  TAG_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = TAG_RE.exec(xml)) !== null) {
    const [full, closeName, openName, , selfClose] = m
    // hp:t 안 글 조각(앞 태그 뒤 ~ 이 태그 앞)은 이 태그가 깊이를 바꾸기 전의 삭제 상태다
    if (pendingT && m.index > lastTagEnd && /\S/.test(xml.slice(lastTagEnd, m.index))) (deleteDepth > 0 ? deadText : liveText).add(pendingT.para)
    lastTagEnd = m.index + full.length

    // 주석/CDATA/PI/DOCTYPE
    if (closeName === undefined && openName === undefined) continue

    // 최종본 훑기: hp:t 안의 추적 표지에서 글을 끊는다 (이 표지가 깊이를 바꾸기 전 상태로)
    if (live && pendingT && TRACK_MARK.has(localOf((openName ?? closeName)!))) {
      takeText(pendingT, m.index)
      pendingT.open ??= tOpenTag(xml, pendingT)
      pendingT.contentStart = lastTagEnd
    }

    if (openName !== undefined) {
      const l = localOf(openName)
      if (l === "deleteBegin") {
        const id = getAttr(m[3] || "", "Id")
        if (!id || endedIds.has(id)) deleteDepth++
      } else if (l === "deleteEnd" && deleteDepth > 0) deleteDepth--
    }

    if (closeName !== undefined) {
      // ── 닫는 태그 ──
      const local = localOf(closeName)

      // 진행 중인 hp:t 닫힘
      if (local === "t" && pendingT) {
        takeText(pendingT, m.index)
        pendingT = null
      }
      if (pendingObj?.local === local) {
        addDrawn(pendingObj, m.index + full.length)
        pendingObj = null
      }

      // 스택 pop (불일치 태그 관용 처리 — 일치하는 프레임까지 pop)
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].local === local) {
          stack.length = i
          break
        }
      }

      if (local === "p") {
        const para = paraStack.pop()
        if (para && !live && deadText.has(para) && !liveText.has(para)) para.deleted = true
        if (para && live && para.tRanges.length === 0 && para.runInsertPos === undefined && !para.selfCloseRun) goneParas.add(para)
        if (para && para.kind === "excluded") {
          const sub = currentCtrlSub()
          if (sub && para.text.trim()) sub.texts.push(para.text)
        }
      } else if (local === "run" || local === "r") {
        // 최종본 훑기: hp:t 없는 문단에 글을 넣을 자리는 살아 있는 run 의 끝 (아래 fillRunInsertPos 는 첫 run 만 본다)
        const para = live && !gone() ? owningPara() : null
        if (para) para.runInsertPos ??= m.index
      } else if (local === "tc") {
        const cell = cellStack.pop()
        const row = rowStack[rowStack.length - 1]
        if (goneParas.size && cell) cell.paragraphs = cell.paragraphs.filter(p => !goneParas.has(p))
        if (cell && row) row.push(cell)
      } else if (local === "tr") {
        const row = rowStack[rowStack.length - 1]
        const table = tableStack[tableStack.length - 1]
        if (row && table && row.length > 0) {
          table.rows.push(row)
          const trStart = trStartStack[trStartStack.length - 1]
          if (trStart >= 0) table.rowRanges.push({ start: trStart, end: m.index + full.length })
        }
        if (rowStack.length > 0) rowStack[rowStack.length - 1] = []
        if (trStartStack.length > 0) trStartStack[trStartStack.length - 1] = -1
      } else if (local === "tbl") {
        const table = tableStack.pop()
        rowStack.pop()
        trStartStack.pop()
        if (table) {
          finalizeTable(table)
          if (table.topLevel) markKordocChannel(table)
          // 중첩표는 둘러싼 셀에 부착 (재귀 패치용), 셀이 없으면(머리말 등
          // ctrl 내부) orphanTables로 — filler가 채우기 대상에 포함 (v3.1)
          if (!table.topLevel && !(live && table.deleted)) {
            const cell = cellStack[cellStack.length - 1]
            if (cell) cell.tables.push(table)
            else orphanTables.push(table)
          }
        }
      } else if (NOTE_ELEMENT.has(local)) {
        noteStack.pop()
      } else if (local === "header" || local === "footer") {
        const sub = ctrlSubStack[ctrlSubStack.length - 1]
        if (sub) {
          ctrlSubStack.pop()
          // 파서(collectSubListText)는 문단들을 "\n"으로 합쳐 한 블록으로 만든다
          const joined = sub.texts.join("\n").trim()
          if (joined) (sub.kind === "header" ? headerTexts : footerTexts).push(joined)
        }
      }
      continue
    }

    // ── 여는 태그 ──
    const qname = openName!
    const local = localOf(qname)
    const attrsRaw = m[3] || ""
    const isSelfClose = selfClose === "/"
    const contentStart = m.index + full.length

    if (isSelfClose) {
      // 자기닫힘 요소 처리
      if (local === "t") {
        const para = owningPara()
        if (para && !gone()) para.tRanges.push({ contentStart: m.index, contentEnd: m.index + full.length, selfClosing: true, prefix: prefixOf(qname) })
      } else if (local === "tab" || local === "fwSpace" || local === "hwSpace" || local === "nbSpace" || local === "br" || local === "lineBreak") {
        // pendingT 내부면 t 콘텐츠 추출이 공백 처리하므로 중복 방지
        if (!pendingT && !gone()) {
          const para = owningPara()
          if (para) para.text += " "
        }
      } else if (local === "run" || local === "r") {
        // 한컴 빈 문단 패턴: <hp:run charPrIDRef="..."/> — t 삽입 시 펼칠 수 있도록 기록
        const para = owningPara()
        if (para && !para.selfCloseRun && !gone()) para.selfCloseRun = { start: m.index, end: m.index + full.length }
      } else if (DRAWN_OBJECT.has(local) && deleteDepth === 0) {
        const para = owningPara()
        if (para) addDrawn({ local, para, start: m.index, prefix: qname.slice(0, qname.length - local.length) }, contentStart)
      } else if (local === "cellAddr") {
        const cell = cellStack[cellStack.length - 1]
        if (cell && insideCurrentTable(stack, tableStack)) {
          const ca = parseInt(getAttr(attrsRaw, "colAddr") || "", 10)
          const ra = parseInt(getAttr(attrsRaw, "rowAddr") || "", 10)
          if (!isNaN(ca)) cell.colAddr = ca
          if (!isNaN(ra)) cell.rowAddr = ra
          cell.addrTagRange = { start: m.index, end: m.index + full.length }
        }
      } else if (local === "cellSpan") {
        const cell = cellStack[cellStack.length - 1]
        if (cell && insideCurrentTable(stack, tableStack)) {
          cell.colSpan = clampSpan(parseInt(getAttr(attrsRaw, "colSpan") || "1", 10) || 1, MAX_COLS)
          cell.rowSpan = clampSpan(parseInt(getAttr(attrsRaw, "rowSpan") || "1", 10) || 1, MAX_ROWS)
          cell.spanTagRange = { start: m.index, end: m.index + full.length }
        }
      }
      continue
    }

    // 일반 여는 태그 — 스택 push 전 처리
    if (local === "t") {
      const para = owningPara()
      if (para) pendingT = { para, contentStart }
      stack.push({ local, qname, contentStart })
      continue
    }
    if (DRAWN_OBJECT.has(local) && deleteDepth === 0) {
      const para = owningPara()
      if (para) pendingObj = { local, para, start: m.index, prefix: qname.slice(0, qname.length - local.length) }
    }

    stack.push({ local, qname, contentStart })

    if (local === "p") {
      const para: ScanParagraph = {
        sectionIndex,
        kind: "excluded", // 분류는 push 직후 스택 기준 (자기 자신 제외)
        start: m.index,
        tRanges: [],
        text: "",
      }
      if (final && stack.length > MAX_XML_DEPTH) { paraStack.push(para); continue }
      // 자기 자신(p)을 제외하고 분류
      stack.pop()
      const cls = classifyPara()
      para.kind = cls.kind
      if (cls.inTextbox) para.inTextbox = true
      if (ctrlSubStack.length) para.pageText = ctrlSubStack[ctrlSubStack.length - 1].kind
      if (cls.kind === "excluded" && noteStack.length && directlyInNote()) noteStack[noteStack.length - 1].push(para)
      stack.push({ local, qname, contentStart })
      paraStack.push(para)
      if (para.kind === "body" || para.kind === "draw") bodyParagraphs.push(para)
      else if (para.kind === "cell") {
        const cell = cellStack[cellStack.length - 1]
        if (cell) cell.paragraphs.push(para)
      } else if (para.kind === "excluded") {
        excludedParagraphs.push(para)
      }
    } else if (NOTE_ELEMENT.has(local)) {
      // 주석을 단 문단 = 가장 가까운 열린 문단 (칸 문단에 달린 주석은 그 칸 문단 것)
      const list: ScanParagraph[] = []
      const host = paraStack[paraStack.length - 1]
      if (host) (host.notes ??= []).push(list)
      noteStack.push(list)
    } else if (local === "run" || local === "r") {
      // hp:t가 없는 문단의 삽입 지점 후보 — 첫 run의 닫는 태그 위치는 닫힐 때 알 수 있으므로
      // 여기서는 prefix만 기억해두고, 닫는 태그에서 채움 (아래 참조)
      const para = owningPara()
      if (para && para.runPrefix === undefined) para.runPrefix = prefixOf(qname)
    } else if (local === "tbl") {
      const table: ScanTable = {
        sectionIndex,
        start: m.index,
        topLevel: false,
        rows: [],
        rowRanges: [],
        cellByAnchor: new Map(),
      }
      // 자기 자신 제외하고 판별
      stack.pop()
      table.topLevel = isTableTopLevel()
      if (deleteDepth > 0) table.deleted = true
      stack.push({ local, qname, contentStart })
      tableStack.push(table)
      rowStack.push([])
      trStartStack.push(-1)
      if (table.topLevel && !gone()) tables.push(table)
    } else if (local === "tr") {
      if (rowStack.length > 0) rowStack[rowStack.length - 1] = []
      if (trStartStack.length > 0) trStartStack[trStartStack.length - 1] = m.index
    } else if (local === "tc") {
      const name = getAttr(attrsRaw, "name")
      cellStack.push({ colSpan: 1, rowSpan: 1, paragraphs: [], tables: [], ...(name ? { name } : {}) })
    } else if (local === "cellAddr" || local === "cellSpan") {
      // 자기닫힘이 일반적이지만 펼친 형태(<hp:cellAddr ...></hp:cellAddr>)도 동일 처리
      const cell = cellStack[cellStack.length - 1]
      if (cell && insideCurrentTable(stack, tableStack)) {
        if (local === "cellAddr") {
          const ca = parseInt(getAttr(attrsRaw, "colAddr") || "", 10)
          const ra = parseInt(getAttr(attrsRaw, "rowAddr") || "", 10)
          if (!isNaN(ca)) cell.colAddr = ca
          if (!isNaN(ra)) cell.rowAddr = ra
          cell.addrTagRange = { start: m.index, end: contentStart }
        } else {
          cell.colSpan = clampSpan(parseInt(getAttr(attrsRaw, "colSpan") || "1", 10) || 1, MAX_COLS)
          cell.rowSpan = clampSpan(parseInt(getAttr(attrsRaw, "rowSpan") || "1", 10) || 1, MAX_ROWS)
          cell.spanTagRange = { start: m.index, end: contentStart }
        }
      }
    } else if (local === "header" || local === "footer") {
      // ctrl 내부의 머리말/꼬리말만 수집
      if (stack.some(f => f.local === "ctrl")) {
        ctrlSubStack.push({ kind: local, texts: [] })
      }
    } else if (local === "tab" || local === "fwSpace" || local === "hwSpace" || local === "nbSpace" || local === "br" || local === "lineBreak") {
      const para = owningPara()
      if (para && !gone()) para.text += " "
    }
  }

  if (live) {
    const kept = (list: ScanParagraph[]): ScanParagraph[] => list.filter(p => !goneParas.has(p))
    return { sectionIndex, xml, bodyParagraphs: kept(bodyParagraphs), tables, headerTexts, footerTexts, excludedParagraphs: kept(excludedParagraphs), orphanTables, inDeleted: deletedAt(xml) }
  }
  // run 삽입 지점 보강: t가 없는 body/cell 문단에 대해 첫 run의 닫는 태그 위치 탐색
  for (const para of bodyParagraphs) fillRunInsertPos(para, xml)
  for (const para of excludedParagraphs) fillRunInsertPos(para, xml)
  const fillTableInsertPos = (table: ScanTable, depth = 0): void => {
    if (depth > 16) return
    for (const row of table.rows) {
      for (const cell of row) {
        for (const para of cell.paragraphs) fillRunInsertPos(para, xml)
        for (const nested of cell.tables) fillTableInsertPos(nested, depth + 1)
      }
    }
  }
  for (const table of tables) fillTableInsertPos(table)
  for (const table of orphanTables) fillTableInsertPos(table)

  return { sectionIndex, xml, bodyParagraphs, tables, headerTexts, footerTexts, excludedParagraphs, orphanTables }
}

/** 속성 문자열에서 값 추출 */
/** 속성 이름마다 정규식 하나 (칸마다 새로 지으면 6만 칸 구역에서 0.03초) */
const ATTR_RE = new Map<string, RegExp>()
function getAttr(attrsRaw: string, name: string): string | undefined {
  let re = ATTR_RE.get(name)
  if (!re) ATTR_RE.set(name, (re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)))
  const m = attrsRaw.match(re)
  return m ? (m[1] ?? m[2]) : undefined
}

/** 문단 스택 컨텍스트가 현재 테이블 셀 직속인지 — cellAddr/cellSpan 소유 확인 */
function insideCurrentTable(stack: StackFrame[], tableStack: ScanTable[]): boolean {
  if (tableStack.length === 0) return false
  for (let i = stack.length - 1; i >= 0; i--) {
    const l = stack[i].local
    if (l === "tc") return true
    if (l === "tbl") return false
  }
  return false
}

/** hp:t 없는 문단의 삽입 위치 — 첫 <hp:run ...>...</hp:run>의 닫는 태그 직전 */
function fillRunInsertPos(para: ScanParagraph, xml: string): void {
  if (para.tRanges.length > 0) return
  // 문단 범위 내 첫 run 탐색 (문단 닫는 태그까지 — 간단히 다음 </hp:p>까지로 한정)
  const pEnd = findElementEnd(xml, para.start)
  if (pEnd < 0) return
  const slice = xml.slice(para.start, pEnd)
  const runOpen = slice.match(/<((?:[A-Za-z0-9_]+:)?run)(?:\s(?:"[^"]*"|'[^']*'|[^>"'])*?)?(\/?)>/)
  if (!runOpen || runOpen.index === undefined) return
  if (runOpen[2] === "/") return // 자기닫힘 run — v1 미지원
  const qname = runOpen[1]
  const closeIdx = slice.indexOf(`</${qname}>`, runOpen.index)
  if (closeIdx < 0) return
  para.runInsertPos = para.start + closeIdx
  para.runPrefix = prefixOf(qname)
}

/** start 위치의 여는 태그에 대응하는 닫는 태그 뒤 위치 (동일 로컬명 중첩 추적) */
export function findElementEnd(xml: string, start: number): number {
  // 요소 이름은 XML 이름 꼴만 — 문서에서 온 이름을 정규식에 그대로 넣으면 `<(a|a)+b` 같은 이름이 지수 역추적·문법 오류를 낸다
  const head = /<([\w.-]+(?::[\w.-]+)?)(?=[\s/>])/y
  head.lastIndex = start
  const open = head.exec(xml)
  if (!open) return -1
  const qname = open[1].replace(/\./g, "\\.")
  // 속성 구간은 따옴표 값·그 밖 글자·"/>" 아닌 '/' 로 겹침 없이 — 역추적이 선형
  const re = new RegExp(`<${qname}(?=[\\s/>])(?:"[^"]*"|'[^']*'|[^>"'/]|/(?!>))*(/?)>|</${qname}\\s*>`, "g")
  re.lastIndex = start
  let depth = 0
  let mm: RegExpExecArray | null
  while ((mm = re.exec(xml)) !== null) {
    if (mm[0].startsWith("</")) {
      depth--
      if (depth === 0) return mm.index + mm[0].length
    } else if (mm[1] !== "/") {
      depth++
    } else if (depth === 0) {
      return mm.index + mm[0].length // 스스로 닫는 요소(<hp:t/>). 종전엔 뒤에 오는 같은 이름 요소의 끝을 냈다
    }
  }
  return -1
}

/** 표 마무리 — 앵커 좌표 맵 구축 (cellAddr 없으면 first-fit, builder.ts buildTable과 동일 규칙) */
function finalizeTable(table: ScanTable): void {
  // 깨진 행 주소(10억)는 적지 않은 것으로 본다: 채우기가 행 번호로 배열을 만든다
  const cells = table.rows.flat()
  for (const cell of cells) if (cell.rowAddr !== undefined && tooManyRows(cell.rowAddr, cells.length)) cell.rowAddr = undefined
  const hasAddr = table.rows.some(row => row.some(c => c.colAddr !== undefined && c.rowAddr !== undefined))
  if (hasAddr) {
    for (const row of table.rows) {
      for (const cell of row) {
        if (cell.rowAddr !== undefined && cell.colAddr !== undefined) {
          table.cellByAnchor.set(`${cell.rowAddr},${cell.colAddr}`, cell)
        }
      }
    }
    return
  }
  // first-fit 배치 (builder.ts buildTable Pass1/2와 동일한 점유 규칙)
  const numRows = table.rows.length
  const occupied: boolean[][] = Array.from({ length: numRows }, () => [])
  for (let rowIdx = 0; rowIdx < numRows; rowIdx++) {
    let colIdx = 0
    for (const cell of table.rows[rowIdx]) {
      while (occupied[rowIdx][colIdx]) colIdx++
      cell.rowAddr = rowIdx
      cell.colAddr = colIdx
      table.cellByAnchor.set(`${rowIdx},${colIdx}`, cell)
      for (let r = rowIdx; r < Math.min(rowIdx + cell.rowSpan, numRows); r++) {
        for (let c = colIdx; c < colIdx + cell.colSpan; c++) {
          occupied[r][c] = true
        }
      }
      colIdx += cell.colSpan
    }
  }
}

/** 표의 첫 `__kordoc_` 이름 칸으로 왕복 채널 판독 — 파서가 그 표를 heading·인용문으로 내거나 건너뛴다 */
function markKordocChannel(table: ScanTable): void {
  let cell: ScanCell | undefined
  for (const row of table.rows) {
    cell = row.find(c => c.name?.startsWith("__kordoc_"))
    if (cell) break
  }
  const m = cell?.name?.match(/^__kordoc_(?:(h[1-6])|(toc|skip)|(summary))$/)
  if (!cell || !m) return
  table.channel = m[1] ? "heading" : m[3] ? "quote" : "skip"
  if (table.channel !== "skip") table.channelCell = cell
}

// ─── 치환 ────────────────────────────────────────────

/**
 * 문단 텍스트 치환용 splice 생성 — filler-hwpx.ts replaceCellText와 동일 전략:
 * 첫 hp:t에 새 텍스트(이스케이프), 나머지 hp:t는 비움. run 구조/charPr 보존.
 * t가 없으면 첫 run 끝에 <hp:t> 삽입. 실패 시 null.
 *
 * IR 텍스트는 sanitize로 양끝 공백이 제거된 상태라, 통째 교체 시 원본의
 * 선행 공백(들여쓰기)/후행 공백이 소실된다 — 원본 t-도메인 텍스트에서
 * 양끝 공백을 복원해 새 텍스트에 입힌다 (재파싱 IR은 동일하게 유지됨).
 */
export function buildParagraphSplices(para: ScanParagraph, newText: string, xml?: string): SpliceEdit[] | null {
  if (newText && xml) {
    const orig = paraTText(para, xml)
    // 날짜 자리표시("     년   월 -     년   월")의 공백은 값이 들어갈 빈칸이지 들여쓰기가 아니다 — 복원하지 않는다(patch 와 같다, #151)
    if (orig && orig.trim() !== "" && !isDatePlaceholder(orig.trim())) {
      const lead = orig.match(/^\s*/)![0]
      const trail = orig.slice(orig.trimEnd().length)
      if ((lead || trail) && newText.trim() !== "") {
        newText = lead + newText.trim() + trail
      }
    }
  }
  const escaped = escapeXmlText(newText)
  if (para.tRanges.length > 0) {
    const splices: SpliceEdit[] = []
    const first = para.tRanges[0]
    if (first.selfClosing) {
      // 자기닫힘 <hp:t/> — 태그째 <hp:t>텍스트</hp:t>로 교체
      const prefix = first.prefix ? first.prefix + ":" : ""
      splices.push({ start: first.contentStart, end: first.contentEnd, replacement: `<${prefix}t>${escaped}</${prefix}t>` })
    } else {
      splices.push({ start: first.contentStart, end: first.contentEnd, replacement: escaped })
    }
    // 나머지 hp:t 비우기 (자기닫힘은 이미 빈 상태)
    for (let i = 1; i < para.tRanges.length; i++) {
      const r = para.tRanges[i]
      if (!r.selfClosing && r.contentStart < r.contentEnd) {
        splices.push({ start: r.contentStart, end: r.contentEnd, replacement: "" })
      }
    }
    return splices
  }
  // hp:t 없음 — 첫 run 끝에 삽입
  if (para.runInsertPos !== undefined) {
    if (!newText) return [] // 비우기인데 t도 없음 — 이미 빈 문단
    const prefix = para.runPrefix ? para.runPrefix + ":" : ""
    return [{ start: para.runInsertPos, end: para.runInsertPos, replacement: `<${prefix}t>${escaped}</${prefix}t>` }]
  }
  // 자기닫힘 <hp:run/> — 태그를 펼쳐서 t 삽입 (한컴 빈 문단 패턴, xml 필요)
  if (para.selfCloseRun && xml) {
    if (!newText) return []
    const { start, end } = para.selfCloseRun
    const tag = xml.slice(start, end)
    const qm = tag.match(/^<([^\s/>]+)/)
    if (!qm || !tag.endsWith("/>")) return null
    const qname = qm[1]
    const colon = qname.indexOf(":")
    const prefix = colon >= 0 ? qname.slice(0, colon) + ":" : ""
    const opened = tag.slice(0, tag.length - 2).trimEnd() + ">"
    return [{ start, end, replacement: `${opened}<${prefix}t>${escaped}</${prefix}t></${qname}>` }]
  }
  return newText ? null : []
}

/**
 * 선두 부호 run 보존 — kordoc 공문서 항목은 부호를 따로 된 run(부호 + 탭)으로 낸다(내어쓰기용 자동 탭 정렬).
 * 편집이 부호 뒤 내용만 바꿨으면 부호 run 은 그대로 두고 나머지 hp:t 만 다시 쓴다. 문단 전체 재작성은 부호와 내용을
 * 첫 hp:t 하나에 합치며 탭을 공백으로 바꿔 정렬이 깨진다. 부호가 바뀌었거나 그 꼴이 아니면 null(호출자가 전체 재작성).
 */
export function markerRunSplices(para: ScanParagraph, xml: string, newText: string): SpliceEdit[] | null {
  const first = para.tRanges[0]
  if (!first || first.selfClosing || para.tRanges.length < 2) return null
  const m = /^([^<&\s]{1,6})<(?:\w+:)?tab\b[^>]*\/>$/.exec(xml.slice(first.contentStart, first.contentEnd))
  if (!m || !newText.startsWith(m[1] + " ")) return null
  return buildParagraphSplices({ ...para, tRanges: para.tRanges.slice(1) }, newText.slice(m[1].length + 1), xml)
}

/**
 * 문단의 t-도메인 텍스트 — hp:t 콘텐츠만 이어붙인 문자열 (v3.1).
 *
 * para.text와 달리 tab/br 등 비-t 요소의 공백 기여가 없어, 그 사이에 끼인
 * 요소를 건드리지 않는 정밀 치환(buildRangeSplices)의 좌표계로 쓴다.
 * hp:t 콘텐츠에 엔티티/내부 태그([<&])가 있으면 좌표가 어긋나므로 null.
 */
export function paraTText(para: ScanParagraph, xml: string): string | null {
  let text = ""
  for (const t of para.tRanges) {
    if (t.selfClosing) continue
    const raw = xml.slice(t.contentStart, t.contentEnd)
    if (/[<&]/.test(raw)) return null
    text += raw
  }
  return text
}

/** 문단 텍스트가 전부 hp:t에서 왔는지 — tab/br 등 비-t 기여가 있으면 false.
 *  false면 문단 전체 재작성 시 비-t 요소와 텍스트가 중복/순서 역전되므로 금지. */
export function paraTextPureT(para: ScanParagraph, xml: string): boolean {
  let len = 0
  for (const t of para.tRanges) {
    if (t.selfClosing) continue
    len += tContentToText(xml.slice(t.contentStart, t.contentEnd)).length
  }
  return len === para.text.length
}

/**
 * t-도메인 텍스트(paraTText 좌표계)의 [start, end) 범위만 치환하는 정밀 splice
 * — run/탭 구조 보존 (v3.1).
 *
 * 좌표계가 t-도메인이므로 tab/br이 사이에 끼어 있어도 동작한다 (해당 요소는
 * 건드리지 않고 t 콘텐츠만 수술). hp:t 콘텐츠에 엔티티/내부 태그가 있으면
 * 오프셋 정합이 깨지므로 null을 반환한다 (호출자가 폴백 결정).
 */
export function buildRangeSplices(
  para: ScanParagraph, xml: string, start: number, end: number, replacement: string,
): SpliceEdit[] | null {
  const segs = plainSegments(para, xml)
  return segs && segmentSplices(segs, start, end, replacement)
}

/** 원문 [start, end] 를 모두 담은 hp:t. tRanges 는 문서 순서라 이분 탐색으로 찾는다 */
export function tRangeAt(para: ScanParagraph, start: number, end: number): TRange | undefined {
  for (let i = firstIndex(para.tRanges, r => r.contentEnd >= end); i < para.tRanges.length && para.tRanges[i].contentStart <= start; i++) {
    if (!para.tRanges[i].selfClosing) return para.tRanges[i]
  }
  return undefined
}

/** hp:t 하나의 글: 원문 자리와 문단 글 좌표 [from, to) */
interface PlainSegment { contentStart: number; from: number; to: number }

/** 문단 글을 hp:t 마다 나눈 것. 엔티티나 안쪽 태그가 있으면 글 좌표가 원문과 어긋날 수 있어 null */
export function plainSegments(para: ScanParagraph, xml: string): PlainSegment[] | null {
  const segs: PlainSegment[] = []
  let offset = 0
  for (const t of para.tRanges) {
    if (t.selfClosing) continue // 텍스트 기여 없음
    const raw = xml.slice(t.contentStart, t.contentEnd)
    if (/[<&]/.test(raw)) return null
    segs.push({ contentStart: t.contentStart, from: offset, to: offset + raw.length })
    offset += raw.length
  }
  return segs
}

/** buildRangeSplices 와 같다. 한 문단의 여러 곳을 고칠 때 plainSegments 를 한 번만 구해 쓴다: 곳마다 문단 글 전체를 다시 훑어
 *  이름표 64,000개인 문단에 값을 적는 데 7초(글이 길면 27초)가 걸렸다 */
export function segmentSplices(segs: PlainSegment[], start: number, end: number, replacement: string): SpliceEdit[] | null {
  if (start < 0 || end < start || !segs.length || end > segs[segs.length - 1].to) return null

  const escaped = escapeXmlText(replacement)

  // 삽입 (start === end) — 위치를 포함하는 첫 세그먼트에 삽입
  if (start === end) {
    const seg = segs[firstIndex(segs, s => s.to >= start)], at = seg.contentStart + (start - seg.from)
    return [{ start: at, end: at, replacement: escaped }]
  }

  // 치환 — 첫 겹침 세그먼트에 새 텍스트, 나머지 겹침 구간은 제거
  const splices: SpliceEdit[] = []
  let placed = false
  for (let i = firstIndex(segs, s => s.to > start); i < segs.length && segs[i].from < end; i++) {
    const seg = segs[i]
    const localStart = Math.max(seg.from, start) - seg.from
    const localEnd = Math.min(seg.to, end) - seg.from
    splices.push({
      start: seg.contentStart + localStart,
      end: seg.contentStart + localEnd,
      replacement: placed ? "" : escaped,
    })
    placed = true
  }
  return placed ? splices : null
}

/** hp:t 콘텐츠 안 글자 요소 — tContentToText 가 공백 한 칸으로 보는 것 */
const T_CHAR_TAG_RE = /^<\/?(?:[A-Za-z0-9_]+:)?(?:tab|fwSpace|hwSpace|nbSpace|br|lineBreak)(?:\s[^>]*)?\/?>$/

/** paraTCharMap 좌표계 — 글자마다 소속 hp:t(tRanges 번호)와 원문 범위 [from, to) */
export interface TCharMap { text: string; seg: number[]; from: number[]; to: number[] }

const PUA_RE = /[\uE000-\uF8FF]|[\u{F0000}-\u{10FFFF}]/u

/** hp:t 글에 한컴 PUA 기호가 있는가 — IR·normForMatch 는 표시값(mapPuaText)이라 원문 글과 바로 맞대지 못한다 */
export function hasPua(text: string): boolean { return PUA_RE.test(text) }

/**
 * hp:t 이음 글을 IR 평문과 맞댈 꼴로 펴고 글자마다 원문 범위를 단다: 엔티티를 풀고 탭·줄바꿈 요소는 공백 한 칸, 그 밖 요소는 지움
 * (tContentToText), PUA 기호는 표시값(sanitizePua 의 mapPuaText·남은 보조 PUA 지움). 엔티티·PUA 에서 나온 글자는 그 원문 전체, 요소
 * 글자는 그 태그 범위. paraTText 가 못 다루는 문단(hp:t 안 엔티티·요소, PUA)의 정밀 치환 좌표계 (buildMappedRangeSplices)
 */
export function paraTCharMap(para: Pick<ScanParagraph, "tRanges">, xml: string): TCharMap {
  const m: TCharMap = { text: "", seg: [], from: [], to: [] }
  const add = (c: string, k: number, a: number, b: number): void => { m.text += c; m.seg.push(k); m.from.push(a); m.to.push(b) }
  para.tRanges.forEach((t, k) => {
    if (t.selfClosing) return
    const raw = xml.slice(t.contentStart, t.contentEnd)
    const re = /<[^>]*>|&(?:lt|gt|amp|quot|apos|#x?[0-9a-fA-F]+);/g
    let last = 0
    for (let mm = re.exec(raw); mm; mm = re.exec(raw)) {
      for (let i = last; i < mm.index; i++) add(raw[i], k, t.contentStart + i, t.contentStart + i + 1)
      const a = t.contentStart + mm.index, b = a + mm[0].length
      if (mm[0][0] !== "<") for (const c of decodeXmlEntities(mm[0]).split("")) add(c, k, a, b)
      else if (T_CHAR_TAG_RE.test(mm[0])) add(" ", k, a, b)
      last = mm.index + mm[0].length
    }
    for (let i = last; i < raw.length; i++) add(raw[i], k, t.contentStart + i, t.contentStart + i + 1)
  })
  if (!PUA_RE.test(m.text)) return m
  // 두 자리 번호 조각 둘은 같은 hp:t 안일 때만 한 글자로 (아니면 맞대기가 실패해 호출자 폴백)
  const p = puaShownMap(m.text, (i, j) => m.seg[i] === m.seg[j])
  return { text: p.text, seg: p.from.map(i => m.seg[i]), from: p.from.map(i => m.from[i]), to: p.to.map(j => m.to[j - 1]) }
}

/**
 * 글을 IR 표시값으로 편다 — sanitizePua 처럼 코드포인트마다 mapPuaText, 두 자리 번호 조각 둘은 한 글자(pairable 인 자리만), 남은 보조
 * PUA 는 지움. 표시 글자마다 원래 글 범위 [from, to) (UTF-16 위치)
 */
export function puaShownMap(text: string, pairable: (i: number, j: number) => boolean = () => true): { text: string; from: number[]; to: number[] } {
  const d = { text: "", from: [] as number[], to: [] as number[] }
  const cps: Array<{ s: string; i: number }> = []
  for (let i = 0; i < text.length;) {
    const n = text.codePointAt(i)! > 0xffff ? 2 : 1
    cps.push({ s: text.slice(i, i + n), i })
    i += n
  }
  const chars = cps.map(c => c.s)
  for (let k = 0; k < cps.length; k++) {
    const a = cps[k]
    const pair = k + 1 < cps.length && pairable(a.i, cps[k + 1].i) ? pairedNumberAt(chars, k) : undefined
    const last = pair !== undefined ? cps[++k] : a
    const out = (pair ?? mapPuaText(a.s)).replace(/[\u{F0000}-\u{FFFFD}]/gu, "")
    for (const c of out.split("")) { d.text += c; d.from.push(a.i); d.to.push(last.i + last.s.length) }
  }
  return d
}

/**
 * paraTCharMap 좌표 [start, end) 치환 — 겹친 hp:t 마다 그 글자들의 원문 범위를 바꾼다(buildRangeSplices 처럼 첫 조각에 새 글, 나머지는 지움).
 * 바꿀 글자 사이에 폭 없는 요소(형광펜 표지 등)가 끼었거나 엔티티 한가운데서 끊기면 null. start === end 는 앞 글자 뒤(맨 앞이면 첫 글자 앞)에 넣는다
 */
export function buildMappedRangeSplices(map: TCharMap, start: number, end: number, replacement: string): SpliceEdit[] | null {
  const n = map.text.length
  if (n === 0 || start < 0 || end < start || end > n) return null
  const inEntity = (i: number): boolean => i > 0 && i < n && map.from[i] === map.from[i - 1]
  if (inEntity(start) || inEntity(end)) return null
  const escaped = escapeXmlText(replacement)
  if (start === end) {
    const at = start === 0 ? map.from[0] : map.to[start - 1]
    return [{ start: at, end: at, replacement: escaped }]
  }
  const splices: SpliceEdit[] = []
  for (let i = start; i < end;) {
    let j = i
    for (; j + 1 < end && map.seg[j + 1] === map.seg[i]; j++) {
      if (map.to[j] !== map.from[j + 1] && map.from[j] !== map.from[j + 1]) return null // 사이에 폭 없는 요소
    }
    splices.push({ start: map.from[i], end: map.to[j], replacement: splices.length ? "" : escaped })
    i = j + 1
  }
  return splices
}

/**
 * 섹션 내 모든 <hp:linesegarray> 제거 splice 목록.
 *
 * hp:linesegarray는 문단 각 줄의 레이아웃(위치·크기) 정보를 담는데, hp:t 텍스트만
 * 바꾸면 이 정보가 새 텍스트와 어긋난다. 한컴 한글은 이를 "변조"로 감지해 보안
 * 경고를 띄운다(한컴 개발자포럼 권고). 선택적(optional)인 요소라 제거해도 뷰어가
 * 레이아웃을 다시 계산하므로, 텍스트가 바뀐 섹션은 전체 linesegarray를 비운다
 * (일부만 비우면 한컴이 문서 전체 정합성 검사에서 여전히 경고를 띄움).
 */
export function allLinesegRemovalSplices(xml: string): SpliceEdit[] {
  const segRe = /<(\w+:)?linesegarray\b[^>]*?(?:\/>|>[\s\S]*?<\/\1linesegarray>)/g
  const splices: SpliceEdit[] = []
  let m: RegExpExecArray | null
  while ((m = segRe.exec(xml)) !== null) {
    splices.push({ start: m.index, end: m.index + m[0].length, replacement: "" })
  }
  return splices
}

/**
 * 글이 바뀐 문단의 <hp:linesegarray> 만 지우는 splice 목록: 편집 위치를 품은 가장 안쪽 문단(본문 문단·칸 문단)의 캐시만
 * 지운다. 표를 담은 호스트 문단은 글이 그대로라 캐시를 둔다(행 추가·삭제처럼 칸 밖 편집이면 그 자리의 가장 안쪽 문단이
 * 호스트라 지워진다). 편집 범위 안에 통째로 든 캐시(행 삭제·문단 교체)는 편집이 지우므로 뺀다.
 *
 * 섹션 전체를 지우면(allLinesegRemovalSplices) 자체 조판이 없는 뷰어(rhwp 미리보기·PDF)가 손대지 않은 쪽까지 다시 짜서
 * 글자가 벌어지고 줄이 꺾이고 아래가 잘렸다(광진구 실문서 채우기·패치 27건 전부, 원본에서 캐시만 지운 대조본과 픽셀 차이 0).
 * rhwp 는 최상위 문단 하나라도 캐시가 없으면 그 구역의 세로 배치를 다시 짜고(줄 나눔은 캐시대로), 칸 문단의 캐시가 없는
 * 것은 그 칸만 다시 짠다: 그래서 호스트 문단 캐시를 지우지 않는 것이 채우기 결과를 지킨다(정부포상 동의서 실측: 최상위
 * 문단 캐시 1개 삭제 → 두 쪽 픽셀 차이 11.4%·11.2%, 칸 문단 캐시 1개 삭제 → 0%).
 * 한컴은 캐시가 일부 문단에만 없어도 경고 없이 연다: 한글 2024 실기기 대조(4.x Verified: 전체·일부·미삭제 세 변형 모두
 * 경고 없음)와 한컴 저장본 자체의 혼합 캐시(verify-reflow 36264961) 근거
 */
export function changedLinesegRemovalSplices(xml: string, edits: SpliceEdit[]): SpliceEdit[] {
  if (edits.length === 0) return []
  const points = edits.map(e => e.start).sort((a, b) => a - b)
  const tagRe = /<(\/?)((?:[A-Za-z0-9_]+:)?(?:p|linesegarray))(?=[\s/>])(?:"[^"]*"|'[^']*'|[^>"'])*?(\/?)>/g
  const stack: Array<{ dirty: boolean; seg?: { start: number; end: number } }> = []
  const out: SpliceEdit[] = []
  let pi = 0
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(xml)) !== null) {
    // 이 태그 앞(같은 자리 포함)의 편집 지점은 지금 열린 가장 안쪽 문단을 더럽힌다: 문단 여는 태그 자리의 편집(문단 교체)은 바깥 문단
    while (pi < points.length && points[pi] <= m.index) {
      if (stack.length) stack[stack.length - 1].dirty = true
      pi++
    }
    const [full, close, qname, selfClose] = m
    const isSeg = qname.endsWith("linesegarray")
    if (isSeg) {
      if (close) continue
      let end = m.index + full.length
      if (!selfClose) {
        const ci = xml.indexOf(`</${qname}>`, end)
        if (ci < 0) continue
        end = ci + qname.length + 3
        tagRe.lastIndex = end
      }
      const top = stack[stack.length - 1]
      if (top && !top.seg) top.seg = { start: m.index, end }
      continue
    }
    if (close) {
      const p = stack.pop()
      if (p?.dirty && p.seg) out.push({ start: p.seg.start, end: p.seg.end, replacement: "" })
    } else if (!selfClose) {
      stack.push({ dirty: false })
    }
  }
  // 편집 범위에 통째로 든 캐시 빼기: 편집을 시작 순으로 놓고 "시작이 캐시 시작 이하인 편집들의 끝 최댓값"을 이분 탐색으로 본다.
  // 종전엔 캐시마다 편집 목록 전체를 훑어 편집 수 제곱(문단 32,000개 고친 패치 3.1초)이었다. 판정은 같다
  const claimed = edits.filter(e => e.end > e.start).sort((a, b) => a.start - b.start)
  if (!claimed.length) return out
  const maxEnd: number[] = []
  for (const c of claimed) maxEnd.push(Math.max(c.end, maxEnd.length ? maxEnd[maxEnd.length - 1] : 0))
  return out.filter(ls => {
    let lo = 0, hi = claimed.length // 시작이 ls.start 보다 큰 첫 편집
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (claimed[mid].start <= ls.start) lo = mid + 1
      else hi = mid
    }
    return lo === 0 || maxEnd[lo - 1] < ls.end
  })
}

/**
 * splice 일괄 적용 — 시작 위치로 정렬(같으면 넣은 순서), 겹치면 내부 오류, 원문 조각과 치환 글을 한 번에 잇는다.
 * 종전엔 뒤에서부터 slice+치환+slice 를 되풀이해 splice 마다 문자열 전체를 복사했다(O(글자 수 × splice 수)) —
 * 줄 배치 캐시를 전부 지우는 큰 섹션(1,020만 자·26,939 splice)에서 patch·fill·seal 이 32.6초 (v4.14.4 리뷰 실측).
 * 결과는 종전과 같다 (redact-hwpx.ts applySplicesLinear 와 같은 방식)
 */
export function applySplices(xml: string, splices: SpliceEdit[]): string {
  const sorted = [...splices].sort((a, b) => a.start - b.start)
  const parts: string[] = []
  let cursor = 0
  for (const s of sorted) {
    if (s.start < cursor) throw new Error("소스맵 splice 범위 겹침 — 내부 오류")
    parts.push(xml.slice(cursor, s.start), s.replacement)
    cursor = s.end
  }
  parts.push(xml.slice(cursor))
  return parts.join("")
}
