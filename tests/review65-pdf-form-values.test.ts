/** 65차: 모양 스트림 없이 값만 채운 양식 PDF 의 값이 말없이 빠지던 것: 어느 칸을 못 읽었는지 경고한다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { deflateSync } from "node:zlib"
import { parse } from "../src/index.js"
import { fieldsWithoutAppearance } from "../src/pdf/form-values.js"
import { makePdf, text } from "./review65-pdf-helpers.js"
import { budget } from "./time-budget.js"

const u16 = (s: string) => "<FEFF" + [...s].map(c => c.charCodeAt(0).toString(16).padStart(4, "0")).join("") + ">"
const rows: Array<[string, string]> = [["성명", "홍길동"], ["접수번호", "2026-1234"], ["신청 금액", "3,500,000"]]
const form = (widget: (label: string, value: string, i: number) => string) => makePdf([{ content: text(200, 780, "지원금 신청서", 16) + rows.map(([l], i) => text(72, 720 - i * 30, l, 11)).join(""),
  annots: rows.map(([l, v], i) => widget(l, v, i)) }], true)
const base = (l: string, i: number) => `<< /Type /Annot /Subtype /Widget /FT /Tx /T ${u16(l)} /Rect [160 ${714 - i * 30} 400 ${734 - i * 30}]`

describe("모양 없는 양식 값", () => {
  it("채운 칸 수와 이름을 경고하고 본문은 그대로 읽는다", async () => {
    const r = await parse(form((l, v, i) => `${base(l, i)} /V ${u16(v)} /F 4 >>`), { ocr: false })
    assert.ok(r.success)
    const w = r.warnings?.filter(x => x.message.includes("양식 칸")) ?? []
    assert.equal(w.length, 1)
    assert.equal(w[0].code, "PARTIAL_PARSE")
    assert.match(w[0].message, /3개.*성명, 접수번호, 신청 금액/)
    assert.ok(!w[0].message.includes("홍길동"), "채운 값은 경고에 싣지 않는다")
    assert.match(r.markdown, /지원금 신청서/)
  })
  it("아주 긴 칸 이름은 잘라 싣는다", async () => {
    const r = await parse(form((_l, v, i) => `${base("가".repeat(5000) + i, i)} /V ${u16(v)} /F 4 >>`), { ocr: false })
    assert.ok(r.success)
    const w = r.warnings?.find(x => x.message.includes("양식 칸"))
    assert.ok(w && w.message.length < 400, String(w?.message.length))
  })
  it("빈 칸, 숨긴 칸, 모양이 있는 칸은 세지 않는다", () => {
    const count = (f: Parameters<typeof form>[0]) => fieldsWithoutAppearance(new Uint8Array(form(f))).length
    assert.equal(count((l, _v, i) => `${base(l, i)} /V () /F 4 >>`), 0)
    assert.equal(count((l, v, i) => `${base(l, i)} /V ${u16(v)} /F 2 >>`), 0)
    assert.equal(count((l, v, i) => `${base(l, i)} /V ${u16(v)} /AP << /N 6 0 R >> >>`), 0)
    assert.equal(count((l, _v, i) => `${base(l, i)} /V (a \\(b\\) (c)) >>`), 3)
  })
  it("객체 스트림 안의 칸과 부모의 값도 본다", () => {
    const parts = ["<< /AcroForm << /Fields [2 0 R] >> >>", "<< /FT /Tx /T (name) /V (kim) /Kids [3 0 R] >>", "<< /Subtype /Widget /Parent 2 0 R /Rect [0 0 1 1] >>"]
    let at = 0
    const head = parts.map((p, i) => { const s = `${i + 1} ${at}`; at += p.length + 1; return s }).join(" ") + " "
    const body = deflateSync(Buffer.from(head + parts.join(" ")))
    const pdf = Buffer.concat([Buffer.from(`%PDF-1.7\n9 0 obj\n<< /Type /ObjStm /N 3 /First ${head.length} /Filter /FlateDecode /Length ${body.length} >>\nstream\n`), body, Buffer.from("\nendstream\nendobj\n")])
    assert.deepEqual(fieldsWithoutAppearance(pdf), ["name"])
  })
  it("양식이 아닌 큰 파일·닫히지 않은 객체도 오래 걸리지 않는다", () => {
    const t0 = performance.now()
    assert.deepEqual(fieldsWithoutAppearance(Buffer.from("/AcroForm /ObjStm /V ( 1 0 obj ".repeat(200_000))), [])
    assert.ok(performance.now() - t0 < budget(3000))
  })
})
