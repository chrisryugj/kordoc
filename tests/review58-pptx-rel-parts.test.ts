/**
 * 58차 리뷰: 메모·노트·레이아웃·차트·작성자 관계가 압축 해제 사전 검사에서 빠지는 파트(ppt/embeddings/*, ppt/media/*.bin,
 * images:false 면 ppt/media/*)를 가리켜도 풀었다(526KB PPTX 가 512MB). 그림·개체 폴더 파트는 XML 로 읽지 않는다.
 * 한 차트 파트를 그래픽 틀 여럿이 가리키면 틀마다 다시 풀던 것도 한 번만
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { NS, REL, pptx, pptxOf, shape, slide } from "./review58-pptx.js"

const body = (text: string) => shape(2, `<a:p><a:r><a:t>${text}</a:t></a:r></a:p>`)
const ok = async (buf: ArrayBuffer, opts = {}) => {
  const r = await parse(buf, opts)
  assert.ok(r.success)
  if (!r.success) throw new Error("실패")
  return r
}

test("메모 관계가 ppt/embeddings/*.bin 을 가리키면 읽지 않는다", async () => {
  const r = await ok(await pptx(slide(body("본문")), `<Relationship Id="rIdC" Type="${REL}/comments" Target="../embeddings/oleObject1.bin"/>`,
    { "ppt/embeddings/oleObject1.bin": `<p:cmLst ${NS}><p:cm authorId="0"><p:text>사전 검사 밖 파트의 글</p:text></p:cm></p:cmLst>` }))
  assert.ok(!(r.memos ?? []).some(m => m.text.includes("사전 검사 밖")))
  assert.ok(r.warnings?.some(w => w.message.includes("ppt/embeddings/oleObject1.bin")))
})

const NOTES = (text: string) => `<p:notes ${NS}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="n"/><p:cNvSpPr/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`

test("발표자 노트 관계가 ppt/embeddings·ppt/media/*.bin 을 가리키면 읽지 않는다", async () => {
  for (const target of ["embeddings/n.bin", "media/n.bin"]) {
    const r = await ok(await pptx(slide(""), `<Relationship Id="rIdN" Type="${REL}/notesSlide" Target="../${target}"/>`, { [`ppt/${target}`]: NOTES("사전 검사 밖 노트") }))
    assert.ok(!r.markdown.includes("사전 검사 밖 노트"), target)
  }
})

test("images:false 면 ppt/media/* 도 사전 검사 밖이라 노트로 읽지 않는다. 노트 폴더의 노트는 그대로", async () => {
  const media = await ok(await pptx(slide(""), `<Relationship Id="rIdN" Type="${REL}/notesSlide" Target="../media/image1.png"/>`, { "ppt/media/image1.png": NOTES("그림 폴더 노트") }), { images: false })
  assert.ok(!media.markdown.includes("그림 폴더 노트"))
  const normal = await ok(await pptx(slide(""), `<Relationship Id="rIdN" Type="${REL}/notesSlide" Target="../notesSlides/notesSlide1.xml"/>`, { "ppt/notesSlides/notesSlide1.xml": NOTES("보통 노트") }), { images: false })
  assert.match(normal.markdown, /발표자 노트: 보통 노트/)
})

test("슬라이드·작성자·차트·레이아웃 관계도 그림·개체 폴더를 읽지 않는다", async () => {
  // 발표 관계의 슬라이드가 ppt/embeddings 를 가리킴
  const zipSlide = await pptxOf([[slide(body("첫 장"))]], { "ppt/embeddings/s.bin": slide(body("개체 폴더 슬라이드")) },
    `<Relationship Id="rIdX" Type="${REL}/slide" Target="embeddings/s.bin"/>`)
  // pptxOf 의 sldIdLst 에는 rIdX 가 없으니 발표 XML 을 바꾼 사본으로
  const JSZip = (await import("jszip")).default
  const z = await JSZip.loadAsync(zipSlide)
  z.file("ppt/presentation.xml", `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rIdX"/></p:sldIdLst></p:presentation>`)
  const r1 = await ok(await z.generateAsync({ type: "arraybuffer" }))
  assert.ok(!r1.markdown.includes("개체 폴더 슬라이드"))
  assert.match(r1.markdown, /첫 장/)

  // 작성자 관계
  const authors = `<Relationship Id="rIdA" Type="${REL}/commentAuthors" Target="embeddings/a.bin"/>`
  const r2 = await ok(await pptxOf([[slide(shape(2, "<a:p><a:r><a:t>제목</a:t></a:r></a:p>", "title")), `<Relationship Id="rIdC" Type="${REL}/comments" Target="../comments/comment1.xml"/>`]], {
    "ppt/comments/comment1.xml": `<p:cmLst ${NS}><p:cm authorId="0"><p:text>메모</p:text></p:cm></p:cmLst>`,
    "ppt/embeddings/a.bin": `<p:cmAuthorLst ${NS}><p:cmAuthor id="0" name="개체 폴더 작성자"/></p:cmAuthorLst>`,
  }, authors))
  assert.equal(r2.memos?.length, 1)
  assert.equal(r2.memos![0].author, undefined)

  // 차트 관계 (charts 옵션)
  const frame = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="c"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="10" cy="10"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rIdG"/></a:graphicData></a:graphic></p:graphicFrame>`
  const chart = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:tx><c:v>개체폴더계열</c:v></c:tx><c:cat><c:strLit><c:ptCount val="1"/><c:pt idx="0"><c:v>가</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:ptCount val="1"/><c:pt idx="0"><c:v>1</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`
  const r3 = await ok(await pptx(slide(frame), `<Relationship Id="rIdG" Type="${REL}/chart" Target="../embeddings/chart.bin"/>`, { "ppt/embeddings/chart.bin": chart }), { charts: true })
  assert.ok(!r3.markdown.includes("개체폴더계열"))
  // 차트 폴더의 같은 차트를 틀 둘이 가리키면 둘 다 낸다(한 번만 풀어 다시 씀)
  const r4 = await ok(await pptx(slide(frame + frame.replace('id="4"', 'id="5"')), `<Relationship Id="rIdG" Type="${REL}/chart" Target="../charts/chart1.xml"/>`, { "ppt/charts/chart1.xml": chart }), { charts: true })
  assert.equal(r4.blocks.filter(b => b.type === "table").length, 2, r4.markdown)
  assert.equal(r4.markdown.split("개체폴더계열").length - 1, 2)

  // 레이아웃 관계 (pptxOrder position 이 개체 틀 자리를 물려받을 때)
  const ph = (id: number, type: string, text: string) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="p${id}"/><p:cNvSpPr/><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`
  const layoutXml = `<p:sldLayout ${NS}><p:cSld><p:spTree>${ph(2, "body", "")}</p:spTree></p:cSld></p:sldLayout>`
  const r5 = await ok(await pptx(slide(ph(3, "body", "가") + body("나")), `<Relationship Id="rIdL" Type="${REL}/slideLayout" Target="../embeddings/l.bin"/>`, { "ppt/embeddings/l.bin": layoutXml }), { pptxOrder: "position" })
  assert.ok(r5.warnings?.some(w => w.message.includes("ppt/embeddings/l.bin")))
})
