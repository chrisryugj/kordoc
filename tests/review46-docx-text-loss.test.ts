/**
 * 재현: DOCX 가 성공을 돌려주면서 글을 잃는 자리
 *  1) 제목 문단의 각주: parseParagraph 의 heading 반환(docx/parser.ts 631~635행)이 footnoteText 를 싣지 않는다.
 *     blocksToMarkdown 은 제목 각주를 " (주: …)" 로 내는데(builder.ts 668행) DOCX 가 넘기지 않는다.
 *  2) 표 칸 문단의 각주: collectCellText(834행)가 block.text 만 담는다. HWPX 는 칸 각주를 "(주: …)" 로 낸다(section-walker.ts 249·261행).
 *  3) w:altChunk(다른 파트에 든 HTML·MHT·DOCX 조각): 본문 워크(1204·1217행)가 p·tbl 만 봐서 조각 글이 경고 없이 빠진다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makeDocx, p } from "./review46-ooxml.js"

const FOOTNOTES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:footnote w:id="0"><w:p><w:r><w:t>sep</w:t></w:r></w:p></w:footnote>
<w:footnote w:id="2"><w:p><w:r><w:t>제목각주본문</w:t></w:r></w:p></w:footnote>
<w:footnote w:id="3"><w:p><w:r><w:t>칸각주본문</w:t></w:r></w:p></w:footnote>
<w:footnote w:id="4"><w:p><w:r><w:t>문단각주본문</w:t></w:r></w:p></w:footnote>
</w:footnotes>`
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>`
const fnRun = (id: number) => `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${id}"/></w:r>`

async function docxWithNotes(body: string) {
  return makeDocx(body, { footnotes: FOOTNOTES, files: { "word/styles.xml": STYLES } })
}

test("대조: 일반 문단 각주는 나온다", async () => {
  const r = await parse(await docxWithNotes(`<w:p><w:r><w:t>본문</w:t></w:r>${fnRun(4)}</w:p>`))
  assert.ok(r.success && r.markdown.includes("문단각주본문"), r.success ? r.markdown : r.error)
})

test("결함: 제목 문단의 각주 글이 빠진다", async () => {
  const r = await parse(await docxWithNotes(`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>서론</w:t></w:r>${fnRun(2)}</w:p>${p("본문")}`))
  assert.ok(r.success)
  if (!r.success) return
  assert.match(r.markdown, /^# 서론/m)
  assert.ok(r.markdown.includes("제목각주본문"), "제목에 단 각주 글이 출력에 없다")
})

test("결함: 표 칸 문단의 각주 글이 빠진다", async () => {
  const tbl = `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>항목</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>금액</w:t></w:r>${fnRun(3)}</w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>가</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>100</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`
  const r = await parse(await docxWithNotes(tbl))
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.markdown.includes("칸각주본문"), "표 칸에 단 각주 글이 출력에 없다")
})

test("결함: w:altChunk 조각 글이 경고 없이 빠진다", async () => {
  const html = `<html><body><p>조각에만있는글</p></body></html>`
  const buf = await makeDocx(`${p("앞글")}<w:altChunk r:id="rIdAlt"/>${p("뒷글")}`, {
    relationships: `<Relationship Id="rIdAlt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/aFChunk" Target="chunk.html"/>`,
    files: { "word/chunk.html": html },
  })
  const r = await parse(buf)
  assert.ok(r.success)
  if (!r.success) return
  const warned = (r.warnings ?? []).some(w => /altChunk|조각|읽지 않/.test(w.message))
  assert.ok(r.markdown.includes("조각에만있는글") || warned, "altChunk 글이 출력에도 경고에도 없다")
})
