/**
 * 62차 리뷰: PDF 악성 입력.
 * - Catalog 의 깊게 겹친 사전: 엔진이 Catalog 를 못 읽고 파일 전체를 다시 훑으며 `<<` 자리마다 512단까지 다시 읽었다(7.2MB 17.3초, 동기 wasm 이라 이벤트 루프가 멈춤)
 * - 쪽 사전의 쓰지 않는 키에 깊이 1,000 배열: 쪽 사전째 못 읽어 "PDF에 페이지가 없습니다"
 * - 내용 스트림 압축 폭탄: 0.9MB PDF(풀면 256MB) RSS 2.0GB. 풀린 내용 스트림 하나 64MB 상한
 * - 잘못된 경로 연산자 하나 뒤 쪽 글이 말없이 사라지고 "OCR 이 필요합니다" 틀린 경고만 남던 것: 쪽에 읽은 것이 없으면 읽지 못한 내용으로 알린다.
 *   63차에 엔진이 잘못된 경로 연산자만 건너뛰게 고쳤다(tests/review63-pdf-bad-path-op.test.ts). 그 밖의 자리에서 멈추면 엔진이 알린다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { deflateSync } from "node:zlib"
import { parse } from "../src/index.js"
import { guardPdfInput, MAX_CONTENT_BYTES } from "../src/pdf/input-guard.js"
import { budget } from "./time-budget.js"

const HELLO = "BT /F1 12 Tf 72 720 Td (Hello world) Tj ET\n"
const FONT = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"

/** objs → xref 맞춘 PDF */
function build(objs: Array<string | Buffer>): Buffer {
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n", "latin1")]
  const offs: number[] = []
  let len = parts[0]!.length
  objs.forEach((o, i) => {
    offs.push(len)
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.isBuffer(o) ? o : Buffer.from(o, "latin1"), Buffer.from("\nendobj\n")])
    parts.push(b)
    len += b.length
  })
  let x = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const o of offs) x += `${String(o).padStart(10, "0")} 00000 n \n`
  x += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`
  parts.push(Buffer.from(x))
  return Buffer.concat(parts)
}
const stream = (data: Buffer, flate: boolean) => {
  const d = flate ? deflateSync(data) : data
  return Buffer.concat([Buffer.from(`<< ${flate ? "/Filter /FlateDecode " : ""}/Length ${d.length} >>\nstream\n`), d, Buffer.from("\nendstream")])
}
const page = (extra = "") => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]${extra} /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>`
const pdf = (catalogExtra: string, pageExtra: string, content: Buffer) =>
  build([`<< /Type /Catalog /Pages 2 0 R${catalogExtra} >>`, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", page(pageExtra), content, FONT])
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const partial = (r: { warnings?: Array<{ code?: string; message: string }> }, re: RegExp) => (r.warnings ?? []).some(w => w.code === "PARTIAL_PARSE" && re.test(w.message))

test("Catalog 의 깊게 겹친 사전: 파일을 다시 훑지 않고 쪽 글을 읽는다", async () => {
  const deep = "<< /A ".repeat(20000) + "1" + " >>".repeat(20000)
  const t = performance.now()
  const r = await parse(ab(pdf(` /X ${deep}`, "", stream(Buffer.from(HELLO), true))), { ocr: false })
  const ms = performance.now() - t
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
  assert.ok(partial(r, /겹쳐/), JSON.stringify(r.warnings))
  assert.ok(ms < budget(5000), `${Math.round(ms)}ms`)
})

test("쪽 사전의 쓰지 않는 키에 깊이 1,000 배열: 쪽을 읽는다", async () => {
  const r = await parse(ab(pdf("", ` /Foo ${"[".repeat(1000)}${"]".repeat(1000)}`, stream(Buffer.from(HELLO), true))), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.match(r.markdown, /Hello world/)
})

test("내용 스트림 압축 폭탄: 풀린 크기 상한을 넘는 내용 스트림은 풀지 않고 알린다", async () => {
  const bomb = Buffer.alloc(MAX_CONTENT_BYTES + 1024 * 1024, 0x20)
  bomb.write(HELLO, 0, "latin1")
  const r = await parse(ab(pdf("", "", stream(bomb, true))), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.ok((r.warnings ?? []).some(w => w.code === "PARTIAL_PARSE" && w.page === 1 && /압축 폭탄/.test(w.message)), JSON.stringify(r.warnings))
  assert.ok(!(r.warnings ?? []).some(w => w.code === "NEEDS_OCR"), "그림이 없는 쪽에 OCR 이 필요하다고 하지 않는다")
})

test("내용 스트림 해석이 멈춰 쪽 글이 없으면 OCR 경고 대신 읽지 못한 내용으로 알린다", async () => {
  // 63차부터 잘못된 경로 연산자는 그 연산자만 건너뛴다: 엔진이 멈추는 닫히지 않은 글로 본다
  const r = await parse(ab(pdf("", "", stream(Buffer.from("BT (unclosed Tj ET\n" + HELLO), true))), { ocr: false })
  assert.ok(r.success, r.success ? "" : r.error)
  assert.ok(partial(r, /읽은 내용이 없습니다/), JSON.stringify(r.warnings))
  assert.ok(!(r.warnings ?? []).some(w => w.code === "NEEDS_OCR"), JSON.stringify(r.warnings))
})

test("잘못된 경로 연산자 뒤 글이 말없이 사라지지 않는다", async () => {
  for (const bad of ["0 0 m 1 l S", "0 0 m 1.5.5 0 l S", "0 0 m 1e4 0 l S"]) {
    const r = await parse(ab(pdf("", "", stream(Buffer.from(`BT /F1 12 Tf 72 760 Td (Before line) Tj ET\n${bad}\n${HELLO}`), true))), { ocr: false })
    assert.ok(r.success)
    assert.ok(r.markdown.includes("Hello world") || partial(r, /멈춰|읽지 않/), `${bad}: ${JSON.stringify(r.warnings)}`)
  }
})

test("입력 상한 훑기: 글·주석·스트림 본문 안의 괄호는 세지 않고, 보통 PDF 는 고치지 않는다", () => {
  const inString = `(${"<<".repeat(200)}) (\\) ${"[".repeat(100)})`
  const inComment = `% ${"<<".repeat(200)}`
  const content = Buffer.from(`${"[".repeat(300)} ${HELLO}`)
  const b = pdf(` /S ${inString}\n${inComment}\n`, "", stream(content, false))
  const g = guardPdfInput(new Uint8Array(b))
  assert.equal(g.edits.length, 0)
  assert.ok(g.maxDepth <= 4, String(g.maxDepth))
  // 64단 넘는 값만 같은 길이의 null 로 덮는다(바이트 위치 그대로). Catalog 사전이 1단이라 배열 63단까지 남는다
  const deep = new Uint8Array(pdf(` /X ${"[".repeat(70)}1${"]".repeat(70)}`, "", stream(Buffer.from(HELLO), true)))
  const before = deep.length
  const g2 = guardPdfInput(deep)
  assert.equal(g2.deepValues, 1)
  assert.equal(deep.length, before)
  assert.match(Buffer.from(deep).toString("latin1"), /\/X \[{63}null {11}\]{63} /)
})
