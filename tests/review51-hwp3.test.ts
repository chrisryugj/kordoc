/**
 * 51차 리뷰 재현: HWP3 표 격자 (src/hwp3/table.ts·parser.ts parseTableLike, hwp5/ir-assemble.ts buildAddressedTable).
 * - 셀마다 x·y 를 하나씩 달리한 계단꼴 셀 1만 200개 표 하나가 1만×200 격자(칸 200만)였고, 문서 단위 칸 예산이 없어 표 수만큼
 *   곱해졌다(표 4개 176KB 가 최대 RSS 1.3GB·6.8초, 8개 351KB 가 2.5GB·13.9초)
 * - 200열 밖 칸 글이 마지막 열에 합쳐지는데 경고가 없었다(HWP5 는 TRUNCATED_TABLE)
 * 메모리는 자식 프로세스 최대 RSS 로 잰다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync } from "node:child_process"
import { parseHwp3Document } from "../src/hwp3/parser.js"
import { hwp3CellGrid } from "../src/hwp3/table.js"
import { docOfTables, staircase, type CellSpec } from "./review51-hwp3.js"
import { budget } from "./time-budget.js"

const child = join(dirname(fileURLToPath(import.meta.url)), "review51-hwp3-child.ts")
interface ChildOut { ok: boolean; fileKB: number; ms: number; baseRssMB: number; maxRssMB: number; tables: number; marks: number; warnings: string[] }
function runChild(kind: "stair" | "wide", tables: number, size: number): ChildOut {
  const out = execFileSync(process.execPath, ["--import", "tsx", child, kind, String(tables), String(size)], { encoding: "utf8", maxBuffer: 1 << 20, timeout: 120_000 })
  return JSON.parse(out.trim().split("\n").pop()!)
}

const cellInfo = (cells: CellSpec[]): Buffer => Buffer.concat(cells.map(c => {
  const b = Buffer.alloc(27)
  b.writeUInt16LE(c.x, 4); b.writeUInt16LE(c.y, 6); b.writeUInt16LE(c.w, 8); b.writeUInt16LE(c.h, 10)
  return b
}))

describe("HWP3 계단꼴 표 격자 폭증", () => {
  it("계단꼴 셀 1만 200개 표 4개는 표 대신 칸 글을 문단으로 내고 경고한다 (격자 1만×200 4벌을 세우지 않는다)", () => {
    const r = runChild("stair", 4, 10_200)
    assert.ok(r.ok, String(r.warnings))
    assert.equal(r.tables, 0, "계단꼴 표는 표로 세우지 않는다")
    assert.equal(r.marks, 4 * 10_200, "칸 글은 모두 남는다")
    assert.ok(r.warnings.some(w => w.startsWith("TRUNCATED_TABLE 표 4개는 격자 칸 수가 셀 수의 64배")), String(r.warnings))
    assert.ok(r.maxRssMB - r.baseRssMB < 200 && r.ms < budget(5_000), `입력 ${r.fileKB}KB → 최대 RSS ${r.maxRssMB}MB(시작 ${r.baseRssMB}MB), ${r.ms}ms`)
  })

  it("비율 안의 표도 문서 칸 예산(200만 칸)을 넘으면 그 뒤 표는 문단으로", () => {
    // 표마다 격자 5,000 × 200 = 100만 칸(셀 20,196개, 50배). 둘째 표까지 200만 칸, 셋째는 예산 밖
    const r = runChild("wide", 3, 4_999)
    assert.ok(r.ok, String(r.warnings))
    assert.equal(r.tables, 2)
    assert.equal(r.marks, 3 * 4_999, "예산 밖 표의 칸 글도 남는다")
    assert.ok(r.warnings.some(w => w.startsWith("TRUNCATED_TABLE 표 1개는")), String(r.warnings))
    assert.ok(r.maxRssMB - r.baseRssMB < 700, `최대 RSS ${r.maxRssMB}MB(시작 ${r.baseRssMB}MB)`)
  })

  it("hwp3CellGrid: 성긴 격자는 이웃 탐색 전에 null, 보통 표는 그대로", () => {
    assert.equal(hwp3CellGrid(cellInfo(staircase(1_000)), 1_000), null)
    const g = hwp3CellGrid(cellInfo([{ x: 0, y: 0, w: 100, h: 50 }, { x: 100, y: 0, w: 100, h: 50 }, { x: 0, y: 50, w: 200, h: 50 }]), 3)
    assert.deepEqual(g && { rows: g.rows, cols: g.cols, cells: g.cells }, {
      rows: 2, cols: 2, cells: [{ row: 0, col: 0, rowSpan: 1, colSpan: 1 }, { row: 0, col: 1, rowSpan: 1, colSpan: 1 }, { row: 1, col: 0, rowSpan: 1, colSpan: 2 }],
    })
  })

  it("보통 표(3×3 + 병합)는 표로 남고 경고가 없다", () => {
    const cells: CellSpec[] = []
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) if (!(r === 1 && c === 2)) cells.push({ x: c * 100, y: r * 50, w: 100, h: r === 0 && c === 2 ? 100 : 50, text: `${r}${c}` })
    const res = parseHwp3Document(docOfTables([cells]))
    const t = res.blocks.find(b => b.type === "table")?.table
    assert.ok(t)
    assert.equal(`${t.rows}x${t.cols}`, "3x3")
    assert.equal(t.cells[0][2].rowSpan, 2)
    assert.equal(res.warnings, undefined)
  })
})

describe("HWP3 200열 밖 칸", () => {
  it("250열 표: 201~250번째 칸 글은 마지막 열에 합치고 TRUNCATED_TABLE 로 알린다", () => {
    const cells = Array.from({ length: 250 }, (_, k) => ({ x: k * 10, y: 0, w: 10, h: 10, text: `C${k + 1}` }))
    const res = parseHwp3Document(docOfTables([cells]))
    const t = res.blocks.find(b => b.type === "table")!.table!
    assert.equal(t.cols, 200)
    const last = t.cells[0][199].text
    for (const k of [200, 201, 250]) assert.ok(last.includes(`C${k}`), `C${k} 가 마지막 칸에 있어야 한다: ${last.slice(0, 40)}…`)
    assert.deepEqual(res.warnings?.map(w => `${w.code} ${w.message}`), ["TRUNCATED_TABLE 표 칸 50개가 격자 상한(열 200·칸 2000000) 밖이라 마지막 칸에 글을 합쳤습니다"])
  })
})
