/**
 * DOCX (Office Open XML Document) 파서
 *
 * ZIP + XML 구조를 jszip + XML 파서(src/xml/dom)로 파싱하여 IRBlock[]로 변환.
 * w:p → paragraph/heading, w:tbl → table, w:drawing → image.
 */

import { escapeLiteralTags, wrapScript, tidyScriptTags } from "../script-tags.js"
import JSZip from "jszip"
import { ListCounter, type LevelDef } from "./numbering.js"
import { symbolChar } from "./symbol-font.js"
import { DOMParser, warnInto } from "../xml/dom.js"
import type {
  CellContext, IRBlock, DocumentMetadata, InternalParseResult,
  ParseOptions, ParseWarning, ExtractedImage, InlineStyle, MemoNote,
} from "../types.js"
import { KordocError, partExtension, precheckZipSize, unzipLimitBytes, stripDtd, sanitizeHref, escapeLinkLabel } from "../utils.js"
import { blocksToMarkdown, buildTable, escapeLiteralDollar } from "../table/builder.js"
import { ommlElementToLatex, isDisplayMath } from "./equation.js"
import { mathSpan } from "../math-span.js"
import { detectImageMime } from "../hwp5/images.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { parseChartXml, chartBlock, smartArtBlocks } from "../shared/chart-xml.js"
import { docxComments } from "./comments.js"
import { locateMemoBlocks } from "../memo-notes.js"
import { parsePageRange } from "../page-range.js"
import { cleanImageAlt } from "../shared/image-alt.js"

/** ZIP 압축 해제 누적 최대 크기 (100MB) — ZIP bomb 방지 */
const MAX_DECOMPRESS_SIZE = unzipLimitBytes(100 * 1024 * 1024)
/** 그림·개체 파트 — images:false 면 풀지 않으니 ZIP 상한에서도 뺀다 (#108) */
const MEDIA_PART_RE = /^word\/(?:media|embeddings)\//
/** 그림이 아닌 미디어·OLE 임베드 — 파서가 어느 때도 풀지 않는다(ZIP 상한에서 늘 뺀다) */
const NEVER_READ_RE = /^word\/(?:embeddings\/.*|media\/.+\.(?:mp4|m4v|mov|avi|wmv|mpe?g|mkv|webm|mp3|wav|m4a|wma|aac|ogg|flac|mid|bin))$/i

// ─── XML 헬퍼 ──────────────────────────────────────────

function matchesLocal(el: Element, localName: string): boolean {
  return el.localName === localName || (el.tagName?.endsWith(`:${localName}`) ?? false)
}

/**
 * sdt(콘텐츠 컨트롤)를 투명하게 평탄화한 직속 자식 엘리먼트.
 * `<w:sdt>`는 `<w:sdtContent>`로 실제 내용을 감싸므로(Google Docs 익스포트가
 * 본문 거의 전체를 sdt로 래핑), sdt를 만나면 sdtContent의 자식으로 펼쳐 본다.
 * 블록 sdt(문단/표 래핑)와 인라인 sdt(run 래핑) 모두 동일하게 처리.
 */
