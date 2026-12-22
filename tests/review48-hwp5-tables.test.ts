/**
 * 48차 리뷰 재현: HWP5 표 선언 크기.
 * - TABLE 레코드 행·열(u16)을 그대로 믿어 칸 하나 표 3개(3KB)가 1만×200 격자를 그렸다(7.7초, 마크다운 1,806만 자)
 * - 1만 행·200열 넘는 표의 뒤 칸 글이 경고 없이 빠졌다(같은 문서 HWPX 는 남긴다)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parseHwp5Document } from "../src/hwp5/parser.js"
import type { HwpRecord } from "../src/hwp5/record.js"
import { paraHeader, paraText, charShape, rec, ctrlHeader, tableRec, listHeader } from "./fixtures/hwp5-records.js"
import { packHwp5 } from "./review48-hwp5.js"
import { budget } from "./time-budget.js"

function timed<T>(f: () => T): [T, number] { const t0 = Date.now(); const r = f(); return [r, Date.now() - t0] }

/** 8바이트 TABLE 레코드(행 크기 배열 없음)에 행·열 65535 를 적고 칸은 하나만 둔 표 */
function declaredHugeTable(cell: HwpRecord, text = "x"): HwpRecord[] {
  const t = Buffer.alloc(8)
  t.writeUInt16LE(65535, 4)
  t.writeUInt16LE(65535, 6)
  return [paraHeader(0), paraText(1, [{ ctrl: "tbl " }]), charShape(1, [[0, 0]]), ctrlHeader(1, "tbl ", { tac: false, w: 1000, h: 1000 }), rec(0x4d, 2, t),
    cell, paraHeader(2), paraText(3, [text]), charShape(3, [[0, 0]])]
}

/** 1문단 = 표 1개(rows×cols), 칸마다 글 */
function tablePara(rows: number, cols: number, cellText: (r: number, c: number) => string): HwpRecord[] {
  const out: HwpRecord[] = [paraHeader(0), paraText(1, [{ ctrl: "tbl " }]), charShape(1, [[0, 0]]), ctrlHeader(1, "tbl ", { tac: false, w: 1000 * cols, h: 1000 * rows }), tableRec(2, rows, cols)]
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    out.push(listHeader(2, { col: c, row: r, w: 1000, h: 1000 }), paraHeader(2), paraText(3, [cellText(r, c)]), charShape(3, [[0, 0]]))
  }
  return out
}

describe("HWP5 표 선언 크기", () => {
  it("칸 하나(행 9999·열 199 좌표)짜리 표 3개가 1만×200 격자를 그리지 않는다", () => {
    const one = () => declaredHugeTable(listHeader(2, { col: 199, row: 9999, w: 1000, h: 1000 }))
    const buf = packHwp5([[...one(), ...one(), ...one()]], { compressed: true })
    const [r, ms] = timed(() => parseHwp5Document(buf))
    assert.ok(ms < budget(1500) && r.markdown.length < 200_000, `${ms}ms, markdown ${r.markdown.length}자`)
    assert.equal(r.markdown.split("x").length - 1, 3, "칸 글은 그대로")
  })

  it("좌표 없는 짧은 칸 하나짜리 표 20개도 표마다 200만 칸을 만들지 않는다", () => {
    const recs: HwpRecord[] = []
    for (let i = 0; i < 20; i++) recs.push(...declaredHugeTable(rec(0x48, 2, Buffer.from([1, 0])), `칸${i}`))
    const [r, ms] = timed(() => parseHwp5Document(packHwp5([recs], { compressed: true })))
    assert.ok(ms < budget(1500), `${ms}ms`)
    assert.ok(r.markdown.includes("칸0") && r.markdown.includes("칸19"))
  })

  it("rowSpan·colSpan 65535 칸 하나도 격자를 선언 크기로 늘리지 않는다", () => {
    const recs: HwpRecord[] = []
    for (let i = 0; i < 10; i++) recs.push(...declaredHugeTable(listHeader(2, { col: 0, row: 0, cs: 65535, rs: 65535, w: 1000, h: 1000 })))
    const [r, ms] = timed(() => parseHwp5Document(packHwp5([recs], { compressed: true })))
    assert.ok(ms < budget(1500) && r.markdown.length < 200_000, `${ms}ms, markdown ${r.markdown.length}자`)
  })
})

describe("HWP5 표 행·열 상한", () => {
  it("열 둘인 1만 1줄 표는 칸 예산 안이라 마지막 줄까지 표로 낸다", () => {
    const rows = 10_001
    const r = parseHwp5Document(packHwp5([tablePara(rows, 2, (ri, ci) => ci === 0 ? `이름${ri}` : `010-0000-${String(ri).padStart(4, "0")}`)], { compressed: true }))
    assert.ok(r.markdown.includes(`| 이름${rows - 1} | 010-0000-${rows - 1} |`), "마지막 줄이 표 행으로 없다")
    assert.equal((r.warnings ?? []).filter(w => w.code === "TRUNCATED_TABLE").length, 0)
  })

  it("열 210개 표의 200열 뒤 칸 글은 마지막 열 칸에 합치고 TRUNCATED_TABLE 경고", () => {
    const r = parseHwp5Document(packHwp5([tablePara(2, 210, (ri, ci) => `칸${ri}_${ci}`)], { compressed: true }))
    for (const t of ["칸0_209", "칸1_200", "칸1_209"]) assert.ok(r.markdown.includes(t), `${t} 없음`)
    assert.ok((r.warnings ?? []).some(w => w.code === "TRUNCATED_TABLE"), JSON.stringify(r.warnings))
  })

  it("정상 표는 선언 그대로 (3행 2열, 둘째 열 세로 병합)", () => {
    const recs: HwpRecord[] = [paraHeader(0), paraText(1, [{ ctrl: "tbl " }]), charShape(1, [[0, 0]]), ctrlHeader(1, "tbl ", { tac: false, w: 2000, h: 3000 }), tableRec(2, 3, 2)]
    const cells: Array<[number, number, number, string]> = [[0, 0, 1, "가"], [0, 1, 3, "병합"], [1, 0, 1, "나"], [2, 0, 1, "다"]]
    for (const [row, col, rs, text] of cells) recs.push(listHeader(2, { col, row, rs, w: 1000, h: 1000 }), paraHeader(2), paraText(3, [text]), charShape(3, [[0, 0]]))
    const r = parseHwp5Document(packHwp5([recs], { compressed: true }))
    const t = r.blocks.find(b => b.type === "table")?.table
    assert.equal(t?.rows, 3)
    assert.equal(t?.cols, 2)
    assert.equal(t?.cells[0][1].rowSpan, 3)
    assert.equal(r.warnings, undefined)
  })
})
