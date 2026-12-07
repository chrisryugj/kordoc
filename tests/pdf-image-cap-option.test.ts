/**
 * PDF 그림 추출 상한 옵션 (#294): maxImages·maxImageBytes 로 문서당 상한을 바꾸고,
 * 상한 경고에는 처음 닿은 쪽부터 마지막으로 생략한 쪽까지 범위를 적는다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"

/** 쪽마다 내용이 다른 24×24 RGB 그림 하나씩 (중복 억제에 걸리지 않게) */
function pdfWithImagePerPage(pages: number): Buffer {
  const objs: string[] = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
  const kids: number[] = []
  for (let p = 0; p < pages; p++) {
    const rgb = Buffer.alloc(24 * 24 * 3)
    for (let i = 0; i < 24 * 24; i++) rgb.set([(i * 7 + p * 40) & 255, (p * 60) & 255, (i + p * 13) & 255], i * 3)
    const content = `q 120 0 0 120 100 500 cm /I Do Q BT /F1 12 Tf 72 760 Td (page ${p + 1}) Tj ET`
    const base = objs.length + 1
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> /XObject << /I ${base + 2} 0 R >> >> /Contents ${base + 1} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      `<< /Type /XObject /Subtype /Image /Width 24 /Height 24 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${rgb.length} >>\nstream\n${rgb.toString("latin1")}\nendstream`,
    )
    kids.push(base)
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(" ")}] /Count ${pages} >>`
  let pdf = "%PDF-1.4\n"
  const offsets: number[] = []
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(pdf, "latin1")); pdf += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = Buffer.byteLength(pdf, "latin1")
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(pdf, "latin1")
}

const capWarnings = (r: { warnings?: { code?: string; message: string }[] }) =>
  (r.warnings ?? []).filter(w => w.code === "SKIPPED_IMAGE" && w.message.startsWith("이미지 추출 상한 도달"))

describe("PDF 그림 추출 상한 옵션 (#294)", () => {
  const pdf = pdfWithImagePerPage(5)

  it("기본 상한 안이면 모두 추출하고 상한 경고가 없다", async () => {
    const r = await parse(pdf, { ocr: false })
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.images?.length, 5)
    assert.deepEqual(capWarnings(r), [])
  })

  it("maxImages 를 넘는 쪽의 그림은 블록·바이트 모두 빠지고, 경고에 생략한 쪽 범위를 적는다", async () => {
    const r = await parse(pdf, { ocr: false, maxImages: 2 })
    assert.ok(r.success)
    if (!r.success) return
    assert.deepEqual(r.images?.map(i => i.filename), ["image_001.png", "image_002.png"])
    assert.ok(!r.markdown.includes("image_003"), r.markdown)
    const w = capWarnings(r)
    assert.equal(w.length, 1, JSON.stringify(r.warnings))
    assert.match(w[0].message, /\(2개\/128MB\): 3~5쪽 그림 생략/)
    assert.match(w[0].message, /maxImages/)
  })

  it("maxImageBytes 로 누적 바이트 상한을 바꾼다", async () => {
    const r = await parse(pdf, { ocr: false, maxImageBytes: 1 })
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.images?.length, 1)
    assert.match(capWarnings(r)[0]?.message ?? "", /: 2~5쪽 그림 생략/)
  })

  it("0·음수·NaN 은 무시하고 기본값을 쓴다", async () => {
    for (const bad of [0, -3, Number.NaN]) {
      const r = await parse(pdf, { ocr: false, maxImages: bad, maxImageBytes: bad })
      assert.ok(r.success)
      if (!r.success) return
      assert.equal(r.images?.length, 5, String(bad))
    }
  })
})
