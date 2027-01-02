/**
 * 63차 리뷰(PDF 압축 폭탄 쪽 OCR): 입력 훑기(src/pdf/input-guard.ts)가 hayro 에 빈 내용으로 넘긴 압축 폭탄 쪽을 OCR 이 pdfium 으로
 * 원본째 다시 그려 폭탄을 다 풀었다(기본 parse 자동 OCR: 풀면 768MB 인 0.78MB PDF 가 최고 RSS 2.0GB).
 * 이제 폭탄에 걸린 쪽은 OCR(쪽 그림·수식 포함) 하지 않고 경고하며, pdfium 에는 입력 훑기가 고친 사본을 넘긴다.
 * 사용자 OCR 함수로 시험한다(모델 없이도 pdfium 이 쪽을 그린다). 무거운 꼴은 자식 프로세스를 0.1초마다 재 RSS 를 본다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { createDeflate, deflateSync } from "node:zlib"
import { parse } from "../src/index.js"
import { guardedCopy } from "../src/pdf/hayro.js"
import { guardPdfInput, checkContentBombs } from "../src/pdf/input-guard.js"

function build(objs: Array<[number, string | Buffer]>): Buffer {
  const parts = [Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1")]
  const offs: number[] = []
  let len = parts[0].length
  for (const [num, body] of objs) {
    offs[num] = len
    const b = Buffer.concat([Buffer.from(num + " 0 obj\n"), Buffer.isBuffer(body) ? body : Buffer.from(body, "latin1"), Buffer.from("\nendobj\n")])
    parts.push(b)
    len += b.length
  }
  const max = Math.max(...objs.map(o => o[0]))
  let x = "xref\n0 " + (max + 1) + "\n0000000000 65535 f \n"
  for (let i = 1; i <= max; i++) x += offs[i] !== undefined ? String(offs[i]).padStart(10, "0") + " 00000 n \n" : "0000000000 65535 f \n"
  parts.push(Buffer.from(x + "trailer\n<< /Size " + (max + 1) + " /Root 1 0 R >>\nstartxref\n" + len + "\n%%EOF\n"))
  return Buffer.concat(parts)
}
const stream = (dict: string, d: Buffer) => Buffer.concat([Buffer.from("<< " + dict + " /Length " + d.length + " >>\nstream\n"), d, Buffer.from("\nendstream")])

/** 머리 + 공백 mb MB 를 1MB 씩 흘려 압축한다(푼 크기를 메모리에 다 들지 않는다) */
async function deflated(head: string, mb: number): Promise<Buffer> {
  const z = createDeflate({ level: 9 })
  const out: Buffer[] = []
  z.on("data", (d: Buffer) => out.push(d))
  const done = new Promise(r => z.on("end", r))
  z.write(head)
  const chunk = Buffer.alloc(1 << 20, 0x20)
  for (let i = 0; i < mb; i++) if (!z.write(chunk)) await new Promise(r => z.once("drain", r))
  z.end()
  await done
  return Buffer.concat(out)
}

/** 쪽 하나: 내용 = "Hello" 그리기 + 공백 mb MB(Flate) */
async function pageBomb(mb: number): Promise<Buffer> {
  return build([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"], [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>"],
    [4, stream("/Filter /FlateDecode", await deflated("BT /F1 12 Tf 72 720 Td (Hello world) Tj ET\n", mb))],
    [5, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"],
  ])
}
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

if (process.env.REVIEW63K_PDF_CHILD) {
  void (async () => {
    let calls = 0
    const r = await parse(ab(await pageBomb(Number(process.env.REVIEW63K_PDF_CHILD))), { ocr: async () => { calls++; return "OCR 글" } })
    process.stdout.write(JSON.stringify({ ok: r.success, calls, warnings: (r.warnings ?? []).map(w => w.message) }) + "\n")
    process.exit(0)
  })()
} else {
  test("압축 폭탄 쪽(풀면 768MB)은 OCR 하지 않고 경고, 최고 RSS 600MB 아래", async () => {
    const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url)], { env: { ...process.env, REVIEW63K_PDF_CHILD: "768" }, stdio: ["ignore", "pipe", "pipe"] })
    let out = "", peak = 0
    child.stdout.on("data", d => { out += d })
    const timer = setInterval(() => {
      try {
        const kb = Number(execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)]).toString().trim())
        if (kb > peak) peak = kb
        if (kb > 1500 * 1024) child.kill("SIGKILL")
      } catch { /* 끝남 */ }
    }, 100)
    const code = await new Promise<number | null>(res => child.on("close", c => res(c)))
    clearInterval(timer)
    assert.equal(code, 0, `자식 종료 ${code} (최고 RSS ${Math.round(peak / 1024)}MB)`)
    const r = JSON.parse(out.trim().split("\n").pop()!) as { ok: boolean; calls: number; warnings: string[] }
    assert.equal(r.calls, 0, "폭탄 쪽을 OCR 함수에 넘기지 않는다")
    assert.ok(r.warnings.some(w => /페이지 1: 압축 폭탄이 의심되는 스트림이 있어 OCR 하지 않았습니다/.test(w)), r.warnings.join("\n"))
    assert.ok(peak < 600 * 1024, `최고 RSS ${Math.round(peak / 1024)}MB`)
  })

  test("pdfium 에 넘기는 사본: 입력 훑기가 고친 자리를 그대로(고친 데가 없으면 원본 그대로)", async () => {
    const pdf = await pageBomb(65)
    const engineCopy = new Uint8Array(pdf)
    const g = guardPdfInput(engineCopy)
    await checkContentBombs(engineCopy, g)
    assert.equal(g.contentBombs, 1)
    const copy = new Uint8Array(guardedCopy(ab(pdf), g.edits))
    assert.equal(Buffer.compare(copy, engineCopy), 0)
    const plain = ab(await pageBomb(1))
    assert.equal(guardedCopy(plain, guardPdfInput(new Uint8Array(plain.slice(0))).edits), plain)
  })

  test("폭탄이 없는 쪽은 그대로 OCR 함수에 넘긴다", async () => {
    // 글이 없는 쪽(내용 공백만)은 이미지 기반으로 보아 OCR 대상이다
    const pdf = build([
      [1, "<< /Type /Catalog /Pages 2 0 R >>"], [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
      [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>"],
      [4, stream("/Filter /FlateDecode", deflateSync(Buffer.from("0 0 m 10 10 l S\n")))],
    ])
    let calls = 0
    const r = await parse(ab(pdf), { ocr: async () => { calls++; return "OCR 글" } })
    assert.equal(calls, 1)
    assert.ok(!(r.warnings ?? []).some(w => /압축 폭탄/.test(w.message)))
  })
}
