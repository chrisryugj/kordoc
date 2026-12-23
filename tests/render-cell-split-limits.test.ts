import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { spanTextRanges, cellLineBoxes, pushedLeads } from "../src/render/table-pages.js"
import { collectCells, reflowedParas } from "../src/render/para-model.js"
import * as reflow from "../src/render/reflow-tables.js"
import { BODY, NS, both, draw, host, nested, nextLine, para, pieces, table, tblOf, type Cell, type Opt } from "./helpers/cell-split.js"

/**
 * 칸 나눔 표가 쪽 바닥에서 갈리는 자리. 숫자는 HWPUNIT, 본문 높이는 10000 이라 표 조각은 9899(바깥 여백 없음, 칸 높이를 고정하지 않은 표)까지 내려간다.
 * 모든 표를 그리기 계획(planTableRows)과 다시 짜기(splitFloatTableRemainder)로 함께 풀어 끝나는 쪽과 자리가 같은지도 본다
 */
describe("render: 칸 나눔 표가 쪽 바닥에서 갈리는 자리", () => {
  it("칸 줄은 조각 맨 아래(바깥 아래 여백 위로 101, 칸 높이를 고정한 표는 2)까지 든다", () => {
    // 표 위 3000: 남은 자리는 6899(고정 표 6998). 둘째 줄 바닥 6618 + 칸 위아래 여백 282 = 6900
    const xml = (fixed: boolean) => table(1, [{ row: 0, h: 14000, sub: para([0, 5618, 7300]) }], { fixed })
    assert.deepEqual([nextLine(xml(false), 3000), nextLine(xml(true), 3000)], [1, 2])
    assert.deepEqual(pieces(both(xml(false), 3000))[0], [[0, 3000, 6899], [1, 0, 7101]])
    assert.deepEqual(pieces(both(xml(true), 3000))[0], [[0, 3000, 6998], [1, 0, 7002]])
  })
  it("행도 조각 맨 아래 안에서 끝나야 통째 든다. 표가 이 쪽에 다 들면 비우는 높이는 없다", () => {
    const rows = (h: number, fixed = false) => pieces(both(table(3, [{ row: 0, h: 3000 }, { row: 1, h }, { row: 2, h: 3000 }], { fixed }), 3000))[1]
    assert.deepEqual(rows(3899), [[0, 6000, 3899]])
    assert.deepEqual(rows(3950), [[0, 6000, 3899]])
    assert.deepEqual(rows(3950, true), [[0, 6000, 3950]])
    assert.deepEqual(pieces(both(table(2, [{ row: 0, h: 3000 }, { row: 1, h: 4000 }]), 3000)), [[[0, 3000, 3000]], [[0, 6000, 4000]]])
  })
  it("글이 다 든 행의 남은 저장 높이는 1282 부터 다음 쪽에 빈 조각으로 이어지고, 그보다 작으면 버린다. 끝 행도 같다", () => {
    const one = (h: number) => pieces(both(table(1, [{ row: 0, h }]), 3000))[0]
    assert.deepEqual(one(6899 + 1281), [[0, 3000, 6899]])
    assert.deepEqual(one(6899 + 1282), [[0, 3000, 6899], [1, 0, 1282]])
    const tail = (h: number) => pieces(both(table(2, [{ row: 0, h: 3000 }, { row: 1, h }]), 3000))[1]
    assert.deepEqual([tail(3899 + 1281), tail(3899 + 1282)], [[[0, 6000, 3899]], [[0, 6000, 3899], [1, 0, 1282]]])
  })
  it("저장 표 높이(첫 쪽 몫)는 저장된 표의 첫 쪽만 정한다. 앵커 문단을 다시 짠 표는 새로 정한다", () => {
    // 첫 쪽 몫이 두 행 높이면 셋째 행은 이 쪽에 줄이 들어도 다음 쪽
    const rows = table(3, [0, 1, 2].map(row => ({ row, h: 2500 })), { sz: 5000 })
    assert.deepEqual(pieces(draw(host(rows), 3000))[2], [[1, 0, 2500]])
    assert.deepEqual(pieces(both(rows, 3000))[2], [[0, 8000, 1899]])
    // 칸 줄을 쪽에서 갈라 저장한 행의 첫 조각도 그 몫까지, 나머지 저장 높이는 다음 쪽
    const cut = table(1, [{ row: 0, h: 14000, sub: para([0, 1600, 0, 1600]) }], { sz: 5000 })
    assert.deepEqual(pieces(draw(host(cut), 4000))[0], [[0, 4000, 5000], [1, 0, 9000]])
    // 그 나머지가 다음 쪽에 다 안 들면 저장 높이가 두 쪽 나눔과 맞지 않는 것이라 남은 글까지만
    const over = table(1, [{ row: 0, h: 16000, sub: para([0, 1600, 0, 1600]) }], { sz: 5000 })
    assert.deepEqual(pieces(draw(host(over), 4000))[0], [[0, 4000, 5000], [1, 0, 2882]])
  })
  it("글 아래로 내려 앵커한 표가 쪽을 넘는지는 칸 높이를 쌓은 표 높이로 본다", () => {
    const xml = table(2, [{ row: 0, h: 3000 }, { row: 1, h: 3000 }], { sz: 2000 }).replace('vertOffset="0"', 'vertOffset="1600"')
    const p = createXmlParser().parseFromString(`<hp:p ${NS}><hp:run><hp:t>글</hp:t>${xml}</hp:run></hp:p>`, "text/xml").documentElement as unknown as Element
    // 저장 sz 2000 으로는 3000 + 1600 + 2000 이라 드는 것처럼 보인다
    assert.deepEqual([reflow.bandTableOver(p, 2400, BODY), reflow.bandTableOver(p, 2401, BODY)], [false, true])
  })
  it("이 행에서 시작하는 병합 칸의 첫 줄이 안 들어도 행째 다음 쪽이다", () => {
    // 남은 자리 1899: 한 행 칸의 한 줄(1282)은 들지만 병합 칸 첫 줄 2000 + 282 는 안 든다
    const xml = (tall: number) => table(3, [
      { row: 0, col: 0, h: 5000 }, { row: 0, col: 1, h: 5000 },
      { row: 1, col: 0, h: 3000 }, { row: 1, col: 1, span: 2, h: 6000, sub: para([[0, tall]]) }, { row: 2, col: 0, h: 3000 },
    ])
    assert.deepEqual(pieces(both(xml(2000), 3000)).slice(1), [[[1, 0, 3000]], [[1, 3000, 3000]]])
    assert.equal(pieces(both(xml(1000), 3000))[1][0][0], 0)
  })
  it("한 행 칸 없이 병합 칸만 걸친 행도 쪽 바닥에서 가른다", () => {
    // 행 1 은 왼쪽 두 행 칸(행 1~2)의 첫 행이고 오른쪽 두 행 칸(행 0~1)의 끝 행이다
    const xml = table(3, [
      { row: 0, col: 0, h: 3000 }, { row: 0, col: 1, span: 2, h: 10500 },
      { row: 1, col: 0, span: 2, h: 9500 }, { row: 2, col: 1, h: 2000 },
    ])
    assert.deepEqual(pieces(both(xml, 2000)), [[[0, 2000, 3000]], [[0, 5000, 4899], [1, 0, 2601]], [[1, 2601, 2000]]])
  })
  it("행 사이에서 갈린 쪽의 마지막 행은 병합 칸이 이어지면 조각 맨 아래까지 늘고, 그 칸이 끝나는 행은 저장 높이의 나머지만 선다", () => {
    // 행 2 의 첫 줄 2000 이 남은 1899 에 안 들어 다음 쪽. 네 행 칸 저장 높이 13500 − (3000 + 4899 + 3000) = 2601
    const xml = (h: number) => table(4, [
      { row: 0, col: 0, span: 4, h }, { row: 0, col: 1, h: 3000 }, { row: 1, col: 1, h: 3000 },
      { row: 2, col: 1, h: 3000, sub: para([[0, 2000]]) }, { row: 3, col: 1, h: 2000 },
    ])
    assert.deepEqual(pieces(both(xml(13500), 2000)), [[[0, 2000, 3000]], [[0, 5000, 4899]], [[1, 0, 3000]], [[1, 3000, 2601]]])
    // 저장 높이가 늘 만큼 남지 않았으면 남은 만큼만 는다: 11500 − 6000 = 5500 은 다 늘고 남은 601 은 한 행 칸 높이 2000 보다 작다
    assert.deepEqual(pieces(both(xml(11500), 2000)).slice(1), [[[0, 5000, 4899]], [[1, 0, 3000]], [[1, 3000, 2000]]])
    assert.deepEqual(pieces(both(xml(7000), 2000)).slice(1, 2), [[[0, 5000, 4000]]])
  })
  it("병합 칸 글은 쪽마다 그 쪽에 드는 줄까지 그리고, 한 쪽보다 큰 줄이 있어도 끝난다", () => {
    // 표 위 3000, 두 행 칸 여덟 줄(줄 간격 1600): 남은 자리 6899 − 282 = 6617 에 바닥 5800 까지 네 줄, 나머지 네 줄은 다음 쪽
    const xml = (sub: string) => table(2, [{ row: 0, col: 0, h: 5000 }, { row: 0, col: 1, span: 2, h: 14000, sub }, { row: 1, col: 0, h: 5000 }])
    const p = host(xml(para([0, 1600, 3200, 4800, 6400, 8000, 9600, 11200]))), t = tblOf(p), c = collectCells(t).find(x => x.rs === 2)!
    assert.deepEqual(spanTextRanges(c, cellLineBoxes(c, BODY), [3000, 0], undefined, 9899), [[0, 6400], [6400, Number.POSITIVE_INFINITY]])
    // 높이 12000 인 그림 줄 하나는 어느 쪽에도 안 든다. 다음 쪽에 한 줄 그대로 놓고 끝낸다
    const tall = table(2, [{ row: 0, col: 0, span: 2, h: 14000, sub: para([0, [1600, 12000], 14200]) }, { row: 0, col: 1, span: 2, h: 14000 }])
    assert.ok(pieces(both(tall, 3000)).flat().every(([page]) => page < 5))
  })
  it("되풀이 머리 행은 본문 바닥까지 들면 이 쪽에 남고 안 들면 표째 다음 쪽이다. 첫 몸 행이 드는지는 보지 않는다", () => {
    const xml = (h: number, o: Opt = {}) => table(3, [{ row: 0, h, head: true }, { row: 1, h: 2000 }, { row: 2, h: 2000 }], { head: true, ...o })
    assert.deepEqual(pieces(both(xml(2050), 7950)), [[[0, 7950, 2050]], [[1, 2050, 2000]], [[1, 4050, 2000]]])
    assert.deepEqual(pieces(both(xml(2051), 7950)), [[[1, 0, 2051]], [[1, 2051, 2000]], [[1, 4051, 2000]]])
    // 바깥 아래 여백까지 들어야 한다
    assert.deepEqual([1550, 1551].map(h => pieces(both(xml(h, { out: [0, 500] }), 7950))[0][0][0]), [0, 1])
    // 행 단위로 나누는 표는 20 을 더 비운다
    assert.deepEqual([2030, 2031].map(h => pieces(both(xml(h, { mode: "TABLE" }), 7950))[0][0][0]), [0, 1])
  })
  it("앵커 문단을 다시 짠 표는 바깥 아래 여백까지 본문에 들어야 그 쪽에 다 놓인다. 글자처럼 놓은 표는 줄 자리 그대로다", () => {
    const rows = [{ row: 0, h: 2000 }, { row: 1, h: 2000 }]
    assert.deepEqual(pieces(both(table(2, rows, { out: [0, 500] }), 5500)), [[[0, 5500, 2000]], [[0, 7500, 2000]]])
    assert.deepEqual(pieces(both(table(2, rows, { out: [0, 500] }), 5600)), [[[0, 5600, 2000]], [[0, 7600, 1799]]])
    const p = host(table(2, rows, { out: [0, 500], inline: true }))
    reflowedParas.add(p)
    assert.deepEqual(pieces(draw(p, 5600)), [[[0, 5600, 2000]], [[0, 7600, 2000]]])
  })
  it("다시 짠 표의 칸에 0 으로 되돌아간 저장 줄이 있어도 한 쪽에 드는 표는 가르지 않는다", () => {
    const p = host(table(1, [{ row: 0, h: 1000, sub: para([0]) + para([0]) + para([1600]), va: "TOP" }]))
    reflowedParas.add(p)
    assert.deepEqual(pieces(draw(p, 3000))[0], [[0, 3000, 4482]])
  })
  it("행 단위로 나누는 표의 병합 묶음은 아래 캡션 자리까지 들어야 그 쪽이다", () => {
    const xml = (cap?: "BOTTOM") => table(4, [
      { row: 0, col: 0, h: 2000 }, { row: 0, col: 1, h: 2000 }, { row: 1, col: 0, span: 2, h: 4000 }, { row: 1, col: 1, h: 2000 }, { row: 2, col: 1, h: 2000 },
      { row: 3, col: 0, h: 4000 }, { row: 3, col: 1, h: 4000 },
    ], { mode: "TABLE", cap })
    assert.deepEqual(pieces(both(xml(), 3000)).map(ps => ps[0][0]), [0, 0, 0, 1])
    assert.deepEqual(pieces(both(xml("BOTTOM"), 3000)).map(ps => ps[0][0]), [0, 1, 1, 1])
  })
})

