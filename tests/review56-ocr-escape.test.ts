/**
 * 56차 리뷰: OCR 글이 IR 이스케이프(리터럴 $ → \$, 글자 "<sub>" → \<sub>)를 거치지 않았다
 * (ocr/pdf-ocr.ts·ocr/image-ocr.ts 블록, pdf/parser.ts 는 OCR 블록에 stripScriptTags 만). 그림 "Price $10 ~ $20 only" 를 읽으면
 * 마크다운에 날 "$10 ~ $20" 이 나가 수식 렌더러가 "10 ~ " 를 수식으로 그렸다. PDF 텍스트층은 \$ 로 담는다.
 * 내장 OCR 은 블록을 짜기 전 아이템 글에(텍스트층과 같은 자리), 수식 OCR 이 넣은 $LaTeX$ 상자는 그대로 둔다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { parse } from "../src/index.js"
import { ocrItemsToBlocks } from "../src/ocr/pdf-ocr.js"
import { blocksToMarkdown } from "../src/table/builder.js"
import { tinyBmp, imagePdf } from "./fixtures/sdk-docs.js"

const require = createRequire(import.meta.url)
const toAB = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const rawDollar = (md: string) => /(?<!\\)\$10/.test(md)
const READ = "Price $10 ~ $20, tag <sub>x</sub>"

test("이미지 OcrProvider 글의 $ 와 <sub> 는 \\$·\\<sub> 로 담는다", async () => {
  const r = await parse(toAB(tinyBmp()), { ocr: async () => READ })
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(!rawDollar(r.markdown) && r.markdown.includes("\\$20") && r.markdown.includes("\\<sub>x\\</sub>"), r.markdown)
})

test("PDF OcrProvider(스캔 쪽) 글의 $ 와 <sub> 는 \\$·\\<sub> 로 담는다", async (t) => {
  let sharp: (input: Buffer) => { jpeg(): { toBuffer(): Promise<Buffer> } }
  try { sharp = require("sharp") } catch { t.skip("sharp 없음"); return }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="100%" height="100%" fill="white"/><rect x="40" y="60" width="300" height="60" fill="black"/></svg>`
  const pdf = imagePdf(await sharp(Buffer.from(svg)).jpeg().toBuffer(), 200, 100)
  const r = await parse(toAB(pdf), { ocr: async () => READ })
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.markdown.includes("Price"), `OCR 글 없음: ${r.markdown}`)
  assert.ok(!rawDollar(r.markdown) && r.markdown.includes("\\$20") && r.markdown.includes("\\<sub>x\\</sub>"), r.markdown)
})

test("내장 OCR 아이템 → 블록: 글은 이스케이프, 수식 OCR 상자($LaTeX$)는 그대로", () => {
  const items = [
    { text: "Price $10 ~ $20", x: 100, y: 100, w: 600, h: 40, confidence: 0.99 },
    { text: "$x^{2}$", x: 100, y: 200, w: 200, h: 40, confidence: 1, math: true as const },
  ]
  const md = blocksToMarkdown(ocrItemsToBlocks(items, 1, 400, 300, 2, undefined, false))
  assert.ok(!rawDollar(md) && md.includes("\\$20"), md)
  assert.ok(md.includes("$x^{2}$") && !md.includes("\\$x^{2}"), md)
})

test("내장 OCR 이미지 글의 리터럴 $ 는 \\$ 로 담는다(모델 캐시가 있을 때)", async (t) => {
  let sharp: (input: Buffer) => { png(): { toBuffer(): Promise<Buffer> } }
  try { sharp = require("sharp") } catch { t.skip("sharp 없음"); return }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="200"><rect width="100%" height="100%" fill="white"/><text x="40" y="120" font-size="64" font-family="sans-serif" fill="black">Price $10 ~ $20 only</text></svg>`
  const png = await sharp(Buffer.from(svg)).png().toBuffer()
  const r = await parse(new Uint8Array(png).buffer, { ocr: true })
  if (!r.success || !/Price/.test(r.markdown)) { t.skip(`OCR 못 돌림: ${r.success ? "글 없음" : r.error}`); return }
  assert.ok(!/(?<!\\)\$1/.test(r.markdown), r.markdown)
})
