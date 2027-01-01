/**
 * 깨졌다고 본 글자층이 OCR 글과 같으면 글자층을 둔다(#531): 공백 글리프를 제어 문자로 매핑한 PDF 는 글이 모두 맞는데도
 * 제어 문자 비율이 높아 쪽 전체가 OCR 글로 바뀌었고, 맞던 글자가 틀렸다. OCR 은 가짜 프로바이더로 대신한다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { layerHolds } from "../src/pdf/layer-check.js"
import type { IRBlock, IRTable, OcrProvider, ParseResult } from "../src/types.js"
import { BODY, pdf } from "./helpers/broken-text-pdf.js"

const LINE = "Data Governance Framework For Regional Shares"
const LINES = [LINE, "The older people get a care plan each year", "All of the towns in the east have a new road"]
/** 공백을 제어 문자 7 로 매핑한 줄들이 든 쪽 */
const file = (art = "") => pdf(LINES.map(l => l.replaceAll(" ", "\u0001")), { "\u0001": 7 }, 280, BODY.slice(0, 1), art)
const noDeps = (r: ParseResult) => r.warnings?.some(w => w.code === "OCR_FALLBACK" && /설치/.test(w.message))
const para = (text: string): IRBlock => ({ type: "paragraph", text })
const table = (rows: string[][]): IRBlock => {
  const t: IRTable = { rows: rows.length, cols: rows[0]!.length, hasHeader: true, cells: rows.map(r => r.map(text => ({ text, colSpan: 1, rowSpan: 1 }))) }
  return { type: "table", table: t }
}

describe("깨졌다고 본 글자층과 OCR 글 대조", () => {
  it("OCR 이 한 글자를 틀리게 읽은 쪽은 글자층 글을 낸다", async t => {
    const ocr: OcrProvider = async () => [BODY[0], ...LINES].join("\n").replace("Framework", "Framewonk")
    const r = await parse(file(), { ocr })
    assert.ok(r.success)
    if (noDeps(r)) { t.skip("OCR 의존 미설치"); return }
    assert.ok(r.markdown.includes(LINE) && !r.markdown.includes("Framewonk"), r.markdown)
    assert.equal(r.pageQuality![0]!.ocrReason, "high_control")
    assert.ok(!r.pageQuality![0]!.ocrApplied)
    assert.ok(!r.warnings?.some(w => w.code === "OCR_APPLIED"), JSON.stringify(r.warnings))
  })

  it("글자층과 다른 글을 읽은 쪽은 OCR 글을 낸다", async t => {
    const other = "Completely different sentence written by the scanner about budget planning and road repair works in every district"
    const r = await parse(file(), { ocr: async () => other })
    assert.ok(r.success)
    if (noDeps(r)) { t.skip("OCR 의존 미설치"); return }
    assert.ok(r.markdown.includes("budget planning") && !r.markdown.includes(LINE), r.markdown)
    assert.equal(r.pageQuality![0]!.ocrApplied, true)
  })

  it("글자층을 둔 쪽의 그림은 그 영역만 읽어 넣는다", async t => {
    const areas: Array<string | undefined> = []
    const ocr: OcrProvider = async (_image, _page, _mime, area) => { areas.push(area); return area === "image" ? "Asia 54 percent Africa 26 percent" : [BODY[0], ...LINES].join("\n") }
    const image = "q 395 0 0 250 100 300 cm BI /W 2 /H 2 /CS /G /BPC 8 ID \x20\x80\x80\x20 EI Q"
    const r = await parse(file(image), { ocr })
    assert.ok(r.success)
    if (noDeps(r)) { t.skip("OCR 의존 미설치"); return }
    assert.deepEqual(areas.map(a => a ?? "page"), ["page", "image"])
    assert.ok(r.markdown.includes(LINE) && r.markdown.includes("Asia 54 percent"), r.markdown)
  })
})

describe("layerHolds", () => {
  const words = ["결혼", "출산", "입양", "사망", "배우자", "자녀", "형제자매", "조부모", "교직원", "휴가", "경조사", "일수"]
  it("낱말이 열 가운데 여덟 이상 같아야 하고, 어느 쪽으로 세어도 그래야 한다", () => {
    const layer = [para(words.join(" "))]
    assert.equal(layerHolds(layer, [para(words.join(" ").replace("배우자", "백우장"))]), true)
    // 글꼴 매핑이 깨진 글은 기호로 나와 한글 낱말로 세지 않는다. 글자층 낱말은 모두 OCR 에 있지만 OCR 낱말의 절반이 글자층에 없다
    const more = [...words, ...words.map(w => w + "규정")].join(" ")
    assert.equal(layerHolds(layer, [para(more)]), false)
    assert.equal(layerHolds([para(more)], layer), false)
  })
  it("낱말이 적으면 판단하지 않는다", () => {
    assert.equal(layerHolds([para("결혼 출산 입양")], [para("결혼 출산 입양")]), false)
  })
  it("글자층 표가 여러 행을 한 칸에 모았으면 OCR 표를 쓴다", () => {
    const rows = words.map((w, i) => [w, `${i + 1}일`])
    const squeezed = table([["구분", "일수"], [words.join("\n"), rows.map(r => r[1]).join("\n")]])
    assert.equal(layerHolds([squeezed], [table([["구분", "일수"], ...rows])]), false)
    assert.equal(layerHolds([table([["구분", "일수"], ...rows])], [squeezed]), true)
  })
  it("칸 안 표를 편 차이는 같은 표로 본다", () => {
    const rows = words.map((w, i) => [w, `${i + 1}일`])
    const nested: IRBlock = table([["구분", "내용"], ["휴가", ""]])
    nested.table!.cells[1]![1]!.blocks = [table(rows)]
    assert.equal(layerHolds([nested], [table([["구분", "내용"], ["휴가", ""], ...rows])]), true)
  })
})
