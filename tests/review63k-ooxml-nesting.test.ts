/**
 * 63차 리뷰: 깊게 겹친 요소가 호출 스택을 넘겨 문서 전체가 PARSE_ERROR 이던 곳(OMML 분수·콘텐츠 컨트롤·하이퍼링크·윗주·XLSX 서식 있는 글).
 * 걷기는 스택으로 바꿔 글을 그대로 읽고, 변환기(수식·윗주)는 깊이 상한에서 잘라 PARTIAL_PARSE 로 알린다. 앞뒤 문단은 그대로 읽힌다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { DOCX_SA_REL, DOCX_SA_RUN, MR, P, PNOTES, PSP, R, REL, docx, pptx, smartArtData, xlsx } from "./review63k-ooxml-fixtures.js"

const partial = (r: { warnings?: Array<{ code: string }> }) => (r.warnings ?? []).some(w => w.code === "PARTIAL_PARSE")

test("DOCX OMML 분수 1,000겹: 문서는 읽히고 깊이 상한을 알린다", async () => {
  const open = "<m:f><m:num>".repeat(1000), close = ("</m:num><m:den>" + MR("y") + "</m:den></m:f>").repeat(1000)
  const r = await parse(await docx(P(R("앞 문단")) + P(`<m:oMath>${open}${MR("x")}${close}</m:oMath>`) + P(R("뒤 문단"))))
  assert.equal(r.success, true, String(r.error))
  const md = r.markdown ?? ""
  assert.ok(md.includes("앞 문단") && md.includes("뒤 문단") && md.includes("\\frac"), md.slice(0, 200))
  assert.ok(partial(r), "깊이 상한에서 자른 수식을 알리지 않았다")
})

test("PPTX OMML 분수 1,000겹도 같다", async () => {
  const open = "<m:f><m:num>".repeat(1000), close = ("</m:num><m:den>" + MR("y") + "</m:den></m:f>").repeat(1000)
  const r = await parse(await pptx(PSP(`<a:p><a:r><a:t>앞 글</a:t></a:r></a:p><a:p><a14:m><m:oMath>${open}${MR("x")}${close}</m:oMath></a14:m></a:p>`)))
  assert.equal(r.success, true, String(r.error))
  assert.ok((r.markdown ?? "").includes("앞 글"))
  assert.ok(partial(r))
})

test("깊이 상한 안 수식은 경고 없이 그대로(분수 10겹)", async () => {
  const open = "<m:f><m:num>".repeat(10), close = ("</m:num><m:den>" + MR("y") + "</m:den></m:f>").repeat(10)
  const r = await parse(await docx(P(`<m:oMath>${open}${MR("x")}${close}</m:oMath>`)))
  assert.equal(((r.markdown ?? "").match(/\\frac/g) ?? []).length, 10)
  assert.ok(!partial(r))
})

test("DOCX 문단 안 콘텐츠 컨트롤 6,000겹: 속 글까지 읽는다", async () => {
  const r = await parse(await docx(P(R("앞")) + P("<w:sdt><w:sdtContent>".repeat(6000) + R("속 글") + "</w:sdtContent></w:sdt>".repeat(6000)) + P(R("뒤 문단"))))
  assert.equal(r.success, true, String(r.error))
  const md = r.markdown ?? ""
  assert.ok(md.includes("속 글") && md.includes("뒤 문단"), md)
})

test("DOCX 하이퍼링크 5,000겹: 속 글까지 읽는다", async () => {
  const r = await parse(await docx(P(R("앞")) + P("<w:hyperlink>".repeat(5000) + R("속 글") + "</w:hyperlink>".repeat(5000)) + P(R("뒤 문단"))))
  assert.equal(r.success, true, String(r.error))
  const md = r.markdown ?? ""
  assert.ok(md.includes("속 글") && md.includes("뒤 문단"), md)
})

test("DOCX 윗주 2,000겹: 문서는 읽히고 깊이 상한을 알린다", async () => {
  let x = "<w:r><w:t>밑</w:t></w:r>"
  for (let i = 0; i < 2000; i++) x = `<w:r><w:ruby><w:rubyPr/><w:rt><w:r><w:t>위</w:t></w:r></w:rt><w:rubyBase>${x}</w:rubyBase></w:ruby></w:r>`
  const r = await parse(await docx(P(R("앞")) + P(x) + P(R("뒤 문단"))))
  assert.equal(r.success, true, String(r.error))
  assert.ok((r.markdown ?? "").includes("뒤 문단"))
  assert.ok(partial(r))
})

test("DOCX 윗주 두 겹은 본 글 그대로", async () => {
  const x = "<w:r><w:ruby><w:rt><w:r><w:t>위</w:t></w:r></w:rt><w:rubyBase><w:r><w:ruby><w:rt><w:r><w:t>위</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>밑글</w:t></w:r></w:rubyBase></w:ruby></w:r></w:rubyBase></w:ruby></w:r>"
  const r = await parse(await docx(P(x)))
  assert.equal(r.markdown?.trim(), "밑글")
  assert.ok(!partial(r))
})

const MANY_NODES = (n: number) => {
  let nodes = ""
  for (let i = 0; i < n; i++) nodes += `<dgm:pt modelId="${i}"><dgm:t><a:p><a:r><a:t>${i % 10}</a:t></a:r></a:p></dgm:t></dgm:pt>`
  return smartArtData(nodes, "")
}

test("DOCX SmartArt 노드 20만 개(charts): 펼침 인자로 문서 전체가 실패하지 않는다", async () => {
  const r = await parse(await docx(P(R("앞") + DOCX_SA_RUN) + P(R("뒤 문단")), DOCX_SA_REL, { "word/diagrams/data1.xml": MANY_NODES(200000) }), { charts: true })
  assert.equal(r.success, true, String(r.error))
  assert.equal(r.blocks?.filter(b => b.type === "list").length, 200000)
})

test("PPTX SmartArt 노드 20만 개(charts)도 같다", async () => {
  const frame = '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="d"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds r:dm="rId5"/></a:graphicData></a:graphic></p:graphicFrame>'
  const r = await parse(await pptx(frame, `<Relationship Id="rId5" Type="${REL}/diagramData" Target="../diagrams/data1.xml"/>`, { "ppt/diagrams/data1.xml": MANY_NODES(200000) }), { charts: true })
  assert.equal(r.success, true, String(r.error))
  assert.equal(r.blocks?.filter(b => b.type === "list").length, 200000)
})

test("PPTX 발표자 노트 문단 20만 개: 문서 전체가 실패하지 않는다", async () => {
  const r = await parse(await pptx(PSP("<a:p><a:r><a:t>슬라이드 글</a:t></a:r></a:p>"), `<Relationship Id="rId9" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide1.xml"/>`, {
    "ppt/notesSlides/notesSlide1.xml": PNOTES("<a:p><a:r><a:t>n</a:t></a:r></a:p>".repeat(200000)),
  }))
  assert.equal(r.success, true, String(r.error))
  assert.ok((r.markdown ?? "").includes("발표자 노트"))
})

test("XLSX 공유 문자열 si 안 8,000겹(DOM 길): 문서는 읽히고 글도 남는다", async () => {
  const sst = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><!-- c --><si><t>공유 글</t></si><si>${"<r>".repeat(8000)}<t>깊은 글</t>${"</r>".repeat(8000)}</si></sst>`
  const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row></sheetData></worksheet>`
  const r = await parse(await xlsx("", { "xl/sharedStrings.xml": sst, "xl/worksheets/sheet1.xml": sheet }))
  assert.equal(r.success, true, String(r.error))
  assert.ok((r.markdown ?? "").includes("깊은 글"))
})
