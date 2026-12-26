import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { removeHeaderFooterBlocks } from "../src/pdf/block-detect.js"
import { selectionContextPages } from "../src/pdf/selection-context.js"
import type { IRBlock, ParseWarning } from "../src/types.js"
import { parsePdfDocument } from "../src/pdf/parser.js"

function pdf(pages: string[], extra: { resources?: string; annotation?: string; fonts?: string[] } = {}): ArrayBuffer {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
  const kids: string[] = []
  for (const text of pages) {
    const id = objects.length + 1
    kids.push(id + " 0 R")
    const fonts = extra.fonts?.[kids.length - 1] ?? ""
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R${fonts} >>${extra.resources ?? ""} >> /Contents ${id + 1} 0 R${extra.annotation ?? ""} >>`)
    objects.push("<< /Length " + text.length + " >>\nstream\n" + text + "\nendstream")
  }
  objects[1] = "<< /Type /Pages /Kids [" + kids.join(" ") + "] /Count " + pages.length + " >>"
  let data = "%PDF-1.4\n"
  const offsets: number[] = []
  for (let i = 0; i < objects.length; i++) {
    offsets.push(data.length)
    data += (i + 1) + " 0 obj\n" + objects[i] + "\nendobj\n"
  }
  const start = data.length
  data += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n"
  for (const offset of offsets) data += String(offset).padStart(10, "0") + " 00000 n \n"
  data += "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\nstartxref\n" + start + "\n%%EOF"
  return new TextEncoder().encode(data).buffer
}
const line = (text: string, y: number, size = 10, x = 72) => "BT /F1 " + size + " Tf " + x + " " + y + " Td (" + text + ") Tj ET"
const fixture = () => pdf(Array.from({ length: 7 }, (_, i) => [
  line(i % 2 ? "Even handbook" : "Odd handbook", 750, 8),
  line("Chapter " + (i + 1), 620, 14),
  line("Actual body content on page " + (i + 1) + ".", 580),
  line("Body content continues without losing a word.", 560),
  line((i + 1) + " |", 35, 8),
].join("\n")))

it("짧은 금액과 표식이 있는 쪽은 그대로 두고 이웃한 스캔만 OCR로 읽는다", async t => {
  if (!await import("sharp").catch(() => null)) { t.skip("sharp 미설치"); return }
  const cover = line("7002 USD", 710) + "\n/Artifact << /Subtype /Watermark >> BDC\n" + line("CONFIDENTIAL", 420, 36) + "\nEMC"
  const scan = "q 612 0 0 792 0 0 cm BI /W 1 /H 1 /CS /RGB /BPC 8 ID rgb EI Q"
  const calls: number[] = []
  const r = await parse(pdf([cover, scan]), { ocr: async (_, page) => { calls.push(page); return "Scanned body text" } })
  assert.ok(r.success)
  assert.deepEqual(calls, [2])
  assert.equal(r.markdown, "CONFIDENTIAL\n\n7002 USD\n\nScanned body text")
  assert.deepEqual(r.pageQuality?.map(q => [q.textChars, !!q.ocrApplied]), [[7, false], [0, true]])
})

it("PDF에서 선택한 빈 쪽은 남기고 건너뛴 쪽은 제외한다", async () => {
  const bytes = pdf([line("Cover", 580), line("Opening text.", 580), "", line("Skipped text.", 580), line("Closing text.", 580)])
  const result = await parse(bytes, { pages: [2, 3, 5], ocr: false, images: false })
  assert.ok(result.success && result.pages)
  assert.equal(result.pageCount, 5)
  assert.deepEqual(result.pages.map(p => p.pageNumber), [2, 3, 5])
  assert.match(result.pages[0].markdown, /Opening text/)
  assert.equal(result.pages[1].markdown, "")
  assert.match(result.pages[2].markdown, /Closing text/)
})

describe("PDF selected-page running header context", () => {
  it("removes repeated margins from a single selected page", async () => {
    const result = await parsePdfDocument(fixture(), { pages: "3", ocr: false, images: false })
    assert.doesNotMatch(result.markdown, /Odd handbook/)
    assert.ok(result.blocks.every(b => b.text !== "3 |"))
    assert.match(result.markdown, /Actual body content on page 3/)
    assert.ok(result.blocks.every(b => b.pageNumber === 3))
  })
  it("uses the nearest pages at the document edge", async () => {
    const result = await parsePdfDocument(fixture(), { pages: "1", ocr: false, images: false })
    // 문서 전체를 읽을 때처럼 머리글은 처음 나온 쪽에만 있다
    assert.match(result.markdown, /Odd handbook/)
    assert.doesNotMatch(result.markdown, /Even handbook/)
    assert.ok(result.blocks.every(b => b.text !== "1 |"))
    assert.match(result.markdown, /Chapter 1/)
  })
  it("retains margins when explicitly disabled", async () => {
    const result = await parsePdfDocument(fixture(), { pages: "3", removeHeaderFooter: false, ocr: false, images: false })
    assert.match(result.markdown, /Odd handbook/)
    assert.ok(result.blocks.some(b => b.text === "3 |"))
  })
  it("does not report context pages as parsed progress or page results", async () => {
    const progress: number[] = []
    const result = await parsePdfDocument(fixture(), { pages: "2,3", ocr: false, images: false, onProgress: e => progress.push(e) })
    assert.deepEqual(progress, [1, 2])
    assert.ok(result.blocks.every(b => b.pageNumber === 2 || b.pageNumber === 3))
    assert.equal(result.metadata.pageCount, 7)
    assert.deepEqual(result.blocks.filter(b => /handbook/.test(b.text ?? "")).map(b => `${b.pageNumber} ${b.text}`), ["2 Even handbook"])
    assert.ok(result.blocks.every(b => b.text !== "2 |" && b.text !== "3 |"))
  })
  it("keeps a unique margin title without repetition proof", async () => {
    const result = await parsePdfDocument(pdf([line("Unique title", 750, 14), line("Other title", 750, 14), line("Third title", 750, 14)]), { pages: "2", ocr: false, images: false })
    assert.match(result.markdown, /Other title/)
  })
})

const margin = (text: string, page: number, x = 72): IRBlock => ({ type: "paragraph", text, pageNumber: page,
  bbox: { page, x, y: 750, width: 70, height: 10 }, style: { fontSize: 10, fontName: "Body" } })

it("워터마크의 기호 글꼴도 본문과 같은 글자로 읽는다", async () => {
  const fonts = [" /Wing << /Type /Font /Subtype /Type1 /BaseFont /Wingdings /Encoding /WinAnsiEncoding >>"]
  const symbol = "BT /F1 20 Tf 120 410 Td (A) Tj /Wing 20 Tf <FC> Tj /F1 20 Tf (B) Tj ET"
  const page = "/Artifact << /Subtype /Watermark >> BDC " + symbol + " EMC " + line("Title", 620)
  const doc = await parsePdfDocument(pdf([page], { fonts }), { ocr: false })
  assert.equal(doc.blocks[0].text, "A✔B")
})

describe("반복된 반투명 사선과 직전 쪽의 본문", () => {
  const sparse = line("Invoice 123 - 6800 USD.", 620, 16)
  const crossed = (x = 225, y = 330) => [
    line("Account statement for the current month.", y + 40, 11, x - 35),
    line("Balance after the previous payment.", y + 65, 11, x - 35),
  ].join("\n")
  const label = (text = "SALES", x = 225, y = 330) =>
    `q /Fade gs BT /F1 56 Tf 0.707 0.707 -0.707 0.707 ${x} ${y} Tm (${text}) Tj ET Q`
  const seal = label()
  const resources = " /ExtGState << /Fade << /ca 0.25 >> >>"
  const fixture = (pages: string[]) => pdf(pages, { resources })
  const sample = (first: string, last: string) => fixture([first, sparse + "\n" + last])
  const read = (data: ArrayBuffer, pages?: string) => parsePdfDocument(data, { ocr: false, pages })
  const first = crossed() + "\n" + seal

  it("직전 쪽 두 줄을 가로지른 문구는 다음 쪽의 빈 곳에서도 첫 문단으로 분리한다", async () => {
    const bytes = sample(first, seal)
    const marked = sample(first, "/Artifact << /Subtype /Watermark >> BDC\n" + seal + "\nEMC")
    for (const pages of [undefined, "2"]) {
      const doc = await read(bytes, pages)
      assert.deepEqual(doc.blocks, (await read(marked, pages)).blocks)
      assert.equal(doc.pageQuality?.at(-1)?.textChars, "Invoice123-6800USD.SALES".length)
      if (pages) assert.ok(doc.blocks.every(b => b.pageNumber === 2))
    }
  })

  it("머리글을 남길 때도 선택한 쪽과 전체 문서에서 같은 사선을 분리한다", async () => {
    const bytes = sample(first, seal)
    for (const pages of [undefined, "2"]) {
      const doc = await parsePdfDocument(bytes, { ocr: false, removeHeaderFooter: false, pages })
      const texts = doc.blocks.filter(b => b.pageNumber === 2).map(b => b.text)
      assert.deepEqual(texts, ["SALES", "Invoice 123 - 6800 USD."])
    }
  })

  it("같은 문구가 다시 나와도 직전 쪽에서 독립적으로 겹침을 확인해야 한다", async () => {
    const blank = sparse + "\n" + seal
    const doc = await read(fixture([first, blank, blank]))
    assert.equal(doc.blocks.find(b => b.pageNumber === 2)?.text, "SALES")
    assert.notEqual(doc.blocks.find(b => b.pageNumber === 3)?.text, "SALES")
    assert.notEqual((await read(fixture([blank]))).blocks[0].text, "SALES")
  })

  it("글에 걸린 링크가 있을 때는 직전 쪽과 닮았어도 글과 주소를 그대로 둔다", async () => {
    const link = " /Annots [<< /Type /Annot /Subtype /Link /Rect [205 320 490 395] /A << /S /URI /URI (https://example.org/) >> >>]"
    const bytes = pdf([first, sparse + "\n" + seal], { resources, annotation: link })
    for (const pages of [undefined, "2"]) {
      const doc = await read(bytes, pages)
      assert.ok(doc.markdown.includes("[SALES](https://example.org/)"), doc.markdown)
    }
  })

  it("쪽마다 같은 자원 이름으로 직접 정의한 글꼴을 같은 글꼴 객체로 보지 않는다", async () => {
    const local = seal.replace("/F1", "/3_0")
    const fonts = ["Courier", "Courier-Bold"].map(name => ` /3_0 << /Type /Font /Subtype /Type1 /BaseFont /${name} >>`)
    for (const extra of [{ resources, fonts }, { resources }]) {
      const bytes = pdf([crossed() + "\n" + local, sparse + "\n" + local], extra)
      const doc = await read(bytes)
      assert.equal(doc.blocks[0].text, "SALES")
      assert.equal(doc.blocks.find(b => b.pageNumber === 2)?.text, "Invoice 123 - 6800 USD.")
    }
  })

  it("가린 문구와 여백 제목, 다른 문구나 위치는 이웃 쪽의 근거로 쓰지 않는다", async () => {
    for (const [base, next] of [
      [first + "\n1 g 170 325 220 210 re f", seal],
      [first, label("SEALS")],
      [first, label("SALES", 226)],
      [first, seal.replace("/Fade gs", "0.75 g")],
      [crossed(55) + "\n" + label("SALES", 55), label("SALES", 55)],
      [crossed(225, 55) + "\n" + label("SALES", 225, 55), label("SALES", 225, 55)],
      [[line("1200", 370, 11, 255), line("1440", 395, 11, 280), seal].join("\n"), seal],
      [[line("USD 1200", 370, 11, 255), line("USD 1440", 395, 11, 280), seal].join("\n"), seal],
      [sparse + "\n" + seal, seal],
    ]) {
      const bytes = sample(base, next)
      for (const pages of [undefined, "2"]) {
        const doc = await read(bytes, pages)
        assert.equal(doc.blocks.find(b => b.pageNumber === 2)?.text, "Invoice 123 - 6800 USD.", base + next)
      }
    }
  })
})

describe("bounded PDF margin context", () => {
  it("reads at most four pages on either side and excludes selected pages", () => {
    assert.deepEqual(selectionContextPages(new Set([10]), 1000), [6, 7, 8, 9, 11, 12, 13, 14])
    assert.deepEqual(selectionContextPages(new Set([1]), 3), [2, 3])
    assert.deepEqual(selectionContextPages(new Set([1, 2, 3]), 3), [])
  })
  it("removes only selected margin indices, leaving context immutable", () => {
    const blocks = [margin("Guide", 3)]
    const context = [margin("Guide", 2), margin("Guide", 4)]
    const before = JSON.stringify(context)
    const warnings: ParseWarning[] = []
    assert.deepEqual(removeHeaderFooterBlocks(blocks, new Map([[2, 792], [3, 792], [4, 792]]), warnings, undefined, false, context), [0])
    assert.equal(warnings.length, 1)
    assert.match(warnings[0].message, /^1개/)
    assert.equal(JSON.stringify(context), before)
  })
  it("retains a repeated attachment label sharing its line with the actual title", () => {
    const blocks = [margin("Appendix 3", 3), margin("Actual attachment title", 3, 150)]
    const context = [margin("Appendix 2", 2), margin("Appendix 4", 4)]
    assert.deepEqual(removeHeaderFooterBlocks(blocks, new Map([[2, 792], [3, 792], [4, 792]]), [], undefined, false, context), [])
  })
  it("keeps repeated source notes immediately below a table", () => {
    const note = (page: number): IRBlock => ({ ...margin("출처: Example", page), bbox: { page, x: 72, y: 35, width: 100, height: 10 } })
    const blocks: IRBlock[] = [{ type: "table", pageNumber: 3, bbox: { page: 3, x: 72, y: 50, width: 400, height: 100 } }, note(3)]
    assert.deepEqual(removeHeaderFooterBlocks(blocks, new Map([[2, 792], [3, 792], [4, 792]]), [], undefined, false, [note(2), note(4)]), [])
  })
})
