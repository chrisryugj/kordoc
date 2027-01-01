/**
 * HWPX 스타일 정보 파싱 + 스타일 기반 헤딩 감지 (parser.ts에서 분리).
 * head.xml/header.xml의 charPr/style/numbering/bullet/paraHead 추출.
 */

import type JSZip from "jszip"
import { isFormLabelLine, KordocError, stripDtd } from "../utils.js"
import type { IRBlock, ParseWarning } from "../types.js"
import { HEADING_RATIO_H1, HEADING_RATIO_H2, HEADING_RATIO_H3 } from "../types.js"
import { isBodySentence } from "../shared/body-sentence.js"
import { createXmlParser, findChildByLocalName, MAX_DECOMPRESS_SIZE, readZipEntry } from "./parser-shared.js"
import type { ScriptKind } from "../script-tags.js"
import type { Edges } from "../table/layout-frames.js"
import { TOC_ENTRY_BLOCKS } from "../toc-entry.js"
import { hwpxXmlVersion, parseRenderStyles } from "../render/head-styles.js"
import type { InvisibleReason } from "../invisible-text.js"
import { markFaintChars, type HwpxGrounds } from "./invisible.js"

// ─── HWPX 스타일 정보 ──────────────────────────────

export interface HwpxCharProperty {
  fontSize?: number  // 단위: pt (hwpx는 centi-pt → /100)
  bold?: boolean
  italic?: boolean
  strike?: boolean
  underline?: boolean
  /** 위·아래첨자 — <hh:supscript/>·<hh:subscript/> */
  script?: ScriptKind
  fontName?: string
  /** 보이지 않는 글 후보(3pt 미만·음영 없는 흰 글자). 글 뒤의 바탕은 문단을 읽을 때 본다 (hwpx/invisible.ts) */
  invisible?: InvisibleReason
}

/**
 * 취소선 모양이 실제 선 종류(OWPML LineSym2, 표 27)인지 whitelist 판정.
 * 한컴 익스포터가 취소선 없는 charPr 에도 `<hh:strikeout shape="3D"/>` 류
 * placeholder 를 넣으므로, 존재 여부·비트만 믿으면 본문 전체가 취소선이 된다
 * (rhwp #154/0a967e0d 실측). 알 수 없는 값은 fail-closed 로 no-strike.
 */
export function isRealStrikeShape(shape: string): boolean {
  switch (shape) {
    case "SOLID": case "DASH": case "DOT": case "DASH_DOT": case "DASH_DOT_DOT":
    case "LONG_DASH": case "CIRCLE": case "DOUBLE_SLIM": case "SLIM_THICK":
    case "THICK_SLIM": case "SLIM_THICK_SLIM": case "WAVE": case "DOUBLE_WAVE": case "DOUBLEWAVE":
      return true
    default:
      return false
  }
}

/**
 * 색 강조 글자 모양 — 검정 아닌 글자색 또는 음영(<hh:charPr> 여는 태그). 견본 문단을 복제해 새 글을 넣을 때
 * 한 낱말에만 칠한 색·형광펜을 새 글 전체에 입히지 않으려고 가린다(견본 모드 fillParagraph avoid·패치 견본 복제)
 */
export function isColorEmphasis(charPrOpenTag: string): boolean {
  return /\bshadeColor="(?!none"|#FFFFFF")[^"]+"/i.test(charPrOpenTag) || /\btextColor="(?!#000000"|none")[^"]+"/i.test(charPrOpenTag)
}

/** hh:numbering > hh:paraHead 한 수준의 정의 */
export interface ParaHeadDef {
  numFormat: string  // DIGIT, HANGUL_SYLLABLE, CIRCLED_DIGIT 등
  text: string       // "^1." 같은 치환 형식 문자열
  start: number
}

/** hh:numbering 정의 — 레벨(1..10) → paraHead */
export interface NumberingDef {
  heads: Map<number, ParaHeadDef>
}

/** hh:paraPr > hh:heading — 문단의 자동번호/글머리표/개요 연결 정보 */
export interface ParaHeadingRef {
  type: "NUMBER" | "BULLET" | "OUTLINE"
  idRef: string
  level: number  // 0-based (level="0" → paraHead level 1)
  /** 문단 모양의 checked: 체크형 글머리표가 켜져 있다 */
  checked?: boolean
}

