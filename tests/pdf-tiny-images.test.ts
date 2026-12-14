/**
 * 작은 그림이 많은 쪽 — 엔진은 그림 하나를 물으면 그 쪽을 다시 해석하고 그 일이 문서 상한에 쌓인다. 작은 그림을 미리 디코딩하지 않으면
 * 그림마다 쪽을 다시 해석해, 지도 쪽 하나 뒤의 쪽들이 상한에 걸려 통째로 빠졌다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { deflateSync } from "node:zlib"
import { parse } from "../src/index.js"
import { FONT, ab, build, stream } from "./review63-pdf-helpers.js"

/** 선 12,000개와 서로 다른 4×4 그림 3,000개가 든 쪽, 그 뒤 글 한 줄짜리 쪽 셋 */
function mapPdf(): Buffer {
  let c = "BT /F1 12 Tf 72 720 Td (map page) Tj ET\n"
  for (let i = 0; i < 12_000; i++) c += `${(i * 37) % 595} ${(i * 53) % 842} m ${(i * 71) % 595} ${(i * 29) % 842} l S\n`
  for (let i = 0; i < 3_000; i++) {
    const px = Buffer.alloc(48, i & 255); px.writeUInt16LE(i, 0)
    c += `q 4 0 0 4 ${(i * 13) % 590} ${(i * 17) % 830} cm BI /W 4 /H 4 /CS /RGB /BPC 8 /F /AHx ID ${px.toString("hex")}>\nEI Q\n`
  }
  const pg = (contents: number) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contents} 0 R >>`
  const line = (n: number) => stream(Buffer.from(`BT /F1 12 Tf 72 720 Td (after the map ${n}) Tj ET\n`))
  return build(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R 10 0 R] /Count 4 >>", FONT,
    pg(5), stream(Buffer.from(c)), pg(7), line(1), pg(9), line(2), pg(11), line(3)])
}

for (const images of [true, false]) {
  test(`작은 그림 3,000개 든 쪽 뒤의 쪽도 읽는다 (images: ${images})`, async () => {
    const r = await parse(ab(mapPdf()), { ocr: false, images })
    assert.ok(r.success)
    for (const n of [1, 2, 3]) assert.match(r.markdown, new RegExp(`after the map ${n}`))
    assert.ok(!r.warnings?.some(w => w.code === "PARTIAL_PARSE"), JSON.stringify(r.warnings))
  })
}

test("그림 바이트가 같고 /Mask 만 다른 두 그림은 images:false 에서도 다른 그림이다", async () => {
  const px = Buffer.alloc(32 * 32 * 3, 90)
  const image = (mask: string) => stream(px, [], `/Type /XObject /Subtype /Image /Width 32 /Height 32 /ColorSpace /DeviceRGB /BitsPerComponent 8 ${mask}`)
  const mask = (fill: number) => stream(Buffer.alloc(8 * 64, fill), [], "/Type /XObject /Subtype /Image /Width 64 /Height 64 /ImageMask true /BitsPerComponent 1")
  const b = ab(build(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> /XObject << /A 6 0 R /B 7 0 R >> >> /Contents 4 0 R >>",
    stream(Buffer.from("BT /F1 12 Tf 72 720 Td (two pictures) Tj ET\nq 90 0 0 90 72 560 cm /A Do Q\nq 90 0 0 90 72 400 cm /B Do Q\n")), FONT,
    image("/Mask 8 0 R"), image("/Mask 9 0 R"), mask(0x0f), mask(0x33)]))
  const on = await parse(b.slice(0), { ocr: false }), off = await parse(b.slice(0), { ocr: false, images: false })
  assert.ok(on.success && off.success)
  assert.equal((on.markdown.match(/!\[/g) ?? []).length, 2)
  assert.equal(off.markdown, on.markdown)
})

test("한 쪽 그림의 화소가 엔진이 쥐는 상한(128MB)을 넘어도 그림이 빠지지 않고, 되풀이해 읽어도 같다", async () => {
  // 둘째(73MB)는 첫 해석에서 상한에 걸려 건너뛴다. 그 그림을 물을 때 자리를 내려고 아직 묻지 않은 뒤 그림들을 놓는데, 놓은 그림을
  // 못 그린 그림으로 적어 빠졌다
  const sides = [3500, 4950, 3000, 3000, 3000], N = sides.length
  const pics = sides.map((side, i) => stream(deflateSync(Buffer.alloc(side * side * 3, 40 + i * 30), { level: 1 }), ["FlateDecode"],
    `/Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceRGB /BitsPerComponent 8`))
  const draw = pics.map((_, i) => `q 90 0 0 90 ${72 + (i % 3) * 120} ${560 - Math.floor(i / 3) * 120} cm /I${i} Do Q\n`).join("")
  const b = ab(build(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> /XObject << ${pics.map((_, i) => `/I${i} ${6 + i} 0 R`).join(" ")} >> >> /Contents 4 0 R >>`,
    stream(Buffer.from("BT /F1 12 Tf 72 720 Td (five pictures) Tj ET\n" + draw)), FONT, ...pics]))
  const seen = new Set<string>()
  for (let k = 0; k < 4; k++) {
    const r = await parse(b.slice(0), { ocr: false })
    assert.ok(r.success)
    assert.equal(r.images?.length, N, `${k + 1}번째`)
    seen.add(r.markdown)
  }
  assert.equal(seen.size, 1)
})
