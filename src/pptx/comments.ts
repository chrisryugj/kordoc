/**
 * PPTX 슬라이드 메모(댓글) → MemoNote. 다른 형식의 메모(#180)와 같은 꼴이라 결과 `memos` 와 `memos` 옵션의 끝 "메모" 절을 같이 쓴다.
 * 본문 블록에는 섞지 않는다. 두 꼴을 읽는다.
 *
 * - 옛 메모(ECMA-376 PresentationML `p:cmLst`/`p:cm`): 슬라이드 관계 …/officeDocument/2006/relationships/comments,
 *   작성자는 발표 관계 …/commentAuthors 의 `p:cmAuthor`(id·name). 슬라이드 위 자리(`p:pos`)만 있어 붙은 글은 슬라이드 제목.
 * - 새 메모([MS-PPTX] 2.1.5·2.16, `p188:cmLst`/`p188:cm`·`p188:reply`): 슬라이드 관계 http://schemas.microsoft.com/office/2018/10/relationships/comments,
 *   작성자는 발표 관계 …/2018/10/relationships/authors 의 `p188:author`(id·name). 붙은 곳은 첫 자식 —
 *   `ac:txMkLst`(도형 글의 `ac:txMk` cp·len, [MS-ODRAWXML] 2.29.3.21), `ac:deMkLst`(도형, `ac:spMk`·`ac:picMk` … 의 id = 도형 `p:cNvPr` id),
 *   그 밖(`pc:sldMkLst`·`unknownAnchor`)은 슬라이드. 답글은 원 메모 다음에 따로 한 메모로 내고 붙은 글은 원 메모와 같다(DOCX 답글 메모와 같은 꼴).
 */
import { localName, findChildByLocalName, childrenByLocalName, elementChildren } from "../shared/xml.js"
import type { MemoNote } from "../types.js"
import { MEMO_TEXT_MAX } from "../memo-notes.js"

/** 슬라이드 → 메모 파트 관계 (옛·새 두 꼴 모두 이 꼬리) */
export const REL_COMMENTS = "/comments"
/** 발표 → 작성자 파트 관계 — 옛 꼴, 새 꼴 */
export const REL_COMMENT_AUTHORS = ["/relationships/commentAuthors", "/2018/10/relationships/authors"]
const NS_PML = "http://schemas.openxmlformats.org/presentationml/2006/main"

const attr = (el: Element, name: string): string | null => {
  for (let i = 0; i < el.attributes.length; i++) if (el.attributes[i].localName === name) return el.attributes[i].value
  return null
}

/** 작성자 목록 — 열쇠는 "cmAuthor:id"(옛) / "author:id"(새). 두 꼴의 id 가 겹쳐도 섞이지 않게 */
export function commentAuthors(docs: Document[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const doc of docs) {
    for (const a of elementChildren(doc.documentElement)) {
      const kind = localName(a), id = attr(a, "id"), name = attr(a, "name")?.trim()
      if ((kind === "cmAuthor" || kind === "author") && id !== null && name) out.set(`${kind}:${id}`, name)
    }
  }
  return out
}

/** a:p 의 글 — OfficeArt 평문 꼴: a:r·a:fld 의 a:t, 줄바꿈 a:br 은 "\v" (txMk 의 cp·len 이 세는 글과 맞추려고) */
function plainParagraph(p: Element): string {
  let out = ""
  for (const c of elementChildren(p)) {
    const n = localName(c)
    if (n === "r" || n === "fld") out += findChildByLocalName(c, "t")?.textContent ?? ""
    else if (n === "br") out += "\v"
  }
  return out
}

const plainParagraphs = (txBody: Element | null): string[] => (txBody ? childrenByLocalName(txBody, "p").map(plainParagraph) : [])
/** 줄바꿈("\v")은 공백 — 글자 수는 그대로라 offset 이 어긋나지 않는다 */
const flat = (s: string): string => s.replace(/\v/g, " ")

/** 메모 글 — 문단은 줄바꿈으로 잇는다 */
function noteText(el: Element): string {
  const body = findChildByLocalName(el, "txBody")
  const text = body ? plainParagraphs(body).map(s => s.replace(/\v/g, "\n").trim()).filter(Boolean).join("\n") : (findChildByLocalName(el, "text")?.textContent ?? "")
  return text.replace(/\r\n?/g, "\n").trim()
}

/** 시각 — 초 아래 자리는 뗀다(옛 메모 dt 는 "…:05.120"). 나머지는 적힌 그대로 */
const when = (s: string | null): string | undefined => s?.trim().replace(/\.\d+(?=Z|[+-]\d\d:\d\d|$)/, "") || undefined

interface Anchor { anchor: string; paragraph: string; offset: number }

interface SlideShapes {
  /** p:cNvPr id → 도형 (mc:AlternateContent 로 겹친 id 는 먼저 나온 것) */
  byId: Map<string, Element>
  /** 제목 개체 틀 글 — 슬라이드에 붙은 메모의 붙은 글 */
  title: string
  /** 도형 → 글(한 번만 만든다). 메모마다 도형 글을 새로 이으면 긴 글 하나에 메모 N 개가 메모리를 N 배로 썼다 */
  texts?: Map<Element, ShapeText>
}

interface ShapeText {
  /** 문단 평문("\v" 줄바꿈 그대로) */
  paras: string[]
  /** 문단 평문, 줄바꿈은 공백 */
  flats: string[]
  /** 문단을 "\r" 로 이은 글 (txMk cp·len 이 세는 글) */
  whole: string
  /** 빈 문단을 뺀 문단 글 */
  texts: string[]
  /** texts 를 줄바꿈으로 이은 도형 글 전체 */
  joined: string
}

