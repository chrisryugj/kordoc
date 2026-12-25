/**
 * 50차 리뷰 렌더 제곱 시간 재현(자식 프로세스 렌더 시간, 문턱은 기계 부하를 보고 넉넉히):
 * - R2 큰 표: 열 경계 가장 긴 길이 경계마다 모든 칸을, 행 조각 계획이 행마다 cells.filter 를 훑었다. 같은 꼴로 경계 전파(거꾸로 적힌 칸),
 *   여러 행 칸 행 높이 풀이(아래에서 위로만 풀리는 사슬), 머리 행 반복·행 묶음(pageBreak TABLE)도 칸 수의 제곱이었다
 * - R3 조판 캐시 없는 긴 문단: 글자마다 늘린 문자열의 끝 글자를 읽어 문자열을 폈다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { hwpx, section, tbl, tc, para, renderInChild } from "./review50-render.js"
import { solveBoundaries, longestPathBoundaries, solveRowHeights } from "../src/render/layout.js"
import { cellsByRow, rowGroupEnds } from "../src/render/para-model.js"
import { assertGrowth, budget } from "./time-budget.js"

const timed = <T>(f: () => T): [T, number] => { const t0 = performance.now(); const r = f(); return [r, performance.now() - t0] }

describe("R2 큰 표 렌더", () => {
  // 칸 수를 4배로 늘려 걸린 시간 배수를 본다(칸 수에 비례하면 4배 남짓, 제곱이면 16배 가까이). 기계 부하에 덜 흔들린다
  const scaling = async (name: string, make: (n: number) => Promise<Uint8Array>, n: number): Promise<void> => {
    const time = async (file: string, k: number) => {
      const buf = await make(k)
      return () => { const r = renderInChild(file, buf, "scene"); assert.ok(r.ok, JSON.stringify(r)); return r.cpuMs }
    }
    await assertGrowth(await time(`${name}-1.hwpx`, n), await time(`${name}-4.hwpx`, 4 * n), a => Math.max(a, 1) * 7)
  }

  it("1행 표 24,000칸 → 96,000칸", async () => {
    await scaling("wide", n => hwpx(section(tbl([Array.from({ length: n }, (_, i) => tc(i, 0, "", 10, 1000))], 10 * n, 1000))), 24_000)
  })

  it("2열(두 행 병합 칸 섞임) 표 16,000행 → 64,000행", async () => {
    await scaling("tall", n => {
      const rows: string[][] = []
      for (let r = 0; r < n; r++) rows.push([...(r % 2 === 0 ? [tc(0, r, "", 2000, 2000, 1, 2)] : []), tc(1, r, "", 2000, 1000)])
      return hwpx(section(tbl(rows, 4000, 1000 * n)))
    }, 16_000)
  })

  it("행 묶음(pageBreak TABLE)·머리 행 반복 표 8,000행 → 32,000행", async () => {
    await scaling("table-break", n => {
      const rows: string[][] = []
      for (let r = 0; r < n; r++) rows.push([...(r % 2 === 0 ? [tc(0, r, "", 2000, 2000, 1, 2, ' header="1"')] : []), tc(1, r, "", 2000, 1000, 1, 1, ' header="1"')])
      return hwpx(section(tbl(rows, 4000, 1000 * n, ' pageBreak="TABLE" repeatHeader="1"')))
    }, 8000)
  })
})

describe("R2 쪽을 넘는 칸", () => {
  it("칸 하나에 저장 줄 6,000개(130여 쪽, 칸 안 나눔)", async () => {
    // 줄마다 그 줄에 앵커한 떠 있는 표를 찾느라 문단 모델을 다시 만들어 칸 줄 수의 제곱이었다(4,000줄 7.7초, 10,000줄 60초)
    const n = 6000
    const segs = Array.from({ length: n }, (_, i) => `<hp:lineseg textpos="${i}" vertpos="${i * 1600}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="1800" flags="393216"/>`).join("")
    const cell = `<hp:tc><hp:subList vertAlign="TOP"><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(n)}</hp:t></hp:run><hp:linesegarray>${segs}</hp:linesegarray></hp:p></hp:subList>` +
      `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="2000" height="1000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
    const r = renderInChild("long-cell.hwpx", await hwpx(section(tbl([[cell]], 2000, 1000, ' pageBreak="CELL"'))), "scene")
    assert.ok(r.ok, JSON.stringify(r))
    assert.ok(r.pages! > 100, `${r.pages}쪽`)
    assert.ok(r.ms < budget(5000), `${r.ms}ms`)
  })
})

describe("R2 표 풀이", () => {
  it("열 경계 가장 긴 길: 1행 40,000칸", () => {
    const n = 40_000
    const [x, ms] = timed(() => longestPathBoundaries(Array.from({ length: n }, (_, i) => ({ a: i, b: i + 1, size: 10 })), n))
    assert.equal(x[n], 10 * n)
    assert.ok(ms < budget(1000), `${Math.round(ms)}ms`)
  })

  it("열 경계 전파: 거꾸로 적힌 너비 없는 1행 40,000칸", () => {
    const n = 40_000
    const [x, ms] = timed(() => solveBoundaries(Array.from({ length: n }, (_, i) => ({ a: n - 1 - i, b: n - i, size: 10 })), n))
    assert.equal(x[n], 10 * n)
    assert.ok(ms < budget(1000), `${Math.round(ms)}ms`)
  })

  it("행 높이: 엇갈려 병합한 두 열 20,000행(한 행 칸은 끝 행에만)", () => {
    // 왼 열 0~1, 2~3 …, 오른 열 0~2, 3~4 …: 행 끝마다 칸 하나가 끝난다. 첫 행 끝에서 끝나는 칸은 없어 둘째 행이 첫 칸 높이를 다 받는다
    const n = 20_000
    const cells = [{ rowAddr: 0, rowSpan: 3, height: 3000 }, { rowAddr: n - 1, rowSpan: 1, height: 1000 }]
    for (let r = 0; r < n; r += 2) cells.push({ rowAddr: r, rowSpan: 2, height: 2000 })
    for (let r = 3; r < n - 1; r += 2) cells.push({ rowAddr: r, rowSpan: 2, height: 2000 })
    const [h, ms] = timed(() => solveRowHeights(cells, n))
    assert.deepEqual(h.slice(0, 2), [0, 2000])
    assert.ok(h.slice(2).every(v => v === 1000))
    assert.ok(ms < budget(1000), `${Math.round(ms)}ms`)
  })

  it("행마다 칸 목록·행 묶음 끝은 칸을 하나씩 훑은 결과와 같다", () => {
    let seed = 7
    const rnd = (k: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 16) % k }
    for (let t = 0; t < 2000; t++) {
      const n = 1 + rnd(12)
      const cells = Array.from({ length: rnd(20) }, () => ({ ra: rnd(n), rs: 1 + (rnd(2) ? rnd(4) : 0) }))
      const byRow = cellsByRow(cells, n), ends = rowGroupEnds(cells, n)
      for (let r = 0; r < n; r++) {
        assert.deepEqual(byRow[r], cells.filter(c => c.ra === r))
        let end = -1
        if (!cells.some(c => c.ra < r && c.ra + c.rs > r)) {
          end = r + 1
          for (let grown = true; grown;) { grown = false; for (const c of cells) if (c.ra >= r && c.ra < end && c.ra + c.rs > end) { end = c.ra + c.rs; grown = true } }
        }
        assert.equal(ends[r], end, JSON.stringify({ cells, n, r }))
      }
    }
  })
})

describe("R3 조판 캐시 없는 긴 문단", () => {
  it("한 문단 40만 자", async () => {
    const r = renderInChild("long-para.hwpx", await hwpx(section("", para("가".repeat(400_000)))), "scene")
    assert.ok(r.ok, JSON.stringify(r))
    assert.ok(r.ms < budget(6000), `${r.ms}ms`)
  })
})
