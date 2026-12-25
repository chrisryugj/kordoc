/** PPTX 개체(OLE) 틀의 미리보기 그림(p:oleObj > p:pic): 글을 읽지 못하는 개체도 화면의 그림은 낸다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parsePptx } from "../src/index.js"
import type { ParseOptions } from "../src/types.js"

const NS = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" `
  + `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"`
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const OLE_URI = "http://schemas.openxmlformats.org/presentationml/2006/ole"
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

const text = (t: string, y = 0) => `<p:sp><p:nvSpPr><p:cNvPr id="1" name="s"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>`
  + `<p:spPr><a:xfrm><a:off x="0" y="${y}"/><a:ext cx="100" cy="100"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp>`
const pic = (id: string) => `<p:pic><p:nvPicPr><p:cNvPr id="0" name=""/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${id}"/></p:blipFill><p:spPr/></p:pic>`
const ole = (inner: string) => `<p:oleObj name="문서" r:id="rIdO" imgW="1" imgH="1" progId="Word.Document.12"><p:embed/>${inner}</p:oleObj>`
/** PowerPoint 가 저장하는 꼴: Choice 는 그림 없는 개체(VML 용), Fallback 은 그림 든 개체 */
const saved = (id: string) => `<mc:AlternateContent><mc:Choice xmlns:v="urn:schemas-microsoft-com:vml" Requires="v">${ole("")}</mc:Choice><mc:Fallback>${ole(pic(id))}</mc:Fallback></mc:AlternateContent>`
const frame = (content: string, y = 0, descr = "") => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="개체 3"${descr ? ` descr="${descr}"` : ""}/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>`
  + `<p:xfrm><a:off x="0" y="${y}"/><a:ext cx="100" cy="100"/></p:xfrm><a:graphic><a:graphicData uri="${OLE_URI}">${content}</a:graphicData></a:graphic></p:graphicFrame>`

async function read(shapes: string, options?: ParseOptions) {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`)
  zip.file("ppt/presentation.xml", `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`)
  const rels = (body: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`
  zip.file("ppt/_rels/presentation.xml.rels", rels(`<Relationship Id="rId1" Type="${REL}/slide" Target="slides/slide1.xml"/>`))
  zip.file("ppt/slides/slide1.xml", `<p:sld ${NS}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`)
  zip.file("ppt/slides/_rels/slide1.xml.rels", rels(`<Relationship Id="rIdO" Type="${REL}/package" Target="../embeddings/doc1.docx"/><Relationship Id="rIdP" Type="${REL}/image" Target="../media/image1.png"/>`))
  zip.file("ppt/embeddings/doc1.docx", "x")
  zip.file("ppt/media/image1.png", PNG)
  const result = await parsePptx(await zip.generateAsync({ type: "arraybuffer" }), options)
  assert.ok(result.success)
  return result
}

describe("PPTX 개체 미리보기 그림", () => {
  for (const [name, content] of [["바로 든 개체", ole(pic("rIdP"))], ["PowerPoint 가 저장한 개체(mc:Fallback 에 그림)", saved("rIdP")]]) {
    it(`${name}: 제자리에 그림 한 번, 글을 읽지 않았다는 경고는 그대로`, async () => {
      const r = await read(text("앞 글") + frame(content) + text("뒤 글"))
      assert.deepEqual(r.blocks.map(b => [b.type, b.text]), [["paragraph", "앞 글"], ["image", "image_001.png"], ["paragraph", "뒤 글"]])
      assert.equal(r.blocks[1].pageNumber, 1)
      assert.deepEqual(r.images?.map(i => [i.filename, i.mimeType, i.data.length]), [["image_001.png", "image/png", PNG.length]])
      assert.deepEqual(r.warnings?.map(w => w.code), ["UNSUPPORTED_ELEMENT"])
    })
  }

  it("같은 그림을 두 개체가 쓰면 파일은 하나", async () => {
    const r = await read(frame(saved("rIdP")) + frame(saved("rIdP")))
    assert.equal(r.blocks.filter(b => b.type === "image").length, 2)
    assert.equal(r.images?.length, 1)
  })

  it("그림 설명(imageAlt)은 개체 틀에 적힌 것", async () => {
    const shapes = frame(saved("rIdP"), 0, "조직도 문서")
    assert.equal((await read(shapes, { imageAlt: true })).blocks[0].alt, "조직도 문서")
    assert.equal((await read(shapes)).blocks[0].alt, undefined)
  })

  it("화면 위치 순서(pptxOrder)에서도 개체 자리에 그림이 온다", async () => {
    const r = await read(text("아래", 2000) + frame(saved("rIdP"), 1000) + text("위", 0), { pptxOrder: "position" })
    assert.deepEqual(r.blocks.map(b => b.text), ["위", "image_001.png", "아래"])
  })

  it("그림 없는 개체·없는 관계는 종전처럼 경고만", async () => {
    for (const content of [ole(""), ole(pic("rIdNone"))]) {
      const r = await read(text("글") + frame(content))
      assert.deepEqual(r.blocks.map(b => b.type), ["paragraph"])
      assert.deepEqual(r.warnings?.map(w => w.code), ["UNSUPPORTED_ELEMENT"])
    }
  })
})
