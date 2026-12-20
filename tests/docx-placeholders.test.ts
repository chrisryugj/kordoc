/**
 * DOCX 미기입 콘텐츠 컨트롤 안내문: sdtPr > showingPlcHdr(ECMA-376 §17.5.2.39)가 켜진 sdt 의 sdtContent 는 사용자가 적은 글이 아니라
 * 안내문이다. HWPX·HWP5 미기입 누름틀 안내문(#92)과 같이 기본은 빼고, includeFieldPlaceholders 로 남긴다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import type { ParseOptions } from "../src/types.js"
import { budget } from "./time-budget.js"

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'

async function docx(body: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
  zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`)
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`)
  return zip.generateAsync({ type: "arraybuffer" })
}

/** 본문 + 다른 파트(글로서리·머리글)와 그 관계 [Id, 종류, 대상] */
async function docxParts(body: string, parts: Record<string, string>, rels: Array<[string, string, string]>): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>`)
  zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`)
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`)
  zip.file("word/_rels/document.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join("")}</Relationships>`)
  for (const [path, xml] of Object.entries(parts)) zip.file(path, `<?xml version="1.0"?>${xml}`)
  return zip.generateAsync({ type: "arraybuffer" })
}

const r = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`
const p = (inner: string) => `<w:p>${inner}</w:p>`
/** 인라인 sdt: placeholder 면 showingPlcHdr (val 을 주면 그 값) */
const sdt = (text: string, placeholder: boolean | string = true) =>
  `<w:sdt><w:sdtPr><w:alias w:val="이름"/>${placeholder === false ? "" : placeholder === true ? "<w:showingPlcHdr/>" : `<w:showingPlcHdr w:val="${placeholder}"/>`}</w:sdtPr><w:sdtContent>${text}</w:sdtContent></w:sdt>`

async function md(body: string, o?: ParseOptions): Promise<string> {
  const res = await parse(await docx(body), o)
  assert.ok(res.success, res.success ? "" : res.error)
  return res.markdown
}

describe("DOCX 미기입 콘텐츠 컨트롤 안내문 (showingPlcHdr)", () => {
  it("문단 안 안내문 컨트롤은 빼고 앞뒤 글은 남긴다", async () => {
    const out = await md(p(r("성명: ") + sdt(r("텍스트를 입력하려면 여기를 클릭하거나 탭하세요.")) + r(" (서명)")))
    assert.ok(out.includes("성명:"), out)
    assert.ok(out.includes("(서명)"), out)
    assert.ok(!out.includes("여기를 클릭"), out)
  })

  it("채운 컨트롤(showingPlcHdr 없음·val 0·false)은 그대로", async () => {
    const out = await md(p(sdt(r("홍길동"), false)) + p(sdt(r("김철수"), "0")) + p(sdt(r("이영희"), "false")))
    for (const name of ["홍길동", "김철수", "이영희"]) assert.ok(out.includes(name), out)
  })

  it("val 1·true·on 은 안내문", async () => {
    const out = await md(p(r("가")) + p(sdt(r("안내1"), "1")) + p(sdt(r("안내2"), "true")) + p(sdt(r("안내3"), "on")))
    assert.ok(!/안내\d/.test(out), out)
  })

  it("블록 컨트롤(문단 째)의 안내문 문단은 빠지고, 표 칸 안 컨트롤도 같다", async () => {
    const block = `<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent>${p(r("날짜를 입력하려면 여기를 클릭하세요."))}</w:sdtContent></w:sdt>`
    const cell = (inner: string) => `<w:tc><w:tcPr/>${inner}</w:tc>`
    const table = `<w:tbl><w:tr>${cell(p(r("소속")))}${cell(p(sdt(r("항목을 선택하세요."))))}</w:tr><w:tr>${cell(p(r("직위")))}${cell(p(r("과장")))}</w:tr></w:tbl>`
    const out = await md(p(r("앞")) + block + table + p(r("뒤")))
    assert.ok(!out.includes("여기를 클릭") && !out.includes("항목을 선택"), out)
    for (const t of ["앞", "소속", "직위", "과장", "뒤"]) assert.ok(out.includes(t), out)
  })

  it("칸·행 단위 안내문 컨트롤(sdtContent > tc·tr)은 칸·행을 남기고 글만 뺀다", async () => {
    // 칸째 떼면 그 줄 뒤 칸이 앞 열로 당겨져 "소속" 이 둘째 열에 들어갔다
    const cell = (inner: string) => `<w:tc><w:tcPr/>${inner}</w:tc>`
    const ph = (inner: string) => `<w:sdt><w:sdtPr><w:showingPlcHdr/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`
    const tables = async (a: string, b: string) => {
      const body = `<w:tbl><w:tr>${cell(p(r("성명")))}${a}${cell(p(r("소속")))}</w:tr><w:tr>${cell(p(r("홍길동")))}${cell(p(r("가")))}${cell(p(r("총무과")))}</w:tr></w:tbl>`
        + p(r("사이")) + `<w:tbl><w:tr>${cell(p(r("항목")))}${cell(p(r("값")))}</w:tr>${b}<w:tr>${cell(p(r("끝")))}${cell(p(r("1")))}</w:tr></w:tbl>`
      const res = await parse(await docx(body))
      assert.ok(res.success, res.success ? "" : res.error)
      return res.blocks.filter(x => x.type === "table").map(x => x.table!.cells.map(row => row.map(c => c.text)))
    }
    const got = await tables(ph(cell(p(r("텍스트를 입력하려면 여기를 클릭하세요.")))),
      ph(`<w:tr>${cell(p(r("항목을 선택하세요.")))}${ph(cell(p(r("날짜를 입력하세요."))))}</w:tr>`))
    assert.deepEqual(got[0][0], ["성명", "", "소속"])
    // 안내문 칸은 빈 칸과 같은 모양
    assert.deepEqual(got, await tables(cell(p("")), `<w:tr>${cell(p(""))}${cell(p(""))}</w:tr>`))
  })

  it("안내문 컨트롤 안 중첩 컨트롤도 함께 빠진다", async () => {
    const out = await md(p(sdt(r("바깥 ") + sdt(r("안쪽"), false))))
    assert.ok(!out.includes("바깥") && !out.includes("안쪽"), out)
  })

  it("includeFieldPlaceholders 면 안내문도 낸다 (종전 출력)", async () => {
    const body = p(r("성명: ") + sdt(r("텍스트를 입력하려면 여기를 클릭하세요.")))
    const out = await md(body, { includeFieldPlaceholders: true })
    assert.ok(out.includes("여기를 클릭"), out)
  })

  it("표지가 켜져 있어도 글이 그 컨트롤 안내문(글로서리 docPart)과 다르면 적은 글로 남긴다", async () => {
    // 프로그램으로 컨트롤 내용을 채우고 showingPlcHdr 를 지우지 않은 문서: Word 는 채운 글을 그대로 보이고 인쇄한다
    const ph = (text: string) => `<w:sdt><w:sdtPr><w:placeholder><w:docPart w:val="DefaultPlaceholder_1"/></w:placeholder><w:showingPlcHdr/></w:sdtPr><w:sdtContent>${text}</w:sdtContent></w:sdt>`
    const glossary = `<w:glossaryDocument ${W}><w:docParts><w:docPart><w:docPartPr><w:name w:val="DefaultPlaceholder_1"/></w:docPartPr><w:docPartBody><w:p>${r("텍스트를 입력하려면 ")}${r("여기를 클릭하세요.")}</w:p></w:docPartBody></w:docPart></w:docParts></w:glossaryDocument>`
    const body = p(r("성명: ") + ph(r("홍길동"))) + p(r("주소: ") + ph(r("텍스트를 입력하려면 여기를 클릭하세요.")))
    const res = await parse(await docxParts(body, { "word/glossary/document.xml": glossary }, [["rId8", "glossaryDocument", "glossary/document.xml"]]))
    assert.ok(res.success, res.success ? "" : res.error)
    assert.ok(res.markdown.includes("홍길동"), res.markdown)
    assert.ok(res.markdown.includes("주소:") && !res.markdown.includes("여기를 클릭"), res.markdown)
  })

  it("머리글·바닥글의 안내문 컨트롤도 기본으로 빼고, includeFieldPlaceholders 면 낸다", async () => {
    const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    const header = `<w:hdr ${W}>${p(r("한국기관 "))}<w:sdt><w:sdtPr><w:temporary/><w:showingPlcHdr/></w:sdtPr><w:sdtContent>${p(r("[여기에 입력]"))}</w:sdtContent></w:sdt></w:hdr>`
    const body = p(r("본문")) + `<w:sectPr ${R}><w:headerReference w:type="default" r:id="rId9"/></w:sectPr>`
    const buf = await docxParts(body, { "word/header1.xml": header }, [["rId9", "header", "header1.xml"]])
    const off = await parse(buf)
    assert.ok(off.success, off.success ? "" : off.error)
    assert.ok(off.markdown.includes("한국기관") && !off.markdown.includes("여기에 입력"), off.markdown)
    const on = await parse(buf, { includeFieldPlaceholders: true })
    assert.ok(on.success && on.markdown.includes("여기에 입력"), on.success ? on.markdown : "")
  })

  it("컨트롤 수천 겹·수만 개도 한 번에 걷는다", async () => {
    let deep = r("깊은 안내")
    for (let i = 0; i < 3000; i++) deep = sdt(deep, i === 2999)
    const many = Array.from({ length: 20_000 }, (_, i) => sdt(r(`안내${i}`))).join("")
    const t0 = performance.now()
    const out = await md(p(r("본문")) + p(deep) + p(many))
    assert.ok(out.includes("본문") && !out.includes("안내"), out.slice(0, 200))
    assert.ok(performance.now() - t0 < budget(10_000))
  })
})