function shapeText(shapes: SlideShapes, shape: Element | undefined): ShapeText | null {
  if (!shape) return null
  shapes.texts ??= new Map()
  let t = shapes.texts.get(shape)
  if (!t) {
    const paras = plainParagraphs(findChildByLocalName(shape, "txBody"))
    const flats = paras.map(flat)
    const texts = flats.map(p => p.trim()).filter(Boolean)
    t = { paras, flats, whole: paras.join("\r"), texts, joined: texts.join("\n") }
    shapes.texts.set(shape, t)
  }
  return t
}

function slideShapes(slideRoot: Element): SlideShapes {
  const byId = new Map<string, Element>()
  let title = ""
  const tree = findChildByLocalName(findChildByLocalName(slideRoot, "cSld") ?? slideRoot, "spTree")
  const walk = (el: Element, depth: number) => {
    if (depth > 64) return
    for (const c of elementChildren(el)) {
      const nv = elementChildren(c).find(e => /^nv\w*Pr$/.test(localName(e)))
      const cNvPr = nv ? findChildByLocalName(nv, "cNvPr") : null
      const id = cNvPr ? attr(cNvPr, "id") : null
      if (id !== null && !byId.has(id)) byId.set(id, c)
      const ph = nv ? findChildByLocalName(findChildByLocalName(nv, "nvPr") ?? nv, "ph") : null
      const phType = ph ? attr(ph, "type") : null
      if (!title && (phType === "title" || phType === "ctrTitle")) {
        title = plainParagraphs(findChildByLocalName(c, "txBody")).map(s => flat(s).trim()).filter(Boolean).join(" ")
      }
      walk(c, depth + 1)
    }
  }
  if (tree) walk(tree, 0)
  return { byId, title }
}

/** 새 메모가 붙은 곳 → 붙은 글·문단. 도형·글을 못 찾으면 슬라이드(제목) */
function anchorOf(cm: Element, shapes: SlideShapes): Anchor {
  const slide: Anchor = { anchor: shapes.title, paragraph: shapes.title, offset: 0 }
  const list = elementChildren(cm).find(e => /^(?:txMkLst|deMkLst)$/.test(localName(e)))
  if (!list) return slide
  const monikers = elementChildren(list)
  // 도형 모니커 = id 를 가진 마지막 모니커(앞의 pc:docMk·pc:sldMk 는 id 가 없다)
  const shapeMk = [...monikers].reverse().find(e => attr(e, "id") !== null)
  const shape = shapeMk ? shapes.byId.get(attr(shapeMk, "id")!) : undefined
  const st = shapeText(shapes, shape)
  if (!st || st.texts.length === 0) return slide
  const { paras, whole } = st
  const txMk = monikers.find(e => localName(e) === "txMk")
  const cp = txMk ? Number(attr(txMk, "cp")) : NaN
  if (txMk && Number.isInteger(cp) && cp >= 0) {
    // 글 범위 — 문단 사이는 "\r" 한 글자로 센다
    const len = Math.max(0, Number(attr(txMk, "len") ?? 0) || 0)
    let start = 0
    for (let k = 0; k < paras.length; k++) {
      const p = paras[k]
      if (cp <= start + p.length) {
        if (cp + len > whole.length) break
        // 붙은 글은 locateMemoBlocks 가 어차피 MEMO_TEXT_MAX 자로 자른다: 먼저 잘라 메모마다 긴 사본을 만들지 않는다
        return { anchor: whole.slice(cp, cp + Math.min(len, MEMO_TEXT_MAX)).replace(/\r/g, "\n").replace(/\v/g, " "), paragraph: st.flats[k], offset: cp - start }
      }
      start += p.length + 1
    }
  }
  // 도형 통째 (또는 글 범위가 글 밖)
  return { anchor: st.joined, paragraph: st.texts[0], offset: 0 }
}

/** 슬라이드 메모 파트들 → 메모 (파트 순서, 파트 안 순서, 답글은 원 메모 바로 다음) */
export function slideComments(commentDocs: Document[], slideRoot: Element, authors: Map<string, string>): MemoNote[] {
  const out: MemoNote[] = []
  let shapes: SlideShapes | undefined
  const push = (el: Element, where: Anchor, authorKind: string, createdAttr: string) => {
    const text = noteText(el)
    if (!text) return
    const author = authors.get(`${authorKind}:${attr(el, "authorId") ?? ""}`)
    const createdAt = when(attr(el, createdAttr))
    out.push({ text, ...where, ...(author ? { author } : {}), ...(createdAt ? { createdAt } : {}) })
  }
  for (const doc of commentDocs) {
    // 옛 꼴은 PresentationML 이름공간의 p:cmLst, 새 꼴은 [MS-PPTX] p188 이름공간
    const legacy = doc.documentElement.namespaceURI === NS_PML
    for (const cm of childrenByLocalName(doc.documentElement, "cm")) {
      shapes ??= slideShapes(slideRoot)
      if (legacy) {
        push(cm, { anchor: shapes.title, paragraph: shapes.title, offset: 0 }, "cmAuthor", "dt")
        continue
      }
      const where = anchorOf(cm, shapes)
      push(cm, where, "author", "created")
      const replies = findChildByLocalName(cm, "replyLst")
      for (const r of replies ? childrenByLocalName(replies, "reply") : []) push(r, where, "author", "created")
    }
  }
  return out
}
