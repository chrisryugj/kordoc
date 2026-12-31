/** PDF: 본문이 이름으로 가리키는 그림을 넘겨받은 바이트로 싣는다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { blocksToPdf, markdownToHwpx, markdownToPdf, parse, renderHtml, type IRBlock, type PrintOptions } from "../src/index.js"
import { findChromiumPath } from "../src/print/renderer.js"
import { blockImages } from "../src/print/images.js"

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
const URI = `data:image/png;base64,${PNG.toString("base64")}`
const body = (md: string, images?: PrintOptions["images"]): string => /<body>([\s\S]*)<\/body>/.exec(renderHtml(md, { images }))![1].trim()

describe("renderHtml 의 images", () => {
  it("주소를 키로 한 표와 parse() 의 images 를 다 받는다", () => {
    const want = `<p><img src="${URI}" alt="현장"></p>`
    assert.equal(body("![현장](사진 1.png)".replace(" ", "%20"), { "사진 1.png": PNG }), want)
    assert.equal(body("![현장](image_001.png)", [{ filename: "image_001.png", data: PNG }]), want)
    assert.equal(body("![현장](a.png)", { "a.png": new Uint8Array(PNG).buffer }), want)
  })

  it("HTML 표 칸의 그림과 CLI 가 적은 문서별 폴더의 그림도 싣는다", () => {
    const html = body('<table><tr><td><img src="images/a%20b/image_001.png" alt="image"></td></tr></table>\n\n![image](images/image_001.png)', { "image_001.png": PNG })
    assert.equal(html.split(URI).length - 1, 2, html)
  })

  it("주지 않은 그림, 그릴 수 없는 바이트, 다른 폴더의 같은 이름은 종전 그대로다", () => {
    assert.equal(body("![a](b.png)"), '<p><img src="b.png" alt="a"></p>')
    assert.equal(body("![a](b.png)", { "b.png": Buffer.from("<script>") }), '<p><img src="b.png" alt="a"></p>')
    assert.equal(body("![a](b.tif)", { "b.tif": Buffer.from([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0]) }), '<p><img src="b.tif" alt="a"></p>')
    assert.equal(body("![a](x/photo.png)", { "photo.png": PNG }), '<p><img src="x/photo.png" alt="a"></p>')
    assert.equal(body("![a](constructor)", {}), '<p><img src="constructor" alt="a"></p>')
  })

  it("형식은 이름이 아니라 바이트로 정하고 SVG·WebP 도 싣는다", () => {
    assert.ok(body("![a](b.jpg)", { "b.jpg": PNG }).includes("data:image/png;"))
    assert.ok(body("![a](b)", { b: Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>') }).includes("data:image/svg+xml;"))
    assert.ok(body("![a](b)", { b: Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1") }).includes("data:image/webp;"))
  })
})

describe("blocksToPdf 의 그림", () => {
  it("블록이 든 그림을 자식·표 칸·각주까지 모은다", () => {
    const image = (text: string): IRBlock => ({ type: "image", text, imageData: { data: PNG, mimeType: "image/png" } })
    const blocks: IRBlock[] = [image("1.png"), { type: "list", text: "가", children: [image("2.png")] }, { type: "paragraph", text: "나", footnoteBlocks: [image("3.png")] },
      { type: "table", table: { rows: 1, cols: 1, hasHeader: false, cells: [[{ text: "", colSpan: 1, rowSpan: 1, blocks: [image("4.png")] }]] } }, { type: "image", text: "바이트 없음.png" }]
    assert.deepEqual(Object.keys(blockImages(blocks)), ["1.png", "2.png", "3.png", "4.png"])
  })

  it("HWPX 를 읽어 만든 PDF 에 그림이 든다", { skip: !findChromiumPath() && !process.env.PUPPETEER_EXECUTABLE_PATH }, async () => {
    const parsed = await parse(await markdownToHwpx("글\n\n![현장](a.png)", { images: { "a.png": PNG } }))
    assert.ok(parsed.success)
    const { getDocument, OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs")
    const pictures = async (pdf: Buffer): Promise<number> => {
      const doc = await getDocument({ data: new Uint8Array(pdf), useSystemFonts: true }).promise
      try {
        return (await (await doc.getPage(1)).getOperatorList()).fnArray.filter(f => f === OPS.paintImageXObject).length
      } finally {
        await doc.destroy()
      }
    }
    assert.equal(await pictures(await blocksToPdf(parsed.blocks)), 1)
    assert.equal(await pictures(await markdownToPdf(parsed.markdown, { images: parsed.images })), 1)
  })
})
