/**
 * 57차 리뷰: PDF OCR 이 짧지만 멀쩡한 텍스트층을 덮어썼다(1쪽 "Hello" PDF 가 기본 parse 에서 OCR 이 읽은 "H" 로).
 * 텍스트층 글자가 멀쩡히 있는 쪽은 OCR 이 더 많이 읽었을 때만 OCR 글로 바꾼다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"

/** Helvetica 로 글 한 줄을 찍은 1쪽 PDF */
function textPdf(text: string): Uint8Array {
  const content = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ]
  let out = "%PDF-1.4\n"
  const offs: number[] = []
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, "0") + " 00000 n \n").join("")
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(out, "latin1"))
}

test("OCR 이 텍스트층보다 적게 읽은 쪽은 텍스트층을 둔다(\"Hello\" 가 \"H\" 로 바뀌지 않는다)", async () => {
  let calls = 0
  const r = await parse(textPdf("Hello"), { ocr: async () => { calls++; return "H" } })
  assert.ok(r.success)
  if (!r.success) return
  assert.equal(calls, 1)
  assert.ok(r.markdown.includes("Hello"), r.markdown)
  // OCR 을 돌렸고 텍스트층을 둔 것이라 "OCR 이 필요" 경고를 내지 않는다
  assert.ok(!r.warnings?.some(w => w.code === "NEEDS_OCR"), JSON.stringify(r.warnings))
})

test("OCR 이 텍스트층보다 많이 읽은 쪽(스캔 쪽의 짧은 글 조각)은 종전처럼 OCR 글로 바꾼다", async () => {
  const r = await parse(textPdf("p. 3"), { ocr: async () => "스캔한 쪽 본문을 OCR 이 읽었다" })
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.markdown.includes("스캔한 쪽 본문"), r.markdown)
})

test("기본 parse(내장 모델이 있으면 자동 OCR)도 \"Hello\" 를 그대로 낸다", async () => {
  const r = await parse(textPdf("Hello"))
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.markdown.includes("Hello"), r.markdown)
})
