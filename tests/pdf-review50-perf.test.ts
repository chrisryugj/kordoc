/**
 * 50차 리뷰 PDF 쪽 안 판정의 제곱 시간(P3)과 큰 배열 펼치기 넘침(P4) 재현. 입력은 모두 시험 안에서 합성한다.
 * P3 공백 조각 자리 전파(normalizeItems)·밑줄·취소선·빈칸 채우기·분수 막대 판정이 선(또는 공백)마다 쪽 전체를 훑었다.
 * P4 Math.min(...xs)·push(...xs) 가 조각 12만여 개에서 호출 스택을 넘어 그 쪽 글을 통째로 잃었다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { deflateSync } from "node:zlib"
import { parse } from "../src/index.js"
import { openHayro } from "../src/pdf/hayro.js"
import { hayroTextPage } from "../src/pdf/hayro-text.js"
import { normalizeItems } from "../src/pdf/text-line.js"
import { byY } from "../src/pdf/y-window.js"
import { minOf, maxOf, pushAll } from "../src/pdf/large-arrays.js"
import { budget } from "./time-budget.js"

/** 한 쪽 PDF: 내용은 눌러 담는다 */
function onePage(content: string): Buffer {
  const body = deflateSync(Buffer.from(content, "latin1"))
  const objs: Array<string | Buffer> = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    Buffer.concat([Buffer.from(`<< /Length ${body.length} /Filter /FlateDecode >>\nstream\n`, "latin1"), body, Buffer.from("\nendstream", "latin1")]),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ]
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n", "latin1")]
  let len = parts[0].length
  const offsets: number[] = []
  objs.forEach((o, i) => {
    offsets.push(len)
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), typeof o === "string" ? Buffer.from(o, "latin1") : o, Buffer.from("\nendobj\n", "latin1")])
    parts.push(b)
    len += b.length
  })
  parts.push(Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")
    + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`, "latin1"))
  return Buffer.concat(parts)
}

async function timedParse(content: string) {
  const t0 = performance.now()
  const r = await parse(onePage(content), { ocr: false })
  return { r, ms: performance.now() - t0 }
}

describe("50차 P3 쪽 안 판정의 제곱 시간", () => {
  it("TJ 틈으로 띄운 낱말 8.8만 개 쪽: 조각 정리(normalizeItems)가 6초 안 (전에는 16초 넘게, 공백 조각마다 쪽 전체를 훑었다)", async () => {
    const lines: string[] = []
    for (let l = 0; l < 1100; l++) lines.push(`BT /F1 0.6 Tf 1 0 0 1 20 ${(835 - l * 0.75).toFixed(3)} Tm [${Array.from({ length: 80 }, (_, k) => `(w${(l * 80 + k) % 97})`).join(" -1200 ")}] TJ ET`)
    const page = hayroTextPage(await openHayro(onePage(lines.join("\n"))), 1)
    assert.equal(page.items.length, 174_900)
    // 쪽 전체 파싱은 다른 판정까지 조각 수에 비례해 시험이 몰릴 때 크게 흔들린다: 고친 함수만 잰다
    const t0 = performance.now()
    const items = normalizeItems(page.items)
    const ms = performance.now() - t0
    assert.ok(ms < budget(6000), `${Math.round(ms)}ms`)
    // 낱말은 다 남고 공백 조각 자리는 전과 같은 낱말 경계 표시가 된다
    assert.equal(items.length, 88_000)
    assert.equal(items.filter(it => it.hasSpaceBefore).length, 59_158)
  })

  it("따로 그은 짧은 가로 획 4만 개 쪽: 8초 안 (전에는 약 26초, 획마다 모든 가로선을 훑었다)", async () => {
    const parts = ["0.3 w 0 G"]
    for (let i = 0; i < 40_000; i++) { const y = 20 + (i % 400) * 2, x = 20 + Math.floor(i / 400) * 27; parts.push(`${x} ${y} m ${x + 20} ${y} l S`) }
    parts.push("BT /F1 12 Tf 72 836 Td (TITLE LINE) Tj ET")
    const { r, ms } = await timedParse(parts.join("\n"))
    assert.ok(r.success)
    assert.ok(ms < budget(8000), `${Math.round(ms)}ms`)
    assert.match(r.markdown, /TITLE LINE/)
  })

  it("한컴식 칸 클립 400×20 표 쪽: 4초 안 (전에는 약 7초, 밑줄·취소선·빈칸 판정이 칸 선마다 칸 글 전부를 훑었다)", async () => {
    const R = 400, C = 20, x0 = 20, y0 = 20, cw = 555 / C, rh = 800 / R
    const parts = ["0.2 w 0 G"]
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
      const box = `${(x0 + c * cw).toFixed(3)} ${(y0 + r * rh).toFixed(3)} ${cw.toFixed(3)} ${rh.toFixed(3)} re`
      parts.push(`q ${box} W n ${box} S Q`)
    }
    const fs = Math.min(rh * 0.6, cw / 3, 8)
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) parts.push(`BT /F1 ${fs.toFixed(3)} Tf 1 0 0 1 ${(x0 + c * cw + 1).toFixed(3)} ${(y0 + r * rh + rh * 0.3).toFixed(3)} Tm (${(r * C + c) % 100}) Tj ET`)
    const { r, ms } = await timedParse(parts.join("\n"))
    assert.ok(r.success)
    assert.ok(ms < budget(4000), `${Math.round(ms)}ms`)
    assert.match(r.markdown, /\| 99 /)
  })

  it("y 창 찾기는 다 훑은 결과와 같은 조각을 같은 차례로 준다(y 가 수가 아닌 조각 포함)", () => {
    let seed = 11
    const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff
    const list = Array.from({ length: 3000 }, (_, k) => ({ k, y: k % 97 === 0 ? NaN : Math.round(rnd() * 400) / 4, wild: k % 89 === 0 }))
    const near = byY(list, t => t.y, t => t.wild)
    for (let q = 0; q < 300; q++) {
      const lo = rnd() * 110 - 5, hi = lo + rnd() * 6
      const want = list.filter(t => Number.isNaN(t.y) || t.wild || (t.y >= lo && t.y <= hi))
      assert.deepEqual(near(lo, hi).map(t => t.k), want.map(t => t.k))
    }
    assert.equal(near(NaN, 3).length, list.length)
  })
})

describe("50차 P4 큰 배열 펼치기", () => {
  it("흩뿌린 글 조각 16만 개 쪽의 글이 호출 스택 넘침으로 빠지지 않는다", async () => {
    let seed = 7
    const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff
    const parts: string[] = []
    for (let i = 0; i < 160_000; i++) parts.push(`BT /F1 2 Tf 1 0 0 1 ${(10 + rnd() * 570).toFixed(2)} ${(10 + rnd() * 820).toFixed(2)} Tm (w${i % 1000}) Tj ET`)
    const { r } = await timedParse(parts.join("\n"))
    assert.ok(r.success)
    assert.ok(!(r.warnings ?? []).some(w => /call stack/.test(w.message)), JSON.stringify(r.warnings))
    assert.ok(r.markdown.length > 100_000, `mdLen ${r.markdown.length}`)
  })

  it("minOf·maxOf 는 Math.min·Math.max 펼치기와 같은 값을 낸다(NaN·−0·빈 배열)", () => {
    const cases: number[][] = [[], [3, 1, 2], [0, -0], [-0, 0], [1, NaN, 0], [Infinity, -Infinity], [5]]
    for (const xs of cases) {
      assert.ok(Object.is(minOf(xs), Math.min(...xs)), `min ${xs}`)
      assert.ok(Object.is(maxOf(xs), Math.max(...xs)), `max ${xs}`)
    }
    const big = Array.from({ length: 500_000 }, (_, k) => (k * 7919) % 100_003)
    assert.equal(minOf(big), 0)
    assert.equal(maxOf(big), 100_002)
    assert.equal(minOf(new Set([4, 2, 9])), 2)
  })

  it("pushAll 은 push 펼치기와 같다(자기 자신을 넣어도 그때 길이만큼)", () => {
    const a = [1, 2]
    assert.equal(pushAll(a, a, [3]), 5)
    assert.deepEqual(a, [1, 2, 1, 2, 3])
    const big: number[] = []
    pushAll(big, Array.from({ length: 300_000 }, (_, k) => k))
    assert.equal(big.length, 300_000)
  })
})
