/**
 * 이슈 #351: 두 단 맨 위 줄이 같은 높이에 있고 줄 간격이 글자 크기의 두 배(12pt 글, 24pt 간격)인 2단 쪽.
 * 첫 줄 아래 틈이 단의 보통 줄 간격과 같은데도 쪽 머리로 보아 "LEFT 00\tRIGHT 00" 한 줄로 먼저 냈다.
 * 쪽 머리는 단의 보통 줄 간격보다 크게 떨어진 줄만이다. 세로 구분선이 있든 없든, 오른쪽 단을 내렸든 같은 순서로 읽어야 한다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parsePdfDocument } from "../src/pdf/parser.js"

/** 1페이지 합성 PDF (Helvetica, 600×800) */
function buildPdf(content: string): ArrayBuffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ]
  let pdf = "%PDF-1.4\n"
  const offsets: number[] = []
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length)
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`
  }
  const xrefPos = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) pdf += String(o).padStart(10, "0") + " 00000 n \n"
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`
  const buf = Buffer.from(pdf, "latin1")
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

/** 왼쪽 12줄 → 오른쪽 12줄 (위에서 60pt, 24pt 간격). offset 만큼 오른쪽 단을 내린다. rule 이면 x=300 세로선 */
function pairPage(offset: number, rule: boolean): string {
  let s = ""
  for (const [side, x, dy] of [["LEFT", 45, 0], ["RIGHT", 330, offset]] as const) {
    for (let i = 0; i < 12; i++) {
      const y = 800 - (60 + 24 * i + dy)
      s += `BT /F1 12 Tf ${x} ${y} Td (${side} row ${String(i).padStart(2, "0")} reading order test.) Tj ET\n`
    }
  }
  if (rule) s += "0.5 w 300 765 m 300 440 l S\n"
  return s
}

async function order(offset: number, rule: boolean, tables = true): Promise<string[]> {
  const r = await parsePdfDocument(buildPdf(pairPage(offset, rule)), { ocr: false, tables })
  const text = r.blocks.map(b => b.text ?? "").join("\n")
  return [...text.matchAll(/(LEFT|RIGHT) row (\d\d)/g)].map(m => `${m[1]} ${m[2]}`)
}

const expected = [
  ...Array.from({ length: 12 }, (_, i) => `LEFT ${String(i).padStart(2, "0")}`),
  ...Array.from({ length: 12 }, (_, i) => `RIGHT ${String(i).padStart(2, "0")}`),
]

describe("2단 쪽 첫 줄 읽기 순서 (#351)", () => {
  for (const rule of [true, false]) {
    for (const offset of [0, 5]) {
      it(`세로선 ${rule ? "있음" : "없음"}, 오른쪽 단 ${offset}pt 내림 → 왼쪽 12줄 뒤 오른쪽 12줄`, async () => {
        assert.deepEqual(await order(offset, rule), expected)
      })
    }
  }

  it("표 감지를 꺼도 같다 (--no-tables)", async () => {
    assert.deepEqual(await order(0, true, false), expected)
  })

  it("단 줄 간격보다 크게 떨어진 두 단 맨 위 줄은 종전대로 쪽 머리로 먼저 읽는다", async () => {
    const head = "BT /F1 12 Tf 45 760 Td (HEAD LEFT) Tj ET\nBT /F1 12 Tf 330 760 Td (HEAD RIGHT) Tj ET\n"
    const r = await parsePdfDocument(buildPdf(head + pairPage(0, true).replace(/ (\d+) Td/g, (_, y) => ` ${Number(y) - 20} Td`)), { ocr: false })
    const text = r.blocks.map(b => b.text ?? "").join("\n")
    const at = (s: string) => text.indexOf(s)
    assert.ok(at("HEAD RIGHT") >= 0 && at("HEAD RIGHT") < at("LEFT row 00") && at("LEFT row 11") < at("RIGHT row 00"), text)
  })

  it("첫 줄이 쪽 머리가 아니면 탭으로 잇지 않는다", async () => {
    const r = await parsePdfDocument(buildPdf(pairPage(0, true)), { ocr: false })
    assert.ok(r.blocks.every(b => !(b.text ?? "").includes("\t")), JSON.stringify(r.blocks.map(b => b.text)))
  })
})
