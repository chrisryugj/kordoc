import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { spanTextRanges, cellLineBoxes } from "../src/render/table-pages.js"
import { collectCells, reflowedParas } from "../src/render/para-model.js"
import { BODY, both, draw, host, nested, nextLine, para, pieces, table, tblOf } from "./helpers/cell-split.js"

/**
 * 쪽 바닥에서 갈린 칸 나눔 표의 조각 높이와 칸 안 그림. 본문 높이 10000, 표 조각 맨 아래 9899, 칸 여백 위아래 141 씩.
 * 모든 표를 그리기 계획과 다시 짜기로 함께 푼다(helpers/cell-split.ts)
 */
describe("render: 쪽 바닥에서 갈린 행의 조각 높이", () => {
  it("병합 칸 글은 아래 여백까지 들어야 그 쪽이다", () => {
    const xml = table(2, [{ row: 0, col: 0, h: 5000 }, { row: 0, col: 1, span: 2, h: 14000, sub: para([0, 1600, 3200, 4800, 6400, 8000, 9600, 11200]) }, { row: 1, col: 0, h: 5000 }])
    const c = collectCells(tblOf(host(xml))).find(x => x.rs === 2)!
    // 넷째 줄 바닥 5800 + 위아래 여백 282 = 6082 는 맨 아래 9899 에서 3817 위까지
    const from = (top: number) => spanTextRanges(c, cellLineBoxes(c, BODY), [top, 0], undefined, 9899)[0][1]
    assert.deepEqual([from(3817), from(3818)], [6400, 4800])
  })
  it("칸 줄의 바닥은 저장 줄 높이가 아니라 글 높이까지다(다음 줄로 간 표의 높이가 남은 줄)", () => {
    const sub = para([0, 1600]).replace('vertpos="1600" vertsize="1000"', 'vertpos="1600" vertsize="4000"')
    assert.match(sub, /vertsize="4000"/)
    const c = collectCells(tblOf(host(table(1, [{ row: 0, col: 0, h: 3000, sub }]))))[0]
    assert.deepEqual(cellLineBoxes(c, BODY).map(b => [b.top, b.bottom]), [[0, 1000], [1600, 2600]])
  })
  it("병합 칸이 끝나는 행은 앞 행들을 뺀 저장 높이와 한 행 칸의 여백 가운데 큰 쪽까지 선다", () => {
    const xml = table(4, [{ row: 0, col: 0, h: 3000 }, { row: 1, col: 0, h: 3000, sub: para([[0, 5000]]) }, { row: 2, col: 0, span: 2, h: 3000 },
      { row: 0, col: 1, span: 3, h: 6100 }, { row: 3, col: 1, h: 2000 }])
    assert.deepEqual(pieces(both(xml, 2000)), [[[0, 2000, 6100]], [[1, 0, 5282]], [[1, 5282, 282]], [[1, 5564, 2718]]])
  })
  it("병합 칸 글이 다음 쪽에 남으면 그 칸이 끝나는 행은 남은 글을 감싼다", () => {
    const xml = table(2, [{ row: 0, col: 0, h: 3000 }, { row: 1, col: 0, h: 3082 }, { row: 0, col: 1, span: 2, h: 6082, sub: para([0, 1600, 3200, 4800]) }])
    assert.deepEqual(pieces(both(xml, 7200)), [[[0, 7200, 2699]], [[1, 0, 4482]]])
  })
  it("행 높이 합이 그대로여도 앞 쪽에서 시작한 병합 칸의 남은 글은 그 칸이 끝나는 행이 감싼다", () => {
    // rhwp task2287 교육과정 지도 한컴 2022 PDF 49·50쪽: 병합 칸만 걸친 행이 쪽 바닥에서 갈려 세 줄 가운데 두 줄이 다음 쪽. 둘째 행 3396 은 1617 + 1779 로 합이
    // 같지만, 남은 두 줄과 칸 여백 2582 가 끝 행 486 까지로 모자라 다음 행 글과 겹쳤다
    const xml = table(4, [{ row: 0, col: 1, h: 1282 }, { row: 0, col: 0, span: 2, h: 4678 }, { row: 1, col: 1, span: 2, h: 3882, sub: para([0, 1300, 2600]) },
      { row: 2, col: 0, h: 486, sub: para([[0, 200]]) }, { row: 3, col: 0, h: 1282 }, { row: 3, col: 1, h: 1282 }])
    assert.deepEqual(pieces(both(xml, 7000)), [[[0, 7000, 1282]], [[0, 8282, 1617], [1, 0, 1779]], [[1, 1779, 803]], [[1, 2582, 1282]]])
  })
  it("앞 줄과 같은 자리에 저장된 문단 첫 줄은 들여 썼어도 다음 쪽 줄이다", () => {
    // 같은 문서 37·38쪽: 첫 문단 줄 0 뒤 왼쪽 여백 있는 둘째 문단도 0. 같은 쪽 줄로 읽어 한자리에 겹쳐 그렸다
    const parts = (sub: string) => cellLineBoxes(collectCells(tblOf(host(table(1, [{ row: 0, col: 0, h: 3000, sub }]))))[0], BODY).map(b => [b.part, b.top])
    const at = (x: number, lines: number[]) => para(lines).replaceAll('horzpos="0"', `horzpos="${x}"`)
    assert.deepEqual(parts(para([0]) + at(400, [0, 1600])), [[0, 0], [1, 1600], [1, 3200]])
    // 앞 줄 끝(8000)부터 시작하는 문단은 옆에 나란히, 한 문단 안의 오른쪽 줄은 어울림 개체 옆 조각이다
    assert.deepEqual(parts(para([0]) + at(8000, [0])), [[0, 0], [0, 0]])
    assert.deepEqual(parts(para([0, 0]).replace(/horzpos="0"(?!.*horzpos="0")/, 'horzpos="400"')), [[0, 0], [0, 0]])
  })
  it("아래 여백으로 넘칠 자리는 저장 줄을 그대로 쓰는 표에만 준다", () => {
    const rows = (inline = false) => host(table(3, [0, 1, 2].map(row => ({ row, h: 2000 })), { inline }))
    const last = (p: Element) => pieces(draw(p, 5000, 1500))[2]
    assert.deepEqual(last(rows()), [[0, 9000, 2000]])
    const again = rows(), inline = rows(true)
    reflowedParas.add(again); reflowedParas.add(inline)
    assert.deepEqual(last(again), [[1, 0, 2000]])
    // 글자처럼 놓은 표는 줄 자리 그대로다
    assert.deepEqual(last(inline), [[0, 9000, 2000]])
  })
  it("행 단위로 나누는 표의 병합 묶음도 이어진 쪽에서 행 사이로 갈린다", () => {
    const xml = table(4, [{ row: 0, col: 0, h: 3000 }, { row: 0, col: 1, h: 3000 }, { row: 1, col: 0, span: 3, h: 9600 }, ...[1, 2, 3].map(row => ({ row, col: 1, h: 3200 }))], { mode: "TABLE", out: [0, 500] })
    assert.deepEqual(pieces(both(xml, 1000)), [[[0, 1000, 3000]], [[0, 4000, 3200]], [[1, 0, 3200]], [[1, 3200, 3200]]])
  })
  it("행째 넘어가는지는 첫 줄이 칸 아래 여백까지 드는지로 정한다", () => {
    // 표 위 3000 + 앞 행 5000: 남은 자리 1899. 첫 줄 1617 + 282 = 1899
    const one = (tall: number) => table(2, [{ row: 0, col: 0, h: 5000 }, { row: 0, col: 1, h: 5000 }, { row: 1, col: 0, h: 3000 }, { row: 1, col: 1, h: 3000, sub: para([[0, tall]]) }])
    assert.deepEqual([1617, 1618].map(t => pieces(both(one(t), 3000))[1][0]), [[0, 8000, 1899], [1, 0, 3000]])
    // 병합 칸의 첫 줄도 같다
    const span = (tall: number) => table(3, [{ row: 0, col: 0, h: 5000 }, { row: 0, col: 1, h: 5000 }, { row: 1, col: 0, h: 3000 }, { row: 1, col: 1, span: 2, h: 6000, sub: para([[0, tall]]) }, { row: 2, col: 0, h: 3000 }])
    assert.deepEqual([1617, 1618].map(t => pieces(both(span(t), 3000))[1][0]), [[0, 8000, 1899], [1, 0, 3000]])
  })
  it("안쪽 표가 쪽을 넘은 행은 다음 쪽에서 안쪽 표의 나머지를 감싼다", () => {
    const five = table(5, Array.from({ length: 5 }, (_, row) => ({ row, h: 2000 })), { out: [141, 141], sz: 10000 })
    assert.deepEqual(pieces(draw(host(table(1, [{ row: 0, h: 1000, sub: nested(five, 4282), va: "TOP" }])), 3000))[0], [[0, 3000, 6564], [1, 0, 5564]])
  })
  it("앵커 줄이 안 드는 안쪽 표는 그 줄과 함께 다음 쪽이다", () => {
    const inner = table(3, [0, 1, 2].map(row => ({ row, h: 2000 })))
    const xml = table(1, [{ row: 0, h: 1000, sub: para([0, 1600, 3200]) + para([4800], `${inner}<hp:t/>`), va: "TOP" }])
    assert.equal(nextLine(xml, 5000), 3)
    assert.deepEqual(pieces(draw(host(xml), 5000))[0], [[0, 5000, 4482], [1, 0, 6282]])
    assert.deepEqual(pieces(both(xml, 5000))[0], [[0, 5000, 4482], [1, 0, 6282]])
  })
})

