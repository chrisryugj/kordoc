/**
 * 65차 리뷰 가리기(redact): 못 읽은 곳을 성공으로 알리던 것과 CLI 입출력. 값은 전부 합성.
 */
import { after, before, describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { fileURLToPath } from "node:url"
import { hwpxToHwp, markdownToHwpx } from "../src/index.js"
import { redactDocument } from "../src/redact-doc.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
let dir = ""
let cache: string | undefined
let offline: string | undefined
before(() => {
  dir = mkdtempSync(join(tmpdir(), "kordoc-r65-"))
  // 빈 모델 캐시: 이 컴퓨터에 OCR 모델이 있어도 글자층 없는 쪽을 자동으로 읽지 않게
  cache = process.env.KORDOC_MODEL_CACHE
  offline = process.env.KORDOC_OFFLINE
  process.env.KORDOC_MODEL_CACHE = join(dir, "no-models")
  process.env.KORDOC_OFFLINE = "1"
})
after(() => {
  if (offline === undefined) delete process.env.KORDOC_OFFLINE
  else process.env.KORDOC_OFFLINE = offline
  if (cache === undefined) delete process.env.KORDOC_MODEL_CACHE
  else process.env.KORDOC_MODEL_CACHE = cache
  rmSync(dir, { recursive: true, force: true })
})
const cli = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", CLI, "redact", ...args], { encoding: "utf8", timeout: 120_000, env: { ...process.env, KORDOC_OFFLINE: "1" } })

/** 쪽마다 글(문자열) 또는 쪽을 채운 스캔 그림(null)인 PDF */
function pdf(pages: Array<string | null>): Uint8Array {
  const W = 620, H = 877
  const px = Buffer.alloc(W * H, 0xff)
  for (let y = 100; y < 750; y += 20) for (let x = 60; x < 550; x++) if ((x * 7 + y) % 11 < 5) for (let k = 0; k < 7; k++) px[(y + k) * W + x] = 0x20
  const img = deflateSync(px)
  const objs: Buffer[] = [Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"), Buffer.from(`<< /Type /Pages /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${img.length} >>\nstream\n`), img, Buffer.from("\nendstream")])]
  pages.forEach((text, i) => {
    const content = text === null ? "q 595 0 0 842 0 0 cm /Im0 Do Q" : `BT /F1 12 Tf 60 780 Td (${text}) Tj ET`
    objs.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> /XObject << /Im0 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`),
      Buffer.from(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`))
  })
  let out = Buffer.from("%PDF-1.4\n")
  const at: number[] = []
  objs.forEach((o, i) => { at.push(out.length); out = Buffer.concat([out, Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from("\nendobj\n")]) })
  const x = out.length
  return new Uint8Array(Buffer.concat([out, Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`)]))
}

describe("65차 7: 글자를 읽지 못한 PDF 쪽", () => {
  it("스캔뿐인 PDF 는 미검사로 알리고 CLI 는 exit 2", async () => {
    const r = await redactDocument(pdf([null]))
    assert.equal(r.unscanned.length, 1)
    assert.match(r.unscanned[0], /글자를 읽지 못한 쪽/)
    assert.ok(!r.unscanned[0].includes("ocr: true"), "가리기에 없는 옵션을 안내하지 않는다")
    writeFileSync(join(dir, "스캔.pdf"), pdf([null]))
    const c = cli(join(dir, "스캔.pdf"))
    assert.equal(c.status, 2, c.stderr)
    assert.match(c.stderr, /검사하지 못한 곳이 있습니다/)
  })
  it("섞인 PDF 는 읽은 쪽을 가리고 못 읽은 쪽 번호를 알린다", async () => {
    const r = await redactDocument(pdf(["Notice of the public hearing. Contact 02-450-1234 for details and registration", null]))
    assert.ok(r.markdown.includes("02-●●●-1234"))
    assert.equal(r.unscanned.length, 1)
    assert.match(r.unscanned[0], /\(2쪽\)/)
  })
  it("글을 다 읽은 PDF 는 그대로 성공", async () => {
    assert.deepEqual((await redactDocument(pdf(["Notice of the public hearing. Contact 02-450-1234 for details and registration"]))).unscanned, [])
  })
})

describe("65차 10: CLI redact -o 확장자", () => {
  it("결과 형식과 다른 확장자는 쓰지 않고 exit 1", async () => {
    const md = "문의 010-2345-6789"
    const hwpx = new Uint8Array(await markdownToHwpx(md))
    const src = { hwpx: join(dir, "공문.hwpx"), hwp: join(dir, "공문.hwp"), pdf: join(dir, "공문.pdf") }
    writeFileSync(src.hwpx, hwpx)
    writeFileSync(src.hwp, new Uint8Array(await hwpxToHwp(hwpx.buffer.slice(hwpx.byteOffset, hwpx.byteOffset + hwpx.byteLength) as ArrayBuffer)))
    writeFileSync(src.pdf, pdf(["Notice of the public hearing. Contact 02-450-1234 for details and registration"]))
    for (const [from, out, want] of [[src.pdf, "가림.pdf", ".md"], [src.hwpx, "가림1.hwp", ".hwpx"], [src.hwp, "가림2.hwpx", ".hwp"], [src.hwpx, "가림3", ".hwpx"]] as const) {
      const r = cli(from, "-o", join(dir, out))
      assert.equal(r.status, 1, out + r.stderr)
      assert.ok(r.stderr.includes("확장자") && r.stderr.includes(want), r.stderr)
      assert.ok(!existsSync(join(dir, out)))
    }
    for (const [from, out] of [[src.pdf, "가림.md"], [src.pdf, "가림.TXT"], [src.hwpx, "가림.HWPX"]] as const) {
      const r = cli(from, "-o", join(dir, out))
      assert.equal(r.status, 0, r.stderr)
      assert.ok(existsSync(join(dir, out)))
    }
  })
})

describe("65차 라: 빈 --rules", () => {
  it("규칙이 하나도 없으면 0건 성공이 아니라 exit 1", () => {
    const f = join(dir, "공문.hwpx")
    for (const v of [",", "", " , "]) {
      const r = cli(f, "--rules", v, "--dry-run")
      assert.equal(r.status, 1, JSON.stringify(v) + r.stderr)
      assert.match(r.stderr, /--rules/)
    }
    assert.equal(cli(f, "--rules", "phone,", "--dry-run").status, 0)
  })
})
