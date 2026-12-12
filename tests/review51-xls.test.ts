/**
 * 51차 리뷰 재현: XLS 옛 바이너리 (src/xls/) 와 XLSX·XLS 공용 시트 표 (src/xlsx/sheet-blocks.ts).
 * - 시트 전체를 덮는 병합 1,000개(35KB)가 병합마다 칸 20만 개 키를 만들어 22초 걸렸다
 * - 레코드 상한(100만 개)에 닿으면 뒤 행이 경고 없이 빠졌다(65,000행 × 16열 시트가 62,500행)
 * - 시트가 100개를 넘으면 101번째부터 경고 없이 빠졌다(XLSX 는 경고한다)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { sheetToBlocks, type SheetMerge } from "../src/xlsx/sheet-blocks.js"
import type { IRTable } from "../src/types.js"
import { blank, label, makeXls, mergeCells } from "./review51-xls.js"
import { inlineCell, makeXlsx } from "./review46-ooxml.js"
import { budget } from "./time-budget.js"

const ROWS = 1_000, COLS = 200
/** 엑셀 열 이름 (0 → A, 199 → GR) */
const colName = (c: number): string => (c >= 26 ? colName(Math.floor(c / 26) - 1) : "") + String.fromCharCode(65 + (c % 26))

/** 글 있는 행 1,000개(A열)·글 있는 열 200개(1행), 시트 전체를 덮는 병합 n 개 */
const xlsMerged = (n: number): ArrayBuffer => {
  const recs: Buffer[] = []
  for (let r = 0; r < ROWS; r++) recs.push(label(r, 0, `r${r}`))
  for (let c = 1; c < COLS; c++) recs.push(label(0, c, `c${c}`))
  recs.push(...mergeCells(Array.from({ length: n }, () => [0, ROWS - 1, 0, COLS - 1] as [number, number, number, number])))
  return makeXls([{ name: "S", records: recs }])
}
const xlsxMerged = (n: number): Promise<Buffer> => {
  const rows = Array.from({ length: ROWS }, (_, r) =>
    `<row r="${r + 1}">${inlineCell(`A${r + 1}`, `r${r}`)}${r === 0 ? Array.from({ length: COLS - 1 }, (_, k) => inlineCell(`${colName(k + 1)}1`, `c${k + 1}`)).join("") : ""}</row>`).join("")
  return makeXlsx([{ name: "S", rows, tail: `<mergeCells count="${n}">${`<mergeCell ref="A1:${colName(COLS - 1)}${ROWS}"/>`.repeat(n)}</mergeCells>` }])
}
async function timed(buf: ArrayBuffer | Buffer): Promise<{ md: string; ms: number }> {
  const t = performance.now()
  const r = await parse(buf instanceof Buffer ? new Uint8Array(buf).buffer : buf)
  const ms = performance.now() - t
  assert.ok(r.success)
  return { md: r.success ? r.markdown : "", ms }
}

describe("겹친 병합: 칸마다 한 번만 표시 (XLS·XLSX 공용 sheet-blocks)", () => {
  it("XLS: 시트 전체를 덮는 병합 1,000개가 병합 하나와 같은 표를 3초 안에 낸다", async () => {
    const one = await timed(xlsMerged(1))
    const many = await timed(xlsMerged(1_000))
    assert.equal(many.md, one.md)
    assert.ok(many.ms < budget(3_000), `병합 1,000개 ${Math.round(many.ms)}ms`)
  })

  it("XLSX: 같은 병합 1,000개도 병합 하나와 같은 표를 3초 안에 낸다", async () => {
    const one = await timed(await xlsxMerged(1))
    const many = await timed(await xlsxMerged(1_000))
    assert.equal(many.md, one.md)
    assert.ok(many.ms < budget(3_000), `병합 1,000개 ${Math.round(many.ms)}ms`)
  })

  it("먼저 나온 병합이 칸을 갖는다: 머리 칸이 덮인 병합은 버리고, 앞 병합에 걸치는 병합은 그 앞까지 줄이고, 덮이지 않은 칸 글은 남긴다", () => {
    const rows = new Map<number, string[]>()
    for (let r = 0; r < 4; r++) rows.set(r, [0, 1, 2].map(c => `t${r}${c}`))
    const merges: SheetMerge[] = [
      { r1: 1, c1: 0, r2: 2, c2: 1 }, // A: 2×2
      { r1: 0, c1: 0, r2: 3, c2: 0 }, // B: 머리 (0,0) 은 비었지만 (1,0) 이 A 칸이라 1×1 로 준다
      { r1: 2, c1: 1, r2: 3, c2: 2 }, // C: 머리 (2,1) 이 A 칸이라 버린다
    ]
    const blocks = sheetToBlocks("S", rows, 2, merges, 0, [])
    const t = blocks.find(b => b.type === "table")!.table as IRTable
    const anchors = t.cells.flatMap((row, r) => row.map((c, k) => c.text ? `${r}${k}:${c.text}/${c.rowSpan}x${c.colSpan}` : "").filter(Boolean))
    assert.deepEqual(anchors, [
      "00:t00/1x1", "01:t01/1x1", "02:t02/1x1",
      "10:t10/2x2", "12:t12/1x1",
      "22:t22/1x1",
      "30:t30/1x1", "31:t31/1x1", "32:t32/1x1",
    ])
  })
})

