/**
 * 50차 리뷰 PDF 엔진 일 상한·멈춤 결함 재현. 입력은 모두 시험 안에서 합성한다.
 * P1 폼 겹침 증폭: 폼 F(k) 가 F(k+1) 을 두 번 그리는 사슬은 몇 KB 로 쪽 하나에 폼 수백만 번을 그린다. 쪽 일 상한(계획 크기)에서
 *    끊어 사슬 앞 글을 남기고, 문서 일 상한을 다 쓰면 남은 쪽을 읽지 않는다.
 * P2 엔진이 멈춘(trap) 쪽: 그 쪽만 잃고 같은 바이트로 연 새 인스턴스로 다음 쪽을 읽는다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { deflateRawSync, constants } from "node:zlib"
import { parse } from "../src/index.js"
import type { ParseWarning } from "../src/types.js"
import { budget } from "./time-budget.js"

/** 스트림 객체 본문 */
function stream(dict: string, data: string | Buffer, flate = false): Buffer {
  const body = typeof data === "string" ? Buffer.from(data, "latin1") : data
  return Buffer.concat([Buffer.from(`<< ${dict} /Length ${body.length}${flate ? " /Filter /FlateDecode" : ""} >>\nstream\n`, "latin1"), body, Buffer.from("\nendstream", "latin1")])
}

