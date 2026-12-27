/**
 * PPTX 발표자 노트: 수식(a14:m)처럼 새 기능이 든 노트 개체 틀은 mc:AlternateContent 로 감싸 저장한다(ECMA-376 3부 §9.3). 슬라이드는 Choice 쪽을
 * 읽었지만 노트는 p:spTree 바로 아래 p:sp 만 보아 그 쪽 노트가 경고 없이 통째로 빠졌다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const NS = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"`
const sp = (type: string, paras: string) => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="s"/><p:cNvSpPr/><p:nvPr><p:ph type="${type}" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>${paras}</p:txBody></p:sp>`
const para = (inner: string) => `<a:p>${inner}</a:p>`
const run = (t: string) => `<a:r><a:t>${t}</a:t></a:r>`
const EQUATION = `<a14:m><m:oMath><m:r><m:t>E=m</m:t></m:r></m:oMath></a14:m>`
const alternate = (choice: string, fallback: string) => `<mc:AlternateContent><mc:Choice Requires="a14">${choice}</mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`
const tree = (root: string, shapes: string) => `<p:${root} ${NS}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:${root}>`
const rels = (...items: Array<[string, string]>) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${type}" Target="${target}"/>`).join("")}</Relationships>`

async function note(shapes: string): Promise<string | undefined> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`)
  zip.file("ppt/presentation.xml", `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`)
  zip.file("ppt/_rels/presentation.xml.rels", rels(["slide", "slides/slide1.xml"]))
  zip.file("ppt/slides/slide1.xml", tree("sld", sp("title", para(run("제목")))))
  zip.file("ppt/slides/_rels/slide1.xml.rels", rels(["notesSlide", "../notesSlides/notesSlide1.xml"]))
  zip.file("ppt/notesSlides/notesSlide1.xml", tree("notes", shapes))
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  if (!r.success) assert.fail(r.error)
  return r.blocks.find(b => b.quote)?.text
}

test("mc:AlternateContent 로 감싼 노트는 Choice 쪽 글과 수식을 낸다", async () => {
  const choice = sp("body", para(run("공식은 ") + EQUATION) + para(run("꼭 설명")))
  const got = await note(sp("sldImg", "") + alternate(choice, sp("body", para(run("대신 보이는 글")))))
  assert.match(got ?? "", /^발표자 노트: 공식은 \$E=m\$\n\n꼭 설명$/)
})

test("감싼 도형과 그냥 놓인 도형이 섞여도 놓인 차례대로, 쪽 번호·날짜 개체 틀은 뺀다", async () => {
  const got = await note(alternate(sp("body", para(run("가"))), "") + sp("body", para(run("나"))) + alternate(sp("sldNum", para(run("7"))), ""))
  assert.equal(got, "발표자 노트: 가\n\n나")
})