describe("render: 칸 안 표가 쪽을 넘는 행", () => {
  const five = (o: Opt = {}) => table(5, Array.from({ length: 5 }, (_, row) => ({ row, h: 2000 })), { out: [141, 141], ...o })
  it("안쪽 표는 바깥 칸 조각 맨 아래에서 칸 아래 여백과 제 바깥 여백·101 을 뺀 자리까지 놓이고, 바깥 틀은 안쪽 조각을 감싸고 끝난다", () => {
    // 바깥 표 위 3000 → 안쪽 표 위 3282. 셋째 행 바닥 9282 다음 행은 9516 까지 234 라 다음 쪽. 바깥 조각 = 9282 + 안쪽 여백 141 + 칸 여백 141 − 3000
    const rows = both(table(1, [{ row: 0, h: 1000, sub: nested(five()), va: "TOP" }]), 3000)
    assert.deepEqual(pieces(rows)[0].slice(0, 1), [[0, 3000, 6564]])
    // 바깥 칸의 저장 높이가 남아 있으면 바깥 조각은 제 맨 아래 9899 까지다
    assert.deepEqual(pieces(both(table(1, [{ row: 0, h: 10564, sub: nested(five()), va: "TOP" }]), 3000))[0][0], [0, 3000, 6899])
  })
  it("한 쪽보다 긴 안쪽 표가 다음 쪽에서 시작하면 그 뒤 쪽까지 이어 가른다", () => {
    // 첫 문단 네 줄이 첫 쪽을 채워 안쪽 표(행 2000 × 7 = 14000)는 둘째 쪽 맨 위에서 셋째 쪽까지
    const inner = table(7, Array.from({ length: 7 }, (_, row) => ({ row, h: 2000 })))
    const sub = para([0, 1600, 3200, 4800]) + para([6400], `${inner}<hp:t/>`)
    const rows = pieces(both(table(1, [{ row: 0, h: 1000, sub, va: "TOP" }]), 3000))[0]
    assert.deepEqual(rows.map(([page]) => page), [0, 1, 2])
  })
  it("다음 쪽 맨 위에서 시작한 안쪽 표가 그다음 쪽 위에서 짧게 끝나도 뒤 글은 그 표가 끝나는 쪽에 이어진다", () => {
    // 앵커 줄(1600)이 남은 2399 에 안 들어 둘째 쪽 맨 위. 안쪽 표(행 2000 × 6)는 셋째 쪽 2141 에서 끝나고 뒤 문단이 그 아래
    const inner = table(6, Array.from({ length: 6 }, (_, row) => ({ row, h: 2000 })))
    const sub = para([0]) + para([1600], `${inner}<hp:t/>`) + para([13600])
    assert.deepEqual(pieces(both(table(1, [{ row: 0, h: 1000, sub, va: "TOP" }]), 7500))[0], [[0, 7500, 1282], [1, 0, 9798], [2, 0, 3282]])
  })
  it("안쪽 표는 이 쪽에 다 들고 뒤 글만 다음 쪽이면 앞 조각은 안쪽 표를 감싼다", () => {
    // 바깥 표 위 1500: 안쪽 표(1600~7600)의 칸 바닥 7882 는 남은 8399 에 들고 뒤 문단(바닥 8600 + 282)은 안 든다. 다시 적은 줄로 잰 행 높이(7882)는 한 쪽에
    // 드는 것처럼 보여도 가른 자리 그대로다
    const inner = table(3, Array.from({ length: 3 }, (_, row) => ({ row, h: 2000 })))
    const xml = table(1, [{ row: 0, h: 1000, sub: para([0]) + para([1600], `${inner}<hp:t/>`) + para([7600]), va: "TOP" }])
    assert.deepEqual(pieces(draw(host(xml), 1500))[0], [[0, 1500, 7882], [1, 0, 1282]])
    assert.deepEqual(pieces(both(xml, 1500))[0], [[0, 1500, 7882], [1, 0, 1282]])
  })
  it("쪽을 넘은 안쪽 표 뒤 문단의 저장 줄은 그 표가 끝나는 쪽의 자리다", () => {
    // 안쪽 표는 둘째 쪽 282 에서 두 행(4000) 뒤 바깥 여백까지 4423 에서 끝난다: 칸 내용 위(141)에서 4282. 거기 저장된 뒤 줄은 앞 쪽 7282 가 아니라 둘째 쪽
    const rows = (after: number) => pieces(draw(host(table(1, [{ row: 0, h: 1000, sub: nested(five(), after), va: "TOP" }])), 3000))[0]
    assert.deepEqual(rows(4282), [[0, 3000, 6564], [1, 0, 4282 + 1000 + 282]])
  })
  it("가운데·아래로 맞춘 칸에서 내려간 안쪽 표는 내려가기 전 자리에서 가르고, 이어진 쪽 조각도 그 쪽에서 내려간 만큼 내린다", () => {
    const p = host(five()), t = tblOf(p)
    const at = (top: number, lead: number) => { pushedLeads.set(t, { ty: top + 141, lead, later: () => 70 }); return pieces(draw(p, top)).slice(2) }
    // 표 위 3800: 셋째 행 바닥 9800 은 맨 아래 9758(= 10000 − 141 − 101)을 넘어 잘리지만, 내려가기 전 3300 에서는 9300 이라 통째 남는다
    assert.deepEqual(at(3659, 0), [[[0, 7800, 1958]], [[1, 211, 2000]], [[1, 2211, 2000]]])
    assert.deepEqual(at(3659, 500), [[[0, 7800, 2000]], [[1, 211, 2000]], [[1, 2211, 2000]]])
    // 그렇게 남긴 행이 바깥 아래 여백까지 본문에 안 들면 내려간 자리에서 다시 정한다
    assert.deepEqual(at(3759, 500)[0], [[0, 7900, 1858]])
  })
  it("안쪽 표 끝 행이 버린 남은 높이(1282 미만)만큼 바깥 틀도 일찍 끝난다", () => {
    // 안쪽 두 행 4500·2500 이 3282 에서 시작한다. 끝 행은 안쪽 조각 맨 아래 9516 까지 줄이 들고 남은 766 은 버린다
    const inner = table(2, [{ row: 0, h: 4500 }, { row: 1, h: 2500 }], { out: [141, 141] })
    const rows = pieces(both(table(1, [{ row: 0, h: 1000, sub: nested(inner), va: "TOP" }]), 3000))[0]
    assert.deepEqual(rows, [[0, 3000, 9516 + 282 - 3000]])
  })
})

