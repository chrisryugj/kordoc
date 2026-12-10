/**
 * 57차 리뷰: PDF ToUnicode 가 글리프 하나를 아주 긴 글로 매기면 출력·메모리가 글리프 수 × 매긴 글 길이로 커졌다.
 * 시험 크기는 고치기 전 코드에서도 수백 MB 안에서 끝나도록 작게 잡았다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { deflateSync } from "node:zlib"
import { parse } from "../src/index.js"

/** Type0(Identity-H) 글꼴: ToUnicode 가 코드 0001 을 dst(UTF-16BE 16진)로 매기고, 본문 Tj 하나에 그 글리프 glyphs 개 */
function mappedPdf(glyphs: number, dst: string): Buffer {
  const objs: Buffer[] = []
  const add = (b: string | Buffer) => { objs.push(Buffer.isBuffer(b) ? b : Buffer.from(b, "latin1")); return objs.length }
  const stream = (data: string) => { const d = deflateSync(Buffer.from(data, "latin1")); return Buffer.concat([Buffer.from(`<< /Length ${d.length} /Filter /FlateDecode >>\nstream\n`), d, Buffer.from("\nendstream")]) }
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def 1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfchar <0001> <${dst}> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end`
  const tu = add(stream(cmap))
  const desc = add("<< /Type /FontDescriptor /FontName /X /Flags 4 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>")
  const cid = add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /X /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${desc} 0 R /DW 10 >>`)
  const font = add(`<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${tu} 0 R >>`)
  const cont = add(stream("BT /F1 1 Tf 10 700 Td <" + "0001".repeat(glyphs) + "> Tj ET"))
  const page = add(`<< /Type /Page /Parent ${objs.length + 2} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${cont} 0 R >>`)
  const pages = add(`<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`)
  const cat = add(`<< /Type /Catalog /Pages ${pages} 0 R >>`)
  const parts = [Buffer.from("%PDF-1.7\n")]
  const offs: number[] = []
  let pos = parts[0].length
  objs.forEach((b, i) => { offs.push(pos); const c = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), b, Buffer.from("\nendobj\n")]); parts.push(c); pos += c.length })
  parts.push(Buffer.from("xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n" + offs.map(o => String(o).padStart(10, "0") + " 00000 n \n").join("") + `trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R >>\nstartxref\n${pos}\n%%EOF\n`))
  return Buffer.concat(parts)
}

test("ToUnicode 가 글리프 하나를 200자로 매긴 1KB PDF: 글리프마다 앞 32자만 내고 PARTIAL_PARSE 로 알린다", async () => {
  const pdf = mappedPdf(2000, "AC00".repeat(200))
  assert.ok(pdf.length < 2000)
  const r = await parse(new Uint8Array(pdf), { ocr: false })
  assert.ok(r.success)
  if (!r.success) return
  // 고치기 전: 40만 자(글리프 2,000 × 200자). 글리프 2만 개 × 1만 자면 1.4KB PDF 가 4초 만에 RSS 3GB 를 넘었다
  assert.ok(r.markdown.length <= 2000 * 32 + 1000, `마크다운 ${r.markdown.length}자`)
  assert.ok(r.markdown.includes("가".repeat(32)))
  assert.ok(r.warnings?.some(w => w.code === "PARTIAL_PARSE" && /ToUnicode/.test(w.message)), JSON.stringify(r.warnings))
})

test("ToUnicode 가 글리프 하나를 몇 글자(합자)로 매긴 PDF 는 그대로 읽고 경고하지 않는다", async () => {
  // "ffi" — 합자 글리프 하나
  const r = await parse(new Uint8Array(mappedPdf(3, "006600660069")), { ocr: false })
  assert.ok(r.success)
  if (!r.success) return
  assert.ok(r.markdown.includes("ffiffiffi"), r.markdown)
  assert.ok(!r.warnings?.some(w => /ToUnicode/.test(w.message)))
})