export interface HwpxStyleMap {
  charProperties: Map<string, HwpxCharProperty>  // id → property
  styles: Map<string, { name: string; charPrId?: string; paraPrId?: string }>  // id → style
  numberings: Map<string, NumberingDef>  // numbering id → 정의
  bullets: Map<string, string>           // bullet id → 글머리 문자
  checkMarks?: Map<string, string>       // 체크형 글머리표(paraHead checkable)의 bullet id → 켜진 글자. 정의에 없으면 ""
  paraHeadings: Map<string, ParaHeadingRef>  // paraPr id → heading 참조
  paraIndents: Map<string, { left: number; intent: number }>  // paraPr id → 들여쓰기(HWPUNIT, v4.0.4)
  borderEdges: Map<string, Edges>        // borderFill id → 보이는 변 (보이지 않는 틀 표 풀기, v4.17.0)
  /** 보이지 않는 글 후보 글자 모양이 있는 문서만: 칸·문단 바탕을 칠하는 id (hwpx/invisible.ts) */
  grounds?: HwpxGrounds
  /** paraPr id → 문단 위 간격(HWPUNIT, 렌더러 문단 기하와 같은 단위 해석). 쪽 프리패스가 문단 기준 표 자리를 잴 때 처음 부르면 header 를 읽는다 */
  spaceBefore?: (paraPrId: string) => number | undefined
  /** header 의 구역 수(secCnt). 구역 파일이 더 있어도 한컴은 이 수만큼만 연다 */
  sectionCount?: number
}

/** head.xml 또는 header.xml에서 스타일 정보 추출 */
export async function extractHwpxStyles(zip: JSZip, decompressed?: { total: number }): Promise<HwpxStyleMap> {
  const result: HwpxStyleMap = {
    charProperties: new Map(),
    styles: new Map(),
    numberings: new Map(),
    bullets: new Map(),
    paraHeadings: new Map(),
    paraIndents: new Map(),
    borderEdges: new Map(),
  }

  const headerPaths = ["Contents/header.xml", "header.xml", "Contents/head.xml", "head.xml"]
  for (const hp of headerPaths) {
    const hpLower = hp.toLowerCase()
    const file = zip.file(hp) || Object.values(zip.files).find(f => f.name.toLowerCase() === hpLower) || null
    if (!file) continue

    try {
      const xml = await readZipEntry(file, "text", decompressed?.total)
      if (decompressed) {
        decompressed.total += xml.length * 2
        if (decompressed.total > MAX_DECOMPRESS_SIZE) throw new KordocError("ZIP 압축 해제 크기 초과 (ZIP bomb 의심)")
      }
      const parser = createXmlParser()
      const doc = parser.parseFromString(stripDtd(xml), "text/xml")
      if (!doc.documentElement) continue
      const verFile = zip.file("version.xml")
      const xmlVersion = verFile ? hwpxXmlVersion(await readZipEntry(verFile, "text", decompressed?.total).catch(() => undefined)) : undefined
      let geom: ReturnType<typeof parseRenderStyles>["paraGeom"] | undefined
      result.spaceBefore = id => (geom ??= parseRenderStyles(stripDtd(xml), { xmlVersion }).paraGeom).get(id)?.spaceBefore
      const domDoc = doc as unknown as Document
      result.sectionCount = Number(doc.documentElement.getAttribute("secCnt")) || undefined

      // charProperties 파싱
      parseCharProperties(domDoc, result.charProperties)
      result.grounds = markFaintChars(domDoc, result.charProperties)
      // styles 파싱
      parseStyleElements(domDoc, result.styles)
      // 자동번호/글머리표/개요 정의 파싱 (v3.0)
      parseNumberings(domDoc, result.numberings)
      parseBullets(domDoc, result.bullets, (result.checkMarks ??= new Map()))
      parseParaHeadings(domDoc, result.paraHeadings)
      parseParaIndents(domDoc, result.paraIndents)
      parseBorderEdges(domDoc, result.borderEdges)
      break
    } catch { continue }
  }

  // 1-based 테두리 목록이 확인되면 참조 0은 선 없음이다. 정의가 없는 문서는 미상으로 유지한다.
  if (result.borderEdges.size > 0 && !result.borderEdges.has("0")) result.borderEdges.set("0", { t: false, b: false, l: false, r: false })
  return result
}