function effectiveChildElements(parent: Element | Document): Element[] {
  const result: Element[] = []
  // 재귀 대신 스택으로 (차례는 같다): 콘텐츠 컨트롤 4000겹쯤에서 호출 스택이 넘쳐 문서 전체가 실패했다
  const stack: Array<{ list: ArrayLike<Node>; i: number }> = [{ list: parent.childNodes as unknown as ArrayLike<Node>, i: 0 }]
  while (stack.length) {
    const top = stack[stack.length - 1]
    if (top.i >= top.list.length) { stack.pop(); continue }
    const node = top.list[top.i++]
    if (node.nodeType !== 1) continue
    const el = node as Element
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

/** 네임스페이스 무시 + sdt 투명 처리 직속 자식 검색 — DOCX는 네임스페이스가 많음 */
function getChildElements(parent: Element | Document, localName: string): Element[] {
  return effectiveChildElements(parent).filter(el => matchesLocal(el, localName))
}

/**
 * 하이퍼링크·단순 필드(w:fldSimple) 안의 실행(w:r)을 문서 순서로 — 본문 문단과 같은 규칙으로 고른다.
 * w:del·w:moveFrom(변경 추적으로 지운 글·옮기기 전 자리)과 mc:Fallback(mc:Choice 의 사본)은 건너뛰고, 실행 안으로는
 * 내려가지 않는다(윗주 w:ruby 의 rt·rubyBase 실행은 extractRun 이 맡는다). findElements 로 모두 모으면 이 글들이 링크 글에 섞였다
 */
function inlineRuns(parent: Element): Element[] {
  const runs: Element[] = []
  for (const el of effectiveChildElements(parent)) {
    if (matchesLocal(el, "r")) runs.push(el)
    else if (!matchesLocal(el, "del") && !matchesLocal(el, "moveFrom") && !matchesLocal(el, "Fallback")) runs.push(...inlineRuns(el))
  }
  return runs
}

/** 재귀적으로 localName 매칭 — getElementsByTagName 대안 */
function findElements(parent: Element | Document, localName: string): Element[] {
  const result: Element[] = []
  // 문서 차례(앞 순회)를 스택으로: 재귀로 걸으면 4000겹 중첩에서 호출 스택이 넘쳐 문서 전체가 실패했다
  const stack: Array<{ list: ArrayLike<Node>; i: number }> = [{ list: parent.childNodes as unknown as ArrayLike<Node>, i: 0 }]
  while (stack.length) {
    const top = stack[stack.length - 1]
    if (top.i >= top.list.length) { stack.pop(); continue }
    const child = top.list[top.i++]
    if (child.nodeType !== 1) continue
    const el = child as Element
    if (el.localName === localName || el.tagName?.endsWith(`:${localName}`)) result.push(el)
    stack.push({ list: el.childNodes as unknown as ArrayLike<Node>, i: 0 })
  }
  return result
}

function getAttr(el: Element, localName: string): string | null {
  // w:val, r:id 등 네임스페이스 포함 속성
  const attrs = el.attributes
  for (let i = 0; i < attrs.length; i++) {
    const attr = attrs[i]
    if (attr.localName === localName || attr.name === localName) return attr.value
  }
  return null
}

function parseXml(text: string, warnings?: ParseWarning[], part = ""): Document {
  return new DOMParser(warnInto(warnings, `DOCX ${part}`)).parseFromString(stripDtd(text), "text/xml") as unknown as Document
}

// ─── 스타일 파싱 ────────────────────────────────────────

interface StyleInfo {
  name: string
  basedOn?: string
  outlineLevel?: number
  /** 스타일에 걸린 번호(w:pPr/w:numPr) — 번호 매긴 제목 "5.1 개요" */
  numId?: string
  ilvl?: number
}

function parseStyles(xml: string, warnings?: ParseWarning[]): Map<string, StyleInfo> {
  const doc = parseXml(xml, warnings, "word/styles.xml")
  const styles = new Map<string, StyleInfo>()
  const styleElements = findElements(doc, "style")

  for (const el of styleElements) {
    const styleId = getAttr(el, "styleId")
    if (!styleId) continue

    const nameEls = getChildElements(el, "name")
    const name = nameEls.length > 0 ? (getAttr(nameEls[0], "val") ?? "") : ""
    const basedOnEls = getChildElements(el, "basedOn")
    const basedOn = basedOnEls.length > 0 ? (getAttr(basedOnEls[0], "val") ?? undefined) : undefined

    // outlineLevel으로 heading 감지
    const pPrEls = getChildElements(el, "pPr")
    let outlineLevel: number | undefined
    let numId: string | undefined, ilvl: number | undefined
    if (pPrEls.length > 0) {
      const outlineEls = getChildElements(pPrEls[0], "outlineLvl")
      if (outlineEls.length > 0) {
        const val = getAttr(outlineEls[0], "val")
        if (val !== null) outlineLevel = parseInt(val, 10)
      }
      const numPrEls = getChildElements(pPrEls[0], "numPr")
      if (numPrEls.length > 0) {
        const idEls = getChildElements(numPrEls[0], "numId"), lvEls = getChildElements(numPrEls[0], "ilvl")
        numId = idEls.length > 0 ? (getAttr(idEls[0], "val") ?? undefined) : undefined
        ilvl = lvEls.length > 0 ? parseInt(getAttr(lvEls[0], "val") ?? "0", 10) : undefined
      }
    }

    // Heading 패턴 매칭
    if (outlineLevel === undefined) {
      const headingMatch = name.match(/^(?:heading|Heading)\s*(\d+)$/i)
      if (headingMatch) outlineLevel = parseInt(headingMatch[1], 10) - 1
    }

    styles.set(styleId, { name, basedOn, outlineLevel, numId, ilvl })
  }

  // basedOn 체인 해석 — Heading 기반 사용자 스타일의 outlineLevel 상속 (사이클 가드)
  for (const [styleId, info] of styles) {
    if (info.outlineLevel !== undefined) continue
    const seen = new Set<string>([styleId])
    let cur = info.basedOn
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      const parent = styles.get(cur)
      if (!parent) break
      if (parent.outlineLevel !== undefined) {
        info.outlineLevel = parent.outlineLevel
        break
      }
      cur = parent.basedOn
    }
  }
  // 스타일 번호도 basedOn 으로 물려받는다
  for (const [styleId, info] of styles) {
    const seen = new Set<string>([styleId])
    for (let cur = info.basedOn; info.numId === undefined && cur && !seen.has(cur); cur = styles.get(cur)?.basedOn) {
      seen.add(cur)
      const parent = styles.get(cur)
      if (parent?.numId !== undefined) { info.numId = parent.numId; info.ilvl ??= parent.ilvl }
    }
  }
  return styles
}

// ─── 번호 매기기 파싱 ──────────────────────────────────

interface NumberingInfo extends LevelDef {
  level: number
  /** w:lvl/w:pStyle — 이 수준에 묶인 문단 스타일 (스타일 numPr 에 ilvl 이 없을 때 수준을 정한다) */
  pStyle?: string
}

function parseNumbering(xml: string, warnings?: ParseWarning[]): Map<string, Map<number, NumberingInfo>> {
  const doc = parseXml(xml, warnings, "word/numbering.xml")
  const abstractNums = new Map<string, Map<number, NumberingInfo>>()

  // abstractNum 파싱
  const abstractElements = findElements(doc, "abstractNum")
  for (const el of abstractElements) {
    const abstractNumId = getAttr(el, "abstractNumId")
    if (!abstractNumId) continue
    const levels = new Map<number, NumberingInfo>()
    const lvlElements = getChildElements(el, "lvl")
    for (const lvl of lvlElements) {
      const ilvl = parseInt(getAttr(lvl, "ilvl") ?? "0", 10)
      const numFmtEls = getChildElements(lvl, "numFmt")
      const numFmt = numFmtEls.length > 0 ? (getAttr(numFmtEls[0], "val") ?? "bullet") : "bullet"
      const lvlTextEls = getChildElements(lvl, "lvlText")
      const startEls = getChildElements(lvl, "start")
      const lvlRestartEls = getChildElements(lvl, "lvlRestart")
      const pStyleEls = getChildElements(lvl, "pStyle")
      levels.set(ilvl, {
        pStyle: pStyleEls.length > 0 ? (getAttr(pStyleEls[0], "val") ?? undefined) : undefined,
        numFmt, level: ilvl,
        lvlText: lvlTextEls.length > 0 ? (getAttr(lvlTextEls[0], "val") ?? "") : `%${ilvl + 1}.`,
        // w:start — 없으면 0 (ECMA-376 17.9.25, kats "0.1 소개")
        start: startEls.length > 0 ? parseInt(getAttr(startEls[0], "val") ?? "0", 10) || 0 : 0,
        continueAcrossHigherLevels: lvlRestartEls.length > 0 && /^[+-]?0+$/.test(getAttr(lvlRestartEls[0], "val")?.trim() ?? ""),
        list: abstractNumId,
      })
    }
    abstractNums.set(abstractNumId, levels)
  }

  // num → abstractNum 매핑
  const nums = new Map<string, Map<number, NumberingInfo>>()
  const numElements = findElements(doc, "num")
  for (const el of numElements) {
    const numId = getAttr(el, "numId")
    if (!numId) continue
    const abstractRefs = getChildElements(el, "abstractNumId")
    if (abstractRefs.length > 0) {
      const ref = getAttr(abstractRefs[0], "val")
      if (ref && abstractNums.has(ref)) {
        // w:lvlOverride/w:startOverride — 같은 모양을 쓰는 목록을 다른 번호에서 다시 시작
        const levels = new Map(abstractNums.get(ref)!)
        for (const ov of getChildElements(el, "lvlOverride")) {
          const ilvl = parseInt(getAttr(ov, "ilvl") ?? "0", 10)
          const so = getChildElements(ov, "startOverride")
          const base = levels.get(ilvl)
          if (so.length > 0 && base) levels.set(ilvl, { ...base, start: parseInt(getAttr(so[0], "val") ?? "0", 10) || 0, restart: true })
        }
        nums.set(numId, levels)
      }
    }
  }
  return nums
}

// ─── 관계 파싱 ─────────────────────────────────────────

function parseRels(xml: string, warnings?: ParseWarning[], part?: string): Map<string, string> {
  const doc = parseXml(xml, warnings, part)
  const map = new Map<string, string>()
  const rels = findElements(doc, "Relationship")
  for (const rel of rels) {
    const id = getAttr(rel, "Id")
    const target = getAttr(rel, "Target")
    if (id && target) map.set(id, target)
  }
  return map
}

// ─── 각주 파싱 ─────────────────────────────────────────

/** 각주 글 안의 인라인 수집에 넘기는 빈 표 — 각주 안 각주 참조·관계(링크 주소)는 읽지 않는다(종전과 같다) */
const NO_NOTES: Map<string, string> = new Map()
const NO_RELS: Map<string, string> = new Map()

/** 각주(footnotes.xml) 또는 미주(endnotes.xml, kind "endnote" — id 앞에 "e:" 를 붙여 같은 표에 둔다) */
function parseFootnotes(xml: string, warnings?: ParseWarning[], kind: "footnote" | "endnote" = "footnote"): Map<string, string> {
  const doc = parseXml(xml, warnings, `word/${kind}s.xml`)
  const notes = new Map<string, string>()
  const fnElements = findElements(doc, kind)
  for (const fn of fnElements) {
    const id = getAttr(fn, "id")
    if (!id || id === "0" || id === "-1") continue // 0=separator, -1=continuation
    // 문단마다 본문과 같은 인라인 수집(collectInline → extractRun)으로 — 종전엔 w:t 만 이어 붙여 여러 문단이 한 덩어리로 붙고
    // ("출처: 통계청.자료는 잠정치") 탭·줄 나눔 없는 하이픈·줄바꿈·기호 글꼴 글자가 빠졌으며, 윗주는 위에 단 글까지 들어갔다
    const texts: string[] = []
    for (const p of findElements(fn, "p")) {
      const t = collectInline(p, NO_NOTES, NO_RELS).text.replace(/\s*\n\s*/g, " ")
      if (t) texts.push(t)
    }
    notes.set(kind === "endnote" ? `e:${id}` : id, texts.join(" ").trim())
  }
  return notes
}

// ─── OMML 수집 ────────────────────────────────────────

/**
 * paragraph 내부의 최상위 OMML 엘리먼트(`<m:oMath>` / `<m:oMathPara>`) 수집.
 * `<m:oMathPara>` 안의 중첩 `<m:oMath>` 는 중복 제외.
 */
function collectOmmlRoots(p: Element): Element[] {
  const out: Element[] = []
  const walk = (node: Element) => {
    const children = node.childNodes
    if (!children) return
    for (let i = 0; i < children.length; i++) {
      const child = children[i]
      if (child.nodeType !== 1) continue
      const el = child as Element
      const tag = el.localName || el.tagName?.replace(/^[^:]+:/, "") || ""
      if (tag === "oMath" || tag === "oMathPara") {
        out.push(el)
        // 내부는 재귀하지 않음 (oMathPara 안의 oMath 중복 방지)
      } else if (tag === "txbxContent" || tag === "Fallback") {
        // 텍스트박스 내용은 별도 블록으로 처리되고 mc:Fallback은 mc:Choice의 사본 —
        // 여기서 재귀하면 같은 수식이 앵커 문단 + 텍스트박스 블록으로 이중/삼중 방출
      } else {
        walk(el)
      }
    }
  }
  walk(p)
  return out
}

// ─── Run 텍스트 추출 ──────────────────────────────────

interface RunResult {
  text: string
  bold: boolean
  italic: boolean
}

/** rPr 의 켜고 끄는 속성(w:b·w:i·w:vanish, ST_OnOff)이 켜졌는가 — 요소가 있고 w:val 이 없거나 0·false·off 가 아닐 때.
 *  `<w:b w:val="0"/>` 은 굵게를 끈다(굵은 제목 스타일 안에서 일부 글만 보통 굵기로 되돌릴 때 Word 가 쓴다) */
function isOn(rPr: Element | undefined, name: string): boolean {
  const el = rPr ? getChildElements(rPr, name)[0] : undefined
  if (!el) return false
  const val = getAttr(el, "val")
  return val === null || !/^(?:0|false|off)$/i.test(val)
}

/** 숨긴 글(w:vanish) — Word 가 화면에도 인쇄에도 내지 않는 글. w:val 이 0·false·off 면 숨김이 아니다 (w:webHidden 은 웹 보기만이라 대상 아님) */
function isHiddenRun(r: Element): boolean {
  return isOn(getChildElements(r, "rPr")[0], "vanish")
}

/** 문서 XML 에 숨긴 글을 단 실행(w:r 의 rPr)이 있는가 — 경고용(문서당 한 번). 문단 표지(pPr 의 rPr) 숨김은 글을 숨기지 않아 제외 */
const HIDDEN_RUN_RE = /<w:r(?:\s[^>]*)?>\s*<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*?<w:vanish(?!\s+w:val="(?:0|false|off)")[\s/>]/i

function extractRun(r: Element): RunResult {
  // 숨긴 글은 내지 않는다 — PPTX 숨긴 슬라이드·HWPX 숨은 설명과 같은 정책(보이는 문서 그대로)
  if (isHiddenRun(r)) return { text: "", bold: false, italic: false }
  // t/br/cr/tab/sym을 문서 순서대로 수집 — br·cr은 줄바꿈, tab은 공백 (무시하면 텍스트 융합), sym은 기호 글꼴 글자(°·×·μ, #105).
  // 위치 탭(w:ptab — 머리글·바닥글의 "왼쪽 ⇥ 가운데 ⇥ 오른쪽" 정렬에 쓰는 탭)도 tab 과 같은 공백
  let text = ""
  for (const el of effectiveChildElements(r)) {
    // IR 규약 — 리터럴 $ 는 \$ (OMML 수식이 $…$ 라 그대로 두면 "$10 ~ $20" 이 수식이 된다), 태그 모양 글자 "<sub>" 는 \<sub> (#122)
    if (matchesLocal(el, "t")) text += escapeLiteralTags(escapeLiteralDollar(el.textContent ?? ""))
    else if (matchesLocal(el, "br") || matchesLocal(el, "cr")) text += "\n"
    else if (matchesLocal(el, "tab") || matchesLocal(el, "ptab")) text += " "
    else if (matchesLocal(el, "sym")) text += symbolChar(getAttr(el, "font"), getAttr(el, "char"))
    // 줄 나눔 없는 하이픈 — Word 는 보이는 "-" 로 그린다("02-1234-5678"·"COVID-19"). 선택 하이픈(w:softHyphen)은 줄 끝에서만 보여 내지 않는다
    else if (matchesLocal(el, "noBreakHyphen")) text += "-"
    // 윗주(w:ruby) — 본 글(rubyBase)만 낸다. 위에 작게 단 글(rt)은 HWP 덧말처럼 내지 않는다
    else if (matchesLocal(el, "ruby")) {
      for (const base of getChildElements(el, "rubyBase")) {
        for (const br of getChildElements(base, "r")) text += extractRun(br).text
      }
    }
  }

  let bold = false
  let italic = false
  const rPrEls = getChildElements(r, "rPr")
  if (rPrEls.length > 0) {
    // w:val="0"·"false"·"off" 는 끈 것 — 요소가 있다는 것만 보면 굵게를 끈 글이 굵게로 잡힌다
    bold = isOn(rPrEls[0], "b")
    italic = isOn(rPrEls[0], "i")
    // 위·아래첨자 — w:vertAlign(직접 서식). 글자 스타일(rStyle)로 건 첨자는 보지 않는다
    const va = getChildElements(rPrEls[0], "vertAlign")[0]
    const v = va ? getAttr(va, "val") : null
    if (v === "superscript" || v === "subscript") text = wrapScript(text, v === "superscript" ? "sup" : "sub")
  }

  return { text, bold, italic }
}

// ─── 인라인 하이퍼링크 ─────────────────────────────────

/**
 * 필드 코드 instr 문자열에서 HYPERLINK URL 추출.
 * ` HYPERLINK "http://..." `, ` HYPERLINK "http://..." \l "anchor" `,
 * ` HYPERLINK \l "bookmark" ` (문서 내부 앵커) 모두 처리. HYPERLINK 필드가
 * 아니면 null.
 */
function fieldUrlFromInstr(instr: string): string | null {
  if (!/HYPERLINK\b/i.test(instr)) return null
  const urlM = instr.match(/HYPERLINK\s+"([^"]*)"/i)
  const anchorM = instr.match(/\\l\s+"([^"]*)"/i)
  if (urlM && urlM[1]) {
    return anchorM && anchorM[1] ? `${urlM[1]}#${anchorM[1]}` : urlM[1]
  }
  if (anchorM && anchorM[1]) return `#${anchorM[1]}`
  return null
}

