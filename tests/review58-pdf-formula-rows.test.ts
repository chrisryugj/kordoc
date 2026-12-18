/**
 * 58차 리뷰: 3줄 식("xy" 위, "Q = … , h" 가운데, "zw" 아래)이 한 쪽에 수만 묶음 이어지면 메모리가 줄 수의 제곱으로 늘었다
 * (8천 묶음 1.07GB, 1만 6천 묶음 172KB PDF 가 3GB 초과).
 * - 괘선 없는 표(cluster-detector) 후처리 1 이 한 열만 찬 행을 앞 행에 합칠 때마다 글줄을 옮기고 칸 글을 다시 이어,
 *   이어지는 행 사슬마다 글줄 수 제곱만큼 글이 쌓였다(2천 묶음에서 글줄 400만 번 옮기고 2,800만 자)
 * - 좁은 세로 틈의 두 단 판정(xy-cut isProseGutter)이 조각마다 줄 목록을 처음부터 찾아 조각 × 줄
 * 시험 크기는 고치기 전 코드도 수백 MB 안에서 끝나게 작게 잡았다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { detectClusterTables, type ClusterItem } from "../src/pdf/cluster-detector.js"
import { xyCutOrder } from "../src/pdf/xy-cut.js"
import type { NormItem } from "../src/pdf/text-line.js"

const item = (text: string, x: number, y: number, w: number): NormItem =>
  ({ text, x, y, w, h: 10, fontSize: 10, fontName: "F", isHidden: false }) as NormItem

/** 묶음 n 개: 묶음마다 위 "xy", 가운데 "Q =" ", h", 아래 "zw" (리뷰 재현 PDF 에서 표 판정에 들어온 자리·폭) */
function formulas(n: number): NormItem[] {
  const out: NormItem[] = []
  for (let k = 0; k < n; k++) {
    const y = 20 * n + 50 - k * 20
    out.push(item("xy", 100, y + 5, 10), item("Q =", 50, y, 16), item(", h", 130, y, 11), item("zw", 100, y - 5, 12))
  }
  return out
}

const time = (f: () => void) => { const t = performance.now(); f(); return performance.now() - t }

test("괘선 없는 표: 한 열 행 사슬을 합친 칸 글을 끝에 한 번만 잇는다 (16배 크기에 시간 48배 미만)", () => {
  const run = (n: number) => detectClusterTables(formulas(n) as ClusterItem[], 1)
  run(200) // 데우기
  const small = Math.min(time(() => run(250)), time(() => run(250)), time(() => run(250))), large = time(() => run(4000))
  // 고치기 전: 500 → 4천 묶음 25.8배(8배 크기)
  assert.ok(large < small * 48, `250 묶음 ${small.toFixed(0)}ms → 4천 묶음 ${large.toFixed(0)}ms (${(large / small).toFixed(1)}배, 선형이면 16배)`)
})

test("괘선 없는 표: 이어지는 행 사슬·항목 표지 행·다른 열 행이 섞여도 칸 글은 행마다 잇던 때와 같다", () => {
  const table = (variant: number) => {
    const items: NormItem[] = []
    let y = 700
    const row = (cells: [string, number][]) => { for (const [t, x] of cells) items.push(item(t, x, y, t.length * (variant ? 6 : 9))); y -= 14 }
    row([["번호", 50], ["사업 내용", 150], ["비고", 400]])
    for (let k = 1; k <= 5; k++) {
      row([[String(k), 50], ["사업 설명 첫 줄입니다", 150], ["완료", 400]])
      for (let j = 0; j < k; j++) row([[j === 1 && variant ? "- 항목 표" : `이어지는 ${j + 2}째 줄 글`, 150]])
      if (variant && k === 3) row([["오른쪽 끝 글", 400]])
    }
    return detectClusterTables(items as ClusterItem[], 1).map(t => t.table.cells.map(r => r.map(c => c.text + (c.colSpan > 1 ? "@" + c.colSpan : ""))))
  }
  const first = "사업 설명 첫 줄입니다 이어지는 2째 줄 글"
  // 고치기 전 코드의 출력
  assert.deepEqual(table(0), [[["번호", "사업 내용", "비고"], ["1", first, "완료"], ["2", first, "완료"], ["이어지는 3째 줄 글@3", "", ""],
    ["3", first + " 이어지는 3째 줄 글 이어지는 4째 줄 글", "완료"], ["4", first + " 이어지는 3째 줄 글 이어지는 4째 줄 글", "완료"],
    ["이어지는 5째 줄 글@3", "", ""], ["5", first, "완료"]]])
  assert.deepEqual(table(1), [[["번호", "사업 내용", "비고"], ["1", first, "완료"], ["2", first, "완료"], ["- 항목 표@3", "", ""], ["3", first, "완료"],
    ["", "- 항목 표 이어지는 4째 줄 글", ""], ["오른쪽 끝 글@3", "", ""], ["4", first, "완료"], ["", "- 항목 표 이어지는 4째 줄 글", ""],
    ["이어지는 5째 줄 글@3", "", ""], ["5", first, "완료"]]])
})

test("xy-cut 좁은 세로 틈 두 단 판정이 조각 수에 선형이다 (같은 총량에서 큰 입력 한 번이 작은 입력 8번의 3배 미만)", () => {
  // 틈(34pt)이 절단 문턱(40)보다 좁아 두 단 판정(isProseGutter)으로 간다
  const run = (n: number) => xyCutOrder(formulas(n), 40)
  run(300) // 데우기
  // 2천 묶음 한 번은 1ms 안팎이라 흔들림이 비율을 키운다(4.25.77 게시 70배, 4.25.105 게시 25.5배). 같은 총량인 2천 묶음 8번과
  // 1만 6천 묶음 1번을 견준다: 선형이면 비슷하고, 제곱이면 1만 6천 쪽이 8배 든다. 양쪽 모두 가장 빠른 값을 쓴다
  const eight = () => { for (let k = 0; k < 8; k++) run(2000) }
  const small = Math.min(time(eight), time(eight), time(eight))
  const large = Math.min(time(() => run(16000)), time(() => run(16000)), time(() => run(16000)))
  // 고치기 전: 1천 → 8천에 56배(같은 총량 기준 7배)
  assert.ok(large < small * 3, `2천 묶음 8번 ${small.toFixed(0)}ms, 1만 6천 묶음 1번 ${large.toFixed(0)}ms (${(large / small).toFixed(1)}배, 선형이면 1배 안팎)`)
})
