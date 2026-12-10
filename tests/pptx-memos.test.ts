/**
 * PPTX 슬라이드 메모(댓글) → 결과 memos·`memos` 옵션의 끝 "메모" 절 (#295)
 *
 * jszip 으로 합성 PPTX — 옛 메모(p:cmLst)와 새 메모([MS-PPTX] p188:cmLst) 둘 다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse, parsePptx } from "../src/index.js"

const NS = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" `
  + `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" `
  + `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const REL18 = "http://schemas.microsoft.com/office/2018/10/relationships"
const P188 = `xmlns:p188="http://schemas.microsoft.com/office/powerpoint/2018/8/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`
const AC = `xmlns:ac="http://schemas.microsoft.com/office/drawing/2013/main/command"`
const PC = `xmlns:pc="http://schemas.microsoft.com/office/powerpoint/2013/main/command"`

const p = (...runs: string[]) => `<a:p>${runs.map(t => t === "\n" ? "<a:br/>" : `<a:r><a:t>${t}</a:t></a:r>`).join("")}</a:p>`
function shape(id: number, paras: string, ph?: string): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="s${id}"/><p:cNvSpPr/><p:nvPr>${ph ? `<p:ph type="${ph}"/>` : ""}</p:nvPr></p:nvSpPr><p:spPr/>`
    + `<p:txBody><a:bodyPr/>${paras}</p:txBody></p:sp>`
}
function slideXml(shapes: string, attrs = ""): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NS}${attrs}><p:cSld><p:spTree>`
    + `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld></p:sld>`
}

/** 새 메모 하나 — anchor 는 cm 첫 자식(모니커 목록), replies 는 [작성자 id, 글] */
function modernCm(anchor: string, text: string, author = "{A}", created = "2024-05-01T09:30:12.345Z", replies: Array<[string, string]> = []): string {
  const body = (t: string) => `<p188:txBody><a:bodyPr/><a:lstStyle/>${t.split("\n").map(l => p(l)).join("")}</p188:txBody>`
  const rl = replies.length
    ? `<p188:replyLst>${replies.map(([a, t], i) => `<p188:reply id="{R${i}}" authorId="${a}" created="2024-05-02T10:00:00Z">${body(t)}</p188:reply>`).join("")}</p188:replyLst>`
    : ""
  return `<p188:cm id="{C}" authorId="${author}" created="${created}">${anchor}<p188:pos x="0" y="0"/>${rl}${body(text)}</p188:cm>`
}
const sldMk = `<pc:sldMkLst ${PC}><pc:docMk/><pc:sldMk cId="0" sldId="256"/></pc:sldMkLst>`
const deMk = (id: number) => `<ac:deMkLst ${AC} ${PC}><pc:docMk/><pc:sldMk cId="0" sldId="256"/><ac:spMk id="${id}" creationId="{X}"/></ac:deMkLst>`
const txMk = (id: number, cp: number, len: number) =>
  `<ac:txMkLst ${AC} ${PC}><pc:docMk/><pc:sldMk cId="0" sldId="256"/><ac:spMk id="${id}" creationId="{X}"/><ac:txMk cp="${cp}" len="${len}"><ac:context len="40" hash="1"/></ac:txMk></ac:txMkLst>`
const modernPart = (...cms: string[]) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p188:cmLst ${P188}>${cms.join("")}</p188:cmLst>`
const legacyPart = (...cms: string[]) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmLst ${NS}>${cms.join("")}</p:cmLst>`
const legacyCm = (authorId: number, text: string, dt = "2021-11-03T21:46:05.120") =>
  `<p:cm authorId="${authorId}" dt="${dt}" idx="1"><p:pos x="10" y="10"/><p:text>${text}</p:text></p:cm>`

interface Deck {
  slides: Array<{ xml: string; modern?: string; legacy?: string }>
  /** 새 메모 작성자 [id, 이름] */
  authors?: Array<[string, string]>
  /** 옛 메모 작성자 [id, 이름] */
  cmAuthors?: Array<[number, string]>
}