/** 쪽 번호 필드(PAGE·NUMPAGES·SECTIONPAGES) — 표시값은 마지막으로 그린 쪽의 캐시("2"·"－ii－")라 내지 않는다
 *  (HWPX 쪽 번호 컨트롤과 같은 정책). 코퍼스 docx 머리글·바닥글 PAGE 18개, 본문 0개 — PAGEREF(목차 쪽 참조)는 대상 아님 */
const PAGE_FIELD_RE = /^\s*(?:PAGE|NUMPAGES|SECTIONPAGES)\b/i

/** 표시 텍스트를 안전한 href로 감싸 마크다운 인라인 링크 생성 (스킴 미허용 시 평문) */
function makeLink(text: string, rawHref: string | null | undefined): string {
  if (!text) return ""
  if (!rawHref) return text
  const href = sanitizeHref(rawHref)
  return href ? `[${escapeLinkLabel(text)}](${href})` : text // 라벨 [·] 는 문자 참조로 ("[a]b](주소)" 방지)
}

interface InlineResult {
  text: string
  bold: boolean
  italic: boolean
  footnoteText?: string
}

/**
 * 문단의 인라인 콘텐츠를 문서 순서대로 수집.
 * - `w:hyperlink` (r:id 외부링크 / w:anchor 내부링크) → `[text](url)`
 * - 필드 코드 HYPERLINK (`w:fldChar` begin/separate/end + `w:instrText`) → `[text](url)`
 * - `w:fldSimple`(instr="HYPERLINK ...") → `[text](url)`
 * - 일반 `w:r` → 텍스트(+ bold/italic/각주)
 * 하나의 문단에 링크가 여러 개 있어도 각각 보존한다(문단당 1개 href 붕괴 수정).
 */
