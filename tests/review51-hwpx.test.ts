/**
 * 51차 리뷰 재현: HWPX 표 격자 (src/hwpx/table-build.ts completeTable, table/builder.ts buildTable budget).
 * 칸마다 cellAddr 행·열을 엇갈리게 둔 계단꼴 칸 1만 200개 표 하나(32KB)가 1만×196 격자(칸 200만)였고, 문서 단위 칸 예산이 없어
 * 표 수만큼 곱해졌다(표 4개 126KB 최대 RSS 1.8GB·17.6초). HWP3·HWP5 와 같은 규칙으로 표 대신 칸 글을 문단으로 내고
 * TRUNCATED_TABLE 로 알린다. 메모리는 자식 프로세스 최대 RSS 로 잰다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync } from "node:child_process"
import { parse } from "../src/index.js"
import { MARK, hwpxDoc, hwpxTable, plain, staircase } from "./review51-hwp5.js"
import { budget } from "./time-budget.js"

const child = join(dirname(fileURLToPath(import.meta.url)), "review51-hwp5-child.ts")
interface ChildOut { ok: boolean; fileKB: number; ms: number; baseRssMB: number; maxRssMB: number; tables: number; marks: number; warnings: string[] }
function runChild(kind: "stair" | "wide", tables: number, size: number): ChildOut {
  const out = execFileSync(process.execPath, ["--import", "tsx", child, "hwpx", kind, String(tables), String(size)], { encoding: "utf8", maxBuffer: 1 << 20, timeout: 180_000 })
  return JSON.parse(out.trim().split("\n").pop()!)
}
const tableShapes = (r: Awaited<ReturnType<typeof parse>>): string[] =>
  r.success ? r.blocks.filter(b => b.type === "table").map(b => `${b.table!.rows}x${b.table!.cols}`) : []

describe("HWPX 계단꼴 표 격자 폭증", () => {
  it("계단꼴 칸 1만 200개 표 4개는 표 대신 칸 글을 문단으로 내고 경고한다 (격자 1만×196 4벌을 세우지 않는다)", () => {
    const r = runChild("stair", 4, 10_200)
    assert.ok(r.ok, String(r.warnings))
    assert.equal(r.tables, 0, "계단꼴 표는 표로 세우지 않는다")
    assert.equal(r.marks, 4 * 10_200, "칸 글은 모두 남는다")
    assert.ok(r.warnings.some(w => w.startsWith("TRUNCATED_TABLE 표 4개는 격자 칸 수가 셀 수의 64배")), String(r.warnings))
    assert.ok(r.maxRssMB - r.baseRssMB < 300 && r.ms < budget(5_000), `입력 ${r.fileKB}KB → 최대 RSS ${r.maxRssMB}MB(시작 ${r.baseRssMB}MB), ${r.ms}ms`)
  })

  it("비율 안의 표도 문서 칸 예산(200만 칸)을 넘으면 그 뒤 표는 문단으로", () => {
    const r = runChild("wide", 3, 4_999)
    assert.ok(r.ok, String(r.warnings))
    assert.equal(r.tables, 2)
    assert.equal(r.marks, 3 * 4_999, "예산 밖 표의 칸 글도 남는다")
    assert.ok(r.warnings.some(w => w.startsWith("TRUNCATED_TABLE 표 1개는")), String(r.warnings))
    assert.ok(r.maxRssMB - r.baseRssMB < 900, `최대 RSS ${r.maxRssMB}MB(시작 ${r.baseRssMB}MB)`)
  })

  it("같은 문서의 보통 표는 표로 남고, 계단꼴 표만 칸 글 문단이 그 자리에 온다", async () => {
    const r = await parse(await hwpxDoc([hwpxTable(plain(3, 3)), hwpxTable(staircase(300)), hwpxTable(plain(2, 2))]))
    assert.ok(r.success)
    if (!r.success) return
    assert.deepEqual(tableShapes(r), ["3x3", "2x2"])
    assert.equal(r.markdown.split(MARK).length - 1, 300)
    assert.ok(r.markdown.indexOf("r2c2") < r.markdown.indexOf(MARK) && r.markdown.lastIndexOf(MARK) < r.markdown.lastIndexOf("r1c1"))
    assert.deepEqual(r.warnings?.map(w => w.code), ["TRUNCATED_TABLE"])
  })

  it("칸 안 계단꼴 표: 바깥 표는 그대로, 안쪽 표 글은 바깥 칸 글로 남는다", async () => {
    const r = await parse(await hwpxDoc([hwpxTable(plain(2, 2), new Map([[0, hwpxTable(staircase(300))]]))]))
    assert.ok(r.success)
    if (!r.success) return
    assert.deepEqual(tableShapes(r), ["2x2"])
    const outer = r.blocks.find(b => b.type === "table")!.table!
    assert.ok(outer.cells[0][0].text.startsWith("r0c0"))
    assert.equal(outer.cells[0][0].text.split(MARK).length - 1, 300)
    assert.equal(outer.cells[0][0].blocks?.some(b => b.type === "table") ?? false, false, "안쪽 표는 표로 세우지 않는다")
    assert.deepEqual(r.warnings?.map(w => w.code), ["TRUNCATED_TABLE"])
  })

  it("보통 표만 있는 문서는 경고가 없다", async () => {
    const r = await parse(await hwpxDoc([hwpxTable(plain(3, 3)), hwpxTable(plain(40, 5))]))
    assert.ok(r.success)
    if (!r.success) return
    assert.deepEqual(tableShapes(r), ["3x3", "40x5"])
    assert.equal(r.warnings, undefined)
  })
})
