/** 65차 pdf-num-1: 이웃 칸 글 사이가 글자 크기의 0.1~0.6배인 촘촘한 표(칸마다 글 상태를 감싸지 않는 제작기)에서 두 칸의 수가 한 수로 붙던 것 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { joinTrackedDigits } from "../src/pdf/text-line.js"
import { cells, grid, makePdf, text } from "./review65-pdf-helpers.js"

const tableOf = async (content: string): Promise<string[][]> => {
  const r = await parse(makePdf([{ content }]), { ocr: false })
  assert.ok(r.success)
  const t = r.blocks.filter(b => b.table)
  assert.equal(t.length, 1, r.markdown)
  return t[0].table!.cells.map(row => row.map(c => c.text))
}

describe("촘촘한 표의 이웃 칸 글은 칸 경계에서 가른다", () => {
  for (const q of [false, true]) {
    it(`금액 칸${q ? " (칸마다 q … Q, 종전에도 맞음)" : " (BT … ET 만)"}`, async () => {
      const rows = [["부서", "예산액", "집행액", "잔액"], ["건설과", "12,345,678", "11,900,000", "445,678"], ["합계", "111,111,110", "110,000,250", "1,110,860"]]
      const body = grid(40, 780, [60, 64, 64, 56], rows.map((r, i) => r.map((s, k) => ({ t: [s], al: i && k ? "r" as const : "c" as const }))), { size: 9, pad: 2, q })[0]
      assert.deepEqual(await tableOf(text(40, 800, "부서별 집행 현황", 13) + body), rows)
    })
    it(`당직표 날짜 머리 1~31${q ? " (q … Q)" : ""}`, async () => {
      const rows = [["성명", ...Array.from({ length: 31 }, (_, i) => String(i + 1))], ["홍길동", ...Array.from({ length: 31 }, (_, i) => "주야비휴"[i % 4]!)]]
      assert.deepEqual(await tableOf(text(40, 800, "2026년 12월 당직 근무표", 13) + grid(40, 780, [40, ...Array(31).fill(14)], rows.map(r => cells(r)), { size: 9, q })[0]), rows)
    })
    it(`글 칸${q ? " (q … Q)" : ""}`, async () => {
      const rows = [["연번", "성명", "직급", "부서"], ["1", "홍길동", "주무관", "총무과"], ["2", "김철수", "사무관", "회계과"]]
      assert.deepEqual(await tableOf(text(40, 800, "교육 참석자 명단", 13) + grid(40, 780, [26, 31, 31, 31], rows.map(r => cells(r)), { size: 9, q })[0]), rows)
    })
  }

  it("칸보다 넓어 왼 변을 넘은 오른쪽 정렬 금액 (ReportLab 55pt 칸)", async () => {
    const rows = [["부서", "예산액", "집행액", "잔액"], ["건설과", "12,345,678", "11,900,000", "445,678"], ["합계", "111,111,110", "110,000,250", "1,110,860"]]
    const body = grid(40, 780, [60, 55, 55, 50], rows.map((r, i) => r.map((s, k) => ({ t: [s], al: i && k ? "r" as const : "c" as const }))), { size: 9, pad: 2, q: false })[0]
    assert.deepEqual(await tableOf(text(40, 800, "부서별 집행 현황", 13) + body), rows)
  })

  it("한 칸 안에서 벌어진 글은 그 칸에 둔다", async () => {
    const rows = [["구분", "내용"], ["일시", "2026년 12월"]]
    // 칸 안 두 낱말 사이를 글자 틈으로만 벌린다(공백 글리프 없음)
    const body = grid(40, 780, [60, 200], [cells(rows[0]!), [{ t: ["일시"], al: "c" }, { t: [""] }]], { q: false })[0] + text(105, 749, "2026년", 10, false) + text(105 + 34 + 3, 749, "12월", 10, false)
    assert.deepEqual(await tableOf(text(40, 800, "행사 개요", 13) + body), rows)
  })
})

describe("띄운 숫자 조각 (joinTrackedDigits)", () => {
  it("온전한 수 둘이 나란하면 공백을 지우지 않는다", () => {
    assert.equal(joinTrackedDigits("109,731 90,176", 0), "109,731 90,176")
    assert.equal(joinTrackedDigits("4.0 11,150", 0), "4.0 11,150")
    assert.equal(joinTrackedDigits("2018 2019 2020", 0), "2018 2019 2020")
  })
  it("천 단위까지 온전한 금액 옆의 한 자리 수도 따로 선 수다", () => {
    assert.equal(joinTrackedDigits("12,345 6", 0), "12,345 6")
    assert.equal(joinTrackedDigits("6 12,345", 0), "6 12,345")
    assert.equal(joinTrackedDigits("1,234 2,345 5", 0), "1,234 2,345 5")
    // 낱말 안에도 틈이 있으면 자간이다
    assert.equal(joinTrackedDigits("12,345 6", 0.06), "12,3456")
  })
  it("자간을 벌린 한 수는 종전대로 붙인다", () => {
    assert.equal(joinTrackedDigits("45 0 -7 3 40 )"), "450-7340)")
    assert.equal(joinTrackedDigits("9 0 0", 0), "900")
    assert.equal(joinTrackedDigits("1, 461", 0), "1,461")
    assert.equal(joinTrackedDigits("2,519 (76)", 0), "2,519(76)")
    // 낱말 안에도 글자 틈이 있는 제목 (0.06em)
    assert.equal(joinTrackedDigits("20 26", 0.06), "2026")
  })
})
