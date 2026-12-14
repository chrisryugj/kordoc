/** 65차 pdf-xpage-1: 머리 행을 쪽마다 되풀이하는 표에서 쪽 경계의 서로 다른 두 행이 한 행으로 합쳐지던 것 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { cells, grid, makePdf, text, type Cell } from "./review65-pdf-helpers.js"

const head = cells(["사업명", "담당 부서", "예산액"])
const row = (name: string, dept: string, amount: string): Cell[] => [{ t: name.split("\n") }, { t: [dept], al: "c" }, { t: [amount], al: "r" }]
const join = async (last: Cell[], first: Cell[]): Promise<string[][]> => {
  const p1 = Array.from({ length: 30 }, (_, i) => row(`단위 사업 ${i + 1}`, ["총무과", "복지과", "교통과"][i % 3]!, (1200 + i * 37).toLocaleString("en-US")))
  const p2 = Array.from({ length: 6 }, (_, i) => row(`단위 사업 ${i + 41}`, "건설과", (3000 + i * 41).toLocaleString("en-US")))
  const r = await parse(makePdf([
    { content: text(60, 800, "부서별 사업 예산", 13) + grid(60, 785, [160, 80, 70], [head, ...p1, last])[0] + text(295, 30, "1") },
    { content: grid(60, 800, [160, 80, 70], [head, first, ...p2])[0] + text(295, 30, "2") },
  ]), { ocr: false })
  assert.ok(r.success)
  const tables = r.blocks.filter(b => b.table)
  assert.equal(tables.length, 1)
  return tables[0].table!.cells.slice(31, -6).map(x => x.map(c => c.text))
}

describe("쪽 경계의 독립된 두 사업", () => {
  it("앞 쪽 끝 사업명이 칸을 거의 채워도 금액이 저마다 있으면 두 행이다", async () => {
    assert.deepEqual(await join(row("공원 산책로 조성 및 안전 점검", "공원녹지과", "45,300"), row("하천 정화 활동 지원", "환경과", "1,030")),
      [["공원 산책로 조성 및 안전 점검", "공원녹지과", "45,300"], ["하천 정화 활동 지원", "환경과", "1,030"]])
  })
  for (const [a, b] of [["45,300원", "1,030원"], ["12명", "8명"], ["-", "1,030"]]) it(`단위를 적은 값과 줄표 칸: ${a} / ${b}`, async () => {
    assert.deepEqual(await join(row("공원 산책로 조성 및 안전 점검", "공원녹지과", a), row("하천 정화 활동 지원", "환경과", b)),
      [["공원 산책로 조성 및 안전 점검", "공원녹지과", a], ["하천 정화 활동 지원", "환경과", b]])
  })
  it("비율 칸도 같다", async () => {
    assert.deepEqual(await join(row("공원 산책로 조성 및 안전 점검", "공원녹지과", "95.8%"), row("하천 정화 활동 지원", "환경과", "-1.2%")),
      [["공원 산책로 조성 및 안전 점검", "공원녹지과", "95.8%"], ["하천 정화 활동 지원", "환경과", "-1.2%"]])
  })
})