describe("XLS 레코드 상한", () => {
  it("레코드 100만 개 상한에 닿으면 끊긴 시트 이름과 번호를 PARTIAL_PARSE 경고에 적는다", async () => {
    const recs: Buffer[] = [label(0, 0, "첫행")]
    for (let k = 0; k < 1_000_000; k++) recs.push(blank(1 + (k % 60_000), 1))
    recs.push(label(1, 0, "끝행"))
    const r = await parse(makeXls([{ name: "명부", records: recs }, { name: "뒤", records: [label(0, 0, "뒤시트")] }]))
    assert.ok(r.success)
    if (!r.success) return
    assert.ok(r.markdown.includes("첫행") && !r.markdown.includes("끝행"))
    const w = (r.warnings ?? []).find(x => x.message.startsWith("XLS 레코드 1,000,000개 상한"))
    assert.ok(w, JSON.stringify(r.warnings))
    assert.equal(w.code, "PARTIAL_PARSE")
    assert.equal(w.page, 1)
    assert.match(w.message, /시트 "명부" 의 뒤쪽 내용과 그 뒤 시트가 빠졌습니다/)
  })

  it("끊긴 시트가 마지막이면 그 시트 뒤쪽 내용만 빠졌다고 알린다", async () => {
    const recs: Buffer[] = [label(0, 0, "첫행")]
    for (let k = 0; k < 1_000_000; k++) recs.push(blank(1 + (k % 60_000), 1))
    const r = await parse(makeXls([{ name: "앞", records: [label(0, 0, "앞시트")] }, { name: "명부", records: recs }]))
    assert.ok(r.success)
    if (!r.success) return
    assert.ok(r.markdown.includes("앞시트") && r.markdown.includes("첫행"))
    const w = (r.warnings ?? []).find(x => x.message.startsWith("XLS 레코드"))
    assert.equal(w?.page, 2)
    assert.equal(w?.message, "XLS 레코드 1,000,000개 상한에서 읽기를 멈춰 시트 \"명부\" 의 뒤쪽 내용이 빠졌습니다")
  })

  it("상한 안의 통합 문서는 경고가 없다", async () => {
    const r = await parse(makeXls([{ name: "S", records: [label(0, 0, "가"), label(1, 0, "나")] }]))
    assert.ok(r.success)
    if (r.success) assert.equal(r.warnings, undefined)
  })
})

describe("XLS 시트 수 상한", () => {
  it("시트 120개: 앞 100개만 읽고 XLSX 와 같은 문구로 알린다", async () => {
    const xls = await parse(makeXls(Array.from({ length: 120 }, (_, i) => ({ name: `S${i + 1}`, records: [label(0, 0, `값${i + 1}끝`)] }))))
    const xlsx = await parse(new Uint8Array(await makeXlsx(Array.from({ length: 120 }, (_, i) => ({ name: `S${i + 1}`, rows: `<row r="1">${inlineCell("A1", `값${i + 1}끝`)}</row>` })))).buffer)
    assert.ok(xls.success && xlsx.success)
    if (!xls.success || !xlsx.success) return
    assert.ok(xls.markdown.includes("값100끝") && !xls.markdown.includes("값101끝"))
    const cap = (ws: typeof xls.warnings) => (ws ?? []).filter(w => w.message.includes("뒤 시트")).map(w => `${w.code} ${w.message}`)
    assert.deepEqual(cap(xls.warnings), ["PARTIAL_PARSE 시트 120개 가운데 앞 100개만 읽었습니다. 뒤 시트 20개는 빠졌으니 파일을 나눠 다시 넣으세요."])
    assert.deepEqual(cap(xls.warnings), cap(xlsx.warnings))
  })
})