describe("render: 칸 나눔 표의 그리기 계획과 다시 짜기", () => {
  it("무작위 표 600개(병합 칸·머리 행·캡션·바깥 여백·칸 높이 고정)가 같은 쪽, 같은 자리에서 끝난다", () => {
    let s = 1
    const rnd = (n: number): number => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return (s >>> 16) % n }
    const pick = <T,>(...a: T[]): T => a[rnd(a.length)]
    const seen = new Set<string>()
    for (let i = 0; i < 600; i++) {
      const rows = 1 + rnd(7), cols = 1 + rnd(3), head = rows > 2 && rnd(5) === 0
      const used = Array.from({ length: rows }, () => new Array<boolean>(cols).fill(false))
      const base = used.map((_, r) => head && r === 0 ? 1282 + rnd(900) : pick(1000, 1282, 2500, 1000 + rnd(8000)))
      const cells: Cell[] = []
      used.forEach((row, r) => row.forEach((taken, col) => {
        if (taken) return
        const top = head && r === 0, span = top || col === cols - 1 ? 1 : Math.min(pick(1, 1, 2, 3), rows - r)
        for (let k = 0; k < span; k++) used[r + k][col] = true
        const lines = Array.from({ length: top ? 1 : pick(1, 1, 2, 3, 1 + rnd(14)) }, (_, k) => k * 1600)
        cells.push({ row: r, col, span, head: top, h: base.slice(r, r + span).reduce((a, b) => a + b, 0) + (span > 1 ? pick(0, 0, 500, 3000) : 0), va: pick("TOP", "CENTER", "BOTTOM"), sub: para(lines) })
      }))
      const xml = table(rows, cells, { mode: pick("CELL", "CELL", "CELL", "TABLE"), fixed: rnd(3) === 0, head, out: [pick(0, 283), pick(0, 566)], cap: pick(undefined, undefined, undefined, "TOP", "BOTTOM") })
      seen.add(xml)
      both(xml, pick(0, rnd(BODY - 500)))
    }
    assert.equal(seen.size, 600)
  })
})
