/** PDF: 용지(pageSize)·방향(orientation)·여백(margin) 옵션이 프리셋의 @page 에 가려지지 않는다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markdownToPdf, renderHtml, type PrintOptions } from "../src/index.js"
import { findChromiumPath } from "../src/print/renderer.js"

/** 마지막에 적힌 @page 규칙이 이긴다 */
const lastPageRule = (options?: PrintOptions): string => renderHtml("글", options).match(/@page \{[^}]*\}/g)!.at(-1)!

describe("renderHtml 의 @page", () => {
  it("여백·방향·용지를 프리셋 뒤에 적는다", () => {
    assert.equal(lastPageRule({ margin: { top: 50, right: "1in", bottom: 0, left: "12.5mm" } }), "@page { margin: 50mm 1in 0mm 12.5mm; }")
    assert.equal(lastPageRule({ orientation: "landscape" }), "@page { size: A4 landscape; }")
    assert.equal(lastPageRule({ pageSize: "Letter", preset: "compact" }), "@page { size: Letter portrait; }")
  })

  it("옵션이 없으면 프리셋 그대로, extraCss 의 @page 는 옵션보다 뒤다", () => {
    assert.equal(lastPageRule(), "@page { size: A4; margin: 20mm; }")
    assert.equal(lastPageRule({ preset: "gov-formal" }), "@page { size: A4; margin: 25mm 20mm; }")
    assert.equal(lastPageRule({ orientation: "landscape", extraCss: "@page { size: A3; }" }), "@page { size: A3; }")
  })
})

describe("markdownToPdf 의 쪽", { skip: !findChromiumPath() && !process.env.PUPPETEER_EXECUTABLE_PATH }, () => {
  /** 만든 PDF 를 pdfjs 로 읽어 쪽 크기(pt)와 첫 글자의 왼쪽·위 자리를 잰다 */
  async function measure(options?: PrintOptions): Promise<{ w: number; h: number; left: number; top: number }> {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs")
    const doc = await getDocument({ data: new Uint8Array(await markdownToPdf("Hello", options)), useSystemFonts: true }).promise
    const page = await doc.getPage(1), [, , w, h] = page.view
    const item = (await page.getTextContent()).items.find(i => "str" in i && i.str.trim()) as { transform: number[] }
    await doc.destroy()
    return { w: Math.round(w), h: Math.round(h), left: item.transform[4], top: h - item.transform[5] }
  }

  it("여백만큼 글이 안으로 들어온다", async () => {
    const [narrow, wide] = [await measure({ margin: { top: 5, right: 5, bottom: 5, left: 5 } }), await measure({ margin: { top: 50, right: 50, bottom: 50, left: 50 } })]
    const mm = 72 / 25.4
    assert.ok(Math.abs(wide.left - narrow.left - 45 * mm) < 1, `왼쪽 ${narrow.left} → ${wide.left}`)
    assert.ok(Math.abs(wide.top - narrow.top - 45 * mm) < 1, `위쪽 ${narrow.top} → ${wide.top}`)
  })

  it("가로 방향과 Letter 용지로 나온다", async () => {
    const land = await measure({ orientation: "landscape" })
    assert.deepEqual([land.w, land.h], [842, 596])
    const [a4, letter] = [await measure(), await measure({ pageSize: "Letter" })]
    assert.deepEqual([letter.w, letter.h], [612, 792])
    assert.ok(Math.abs(letter.left - a4.left) < 1, "A4 로 짠 쪽을 줄여 담지 않는다")
  })
})
