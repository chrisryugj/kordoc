/**
 * 63차 리뷰: f32 를 넘는 수(10^40)를 TJ 간격·Tf·Tz·Tc 에 쓴 쪽이 통째로 사라지던 것("페이지 1 파싱 실패: hayro event alignment").
 * 엔진과 그림자 해석기가 같은 셈으로 같은 자리에 NaN 을 냈는데 NaN != NaN 이라 어긋남으로 봤다. 쪽의 다른 글은 읽어야 한다.
 * 행렬에 무한대가 섞여 자리가 NaN 이 된 글자는 쪽 밖으로 본다(읽기 순서를 흐트러뜨리지 않는다).
 * 되돌리지 않은 cm 10^40 뒤 글은 10^40 배 자리에 찍혀 보이지 않는 글이다: 읽지 않되 "OCR 이 필요합니다" 대신 쪽 밖에 찍혔다고 알린다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { FONT, HELLO, ab, build, failedPages, page, partial, stream } from "./review63-pdf-helpers.js"

const BIG = "1" + "0".repeat(40)
const one = (content: string) =>
  build(["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", page(), stream(Buffer.from(content)), FONT])

test("TJ 간격·Tf 에 10^40 이 있어도 쪽을 읽는다", async () => {
  for (const line of [`BT /F1 12 Tf 72 640 Td [(A) -${BIG} (B)] TJ ET`, `BT /F1 12 Tf 72 640 Td [(A) ${BIG} (B)] TJ ET`, `BT /F1 ${BIG} Tf 72 640 Td (A) Tj ET`]) {
    for (const pre of ["", "BT /F1 12 Tf 72 760 Td (Before line) Tj ET\n"]) {
      const r = await parse(ab(one(`${pre}${line}\n${HELLO}`)), { ocr: false })
      assert.ok(r.success, r.success ? "" : r.error)
      assert.deepEqual(failedPages(r), [], line)
      assert.match(r.markdown, /Hello world/, `${line}: ${JSON.stringify(r.markdown)}`)
      if (pre) assert.match(r.markdown, /Before line/)
    }
  }
})

test("Tz·Tc 10^40 은 같은 글 묶음의 뒷글자만 쪽 밖으로 보내고 쪽은 읽는다", async () => {
  for (const op of ["Tz", "Tc"]) {
    const r = await parse(ab(one(`BT /F1 12 Tf 72 760 Td (Before line) Tj ET\nBT /F1 12 Tf ${BIG} ${op} 72 640 Td (AB) Tj ET`)), { ocr: false })
    assert.ok(r.success, r.success ? "" : r.error)
    assert.deepEqual(failedPages(r), [], op)
    assert.match(r.markdown, /Before line/)
    assert.match(r.markdown, /\bA\b/)
  }
})

test("자리가 NaN 인 글자는 버리고 읽기 순서를 지킨다", async () => {
  // x 배율 ∞ 행렬에 x 이동 1 을 곱하면 이동이 ∞, 그 뒤 Td -1 에서 ∞ − ∞ = NaN
  const nan = "q 1e308 0 0 1 0 0 cm 1e308 0 0 1 0 0 cm 1 0 0 1 1 0 cm BT /F1 12 Tf -1 100 Td (NaNtext) Tj ET Q"
  const r = await parse(ab(one(`BT /F1 12 Tf 72 760 Td (First line) Tj ET\n${nan}\nBT /F1 12 Tf 72 700 Td (Last line) Tj ET`)), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.doesNotMatch(r.markdown, /NaNtext|N a N/)
  assert.ok(r.markdown.indexOf("First line") >= 0 && r.markdown.indexOf("First line") < r.markdown.indexOf("Last line"), JSON.stringify(r.markdown))
})

test("되돌리지 않은 cm 10^40 뒤 글은 쪽 밖에 찍혔다고 알린다(OCR 이 필요하다고 하지 않는다)", async () => {
  const r = await parse(ab(one(`${BIG} 0 0 ${BIG} 0 0 cm 0 0 m 1 1 l S\n${HELLO}`)), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.ok(partial(r, /쪽 밖에 찍은 쪽 1/), JSON.stringify(r.warnings))
  assert.ok(!(r.warnings ?? []).some(w => w.code === "NEEDS_OCR"), JSON.stringify(r.warnings))
  // q·Q 로 되돌리면 뒤 글은 제자리다
  const q = await parse(ab(one(`q ${BIG} 0 0 ${BIG} 0 0 cm 0 0 m 1 1 l S Q\n${HELLO}`)), { ocr: false })
  assert.ok(q.success)
  assert.match(q.markdown, /Hello world/)
})