async function createPptx(deck: Deck): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`)
  const ids = deck.slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 10}"/>`).join("")
  zip.file("ppt/presentation.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${NS}><p:sldIdLst>${ids}</p:sldIdLst></p:presentation>`)
  let presRels = deck.slides.map((_, i) => `<Relationship Id="rId${i + 10}" Type="${REL}/slide" Target="slides/slide${i + 1}.xml"/>`).join("")
  if (deck.authors) {
    presRels += `<Relationship Id="rIdAu" Type="${REL18}/authors" Target="people.xml"/>`
    zip.file("ppt/people.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p188:authorLst ${P188}>${deck.authors.map(([id, name]) => `<p188:author id="${id}" name="${name}" initials="x" userId="u" providerId="None"/>`).join("")}</p188:authorLst>`)
  }
  if (deck.cmAuthors) {
    presRels += `<Relationship Id="rIdCa" Type="${REL}/commentAuthors" Target="commentAuthors.xml"/>`
    zip.file("ppt/commentAuthors.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmAuthorLst ${NS}>${deck.cmAuthors.map(([id, name]) => `<p:cmAuthor id="${id}" name="${name}" initials="x" lastIdx="1" clrIdx="0"/>`).join("")}</p:cmAuthorLst>`)
  }
  zip.file("ppt/_rels/presentation.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`)
  deck.slides.forEach((s, i) => {
    const n = i + 1
    zip.file(`ppt/slides/slide${n}.xml`, s.xml)
    let rels = ""
    if (s.modern) {
      rels += `<Relationship Id="rIdM" Type="${REL18}/comments" Target="../comments/modernComment_${n}.xml"/>`
      zip.file(`ppt/comments/modernComment_${n}.xml`, s.modern)
    }
    if (s.legacy) {
      rels += `<Relationship Id="rIdL" Type="${REL}/comments" Target="../comments/comment${n}.xml"/>`
      zip.file(`ppt/comments/comment${n}.xml`, s.legacy)
    }
    zip.file(`ppt/slides/_rels/slide${n}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`)
  })
  return (await zip.generateAsync({ type: "uint8array" })).buffer as ArrayBuffer
}

const BODY = shape(2, p("발표 제목"), "title") + shape(3, p("첫 문단") + p("둘째 문단에 핵심 낱말"))

describe("PPTX 슬라이드 메모(댓글)", () => {
  it("메모는 결과 memos 로만 — 기본 마크다운은 메모 없는 파일과 같다", async () => {
    const plain = await parsePptx(await createPptx({ slides: [{ xml: slideXml(BODY) }] }))
    const withMemo = await parsePptx(await createPptx({ slides: [{ xml: slideXml(BODY), modern: modernPart(modernCm(sldMk, "다시 보기")) }], authors: [["{A}", "김민지"]] }))
    assert.ok(plain.success && withMemo.success)
    assert.equal(withMemo.markdown, plain.markdown)
    assert.equal(withMemo.memos?.length, 1)
    assert.equal(withMemo.memos![0].text, "다시 보기")
    assert.equal(plain.memos, undefined)
  })

  it("memos 옵션을 켜면 끝 \"메모\" 절에 작성자·시각·붙은 글·메모 글", async () => {
    const r = await parse(await createPptx({ slides: [{ xml: slideXml(BODY), modern: modernPart(modernCm(sldMk, "다시 보기")) }], authors: [["{A}", "김민지"]] }), { memos: true })
    assert.ok(r.success)
    assert.match(r.markdown, /\*\*메모\*\*\n\n1\. \(김민지, 2024-05-01 09:30\) 「발표 제목」 — 다시 보기\n$/)
  })

  it("새 메모: 글 범위(txMk cp·len)는 그 글, 도형(deMkLst)은 도형 글, 슬라이드(sldMkLst)는 제목에 붙는다", async () => {
    const cp = "첫 문단".length + 1 + "둘째 문단에 ".length
    const r = await parsePptx(await createPptx({
      slides: [{ xml: slideXml(BODY), modern: modernPart(modernCm(txMk(3, cp, 2), "낱말 확인"), modernCm(deMk(3), "상자 전체"), modernCm(sldMk, "슬라이드 전체")) }],
      authors: [["{A}", "김민지"]],
    }))
    assert.ok(r.success)
    const [range, box, whole] = r.memos!
    assert.deepEqual({ anchor: range.anchor, paragraph: range.paragraph, offset: range.offset }, { anchor: "핵심", paragraph: "둘째 문단에 핵심 낱말", offset: "둘째 문단에 ".length })
    assert.deepEqual({ anchor: box.anchor, paragraph: box.paragraph, offset: box.offset }, { anchor: "첫 문단\n둘째 문단에 핵심 낱말", paragraph: "첫 문단", offset: 0 })
    assert.deepEqual({ anchor: whole.anchor, paragraph: whole.paragraph }, { anchor: "발표 제목", paragraph: "발표 제목" })
    // 블록 순번 — 글 범위·도형 메모는 그 문단 블록, 슬라이드 메모는 제목 블록
    assert.equal(r.blocks[range.blockIndex!].text, "둘째 문단에 핵심 낱말")
    assert.equal(r.blocks[box.blockIndex!].text, "첫 문단")
    assert.equal(r.blocks[whole.blockIndex!].text, "발표 제목")
  })

  it("새 메모의 답글은 원 메모 바로 다음에 따로, 붙은 글은 원 메모와 같고 작성자는 authors 파트에서", async () => {
    const r = await parsePptx(await createPptx({
      slides: [{ xml: slideXml(BODY), modern: modernPart(modernCm(deMk(3), "숫자 맞나요?\n출처도", "{A}", undefined, [["{B}", "맞습니다"], ["{A}", "고마워요"]])) }],
      authors: [["{A}", "김민지"], ["{B}", "이서준"]],
    }))
    assert.ok(r.success)
    assert.deepEqual(r.memos!.map(m => [m.author, m.text, m.anchor, m.createdAt]), [
      ["김민지", "숫자 맞나요?\n출처도", "첫 문단\n둘째 문단에 핵심 낱말", "2024-05-01T09:30:12Z"],
      ["이서준", "맞습니다", "첫 문단\n둘째 문단에 핵심 낱말", "2024-05-02T10:00:00Z"],
      ["김민지", "고마워요", "첫 문단\n둘째 문단에 핵심 낱말", "2024-05-02T10:00:00Z"],
    ])
  })

  it("옛 메모(p:cmLst): 작성자는 commentAuthors, 시각은 초까지, 붙은 글은 슬라이드 제목 — 빈 메모는 뺀다", async () => {
    const r = await parsePptx(await createPptx({
      slides: [{ xml: slideXml(BODY), legacy: legacyPart(legacyCm(1, ""), legacyCm(2, "표 단위 확인")) }],
      cmAuthors: [[1, "박하늘"], [2, "최도윤"]],
    }))
    assert.ok(r.success)
    assert.equal(r.memos?.length, 1)
    const [m] = r.memos!
    assert.deepEqual({ text: m.text, author: m.author, createdAt: m.createdAt, anchor: m.anchor }, { text: "표 단위 확인", author: "최도윤", createdAt: "2021-11-03T21:46:05", anchor: "발표 제목" })
  })

  it("같은 글이 여러 슬라이드에 있어도 블록 순번은 메모가 달린 슬라이드 안에서 찾는다", async () => {
    const same = slideXml(shape(3, p("같은 문단")))
    const r = await parsePptx(await createPptx({ slides: [{ xml: same }, { xml: same, modern: modernPart(modernCm(deMk(3), "둘째 장")) }] }))
    assert.ok(r.success)
    assert.equal(r.blocks[r.memos![0].blockIndex!].pageNumber, 2)
  })

  it("제목 없는 슬라이드에 붙은 메모는 붙은 글이 비고 블록 순번은 그 슬라이드 첫 블록", async () => {
    const r = await parsePptx(await createPptx({ slides: [{ xml: slideXml(BODY) }, { xml: slideXml(shape(3, p("둘째 장 글"))), modern: modernPart(modernCm(sldMk, "메모")) }] }))
    assert.ok(r.success)
    const [m] = r.memos!
    assert.equal(m.anchor, "")
    assert.equal(r.blocks[m.blockIndex!].text, "둘째 장 글")
  })

  it("숨긴 슬라이드·쪽 범위 밖 슬라이드의 메모는 내지 않는다", async () => {
    const deck = await createPptx({ slides: [
      { xml: slideXml(BODY), modern: modernPart(modernCm(sldMk, "첫 장")) },
      { xml: slideXml(BODY, ` show="0"`), modern: modernPart(modernCm(sldMk, "숨긴 장")) },
      { xml: slideXml(BODY), modern: modernPart(modernCm(sldMk, "셋째 장")) },
    ] })
    const all = await parsePptx(deck)
    assert.ok(all.success)
    assert.deepEqual(all.memos!.map(m => m.text), ["첫 장", "셋째 장"])
    const third = await parsePptx(deck, { pages: "3" })
    assert.ok(third.success)
    assert.deepEqual(third.memos!.map(m => m.text), ["셋째 장"])
  })

  it("깨진 메모 파트는 경고하고 본문과 다른 메모는 그대로 읽는다", async () => {
    const r = await parsePptx(await createPptx({ slides: [
      { xml: slideXml(BODY), modern: "<p188:cmLst" },
      { xml: slideXml(BODY), modern: modernPart(modernCm(sldMk, "멀쩡한 메모")) },
    ] }))
    assert.ok(r.success)
    assert.equal(r.blocks.filter(b => b.text === "발표 제목").length, 2)
    assert.deepEqual(r.memos!.map(m => m.text), ["멀쩡한 메모"])
    assert.ok(r.warnings?.some(w => w.page === 1 && /메모/.test(w.message)))
  })

  it("슬라이드 여럿이 같은 메모 파트를 가리켜도 그 파트는 한 번만 읽는다", async () => {
    const deck = await createPptx({ slides: [
      { xml: slideXml(BODY), modern: modernPart(modernCm(sldMk, "첫 장 메모")) },
      { xml: slideXml(BODY), modern: modernPart(modernCm(sldMk, "둘째 장 메모")) },
    ] })
    // 둘째 장의 메모 관계를 첫 장 메모 파트로 돌린다
    const zip = await JSZip.loadAsync(deck)
    const rels = await zip.file("ppt/slides/_rels/slide2.xml.rels")!.async("text")
    zip.file("ppt/slides/_rels/slide2.xml.rels", rels.replace("modernComment_2.xml", "modernComment_1.xml"))
    const r = await parsePptx((await zip.generateAsync({ type: "uint8array" })).buffer as ArrayBuffer)
    assert.ok(r.success)
    assert.deepEqual(r.memos!.map(m => m.text), ["첫 장 메모"])
  })
})
