/**
 * 63차 리뷰: 잘못된 경로 연산자(피연산자 수가 틀린 `0 0 m 1 l S`, 수가 아닌 `1.5.5`, 지수 표기 `1e4`) 하나에서 엔진이 내용 스트림 해석을 끝내
 * 그 뒤 쪽 글이 말없이 사라지던 것. 엔진(rust/hayro-pdf/vendor/hayro-syntax content)이 그 연산자만 건너뛰고 끝까지 읽는다. 지수 표기 수는 수로 읽는다.
 * 그 밖에 읽을 수 없는 피연산자·연산자(닫히지 않은 글, 피연산자 수 상한 초과)에서 멈추면 쪽마다 알린다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { deflateSync } from "node:zlib"
import { parse } from "../src/index.js"
import { FONT, HELLO, ab, build, page, partial, stream } from "./review63-pdf-helpers.js"

const BEFORE = "BT /F1 12 Tf 72 760 Td (Before line) Tj ET\n"
const one = (content: string) =>
  build(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", page(), stream(deflateSync(Buffer.from(content)), ["FlateDecode"]), FONT])

test("잘못된 경로 연산자 뒤 글을 읽는다(앞에 글이 있어도 없어도)", async () => {
  for (const bad of ["0 0 m 1 l S", "0 0 m 1.5.5 0 l S", "0 0 m 1e4 0 l S", "0 0 1e40 10 re f", "1 2 3 re f"]) {
    for (const pre of ["", BEFORE]) {
      const r = await parse(ab(one(`${pre}${bad}\n${HELLO}`)), { ocr: false })
      assert.ok(r.success, r.success ? "" : r.error)
      assert.match(r.markdown, /Hello world/, `${JSON.stringify(pre + bad)}: ${JSON.stringify(r.markdown)}`)
      if (pre) assert.match(r.markdown, /Before line/)
      assert.ok(!partial(r, /읽을 수 없는/), JSON.stringify(r.warnings))
    }
  }
})

test("폼 안의 잘못된 경로 연산자도 그 연산자만 건너뛴다", async () => {
  const form = stream(Buffer.from(`0 0 m 1 l S\nBT /F1 12 Tf 72 700 Td (Inside form) Tj ET`), [], "/Type /XObject /Subtype /Form /BBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >>")
  const b = build(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> /XObject << /X1 6 0 R >> >> /Contents 4 0 R >>`,
    stream(Buffer.from(`/X1 Do\n${HELLO}`)), FONT, form])
  const r = await parse(ab(b), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Inside form/)
  assert.match(r.markdown, /Hello world/)
})

test("지수 표기 TJ 간격(-1e30) 뒤 글을 읽는다", async () => {
  const r = await parse(ab(one(`BT /F1 12 Tf 72 640 Td [(A) -1e30 (B)] TJ ET\n${HELLO}`)), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
  assert.match(r.markdown, /\bA\b/)
})

test("읽을 수 없는 피연산자·연산자에서 내용 스트림이 끝나면 쪽마다 알린다", async () => {
  // 짝 없는 닫는 구분자(`) q Q`, `] TJ`)는 엔진이 건너뛰고 끝까지 읽는다: r87-hayro-upstream.test.ts
  for (const bad of ["BT (unbalanced Tj ET", `${Array.from({ length: 40 }, (_, i) => i).join(" ")} m`]) {
    const r = await parse(ab(one(`${BEFORE}${bad}\n${HELLO}`)), { ocr: false })
    assert.ok(r.success, r.success ? "" : r.error)
    assert.match(r.markdown, /Before line/)
    assert.ok((r.warnings ?? []).some(w => w.code === "PARTIAL_PARSE" && w.page === 1 && /읽을 수 없는/.test(w.message)), `${bad}: ${JSON.stringify(r.warnings)}`)
  }
})