/** 객체 본문(1번부터) → PDF */
function pdfFrom(objects: Array<string | Buffer>): Buffer {
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n", "latin1")]
  let len = parts[0].length
  const offsets: number[] = []
  objects.forEach((o, i) => {
    offsets.push(len)
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), typeof o === "string" ? Buffer.from(o, "latin1") : o, Buffer.from("\nendobj\n", "latin1")])
    parts.push(b)
    len += b.length
  })
  let tail = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")
  tail += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`
  parts.push(Buffer.from(tail, "latin1"))
  return Buffer.concat(parts)
}

/**
 * 1 카탈로그, 2 쪽 트리, 3 Helvetica, 4번부터 extra, 그 뒤 쪽마다 [쪽, 내용]. page(i) 가 쪽의 내용·자원·주석을 준다
 */
function pdfDoc(extra: Array<string | Buffer>, pages: number, page: (i: number) => { content: string | Buffer; res?: string; annots?: string; flate?: boolean }): Buffer {
  const first = 4 + extra.length
  const objs: Array<string | Buffer> = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${first + i * 2} 0 R`).join(" ")}] /Count ${pages} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ...extra,
  ]
  for (let i = 0; i < pages; i++) {
    const p = page(i)
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> ${p.res ?? ""} >> ${p.annots ?? ""} /Contents ${first + i * 2 + 1} 0 R >>`)
    objs.push(stream("", p.content, p.flate))
  }
  return pdfFrom(objs)
}

const text = (s: string, y = 700) => `BT /F1 12 Tf 72 ${y} Td (${s}) Tj ET\n`

/** 폼 사슬 객체: 객체 번호 base+k 의 폼이 base+k+1 을 fan 번 그린다(깊이 depth, 맨 아래는 "q Q"). top 은 맨 위 폼 사전에 더할 것 */
function chainForms(base: number, depth: number, top = "", fan = 2): Buffer[] {
  return Array.from({ length: depth }, (_, k) => stream(
    `/Type /XObject /Subtype /Form /BBox [0 0 595 842] ${k === 0 ? top : ""} /Resources << /XObject << /Fx ${base + k + 1} 0 R >> >>`,
    k === depth - 1 ? "q Q" : Array(fan).fill("/Fx Do").join(" ")))
}

const partial = (warnings: ParseWarning[] | undefined, re: RegExp) => (warnings ?? []).some(w => w.code === "PARTIAL_PARSE" && re.test(w.message))

describe("50차 P1 PDF 폼 겹침 증폭과 문서 일 상한", () => {
  it("깊이 24 폼 사슬 쪽: 엔진이 멈추지 않고 사슬 앞 글을 남기며 최대 RSS 1.5GB 아래", async () => {
    const pdf = pdfDoc(chainForms(4, 24), 1, () => ({ content: text("PAGE TEXT") + "/Fx Do", res: "/XObject << /Fx 4 0 R >>" }))
    assert.ok(pdf.length < 8000)
    const r = await parse(pdf, { ocr: false })
    assert.ok(r.success)
    assert.match(r.markdown, /PAGE TEXT/, JSON.stringify(r.warnings))
    assert.ok(partial(r.warnings, /페이지 1 해석이 일 상한/), JSON.stringify(r.warnings))
    const rss = process.resourceUsage().maxRSS / 1024
    assert.ok(rss < 1536, `maxRss ${Math.round(rss)}MB`)
  })

  it("사슬을 그리는 Do 뒤에 연산자가 더 있거나(q /Fx Do Q) Do 이름을 풀어 써도(D#6f) 사슬 앞에서 끊는다", async () => {
    for (const draw of ["q /Fx Do Q " + text("AFTER TEXT", 600), "/Fx D#6f"]) {
      const pdf = pdfDoc(chainForms(4, 24), 1, () => ({ content: text("PAGE TEXT") + draw, res: "/XObject << /Fx 4 0 R >>" }))
      const t0 = performance.now()
      const r = await parse(pdf, { ocr: false })
      const ms = performance.now() - t0
      assert.ok(r.success)
      assert.match(r.markdown, /PAGE TEXT/, `${draw}: ${JSON.stringify(r.warnings)}`)
      assert.ok(partial(r.warnings, /페이지 1 해석이 일 상한/), JSON.stringify(r.warnings))
      assert.ok(ms < budget(10_000), `${draw}: ${Math.round(ms)}ms`)
    }
  })

  it("깊이 20 사슬을 10쪽이 함께 쓰는 PDF: 문서 일 상한에 닿으면 남은 쪽을 읽지 않고 10초 안에 끝난다", async () => {
    const pdf = pdfDoc(chainForms(4, 20), 10, () => ({ content: text("PAGE TEXT") + "/Fx Do", res: "/XObject << /Fx 4 0 R >>" }))
    const t0 = performance.now()
    const r = await parse(pdf, { ocr: false })
    const ms = performance.now() - t0
    assert.ok(r.success)
    assert.ok(ms < budget(10_000), `${Math.round(ms)}ms`)
    assert.match(r.markdown, /PAGE TEXT/)
    assert.ok(partial(r.warnings, /쪽부터 읽지 않았습니다/), JSON.stringify(r.warnings))
    // 남은 쪽마다 경고를 쌓지 않는다
    assert.equal((r.warnings ?? []).filter(w => /쪽부터 읽지 않았습니다/.test(w.message)).length, 1)
  })

  it("주석 모양(appearance)에 든 사슬: 쪽 글은 두고 주석만 버린다", async () => {
    const annot = "<< /Type /Annot /Subtype /Square /Rect [0 0 595 842] /AP << /N 5 0 R >> >>"
    const pdf = pdfDoc([annot, ...chainForms(5, 24)], 1, () => ({ content: text("PAGE TEXT"), annots: "/Annots [4 0 R]" }))
    const r = await parse(pdf, { ocr: false })
    assert.ok(r.success)
    assert.match(r.markdown, /PAGE TEXT/, JSON.stringify(r.warnings))
    assert.ok(partial(r.warnings, /페이지 1 해석이 일 상한/), JSON.stringify(r.warnings))
  })

  it("소프트 마스크 묶음에 든 사슬: 마스크만 건너뛰고 마스크를 쓴 글도 남긴다", async () => {
    const gs = "<< /Type /ExtGState /SMask << /Type /Mask /S /Luminosity /G 5 0 R >> >>"
    const pdf = pdfDoc([gs, ...chainForms(5, 24, "/Group << /S /Transparency /CS /DeviceGray >>")], 1,
      () => ({ content: text("PAGE TEXT") + "q /GS1 gs " + text("MASKED TEXT", 600) + "Q", res: "/ExtGState << /GS1 4 0 R >>" }))
    const r = await parse(pdf, { ocr: false })
    assert.ok(r.success)
    assert.match(r.markdown, /PAGE TEXT[\s\S]*MASKED TEXT/, JSON.stringify(r.warnings))
    assert.ok(partial(r.warnings, /페이지 1 해석이 일 상한/), JSON.stringify(r.warnings))
  })

  it("사슬 앞에 그린 그림은 끊은 자리까지만 다시 해석해 꺼낸다", async () => {
    const px = Buffer.alloc(16 * 16 * 3, 0)
    for (let k = 0; k < px.length; k += 3) px[k] = (k * 7) & 255
    const img = stream("/Type /XObject /Subtype /Image /Width 16 /Height 16 /ColorSpace /DeviceRGB /BitsPerComponent 8", px)
    const pdf = pdfDoc([img, ...chainForms(5, 24)], 1, () => ({
      content: "q 200 0 0 200 100 300 cm /Im0 Do Q " + text("PAGE TEXT") + "/Fx Do", res: "/XObject << /Im0 4 0 R /Fx 5 0 R >>" }))
    const t0 = performance.now()
    const r = await parse(pdf, { ocr: false })
    const ms = performance.now() - t0
    assert.ok(r.success)
    assert.match(r.markdown, /PAGE TEXT/, JSON.stringify(r.warnings))
    assert.equal(r.images?.length, 1, JSON.stringify(r.warnings))
    assert.ok(ms < budget(20_000), `${Math.round(ms)}ms`)
  })
})

/**
 * head 뒤에 공백을 이어 total 바이트가 되는 zlib 스트림: 64MB 조각을 따로 눌러 이어 붙여 입력 전체를 메모리에 만들지 않는다
 * (조각마다 사전을 비워 앞 조각을 가리키지 않는다). adler32 는 공백 수로 셈한다
 */
function spaceBomb(head: string, total: number): Buffer {
  const CH = 64 << 20
  const n = Math.ceil(total / CH)
  const first = Buffer.concat([Buffer.from(head, "latin1"), Buffer.alloc(CH - head.length, 0x20)])
  const rest = deflateRawSync(Buffer.alloc(CH, 0x20), { finishFlush: constants.Z_FULL_FLUSH })
  const parts = [Buffer.from([0x78, 0x01]), deflateRawSync(first, { finishFlush: constants.Z_FULL_FLUSH })]
  for (let k = 1; k < n; k++) parts.push(rest)
  parts.push(Buffer.from([0x03, 0x00]))
  let a = 1, b = 0
  for (const c of Buffer.from(head, "latin1")) { a = (a + c) % 65521; b = (b + a) % 65521 }
  const N = BigInt(n * CH - head.length), M = 65521n, A0 = BigInt(a), B0 = BigInt(b)
  const A = (A0 + N * 32n) % M, B = (B0 + N * A0 + 32n * N * (N + 1n) / 2n) % M
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE(Number((B << 16n) | A))
  parts.push(sum)
  return Buffer.concat(parts)
}

describe("50차 P2 엔진이 멈춘 쪽 뒤 쪽", () => {
  it("1쪽만 압축 폭탄(1MB → 1GB 공백)인 6쪽 PDF: 1쪽만 잃고 2~6쪽 글은 남는다", async () => {
    const bomb = spaceBomb(text("BOMB PAGE"), 1 << 30)
    const pdf = pdfDoc([], 6, i => i === 0 ? { content: bomb, flate: true } : { content: text(`GOOD PAGE ${i + 1}`) })
    const r = await parse(pdf, { ocr: false })
    assert.ok(r.success)
    for (let p = 2; p <= 6; p++) assert.match(r.markdown, new RegExp(`GOOD PAGE ${p}`), JSON.stringify(r.warnings))
    assert.ok((r.warnings ?? []).some(w => w.code === "PARTIAL_PARSE" && w.page === 1), JSON.stringify(r.warnings))
    assert.ok(!(r.warnings ?? []).some(w => /닫힌 PDF 문서/.test(w.message)), JSON.stringify(r.warnings))
  })
})
