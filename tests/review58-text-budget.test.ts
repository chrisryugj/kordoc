/**
 * 58차 리뷰: 긴 글 하나가 RSS 를 글자당 50~95바이트 썼다(PPTX 노트·제목 3,200만 자 1.7~3GB, DOCX 1.6GB). ODT 처럼 본문 글자 예산을
 * 형식 공통(text-budget.ts MAX_DOC_TEXT)으로. PPTX·DOCX 는 글을 문자열로 다루기 전에 원문 글 조각으로 재고, 참조로 같은 글을 여러 번 내는
 * 것(DOCX 각주 참조, 차트를 가리키는 틀)도 센다. 넘으면 문서를 실패로 낸다(ODT 와 같다)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { NS, REL, pptx, shape, slide } from "./review58-pptx.js"

// 고치기 전 코드에는 이 모듈이 없다: 같은 값으로 시험이 돌아 실패를 보이게
const MAX: number = ((await import("../src/text-budget.js").catch(() => ({}))) as { MAX_DOC_TEXT?: number }).MAX_DOC_TEXT ?? 16 * 1024 * 1024
const over = MAX + 1024

const failsOverBudget = (r: Awaited<ReturnType<typeof parse>>, what: string) => {
  assert.equal(r.success, false, `${what}: 상한 넘는 글을 다 읽었다 (${r.success ? r.markdown.length : 0}자)`)
  if (!r.success) assert.match(r.error ?? "", /본문 글자 수 크기 초과/)
}

test("PPTX: 제목 글 한 조각이 상한을 넘으면 실패, 상한 안이면 그대로", async () => {
  const big = await pptx(slide(shape(2, `<a:p><a:r><a:t>${"y".repeat(over)}</a:t></a:r></a:p>`, "title")))
  failsOverBudget(await parse(big), "PPTX 제목")
  const ok = await parse(await pptx(slide(shape(2, `<a:p><a:r><a:t>${"y".repeat(1000)}</a:t></a:r></a:p>`, "title"))))
  assert.ok(ok.success && ok.markdown.includes("y".repeat(1000)))
})

test("PPTX: 발표자 노트 글도 센다", async () => {
  const notes = `<p:notes ${NS}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="n"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${"y".repeat(over)}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`
  const buf = await pptx(slide(""), `<Relationship Id="rIdN" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide1.xml"/>`, { "ppt/notesSlides/notesSlide1.xml": notes })
  failsOverBudget(await parse(buf), "PPTX 노트")
})

async function docx(bodyXml: string, files: Record<string, string> = {}): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  zip.file("_rels/.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  zip.file("word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`)
  for (const [name, body] of Object.entries(files)) zip.file(name, body)
  const u8 = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer
}

test("DOCX: 글 한 조각이 상한을 넘으면 실패, 상한 안이면 그대로", async () => {
  failsOverBudget(await parse(await docx(`<w:p><w:r><w:t>${"y".repeat(over)}</w:t></w:r></w:p>`)), "DOCX 글")
  const ok = await parse(await docx("<w:p><w:r><w:t>보통 문단</w:t></w:r></w:p>"))
  assert.ok(ok.success && ok.markdown.includes("보통 문단"))
})

test("DOCX: 한 각주를 참조 여럿이 가리키면 참조마다 센다(작은 파일이 각주 글 × 참조 수)", async () => {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  const note = "각".repeat(1024 * 1024)
  const refs = '<w:r><w:footnoteReference w:id="1"/></w:r>'
  // 문단 20개 × 각주 1M 자 = 2,000만 자
  const body = `<w:p><w:r><w:t>본문</w:t></w:r>${refs}</w:p>`.repeat(20)
  const buf = await docx(body, {
    "word/footnotes.xml": `<w:footnotes ${W}><w:footnote w:id="1"><w:p><w:r><w:t>${note}</w:t></w:r></w:p></w:footnote></w:footnotes>`,
  })
  failsOverBudget(await parse(buf), "DOCX 각주 참조")
})