describe("render: 쪽 바닥에 걸린 칸 안 그림", () => {
  interface Pic { wrap?: string; vo?: number; flow?: 0 | 1 }
  const pic = (h: number, o: Pic = {}) => `<hp:pic textWrap="${o.wrap ?? "TOP_AND_BOTTOM"}"><hp:sz width="4000" height="${h}"/>` +
    `<hp:pos treatAsChar="0" flowWithText="${o.flow ?? 1}" vertRelTo="PARA" horzRelTo="PARA" vertOffset="${o.vo ?? 0}" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
  const one = (h: number, sub: string, va = "TOP") => table(1, [{ row: 0, h, sub, va }])
  it("글 없는 칸의 그림이 안 들고 앵커 줄은 들면 틀은 이 쪽에 서고 그림만 다음 조각 맨 위로 간다", () => {
    // 표 위 3000: 그림 바닥 3000 + 141 + 7000 + 141 = 10282. 세로 오프셋은 다음 쪽에서 버린다
    for (const wrap of ["TOP_AND_BOTTOM", "SQUARE"]) for (const vo of [0, 500]) {
      const rows = both(one(8000, para([0], `${pic(7000, { wrap, vo })}<hp:t/>`)), 3000)
      assert.deepEqual(pieces(rows)[0], [[0, 3000, 6899], [1, 0, 7282]], `${wrap} ${vo}`)
    }
    // 꼭 드는 그림은 갈리지 않는다
    assert.deepEqual(pieces(both(one(8000, para([0], `${pic(6617)}<hp:t/>`)), 3000))[0], [[0, 3000, 6899]])
  })
  it("글도 있는 칸의 그림이 안 들면 행째 다음 쪽이다. 행의 저장 높이가 이 쪽에 들면 글은 남고 그림만 간다", () => {
    const sub = para([0], `${pic(7000)}<hp:t>글</hp:t>`)
    assert.deepEqual(pieces(both(one(8000, sub), 3000))[0], [[1, 0, 8000]])
    assert.deepEqual(pieces(both(one(6000, sub), 3000))[0], [[0, 3000, 6000], [1, 0, 7282]])
  })
  it("다른 칸에 글이 있어도 그림 칸에 글이 없으면 틀과 다른 칸의 글은 이 쪽이다", () => {
    const xml = table(1, [{ row: 0, col: 0, h: 8000, sub: para([0]) }, { row: 0, col: 1, h: 8000, sub: para([0], `${pic(7000)}<hp:t/>`), va: "TOP" }])
    assert.deepEqual(pieces(both(xml, 3000))[0], [[0, 3000, 6899], [1, 0, 7282]])
  })
  it("쪽 영역 제한을 끈 그림은 옮기지 않는다", () => {
    const rows = both(one(6000, para([0], `${pic(7000, { flow: 0 })}<hp:t/>`)), 3000)
    assert.deepEqual(pieces(rows)[0], [[0, 3000, 6000]])
  })
})
