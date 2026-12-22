/**
 * 63차 리뷰(PDF 입력 훑기): (1) 내용 스트림 꼴이면 쓰지 않는 스트림까지 하나씩 64MB 를 다 풀어(inflateSync) 10MB PDF(풀면 63MB 인 쓰지 않는
 * 스트림 160개)가 3.8초·RSS 540MB 였다. 이제 훑기는 후보만 모으고 checkContentBombs 가 zlib 스트림으로 흘려 풀며 크기만 세고, 문서
 * 하나에서 세는 양은 256MB 까지다(넘은 뒤는 엔진의 풀린 크기 상한 64MB 에 맡긴다). (2) 이름 "/stream" 뒤 줄바꿈을 스트림 낱말로 보아
 * 그 뒤를 스트림 본문으로 건너뛰어 깊은 사전을 훑지 않았다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createDeflate } from "node:zlib"
import { checkContentBombs, guardPdfInput, MAX_GUARD_INFLATE } from "../src/pdf/input-guard.js"
import { parse } from "../src/index.js"
import { budget } from "./time-budget.js"

async function deflated(mb: number): Promise<Buffer> {
  const z = createDeflate({ level: 9 })
  const out: Buffer[] = []
  z.on("data", (d: Buffer) => out.push(d))
  const done = new Promise(r => z.on("end", r))
  const chunk = Buffer.alloc(1 << 20, 0x20)
  for (let i = 0; i < mb; i++) if (!z.write(chunk)) await new Promise(r => z.once("drain", r))
  z.end()
  await done
  return Buffer.concat(out)
}

function build(objs: Array<string | Buffer>): Buffer {
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n")]
  const offs: number[] = []
  let len = parts[0].length
  objs.forEach((body, k) => {
    offs.push(len)
    const b = Buffer.concat([Buffer.from(`${k + 1} 0 obj\n`), Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1"), Buffer.from("\nendobj\n")])
    parts.push(b)
    len += b.length
  })
  let x = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const o of offs) x += String(o).padStart(10, "0") + " 00000 n \n"
  parts.push(Buffer.from(x + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`))
  return Buffer.concat(parts)
}
const stream = (d: Buffer) => Buffer.concat([Buffer.from(`<< /Filter /FlateDecode /Length ${d.length} >>\nstream\n`), d, Buffer.from("\nendstream")])
const HELLO = "BT /F1 12 Tf 72 720 Td (Hello world) Tj ET\n"
const base = (extra = "") => [
  `<< /Type /Catalog /Pages 2 0 R ${extra}>>`, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
  Buffer.concat([Buffer.from(`<< /Length ${HELLO.length} >>\nstream\n${HELLO}`), Buffer.from("\nendstream")]),
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
]

test("쓰지 않는 63MB 스트림 160개: 훑기는 풀지 않고, 세는 양은 문서 예산 안, parse 는 글을 읽는다", async () => {
  const near = await deflated(63)
  const pdf = build([...base(), ...Array.from({ length: 160 }, () => stream(near))])
  const copy = new Uint8Array(pdf)
  const t0 = performance.now()
  const g = guardPdfInput(copy)
  assert.ok(performance.now() - t0 < budget(1000), "훑기는 풀지 않는다")
  assert.equal(g.contentCandidates.length, 160)
  const counted = await checkContentBombs(copy, g)
  assert.ok(counted <= MAX_GUARD_INFLATE + (1 << 20), `센 양 ${counted}`)
  assert.equal(g.contentBombs, 0)
  const r = await parse(pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer, { ocr: false })
  assert.match(r.markdown, /Hello world/)
})

test("풀면 64MB 를 넘는 후보는 폭탄으로 고치고, 예산이 남은 동안만 센다", async () => {
  const bomb = await deflated(80)
  const pdf = new Uint8Array(build([...base(), stream(bomb), stream(bomb)]))
  const g = guardPdfInput(pdf)
  await checkContentBombs(pdf, g)
  assert.equal(g.contentBombs, 2)
  const pdf2 = new Uint8Array(build([...base(), stream(bomb), stream(bomb)]))
  const g2 = guardPdfInput(pdf2)
  await checkContentBombs(pdf2, g2, 70 * 1024 * 1024)
  assert.equal(g2.contentBombs, 1, "예산이 남지 않은 둘째 후보는 엔진 상한에 맡긴다")
})

test("이름 /stream 뒤 줄바꿈은 스트림이 아니다: 그 뒤 깊은 사전도 훑는다", () => {
  const deep = "<< /A ".repeat(100) + "1" + " >>".repeat(100)
  const g = guardPdfInput(new Uint8Array(build(base(`/K /stream\n /X ${deep} `))))
  assert.equal(g.deepValues, 1)
  assert.equal(guardPdfInput(new Uint8Array(build(base()))).edits.length, 0)
})