function collectInline(
  p: Element,
  footnotes: Map<string, string>,
  rels: Map<string, string>,
): InlineResult {
  const parts: string[] = []
  let bold = false
  let italic = false
  let footnoteText: string | undefined

  // 필드 코드 상태 머신 (fldChar begin~separate=instr, separate~end=display)
  let fieldActive = false
  let fieldStage: "instr" | "display" = "instr"
  let fieldInstr = ""
  let fieldDisplay = ""
  const flushField = () => {
    if (!fieldActive) return
    if (fieldDisplay && !PAGE_FIELD_RE.test(fieldInstr)) {
      const url = fieldUrlFromInstr(fieldInstr)
      parts.push(url ? makeLink(fieldDisplay, url) : fieldDisplay)
    }
    fieldActive = false
    fieldStage = "instr"
    fieldInstr = ""
    fieldDisplay = ""
  }

  // OMML 수식 — 문단 직속(sdt·ins·dir 펼침 포함) <m:oMath>/<m:oMathPara> 는 제자리에 (#104).
  // 인라인은 `$...$`, display 는 `$$...$$`
  const placedMath = new Set<Element>()
  const mathText = (om: Element): string => {
    const latex = ommlElementToLatex(om)
    return !latex ? "" : isDisplayMath(om) ? " " + mathSpan(latex, true) + " " : mathSpan(latex)
  }

  for (const el of effectiveChildElements(p)) {
    if (matchesLocal(el, "oMath") || matchesLocal(el, "oMathPara")) {
      placedMath.add(el)
      const m = mathText(el)
      if (fieldActive && fieldStage === "display") fieldDisplay += m
      else parts.push(m)
      continue
    }

    if (matchesLocal(el, "hyperlink")) {
      const rId = getAttr(el, "id")
      const anchor = getAttr(el, "anchor")
      const t = inlineRuns(el).map(r => extractRun(r).text).join("")
      if (!t) continue
      let raw: string | null = null
      if (rId && rels.has(rId)) raw = rels.get(rId)!
      else if (anchor) raw = `#${anchor}`
      // 필드 표시 구간 안이면 평문으로 합류(중첩 링크 방지), 아니면 인라인 링크
      if (fieldActive && fieldStage === "display") fieldDisplay += t
      else parts.push(makeLink(t, raw))
      continue
    }

    if (matchesLocal(el, "fldSimple")) {
      const t = inlineRuns(el).map(r => extractRun(r).text).join("")
      if (!t || PAGE_FIELD_RE.test(getAttr(el, "instr") ?? "")) continue
      const url = fieldUrlFromInstr(getAttr(el, "instr") ?? "")
      parts.push(url ? makeLink(t, url) : t)
      continue
    }

    if (matchesLocal(el, "r")) {
      // fldChar 경계 처리
      for (const fc of getChildElements(el, "fldChar")) {
        const ty = getAttr(fc, "fldCharType")
        if (ty === "begin") { flushField(); fieldActive = true; fieldStage = "instr" }
        else if (ty === "separate") { if (fieldActive) fieldStage = "display" }
        else if (ty === "end") flushField()
      }
      // instr 텍스트 누적 (필드 지시부)
      if (fieldActive && fieldStage === "instr") {
        for (const it of getChildElements(el, "instrText")) fieldInstr += it.textContent ?? ""
      }

      const rr = extractRun(el)
      if (rr.bold) bold = true
      if (rr.italic) italic = true

      const fnRefEls = getChildElements(el, "footnoteReference")
      if (fnRefEls.length > 0) {
        const fnId = getAttr(fnRefEls[0], "id")
        if (fnId && footnotes.has(fnId)) footnoteText = footnoteText ? `${footnoteText} ${footnotes.get(fnId)}` : footnotes.get(fnId)
      }
      // 미주 — 각주와 같은 자리(footnoteText)에. 종전엔 endnotes.xml 을 읽지 않아 미주 글이 빠졌다.
      // 한 문단에 각주·미주가 같이 있으면 앞 주석을 덮지 않고 잇는다
      const enRefEls = getChildElements(el, "endnoteReference")
      if (enRefEls.length > 0) {
        const enId = getAttr(enRefEls[0], "id")
        if (enId && footnotes.has(`e:${enId}`)) footnoteText = footnoteText ? `${footnoteText} ${footnotes.get(`e:${enId}`)}` : footnotes.get(`e:${enId}`)
      }

      if (rr.text) {
        if (fieldActive && fieldStage === "display") fieldDisplay += rr.text
        else if (fieldActive && fieldStage === "instr") { /* instrText로 처리됨 — 잔여 t 무시 */ }
        else parts.push(rr.text)
      }
      continue
    }
  }
  flushField() // 닫히지 않은 필드 방어

  // 더 깊이 든 수식(mc:AlternateContent·링크 안 등)은 제자리를 모르니 종전대로 문단 끝에 덧붙인다
  for (const om of collectOmmlRoots(p)) {
    if (placedMath.has(om)) continue
    const m = mathText(om)
    if (m) parts.push(isDisplayMath(om) ? m : " " + m + " ")
  }

  const text = tidyScriptTags(parts.join("")).replace(/[ \t]{2,}/g, " ").trim()
  return { text, bold, italic, footnoteText }
}

// ─── 단락 파싱 ─────────────────────────────────────────

/** 문서마다 번호 카운터 하나 — 번호 정의 표(numbering)에 붙여 둔다(parseParagraph 호출 경로가 여럿이라 인자로 안 넘긴다) */
const COUNTERS = new WeakMap<Map<string, Map<number, NumberingInfo>>, ListCounter>()
function counterOf(numbering: Map<string, Map<number, NumberingInfo>>): ListCounter {
  let c = COUNTERS.get(numbering)
  if (!c) COUNTERS.set(numbering, (c = new ListCounter()))
  return c
}

function parseParagraph(
  p: Element,
  styles: Map<string, StyleInfo>,
  numbering: Map<string, Map<number, NumberingInfo>>,
  footnotes: Map<string, string>,
  rels: Map<string, string>,
): IRBlock | null {
  // 스타일 확인
  const pPrEls = getChildElements(p, "pPr")
  let styleId = ""
  let numId = ""
  let ilvl = 0
  // 문단에 직접 건 개요 수준 — 스타일보다 앞선다(Word 탐색 창과 같다). 9 는 본문 수준
  let directOutline: number | undefined

  if (pPrEls.length > 0) {
    const pStyleEls = getChildElements(pPrEls[0], "pStyle")
    if (pStyleEls.length > 0) styleId = getAttr(pStyleEls[0], "val") ?? ""
    const outlineEls = getChildElements(pPrEls[0], "outlineLvl")
    if (outlineEls.length > 0) {
      const val = parseInt(getAttr(outlineEls[0], "val") ?? "", 10)
      if (!isNaN(val)) directOutline = val
    }

    const numPrEls = getChildElements(pPrEls[0], "numPr")
    if (numPrEls.length > 0) {
      const numIdEls = getChildElements(numPrEls[0], "numId")
      const ilvlEls = getChildElements(numPrEls[0], "ilvl")
      numId = numIdEls.length > 0 ? (getAttr(numIdEls[0], "val") ?? "") : ""
      ilvl = ilvlEls.length > 0 ? parseInt(getAttr(ilvlEls[0], "val") ?? "0", 10) : 0
    }
  }

  const { text, bold: hasBold, italic: hasItalic, footnoteText } = collectInline(p, footnotes, rels)
  const style = styles.get(styleId)
  // 번호 — 문단에 직접 건 numPr, 없으면 스타일의 numPr. 글 없는 문단도 번호는 센다(Word 와 같다)
  // 스타일 numPr 에 ilvl 이 없으면 abstractNum 에서 이 스타일에 묶인 수준(w:lvl/w:pStyle)을 쓴다 — kats 부속서 "A.1"
  if (!numId && style?.numId) {
    numId = style.numId
    ilvl = style.ilvl ?? [...(numbering.get(numId)?.values() ?? [])].find(l => l.pStyle === styleId)?.level ?? ilvl
  }
  const numDef = numId && numId !== "0" ? numbering.get(numId) : undefined
  const label = numDef ? counterOf(numbering).next(numId, ilvl, numDef) : undefined
  if (!text) return null

  // Heading 판별 — 번호 매긴 제목은 번호째("5.1 개요"). 문단에 직접 건 개요 수준은 스타일이 제목 수준을 주지 않는 문단을 제목으로 올리거나
  // 본문 수준(9)으로 내릴 때만 쓴다. 스타일이 수준을 주는 문단에 직접 수준 0 을 일괄로 건 서식(KS 표준안 부속서 A.1·A.5.1·조항 6.4.3.1)에서
  // 직접 수준을 따르면 스타일 위계가 모두 1수준으로 무너진다
  const styleOutline = style?.outlineLevel !== undefined && style.outlineLevel >= 0 && style.outlineLevel <= 5 ? style.outlineLevel : undefined
  const outlineLevel = directOutline === 9 ? 9 : styleOutline ?? directOutline ?? style?.outlineLevel
  if (outlineLevel !== undefined && outlineLevel >= 0 && outlineLevel <= 5) {
    // 제목에 단 각주도 싣는다 (렌더러가 제목 각주를 낸다): 제목 각주 글이 경고 없이 빠졌다
    return {
      type: "heading",
      text: label ? `${label} ${text}` : text,
      level: outlineLevel + 1,
      ...(footnoteText ? { footnoteText } : {}),
    }
  }

  // 리스트 판별 — 글머리표는 종전대로, 번호는 실제 라벨로("[3] ISO 233"). "N." 꼴이면 순서 목록, 다른 꼴은 라벨을 글에 붙인 목록,
  // 번호 모양이 빈 수준은 번호 없는 문단
  if (numId && numId !== "0" && label !== "") {
    const block: IRBlock = label == null ? { type: "list", text, listType: "unordered" }
      : { type: "list", text: `${label} ${text}`, listType: /^\d+\.$/.test(label) ? "ordered" : "unordered" }
    if (footnoteText) block.footnoteText = footnoteText
    return block
  }

  // 일반 단락
  const block: IRBlock = { type: "paragraph", text }
  if (hasBold || hasItalic) {
    block.style = { bold: hasBold || undefined, italic: hasItalic || undefined }
  }
  if (footnoteText) block.footnoteText = footnoteText
  return block
}

// ─── 테이블 파싱 ────────────────────────────────────────

/**
 * 문단 하위 텍스트박스(w:txbxContent) 문단 수집.
 * mc:AlternateContent는 Choice(drawing)와 Fallback(pict)이 같은 텍스트박스를
 * 이중으로 담으므로 Fallback 서브트리는 스킵한다. 한 번의 워크로 중첩
 * 텍스트박스·텍스트박스 안 표 셀 문단까지 문서 순서대로 수집한다.
 */
function collectTextboxParagraphs(node: Element, inTxbx = false, out: Element[] = [], depth = 0): Element[] {
  if (depth > 40) return out
  for (const el of effectiveChildElements(node)) {
    if (matchesLocal(el, "Fallback")) continue
    const nowIn = inTxbx || matchesLocal(el, "txbxContent")
    if (nowIn && matchesLocal(el, "p")) out.push(el)
    collectTextboxParagraphs(el, nowIn, out, depth + 1)
  }
  return out
}

