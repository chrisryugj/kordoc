/**
 * 55차 리뷰: 형식별 공개 함수(parseHwpx·parseHwp 등)는 parse() 가 결과에 거는 후처리 옵션을 보지 않으면서 옵션 충돌도 거절하지 않았다
 * (htmlTables 와 tableFormat 을 함께 줘도 성공). 후처리는 parse() 전용으로 문서에 적고, 충돌·틀린 OCR 옵션 값은 parse() 와 같은 규칙으로 거절한다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse, parseImage, parseHwp3, parseHwpx, parseHwp, parsePdf, parseXlsx, parseXls, parseDocx, parsePptx, parseOdt, parseHwpml, markdownToHwpx } from "../src/index.js"
import type { ParseOptions, ParseResult } from "../src/types.js"

const FNS: Array<[string, (b: ArrayBuffer, o?: ParseOptions) => Promise<ParseResult>]> = [
  ["image", parseImage], ["hwp3", parseHwp3], ["hwpx", parseHwpx], ["hwp", parseHwp], ["pdf", parsePdf], ["xlsx", parseXlsx],
  ["xls", parseXls], ["docx", parseDocx], ["pptx", parsePptx], ["odt", parseOdt], ["hwpml", parseHwpml],
]

test("형식별 함수: htmlTables 와 tableFormat 을 함께 주면 parse() 와 같은 문구로 거절한다", async () => {
  const opts: ParseOptions = { htmlTables: true, tableFormat: "gfm" }
  const viaParse = await parse(Buffer.from(await markdownToHwpx("# 제목\n")), opts)
  assert.ok(!viaParse.success)
  for (const [type, fn] of FNS) {
    const r = await fn(new ArrayBuffer(16), opts)
    assert.ok(!r.success, `${type} 가 성공했다`)
    assert.equal(r.fileType, type)
    assert.equal(r.error, viaParse.error, type)
  }
})

test("형식별 함수: 틀린 OCR 옵션 값도 parse() 와 같이 거절한다", async () => {
  const opts = { ocrLineCandidates: 9 } as ParseOptions
  const viaParse = await parse(Buffer.from(await markdownToHwpx("# 제목\n")), opts)
  assert.ok(!viaParse.success)
  for (const [type, fn] of FNS) {
    const r = await fn(new ArrayBuffer(16), opts)
    assert.ok(!r.success && r.error === viaParse.error, `${type}: ${JSON.stringify(r).slice(0, 120)}`)
  }
})

test("형식별 함수: 충돌 없는 옵션은 종전대로 읽는다", async () => {
  const buf = Buffer.from(await markdownToHwpx("# 제목\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |\n"))
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
  const r = await parseHwpx(ab, { tableFormat: "gfm" })
  assert.ok(r.success && /\| 가 \| 나 \|/.test(r.markdown), JSON.stringify(r).slice(0, 200))
})