function parseCharProperties(doc: Document, map: Map<string, HwpxCharProperty>): void {
  // <hh:charPr> 또는 <charPr> 요소 탐색
  const tagNames = ["hh:charPr", "charPr", "hp:charPr"]
  for (const tagName of tagNames) {
    const elements = doc.getElementsByTagName(tagName)
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i]
      const id = el.getAttribute("id") || el.getAttribute("IDRef") || ""
      if (!id) continue

      const prop: HwpxCharProperty = {}

      // height 속성 (centi-pt 단위)
      const height = el.getAttribute("height")
      if (height) {
        const parsedHeight = parseInt(height, 10)
        if (!isNaN(parsedHeight) && parsedHeight > 0) {
          prop.fontSize = parsedHeight / 100
        }
      }

      // bold/italic — 정본은 자식 요소(<hh:bold/>) 존재. 속성형(bold="1")은 구버전
      // HWPML 계열 잔재라 둘 다 인정한다 (실측 한컴 HWPX는 요소만 씀)
      const bold = el.getAttribute("bold")
      if (bold === "true" || bold === "1") prop.bold = true
      const italic = el.getAttribute("italic")
      if (italic === "true" || italic === "1") prop.italic = true
      const kids = el.childNodes
      for (let j = 0; j < (kids?.length ?? 0); j++) {
        const k = kids[j] as Element
        if (k.nodeType !== 1) continue
        const localTag = (k.tagName || "").replace(/^[^:]+:/, "")
        if (localTag === "bold") prop.bold = true
        else if (localTag === "italic") prop.italic = true
        else if (localTag === "strikeout") {
          // shape whitelist — placeholder("3D"/"NONE" 등)는 취소선 아님
          const shape = k.getAttribute("shape") || ""
          if (isRealStrikeShape(shape)) prop.strike = true
        }
        else if (localTag === "supscript") prop.script = "sup"
        else if (localTag === "subscript") prop.script = "sub"
        else if (localTag === "underline") {
          // 판별자는 type — 한컴은 밑줄 없는 charPr 에도 type="NONE" 요소를 넣는다
          // (코퍼스 352파일 실측: NONE 15,603 / BOTTOM 156, TOP·CENTER 미관측).
          // BOTTOM 만 인정 — TOP(윗줄)·미지 값은 fail-closed
          if (k.getAttribute("type") === "BOTTOM") prop.underline = true
        }
      }

      // 하위 요소에서 fontface 탐색
      const fontFaces = el.getElementsByTagName("*")
      for (let j = 0; j < fontFaces.length; j++) {
        const ff = fontFaces[j]
        const localTag = (ff.tagName || "").replace(/^[^:]+:/, "")
        if (localTag === "fontface" || localTag === "fontRef") {
          const face = ff.getAttribute("face") || ff.getAttribute("FontFace")
          if (face) { prop.fontName = face; break }
        }
      }

      map.set(id, prop)
    }
  }
}

function parseStyleElements(doc: Document, map: Map<string, { name: string; charPrId?: string; paraPrId?: string }>): void {
  const tagNames = ["hh:style", "style", "hp:style"]
  for (const tagName of tagNames) {
    const elements = doc.getElementsByTagName(tagName)
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i]
      const id = el.getAttribute("id") || el.getAttribute("IDRef") || String(i)
      const name = el.getAttribute("name") || el.getAttribute("engName") || ""
      const charPrId = el.getAttribute("charPrIDRef") || undefined
      const paraPrId = el.getAttribute("paraPrIDRef") || undefined
      map.set(id, { name, charPrId, paraPrId })
    }
  }
}