interface RenderedPageBreaks {
  /** 첫 글자 앞 표지 수 — 요소가 새 쪽에서 시작한다 */
  leading: number
  /** 첫 글자 뒤 표지 수 — 다음 요소부터 새 쪽이다 */
  trailing: number
  /** 그림(a:blip·v:imagedata) → 그 앞 표지 수. 글 뒤 표지 다음의 그림은 문단과 다른 쪽에 있다 */
  imageBreaks: Map<Element, number>
  text: boolean
}

/**
 * 블록 요소 하나에 든 Word 조판 쪽 나눔 표지(w:lastRenderedPageBreak)를 센다.
 * 명시 나눔(w:br type="page"·w:pageBreakBefore)은 따로 세지 않는다 — 표지가 빠진 문서는 app.xml Pages 대조에서 걸러진다.
 * 글상자(w:txbxContent)는 본문 쪽 흐름 밖이고 mc:Fallback 은 Choice 의 사본이라 건너뛴다.
 */
function countRenderedPageBreaks(
  node: Element,
  acc: RenderedPageBreaks = { leading: 0, trailing: 0, imageBreaks: new Map(), text: false },
  depth = 0,
): RenderedPageBreaks {
  if (depth > 40) return acc
  for (const el of effectiveChildElements(node)) {
    if (matchesLocal(el, "txbxContent") || matchesLocal(el, "Fallback")) continue
    if (matchesLocal(el, "lastRenderedPageBreak")) {
      if (acc.text) acc.trailing++
      else acc.leading++
    } else if (matchesLocal(el, "t") && el.textContent) {
      acc.text = true
    } else if (matchesLocal(el, "blip") || matchesLocal(el, "imagedata")) {
      acc.imageBreaks.set(el, acc.leading + acc.trailing)
    } else {
      countRenderedPageBreaks(el, acc, depth + 1)
    }
  }
  return acc
}

/** Word 가 저장할 때 적은 쪽 수(docProps/app.xml Pages). 없거나 읽지 못하면 undefined */
async function readSavedPageCount(zip: JSZip): Promise<number | undefined> {
  const file = zip.file("docProps/app.xml")
  if (!file) return undefined
  try {
    const text = parseXml(await readZipEntry(file, "text")).getElementsByTagNameNS("*", "Pages")[0]?.textContent?.trim()
    return text && /^\d+$/.test(text) ? Number(text) : undefined
  } catch {
    return undefined
  }
}

interface RawDocxCell {
  /** 그리드 열 주소 — gridSpan 누적 합 (배열 인덱스는 span 앞에서 어긋난다) */
  col: number
  colSpan: number
  vMerge: "restart" | "continue" | null
  text: string
}

function parseTable(
  tbl: Element,
  styles: Map<string, StyleInfo>,
  numbering: Map<string, Map<number, NumberingInfo>>,
  footnotes: Map<string, string>,
  rels: Map<string, string>,
  keepEmptyCols?: boolean,
): IRBlock | null {
  const trElements = getChildElements(tbl, "tr")
  if (trElements.length === 0) return null

  const rawRows: RawDocxCell[][] = []
  for (const tr of trElements) {
    const row: RawDocxCell[] = []
    // w:trPr/w:gridBefore — 행 앞에서 건너뛴 그리드 열 수. 안 읽으면 그리드가 왼쪽으로
    // 밀려 셀이 다른 열에 무음 오배치된다(병합·들여쓴 행에서 흔함).
    let col = 0
    const trPrEls = getChildElements(tr, "trPr")
    if (trPrEls.length > 0) {
      const gridBeforeEls = getChildElements(trPrEls[0], "gridBefore")
      if (gridBeforeEls.length > 0) {
        // 음수 gridBefore(기형 docx) 클램프 — colAddr=-1 로 첫 셀이 무음 탈락하던 것 방지
        col = Math.max(0, parseInt(getAttr(gridBeforeEls[0], "val") ?? "0", 10) || 0)
      }
    }
    for (const tc of getChildElements(tr, "tc")) {
      let colSpan = 1
      let vMerge: RawDocxCell["vMerge"] = null
      const tcPrEls = getChildElements(tc, "tcPr")
      if (tcPrEls.length > 0) {
        const gridSpanEls = getChildElements(tcPrEls[0], "gridSpan")
        if (gridSpanEls.length > 0) {
          // 음수·0 은 1 로 (음수 gridSpan 이 뒤 칸 글을 지웠다. gridBefore 는 이미 막는다)
          colSpan = Math.max(1, parseInt(getAttr(gridSpanEls[0], "val") ?? "1", 10) || 1)
        }
        const vMergeEls = getChildElements(tcPrEls[0], "vMerge")
        if (vMergeEls.length > 0) {
          // val 없는 <w:vMerge/>는 계속 셀 (OOXML 기본값)
          vMerge = getAttr(vMergeEls[0], "val") === "restart" ? "restart" : "continue"
        }
      }
      // continue 셀도 텍스트를 수집한다 — 정상 Word는 빈 문단이지만 손상·타 생성기
      // docx는 내용이 있을 수 있고, 버리면 무음 소실 (리뷰 #18)
      const text = collectCellText(tc, styles, numbering, footnotes, rels, 0).join("\n")
      row.push({ col, colSpan, vMerge, text })
      col += colSpan
    }
    rawRows.push(row)
  }

  // 내용 있는 continue 셀 보존: 위쪽 시작 셀이 있으면 텍스트 합류, 없으면(restart
  // 없는 고아 continue) 일반 셀로 승격해 병합 흡수에서 제외
  // 열마다 위에서 가장 가까운 시작 칸을 기억하며 내려간다: 칸마다 위 행을 거슬러 찾으면 글 든 continue 칸이 많은 표가 제곱 시간이었다(4000행 20초)
  const lastStart = new Map<number, RawDocxCell>()
  for (let r = 0; r < rawRows.length; r++) {
    for (const cell of rawRows[r]) {
      if (cell.vMerge !== "continue") { lastStart.set(cell.col, cell); continue }
      if (!cell.text) continue
      const start = lastStart.get(cell.col)
      if (start) {
        start.text = start.text ? `${start.text}\n${cell.text}` : cell.text
        cell.text = ""
      } else {
        cell.vMerge = null
        lastStart.set(cell.col, cell)
      }
    }
  }

  // vMerge 계속 셀은 같은 그리드 열의 시작 셀 rowSpan으로 흡수
  const cellRows: CellContext[][] = rawRows.map((row, r) =>
    row
      .filter(cell => cell.vMerge !== "continue")
      .map(cell => {
        let rowSpan = 1
        if (cell.vMerge === "restart") {
          for (let nr = r + 1; nr < rawRows.length; nr++) {
            if (!rawRows[nr].some(nc => nc.col === cell.col && nc.vMerge === "continue")) break
            rowSpan++
          }
        }
        return { text: cell.text, colSpan: cell.colSpan, rowSpan, colAddr: cell.col, rowAddr: r }
      })
  )

  const table = buildTable(cellRows, { keepAnchoredEmptyCols: keepEmptyCols })
  if (table.rows === 0 || table.cols === 0) return null
  return { type: "table", table }
}

/** 셀 내용 수집 — 문단 + 셀 안 중첩 표 텍스트 평탄화 (hml과 동일 규약, 문서 순서 유지) */
function collectCellText(
  tc: Element,
  styles: Map<string, StyleInfo>,
  numbering: Map<string, Map<number, NumberingInfo>>,
  footnotes: Map<string, string>,
  rels: Map<string, string>,
  depth: number,
): string[] {
  const parts: string[] = []
  // 더 깊은 표는 읽지 않는다: 그 자리에 생략 표시를 남긴다 (글이 경고 없이 빠졌다)
  if (depth > 20) return ["…(표 중첩이 깊어 생략)"]
  for (const el of effectiveChildElements(tc)) {
    if (matchesLocal(el, "p")) {
      const block = parseParagraph(el, styles, numbering, footnotes, rels)
      // 칸 안 문단의 각주는 HWPX 와 같은 꼴 "(주: …)" 로 칸 글에 (글만 담아 각주가 경고 없이 빠졌다)
      if (block?.text) parts.push(block.footnoteText ? `${block.text} (주: ${block.footnoteText})` : block.text)
      for (const tp of collectTextboxParagraphs(el)) {
        const tb = parseParagraph(tp, styles, numbering, footnotes, rels)
        if (tb?.text) parts.push(tb.text)
      }
    } else if (matchesLocal(el, "tbl")) {
      for (const tr of getChildElements(el, "tr")) {
        for (const nestedTc of getChildElements(tr, "tc")) {
          for (const t of collectCellText(nestedTc, styles, numbering, footnotes, rels, depth + 1)) parts.push(t)
        }
      }
    }
  }
  return parts
}

