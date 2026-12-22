/**
 * 51차 리뷰 재현: HWP5 표 격자 (src/hwp5/body.ts parseTableControl, table/builder.ts claimTableCells).
 * 칸마다 행·열 자리를 엇갈리게 둔 계단꼴 칸 1만 200개 표 하나(32KB)가 1만×200 격자(칸 200만)였고, 문서 단위 칸 예산이 없어
 * 표 수만큼 곱해졌다(표 1개 최대 RSS 0.7GB·3.9초, 4개 116KB). HWP3 와 같은 규칙: 격자가 셀 수의 64배를 넘거나 문서 누계가
 * 200만 칸을 넘으면 표 대신 칸 글을 문단으로 내고 TRUNCATED_TABLE 로 알린다. 메모리는 자식 프로세스 최대 RSS 로 잰다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync } from "node:child_process"
import { parseHwp5Document } from "../src/hwp5/parser.js"
import { MARK, hwp5Doc, plain, staircase } from "./review51-hwp5.js"
import { budget } from "./time-budget.js"

const child = join(dirname(fileURLToPath(import.meta.url)), "review51-hwp5-child.ts")
interface ChildOut { ok: boolean; fileKB: number; ms: number; baseRssMB: number; maxRssMB: number; tables: number; marks: number; warnings: string[] }
function runChild(kind: "stair" | "wide", tables: number, size: number): ChildOut {
  const out = execFileSync(process.execPath, ["--import", "tsx", child, "hwp5", kind, String(tables), String(size)], { encoding: "utf8", maxBuffer: 1 << 20, timeout: 180_000 })
  return JSON.parse(out.trim().split("\n").pop()!)
}

describe("HWP5 계단꼴 표 격자 폭증", () => {
  it("계단꼴 칸 1만 200개 표 4개는 표 대신 칸 글을 문단으로 내고 경고한다 (격자 1만×200 4벌을 세우지 않는다)", () => {
    const r = runChild("stair", 4, 10_200)
    assert.ok(r.ok, String(r.warnings))
    assert.equal(r.tables, 0, "계단꼴 표는 표로 세우지 않는다")
    assert.equal(r.marks, 4 * 10_200, "칸 글은 모두 남는다")
    assert.ok(r.warnings.some(w => w.startsWith("TRUNCATED_TABLE 표 4개는 격자 칸 수가 셀 수의 64배")), String(r.warnings))
    assert.ok(r.maxRssMB - r.baseRssMB < 200 && r.ms < budget(5_000), `입력 ${r.fileKB}KB → 최대 RSS ${r.maxRssMB}MB(시작 ${r.baseRssMB}MB), ${r.ms}ms`)
  })

  it("비율 안의 표도 문서 칸 예산(200만 칸)을 넘으면 그 뒤 표는 문단으로", () => {
    // 표마다 격자 5,000 × 200 = 100만 칸(칸 20,196개, 50배). 둘째 표까지 200만 칸, 셋째는 예산 밖
    const r = runChild("wide", 3, 4_999)
    assert.ok(r.ok, String(r.warnings))
    assert.equal(r.tables, 2)
    assert.equal(r.marks, 3 * 4_999, "예산 밖 표의 칸 글도 남는다")
    assert.ok(r.warnings.some(w => w.startsWith("TRUNCATED_TABLE 표 1개는")), String(r.warnings))
    assert.ok(r.maxRssMB - r.baseRssMB < 700, `최대 RSS ${r.maxRssMB}MB(시작 ${r.baseRssMB}MB)`)
  })

  it("같은 문서의 보통 표는 표로 남고, 계단꼴 표만 칸 글 문단이 그 자리에 온다", () => {
    const r = parseHwp5Document(hwp5Doc([plain(3, 3), staircase(300), plain(2, 2)]))
    const tables = r.blocks.filter(b => b.type === "table").map(b => `${b.table!.rows}x${b.table!.cols}`)
    assert.deepEqual(tables, ["3x3", "2x2"])
    assert.equal(r.markdown.split(MARK).length - 1, 300)
    // 문단은 두 표 사이에 온다
    assert.ok(r.markdown.indexOf("r2c2") < r.markdown.indexOf(MARK) && r.markdown.lastIndexOf(MARK) < r.markdown.lastIndexOf("r1c1"))
    assert.deepEqual(r.warnings?.map(w => w.code), ["TRUNCATED_TABLE"])
  })

  it("보통 표만 있는 문서는 경고가 없다", () => {
    const r = parseHwp5Document(hwp5Doc([plain(3, 3), plain(40, 5)]))
    assert.deepEqual(r.blocks.filter(b => b.type === "table").map(b => `${b.table!.rows}x${b.table!.cols}`), ["3x3", "40x5"])
    assert.equal(r.warnings, undefined)
  })
})