/** header.xml의 hh:numbering(paraHead 7수준) 파싱 */
function parseNumberings(doc: Document, map: Map<string, NumberingDef>): void {
  const tagNames = ["hh:numbering", "numbering"]
  for (const tagName of tagNames) {
    const elements = doc.getElementsByTagName(tagName)
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i]
      const id = el.getAttribute("id") || ""
      if (!id) continue
      const def: NumberingDef = { heads: new Map() }
      const children = el.childNodes
      for (let j = 0; j < children.length; j++) {
        const ch = children[j] as Element
        if (ch.nodeType !== 1) continue
        const tag = (ch.tagName || ch.localName || "").replace(/^[^:]+:/, "")
        if (tag !== "paraHead") continue
        const level = parseInt(ch.getAttribute("level") || "", 10)
        if (isNaN(level) || level < 1 || level > 10) continue
        const start = parseInt(ch.getAttribute("start") || "1", 10)
        def.heads.set(level, {
          numFormat: ch.getAttribute("numFormat") || "DIGIT",
          text: ch.textContent || "",
          start: isNaN(start) ? 1 : start,
        })
      }
      if (def.heads.size > 0) map.set(id, def)
    }
    if (map.size > 0) break
  }
}

/** header.xml의 hh:bullet 파싱: id → 글머리 문자 (PUA는 builder의 mapPuaText가 치환). checks 에는 체크형의 켜진 글자. 그림 글머리표는 체크형이 아니다 */
function parseBullets(doc: Document, map: Map<string, string>, checks: Map<string, string>): void {
  const tagNames = ["hh:bullet", "bullet"]
  for (const tagName of tagNames) {
    const elements = doc.getElementsByTagName(tagName)
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i]
      const id = el.getAttribute("id") || ""
      const char = el.getAttribute("char") || ""
      if (id && char) map.set(id, char)
      const picture = el.getAttribute("useImage") === "1" && findChildByLocalName(el, "img")
      if (id && !picture && findChildByLocalName(el, "paraHead")?.getAttribute("checkable") === "1") checks.set(id, (el.getAttribute("checkedChar") ?? "").trim())
    }
    if (map.size > 0) break
  }
}

/**
 * header.xml의 hh:paraPr > hh:margin 파싱 — 문단 속성 id → 들여쓰기(HWPUNIT) (v4.0.4).
 * hc:left(단계 들여쓰기 누적)와 hc:intent(첫 줄 — 음수=내어쓰기)를 자식요소형에서 읽는다
 * (속성형 indent="…"는 한컴이 무시하는 형식이라 여기서도 읽지 않음 — 생성기 규약과 동일).
 * IRBlock.indent 슬롯의 원료 — gongmun 리스트 depth 재유도 등 소비자 몫.
 */
function parseParaIndents(doc: Document, map: Map<string, { left: number; intent: number }>): void {
  const tagNames = ["hh:paraPr", "paraPr"]
  for (const tagName of tagNames) {
    const elements = doc.getElementsByTagName(tagName)
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i]
      const id = el.getAttribute("id") || ""
      if (!id) continue
      const margin = findChildByLocalName(el, "margin")
      if (!margin) continue
      const readHu = (name: string): number => {
        const child = findChildByLocalName(margin, name)
        const v = parseInt(child?.getAttribute("value") || child?.textContent || "", 10)
        return Number.isFinite(v) ? v : 0
      }
      const left = readHu("left")
      const intent = readHu("intent")
      if (left !== 0 || intent !== 0) map.set(id, { left, intent })
    }
    if (map.size > 0) break
  }
}

/**
 * header.xml의 hh:borderFill 파싱 — id → 네 변이 보이는지 (v4.17.0, 보이지 않는 틀 표 풀기).
 * 선 종류 NONE 이거나 흰색(#FFFFFF — 흰 바탕에 안 보임)이면 안 보이는 변이다. 대각선·채우기는 보지 않는다.
 */
