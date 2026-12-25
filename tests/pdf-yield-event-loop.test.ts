/**
 * PDF 파싱이 쪽 사이에서 이벤트 루프에 차례를 넘기는지. 쪽 처리는 대부분 동기라, 넘기지 않으면 200쪽 문서 하나가 같은 프로세스의
 * 다른 요청·헬스체크를 몇 초(CPU 가 적은 서버에선 수십 초) 막는다(2026-12-03 MCP 서버가 응답 없음으로 강제 재시작).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"

/** 쪽마다 글 줄과 괘선이 있는 여러 쪽 PDF */
function multiPagePdf(pages: number, lines: number): ArrayBuffer {
  const objects: string[] = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
  const kids: string[] = []
  for (let p = 0; p < pages; p++) {
    let s = "BT /F1 10 Tf\n"
    for (let l = 0; l < lines; l++) s += `1 0 0 1 72 ${740 - l * 16} Tm (Page ${p + 1} line ${l + 1} item ${(p * lines + l) % 97}) Tj\n`
    s += "ET\n"
    for (let l = 0; l <= lines; l += 4) s += `70 ${752 - l * 16} m 540 ${752 - l * 16} l S\n`
    const contentId = objects.length + 2, pageId = objects.length + 1
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`)
    objects.push(`<< /Length ${s.length} >>\nstream\n${s}\nendstream`)
    kids.push(`${pageId} 0 R`)
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages} >>`
  let pdf = "%PDF-1.4\n"
  const offsets: number[] = []
  for (let i = 0; i < objects.length; i++) { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n` }
  const xrefPos = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) pdf += String(o).padStart(10, "0") + " 00000 n \n"
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`
  const buf = Buffer.from(pdf, "latin1")
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

test("여러 쪽 PDF 를 파싱하는 동안에도 타이머가 돈다", async () => {
  const pdf = multiPagePdf(150, 40)
  let took = 0, maxGap = Infinity
  // 다른 시험과 함께 돌면 프로세스가 멈춰 있던 시간도 멈춤으로 들어온다: 다섯 번까지 실행한다(넘기지 않는 코드면 늘 멈춤 = 파싱 시간이다)
  for (let k = 0; k < 5 && maxGap >= (took >= 400 ? took / 2 : 300); k++) {
    let last = Date.now()
    maxGap = 0
    const iv = setInterval(() => { const n = Date.now(); maxGap = Math.max(maxGap, n - last); last = n }, 10)
    const t0 = Date.now()
    const r = await parse(pdf, { ocr: false })
    took = Date.now() - t0
    clearInterval(iv)
    maxGap = Math.max(maxGap, Date.now() - last)
    assert.ok(r.success)
    assert.equal(r.metadata?.pageCount, 150)
  }
  // 파싱이 충분히 길 때만 의미가 있다: 쪽 사이에 넘기면 가장 긴 멈춤은 쪽 하나 몇 개 분량이다
  if (took >= 400) assert.ok(maxGap < took / 2, `가장 긴 멈춤 ${maxGap}ms / 파싱 ${took}ms`)
  else assert.ok(maxGap < 300, `가장 긴 멈춤 ${maxGap}ms / 파싱 ${took}ms`)
})