// ─── 이미지 추출 ────────────────────────────────────────

/**
 * 문서 전체를 훑어 embed(r:id) → 저장 파일명 맵을 구성하고 바이너리를 추출.
 * 같은 이미지(동일 embedId)는 한 번만 저장하되, 본문 여러 위치에서 참조될 수 있다.
 * 실제 본문 삽입은 emitParagraphImages가 문단 위치에 맞춰 수행한다(문서 순서 보존).
 */
async function buildImageMap(
  zip: JSZip,
  rels: Map<string, string>,
  doc: Document,
  warnings: ParseWarning[],
  /** false(images:false) 면 그림 바이트를 풀지 않고 자리 표시 파일명만 정한다 (#108) */
  readBytes: boolean,
): Promise<{ imageMap: Map<string, string>; images: ExtractedImage[] }> {
  const imageMap = new Map<string, string>()
  const images: ExtractedImage[] = []
  let imgIdx = 0

  // a:blip(r:embed) + Fallback 밖의 v:imagedata(r:id — w:object OLE 미리보기 등).
  // mc:Fallback 안 imagedata는 Choice(drawing) blip과 같은 내용의 사본이라 제외한다.
  const imageRefs: string[] = []
  for (const blip of findElements(doc.documentElement, "blip")) {
    const embedId = getAttr(blip, "embed")
    if (embedId) imageRefs.push(embedId)
  }
  for (const imagedata of collectNonFallbackImagedata(doc.documentElement)) {
    const embedId = getAttr(imagedata, "id")
    if (embedId) imageRefs.push(embedId)
  }

  for (const embedId of imageRefs) {
    if (imageMap.has(embedId)) continue
    const target = rels.get(embedId)
    if (!target) continue

    const imgPath = target.startsWith("/") ? target.slice(1)
      : target.startsWith("word/") ? target
      : `word/${target}`

    const imgFile = zip.file(imgPath)
    if (!imgFile) continue
    // 그림이 아닌 미디어·OLE 파트(NEVER_READ_RE)는 ZIP 상한에서 빼고 세므로 풀지 않는다: 그림 관계가 .bin 을 가리키면
    // 90MB 짜리 셋(합계 270MB)을 상한(100MB) 밖에서 풀었다
    if (NEVER_READ_RE.test(imgPath)) {
      warnings.push({ code: "SKIPPED_IMAGE", message: `그림이 아닌 파트라 읽지 않음: ${imgPath}` })
      continue
    }

    try {
      // 삼항 안 await 는 CJS 빌드(sucrase)가 못 읽는다 — if 로
      let data: Uint8Array | null = null
      if (readBytes) data = await readZipEntry(imgFile, "uint8array")
      imgIdx++
      const ext = partExtension(imgPath)
      const mimeMap: Record<string, string> = {
        png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
        gif: "image/gif", bmp: "image/bmp", wmf: "image/wmf", emf: "image/emf",
        tif: "image/tiff", tiff: "image/tiff", svg: "image/svg+xml",
      }
      const filename = `image_${String(imgIdx).padStart(3, "0")}.${ext}`
      if (data) {
        // 미지 확장자를 image/png 로 단정하던 폴백 제거 — 매직바이트 실측 후 그래도 모르면 octet-stream (#70)
        const mimeType = mimeMap[ext] ?? detectImageMime(data) ?? "application/octet-stream"
        images.push({ filename, data, mimeType, source: imgPath })
      }
      imageMap.set(embedId, filename)
    } catch (err) {
      warnings.push({
        code: "SKIPPED_IMAGE",
        message: `DOCX 이미지 추출 실패 (${imgPath}): ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }
  return { imageMap, images }
}

/**
 * 문단 내 이미지(a:blip, Fallback 밖 v:imagedata)를 문서 순서대로 image 블록으로 방출.
 * txbxContent(텍스트박스)는 별도 문단으로 처리되므로 하강하지 않고,
 * mc:Fallback(pict 사본)은 blip 중복을 유발하므로 건너뛴다.
 */
function collectParagraphBlips(node: Element, out: Element[] = [], depth = 0): Element[] {
  if (depth > 40) return out
  for (const el of effectiveChildElements(node)) {
    if (matchesLocal(el, "txbxContent") || matchesLocal(el, "Fallback")) continue
    if (matchesLocal(el, "blip") || matchesLocal(el, "imagedata")) out.push(el)
    else collectParagraphBlips(el, out, depth + 1)
  }
  return out
}

/** 문서 전체에서 mc:Fallback 서브트리 밖의 v:imagedata 수집 (w:object OLE 미리보기 등) */
function collectNonFallbackImagedata(node: Element, out: Element[] = [], depth = 0): Element[] {
  if (depth > 60) return out
  const children = node.childNodes
  for (let i = 0; i < children.length; i++) {
    if (children[i].nodeType !== 1) continue
    const el = children[i] as Element
    if (matchesLocal(el, "Fallback")) continue
    if (matchesLocal(el, "imagedata")) out.push(el)
    else collectNonFallbackImagedata(el, out, depth + 1)
  }
  return out
}

/**
 * 그림 설명(imageAlt) — a:blip 을 담은 wp:inline·wp:anchor 의 wp:docPr@descr. 자동 생성·경로·파일 이름·
 * 프로그램이 매긴 이름은 cleanImageAlt 가 뺀다. v:imagedata(VML)·설명 없는 그림은 null
 */
function imageAltOf(blip: Element): string | null {
  let el = blip.parentNode as Element | null
  for (let depth = 0; el && el.nodeType === 1 && depth < 12; depth++, el = el.parentNode as Element | null) {
    if (matchesLocal(el, "inline") || matchesLocal(el, "anchor")) {
      const docPr = getChildElements(el, "docPr")[0]
      const descr = docPr ? cleanImageAlt(getAttr(docPr, "descr")) : null
      return descr ? escapeLiteralTags(escapeLiteralDollar(descr)) : null
    }
    if (matchesLocal(el, "drawing") || matchesLocal(el, "p")) return null
  }
  return null
}

function emitParagraphImages(
  p: Element,
  imageMap: Map<string, string>,
  linked: Set<string>,
  out: IRBlock[],
  pageOf?: (blip: Element) => number,
  withAlt = false,
): void {
  for (const blip of collectParagraphBlips(p)) {
    // a:blip은 r:embed, v:imagedata는 r:id
    const embedId = getAttr(blip, "embed") ?? getAttr(blip, "id")
    if (!embedId) continue
    const filename = imageMap.get(embedId)
    if (!filename) continue
    linked.add(embedId)
    const alt = withAlt ? imageAltOf(blip) : null
    out.push({ type: "image", text: filename, ...(pageOf ? { pageNumber: pageOf(blip) } : {}), ...(alt ? { alt } : {}) })
  }
}

/**
 * 본문 관계 중 차트(word/charts/chartN.xml)·SmartArt 데이터(word/diagrams/dataN.xml) 파트를 읽어 관계 id → 블록.
 * 종전에는 w:drawing 의 차트·SmartArt 글을 버렸다
 */
async function loadGraphicParts(zip: JSZip, rels: Map<string, string>): Promise<Map<string, IRBlock[]>> {
  const out = new Map<string, IRBlock[]>()
  for (const [id, target] of rels) {
    const isChart = /(^|\/)charts\/chart\d*\.xml$/i.test(target), isDiagram = /(^|\/)diagrams\/data\d*\.xml$/i.test(target)
    if (!isChart && !isDiagram) continue
    const file = zip.file(target.startsWith("/") ? target.slice(1) : `word/${target.replace(/^\.\//, "")}`)
    if (!file) continue
    try {
      const xml = await readZipEntry(file, "text")
      if (isDiagram) { const b = smartArtBlocks(xml); if (b.length) out.set(id, b) }
      else { const c = parseChartXml(xml); if (c) out.set(id, [chartBlock(c)]) }
    } catch {
      // 깨진 차트 파트는 건너뛴다 — 본문 파싱을 막지 않는다
    }
  }
  return out
}

/** 문단 안 a:graphicData 의 차트(c:chart r:id)·SmartArt(dgm:relIds r:dm)를 문서 순서대로. mc:Fallback 사본은 건너뛴다 */
function emitParagraphGraphics(p: Element, parts: Map<string, IRBlock[]>, out: IRBlock[], depth = 0): void {
  if (depth > 40) return
  for (const el of effectiveChildElements(p)) {
    if (matchesLocal(el, "Fallback") || matchesLocal(el, "txbxContent")) continue
    if (matchesLocal(el, "chart") || matchesLocal(el, "relIds")) {
      const id = getAttr(el, matchesLocal(el, "chart") ? "id" : "dm")
      const blocks = id ? parts.get(id) : undefined
      if (blocks) out.push(...blocks.map(b => ({ ...b })))
      continue
    }
    emitParagraphGraphics(el, parts, out, depth + 1)
  }
}

// ─── 메인 파서 ─────────────────────────────────────────

// ─── 머리글·바닥글 ──────────────────────────────────────

/**
 * 머리글·바닥글 — 절 속성(sectPr)이 참조하는 header*.xml·footer*.xml 의 문단·표를 문서당 1회 낸다. HWPX 머리말 정책과 같다
 * (머리글은 본문 앞, 바닥글은 본문 뒤, 같은 글은 한 번 — 여러 절·첫 쪽·짝수 쪽 판이 같은 글을 되풀이한다). 종전엔 버려서
 * 머리글에만 있는 회사명·문서 종류·표준 번호가 사라졌다(formats docx 36건 중 6건: "Kintetsu World Express(Korea), Inc."·
 * "Request for Proposal"·"KS X ISO 704:2022"·학회지 권호·용지 규격). 쪽 번호 필드는 collectInline 이 빼고, 그림(로고)은 내지 않는다.
 * 제목 스타일 문단도 본문 개요가 아니므로 일반 문단으로 낸다.
 */
async function parseHeaderFooterBlocks(
  zip: JSZip,
  doc: Document,
  rels: Map<string, string>,
  kind: "header" | "footer",
  styles: Map<string, StyleInfo>,
  numbering: Map<string, Map<number, NumberingInfo>>,
  footnotes: Map<string, string>,
  warnings: ParseWarning[],
): Promise<IRBlock[]> {
  const out: IRBlock[] = []
  const seenParts = new Set<string>()
  const seenText = new Set<string>()
  for (const ref of findElements(doc, `${kind}Reference`)) {
    const target = rels.get(getAttr(ref, "id") ?? "")
    if (!target) continue
    const path = target.startsWith("/") ? target.slice(1) : `word/${target}`
    const file = seenParts.has(path) ? null : zip.file(path)
    seenParts.add(path)
    if (!file) continue
    const xml = await readZipEntry(file, "text")
    const partDoc = parseXml(xml, warnings, path)
    const relsFile = zip.file(path.replace(/([^/]+)$/, "_rels/$1.rels"))
    const partRels = relsFile ? parseRels(await readZipEntry(relsFile, "text"), warnings, relsFile.name) : new Map<string, string>()
    const found: IRBlock[] = []
    for (const el of partDoc.documentElement ? effectiveChildElements(partDoc.documentElement) : []) {
      if (matchesLocal(el, "p")) {
        for (const p of [el, ...collectTextboxParagraphs(el)]) {
          const b = parseParagraph(p, styles, numbering, footnotes, partRels)
          if (b) found.push(b.type === "heading" ? { type: "paragraph", text: b.text } : b)
        }
      } else if (matchesLocal(el, "tbl")) {
        const t = parseTable(el, styles, numbering, footnotes, partRels)
        if (t) found.push(t)
      }
    }
    // 쪽 번호 크롬 — 쪽 번호 필드가 있고 남은 글에 문자가 없으면("－ii－"·"- 7 -" → "－－"·"- -") 통째로 뺀다 (HWPX hasPageAutoNum 과 같은 판정)
    const hasPageField = /(?:w:instr="|<w:instrText[^>]*>)\s*(?:PAGE|NUMPAGES|SECTIONPAGES)\b/i.test(xml)
    if (hasPageField && !found.some(b => /\p{L}/u.test(b.text ?? "") || b.table)) continue
    for (const b of found) {
      const key = b.table ? JSON.stringify(b.table.cells.map(r => r.map(c => c.text))) : b.text ?? ""
      if (seenText.has(key)) continue
      seenText.add(key)
      out.push(b)
    }
  }
  return out
}

export async function parseDocxDocument(
  buffer: ArrayBuffer,
  options?: ParseOptions,
): Promise<InternalParseResult> {
  // ZIP bomb 사전 검사
  // QR(qrCodes)은 images: false 여도 그림을 읽는다 — 바이트는 parse() 가 뗀다
  const readImages = options?.images !== false || !!options?.qrCodes
  precheckZipSize(buffer, MAX_DECOMPRESS_SIZE, undefined, { re: MEDIA_PART_RE, skip: !readImages, never: NEVER_READ_RE })

  const zip = await JSZip.loadAsync(buffer)
  const warnings: ParseWarning[] = []

  // DOCX 구조 검증
  const docFile = zip.file("word/document.xml")
  if (!docFile) {
    throw new KordocError("유효하지 않은 DOCX 파일: word/document.xml이 없습니다")
  }

  // 1. 관계 로드
  let rels = new Map<string, string>()
  const relsFile = zip.file("word/_rels/document.xml.rels")
  if (relsFile) {
    rels = parseRels(await readZipEntry(relsFile, "text"), warnings, "word/_rels/document.xml.rels")
  }

  // 2. 스타일 로드
  let styles = new Map<string, StyleInfo>()
  const stylesFile = zip.file("word/styles.xml")
  if (stylesFile) {
    try {
      styles = parseStyles(await readZipEntry(stylesFile, "text"), warnings)
    } catch (err) {
      warnings.push({
        code: "PARTIAL_PARSE",
        message: `DOCX 스타일(styles.xml) 파싱 실패 — 기본 스타일로 계속: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  // 3. 번호 매기기 로드
  let numbering = new Map<string, Map<number, NumberingInfo>>()
  const numFile = zip.file("word/numbering.xml")
  if (numFile) {
    try {
      numbering = parseNumbering(await readZipEntry(numFile, "text"), warnings)
    } catch (err) {
      warnings.push({
        code: "PARTIAL_PARSE",
        message: `DOCX 번호매기기(numbering.xml) 파싱 실패 — 목록 번호 생략: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  // 4. 각주 로드
  let footnotes = new Map<string, string>()
  const enFile = zip.file("word/endnotes.xml")
  const fnFile = zip.file("word/footnotes.xml")
  if (fnFile) {
    try {
      footnotes = parseFootnotes(await readZipEntry(fnFile, "text"), warnings)
    } catch (err) {
      warnings.push({
        code: "PARTIAL_PARSE",
        message: `DOCX 각주(footnotes.xml) 파싱 실패 — 각주 생략: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }
  if (enFile) {
    try {
      for (const [k, v] of parseFootnotes(await readZipEntry(enFile, "text"), warnings, "endnote")) footnotes.set(k, v)
    } catch (err) {
      warnings.push({ code: "PARTIAL_PARSE", message: `DOCX 미주(endnotes.xml) 읽기 실패, 미주 생략: ${err instanceof Error ? err.message : String(err)}` })
    }
  }

  // 5. 본문 파싱
  const docXml = await readZipEntry(docFile, "text")
  const doc = parseXml(docXml, warnings, "word/document.xml")
  if (HIDDEN_RUN_RE.test(docXml)) warnings.push({ code: "HIDDEN_TEXT_FILTERED", message: "DOCX 숨긴 글(w:vanish) 출력 제외" })
  const body = findElements(doc, "body")
  if (body.length === 0) {
    throw new KordocError("DOCX 본문(w:body)을 찾을 수 없습니다")
  }

  // 6. 이미지 맵 — 본문 워크에서 문단 위치에 맞춰 인라인 방출하려면 먼저 구성
  const { imageMap, images } = await buildImageMap(zip, rels, doc, warnings, readImages)
  const linkedImages = new Set<string>()
  const withAlt = !!options?.imageAlt

  const blocks: IRBlock[] = []
  const bodyEl = body[0]
  // sdt(콘텐츠 컨트롤)로 감싼 블록 문단/표도 펼쳐서 본다
  const topLevel = effectiveChildElements(bodyEl)
  // 쪽 번호는 Word 가 저장한 조판 표지로만 — 표지가 없는 문서(Word 밖에서 만든 문서)는 쪽을 매기지 않는다.
  // 명시 나눔만 세면 넘쳐서 넘어간 쪽이 빠져 실제보다 작은 번호가 된다.
  // 표지는 Word 판·저장 시점에 따라 빠진 자리가 있어, 같은 저장의 docProps/app.xml Pages 와 쪽 수가 같을 때만 쓴다
  const pageBreaks = topLevel.map(el => countRenderedPageBreaks(el))
  const breakCount = pageBreaks.reduce((n, b) => n + b.leading + b.trailing, 0)
  const rendered = breakCount > 0 && breakCount + 1 === await readSavedPageCount(zip)
  // 차트·SmartArt 관계 id → 표·목록 블록 (본문 문단의 a:graphicData 가 가리킨다)
  // charts 옵션을 켰을 때만. 원본 표 구조 모드(layoutTables "keep")는 내지 않는다 — 표 서수가 원본 표와 어긋난다
  const graphicParts = options?.charts && options.layoutTables !== "keep" ? await loadGraphicParts(zip, rels) : new Map<string, IRBlock[]>()
  // 그림 관계 id → 쪽. 본문 워크에서 링크되지 않아 문서 끝에 붙는 그림(표 칸 안 등)에 쓴다
  const imagePages = new Map<string, number>()
  let page = 1

  for (const [k, el] of topLevel.entries()) {
    const localName = el.localName ?? el.tagName?.split(":").pop()
    const first = blocks.length
    const start = page
    const breaks = rendered ? pageBreaks[k] : undefined
    const pageOf = breaks && ((blip: Element) => start + (breaks.imageBreaks.get(blip) ?? breaks.leading))
    if (breaks) {
      page += breaks.leading
      for (const blip of breaks.imageBreaks.keys()) {
        const embedId = getAttr(blip, "embed") ?? getAttr(blip, "id")
        if (embedId && !imagePages.has(embedId)) imagePages.set(embedId, pageOf!(blip))
      }
    }

    if (localName === "p") {
      const block = parseParagraph(el, styles, numbering, footnotes, rels)
      if (block) blocks.push(block)
      // 문단 내 이미지를 문서 순서대로 본문에 삽입 (저장만 되고 링크 누락되던 버그 수정)
      if (imageMap.size > 0) emitParagraphImages(el, imageMap, linkedImages, blocks, pageOf, withAlt)
      if (graphicParts.size > 0) emitParagraphGraphics(el, graphicParts, blocks)
      // 텍스트박스(도형 안 글) 문단 — 앵커 문단 뒤에 별도 블록으로
      for (const tp of collectTextboxParagraphs(el)) {
        const tb = parseParagraph(tp, styles, numbering, footnotes, rels)
        if (tb) blocks.push(tb)
        if (imageMap.size > 0) emitParagraphImages(tp, imageMap, linkedImages, blocks, pageOf, withAlt)
        if (graphicParts.size > 0) emitParagraphGraphics(tp, graphicParts, blocks)
      }
    } else if (localName === "tbl") {
      const block = parseTable(el, styles, numbering, footnotes, rels, options?.keepTrailingEmptyCols)
      if (block) blocks.push(block)
      // 표 칸 안 차트·SmartArt — 칸 글은 평문이라 표 바로 뒤에 낸다(표 칸 안 그림이 문서 끝 참조로 가는 것과 같은 까닭)
      if (graphicParts.size > 0) emitParagraphGraphics(el, graphicParts, blocks)
    } else if (localName === "altChunk") {
      // 다른 형식 덩이(HTML·RTF·다른 문서를 그대로 넣은 것)는 읽지 않는다: 그 글이 경고 없이 빠졌다 → 알린다
      const target = rels.get(getAttr(el, "id") ?? "")
      warnings.push({ code: "UNSUPPORTED_ELEMENT", message: `DOCX 본문에 끼워 넣은 다른 형식 덩이(altChunk${target ? `: ${target}` : ""})의 글은 읽지 않았습니다. 원본 프로그램에서 열어 내용을 확인하세요.` })
    }
    if (breaks) {
      for (let i = first; i < blocks.length; i++) blocks[i].pageNumber ??= page
      page += breaks.trailing
    }
  }

  // 본문 워크에서 링크되지 않은 이미지(표 셀 안 등)는 문서 끝에 참조 추가 —
  // 위치는 부정확하지만 "파일만 저장되고 본문 링크 없음"을 방지
  // 설명은 그 그림을 가리키는 첫 a:blip 의 것
  const trailingAlt = new Map<string, string>()
  if (withAlt && linkedImages.size < imageMap.size) {
    for (const blip of findElements(doc.documentElement, "blip")) {
      const embedId = getAttr(blip, "embed")
      if (!embedId || linkedImages.has(embedId) || trailingAlt.has(embedId)) continue
      const alt = imageAltOf(blip)
      if (alt) trailingAlt.set(embedId, alt)
    }
  }
  for (const [embedId, filename] of imageMap) {
    if (linkedImages.has(embedId)) continue
    const alt = trailingAlt.get(embedId)
    blocks.push({ type: "image", text: filename, ...(imagePages.has(embedId) ? { pageNumber: imagePages.get(embedId) } : {}), ...(alt ? { alt } : {}) })
  }

  // 쪽 범위(-p·pages) — Word 조판 쪽으로 거른다. 표지가 없는 문서는 쪽이 없어 종전처럼 거르지 않는다
  if (rendered && options?.pages) {
    const keep = parsePageRange(options.pages, page)
    blocks.splice(0, blocks.length, ...blocks.filter(b => b.pageNumber === undefined || keep.has(b.pageNumber)))
  } else if (options?.pages) {
    // 쪽 정보(Word 가 저장한 쪽 나눔)가 없으면 거르지 못한다는 것을 알린다: 범위를 말없이 무시해 1쪽 글이 그대로 나왔다
    warnings.push({ code: "PAGE_BOUNDARY_APPROXIMATE", message: "이 DOCX 에는 쪽 나눔 정보가 없어 쪽 범위를 적용하지 못하고 문서 전체를 읽었습니다(Word 밖에서 만든 문서)." })
  }

  // 머리글은 본문 앞, 바닥글은 문서 끝 (HWPX 머리말·꼬리말 배치와 같다)
  blocks.unshift(...await parseHeaderFooterBlocks(zip, doc, rels, "header", styles, numbering, footnotes, warnings))
  const footerBlocks = await parseHeaderFooterBlocks(zip, doc, rels, "footer", styles, numbering, footnotes, warnings)
  // 바닥글은 남은 본문의 마지막 쪽에 — 쪽 번호가 없으면 직전 블록(문서 끝 그림)의 쪽으로 붙는다
  const lastPage = blocks.reduce((m, b) => Math.max(m, b.pageNumber ?? 0), 0)
  if (lastPage > 0) for (const b of footerBlocks) b.pageNumber ??= lastPage
  blocks.push(...footerBlocks)
  if (rendered && options?.pages) {
    // 걸러진 쪽의 그림은 결과 이미지에서도 뺀다
    const shown = new Set(blocks.filter(b => b.type === "image").map(b => b.text))
    images.splice(0, images.length, ...images.filter(img => shown.has(img.filename)))
  }

  // 7. 메타데이터
  const metadata: DocumentMetadata = rendered ? { pageCount: page, pageMode: "layout" } : {}
  const coreFile = zip.file("docProps/core.xml")
  if (coreFile) {
    try {
      const coreXml = await readZipEntry(coreFile, "text")
      const coreDoc = parseXml(coreXml, warnings, "docProps/core.xml")
      const getFirst = (tag: string) => {
        const els = coreDoc.getElementsByTagName(tag)
        return els.length > 0 ? (els[0].textContent ?? "").trim() : undefined
      }
      metadata.title = getFirst("dc:title") || getFirst("dcterms:title")
      metadata.author = getFirst("dc:creator")
      metadata.description = getFirst("dc:description")
      const created = getFirst("dcterms:created")
      if (created) metadata.createdAt = created
      const modified = getFirst("dcterms:modified")
      if (modified) metadata.modifiedAt = modified
    } catch (err) {
      warnings.push({
        code: "PARTIAL_PARSE",
        message: `DOCX 메타데이터(core.xml) 파싱 실패: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  // 8. 아웃라인
  const outline = blocks
    .filter(b => b.type === "heading")
    .map(b => ({ level: b.level ?? 2, text: b.text ?? "", pageNumber: b.pageNumber }))

  const markdown = blocksToMarkdown(blocks, { tableFormat: options?.tableFormat })

  // 메모(word/comments.xml) — 본문에 섞지 않고 결과 memos 로 (HWP·HWPX 메모와 같다)
  let memos: MemoNote[] = []
  const commentsFile = zip.file("word/comments.xml")
  if (commentsFile) {
    try {
      memos = locateMemoBlocks(blocks, docxComments(parseXml(await readZipEntry(commentsFile, "text"), warnings, "word/comments.xml"), bodyEl))
    } catch (err) {
      warnings.push({ code: "PARTIAL_PARSE", message: `DOCX 메모(comments.xml) 읽기 실패: ${err instanceof Error ? err.message : String(err)}` })
    }
  }

  return {
    markdown,
    blocks,
    metadata,
    outline: outline.length > 0 ? outline : undefined,
    warnings: warnings.length > 0 ? warnings : undefined,
    images: images.length > 0 ? images : undefined,
    ...(memos.length ? { memos } : {}),
  }
}