function parseBorderEdges(doc: Document, map: Map<string, Edges>): void {
  const tagNames = ["hh:borderFill", "borderFill"]
  for (const tagName of tagNames) {
    const elements = doc.getElementsByTagName(tagName)
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i]
      const id = el.getAttribute("id") || ""
      if (!id) continue
      const seen = (name: string): boolean => {
        const b = findChildByLocalName(el, name)
        if (!b) return false
        const type = b.getAttribute("type") || "NONE"
        const color = (b.getAttribute("color") || "#000000").toUpperCase()
        return type !== "NONE" && color !== "#FFFFFF"
      }
      map.set(id, { t: seen("topBorder"), b: seen("bottomBorder"), l: seen("leftBorder"), r: seen("rightBorder") })
    }
    if (map.size > 0) break
  }
}

/** header.xml의 hh:paraPr > hh:heading 파싱 — 문단 속성 id → NUMBER/BULLET/OUTLINE 참조 */
function parseParaHeadings(doc: Document, map: Map<string, ParaHeadingRef>): void {
  const tagNames = ["hh:paraPr", "paraPr"]
  for (const tagName of tagNames) {
    const elements = doc.getElementsByTagName(tagName)
    for (let i = 0; i < elements.length; i++) {
      const el = elements[i]
      const id = el.getAttribute("id") || ""
      if (!id) continue
      const heading = findChildByLocalName(el, "heading")
      if (!heading) continue
      const type = heading.getAttribute("type") || "NONE"
      if (type !== "NUMBER" && type !== "BULLET" && type !== "OUTLINE") continue
      const level = parseInt(heading.getAttribute("level") || "0", 10)
      map.set(id, {
        type,
        idRef: heading.getAttribute("idRef") || "0",
        level: isNaN(level) ? 0 : Math.max(0, Math.min(level, 9)),
        ...(el.getAttribute("checked") === "1" ? { checked: true } : {}),
      })
    }
    if (map.size > 0) break
  }
}


// ─── 헤딩 감지 (스타일 기반) ────────────────────────

/** HWPX 스타일 기반 헤딩 감지 */
/** tocTexts — 목차 항목 글(표 칸에서 풀려 나온 문단은 블록 표시 대신 글로 가린다, #121) */
export function detectHwpxHeadings(blocks: IRBlock[], styleMap: HwpxStyleMap, tocTexts?: Set<string>): void {
  // outline(개요) 기반 헤딩이 이미 감지된 문서는 폰트크기 휴리스틱 생략 — outline이 권위 정보
  if (blocks.some(b => b.type === "heading")) return

  // 본문 폰트 크기 결정. HWP 와 같이 글자 수 가중 최빈값(짧은 큰 글자 항목 줄이 많은 문서에서 본문 크기를 놓치지 않게)
  let baseFontSize = 0
  const sizeFreq = new Map<number, number>()
  for (const b of blocks) {
    if (b.style?.fontSize && b.text) {
      sizeFreq.set(b.style.fontSize, (sizeFreq.get(b.style.fontSize) || 0) + b.text.length)
    }
  }
  let maxCount = 0
  for (const [size, count] of sizeFreq) {
    if (count > maxCount) { maxCount = count; baseFontSize = size }
  }

  for (const block of blocks) {
    if (block.type !== "paragraph" || !block.text || TOC_ENTRY_BLOCKS.has(block) || tocTexts?.has(block.text.trim())) continue
    const text = block.text.trim()
    if (text.length === 0 || text.length > 200 || /^\d+$/.test(text)) continue

    let level = 0

    // 폰트 크기 기반 (서식 입력란 줄은 크기가 커도 제목이 아니다)
    if (baseFontSize > 0 && block.style?.fontSize && !isFormLabelLine(text)) {
      const ratio = block.style.fontSize / baseFontSize
      if (isBodySentence(text, ratio)) level = 0
      else if (ratio >= HEADING_RATIO_H1) level = 1
      else if (ratio >= HEADING_RATIO_H2) level = 2
      else if (ratio >= HEADING_RATIO_H3) level = 3
    }

    // "제N조/장/절" 패턴 — 균등배분 공백 허용 ("제 1 장" → "제1장")
    const compactText = text.replace(/\s+/g, "")
    if (/^제\d+[조장절편]/.test(compactText) && text.length <= 50) {
      if (level === 0) level = 3
    }

    if (level > 0) {
      block.type = "heading"
      block.level = level
    }
  }
}
