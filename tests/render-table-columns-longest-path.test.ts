import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { solveBoundaries, longestPathBoundaries, tableColumnBoundaries } from "../src/render/layout.js"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { budget } from "./time-budget.js"

const cells = (rows: [number, number, number][][]) => rows.flat().map(([a, n, size]) => ({ a, b: a + n, size }))

describe("render: 행마다 칸 너비 합이 다른 표의 열 경계", () => {
  it("칸을 이은 가장 긴 길이 표 너비에 닿으면 그 경계 — 전파식은 먼저 나온 칸 너비를 쓴다", () => {
    // 첫 행은 합 250 으로 낡았고 둘째 행이 표 너비 300 을 채운다(통계표: 머리 행 합 40,992, 표 47,883)
    const c = cells([[[0, 2, 150], [2, 1, 100]], [[0, 1, 100], [1, 1, 100], [2, 1, 100]]])
    assert.deepEqual(solveBoundaries(c, 3, 300), [0, 100, 150, 300])
    assert.deepEqual(tableColumnBoundaries(c, 3, 300), [0, 100, 200, 300])
  })
  it("좁은 열은 100 으로 넓힌다. 넓혀 푼 끝이 표 너비가 아니면 저장된 너비 그대로다(licbyl 14177679 와 18280935)", () => {
    const c = cells([[[0, 1, 1000], [1, 2, 1030]], [[0, 2, 1010], [2, 1, 1000]]])
    assert.deepEqual(tableColumnBoundaries(c, 3, 2100), [0, 1000, 1100, 2100])
    assert.deepEqual(tableColumnBoundaries(c, 3, 2030), [0, 1000, 1010, 2030])
  })
  it("좁은 칸은 제 하한으로 넓힌다. 이것도 끝이 표 너비와 같을 때만이다", () => {
    const c = [{ a: 0, b: 1, size: 849, min: 1303 }, { a: 1, b: 2, size: 2000, min: 1303 }, { a: 0, b: 1, size: 900, min: 1303 }]
    assert.deepEqual(tableColumnBoundaries(c, 2, 3303), [0, 1303, 3303])
    assert.deepEqual(tableColumnBoundaries(c, 2, 2900), [0, 900, 2900])
  })
  it("29열 서식의 경계가 한컴 PDF 세로선과 0.1pt 안에서 같다(licbyl 18280793 변경허가신청서)", () => {
    // 좌우 여백 합마다 [시작 열, 끝 열, 저장 너비]. 같은 칸은 하나만 적었다. 칸의 하한은 여백 + 283
    const form: Record<number, string> = {
      282: "0 29 47972", 284: "19 29 15953", 793: "0 19 32019",
      566: "0 1 4582, 1 3 3450, 3 6 4016, 6 7 4016, 7 11 4016, 11 13 4016, 13 15 4016, 15 20 4016, 20 21 4016, 21 25 4002, 25 28 3885, 28 29 3941, 0 29 47972, 1 19 27437, 19 29 15953, 1 29 43459",
      1020: "0 29 47972, 0 10 19689, 10 18 10657, 18 29 17695, 0 1 4582, 0 2 7316, 2 27 33775, 27 29 6881, 2 5 2264, 5 8 7365, 8 12 2264, 12 14 7459, 14 17 2424, 17 22 7695, 22 26 2889, 26 29 7212, " +
        "2 4 1415, 4 5 849, 8 9 1415, 9 12 849, 14 16 1269, 16 17 1155, 17 23 8149, 23 24 1303, 24 29 8275, 0 29 48041",
    }
    const c = Object.entries(form).flatMap(([pad, list]) => list.split(", ").map(q => { const [a, b, size] = q.split(" ").map(Number); return { a, b, size, min: Number(pad) + 283 } }))
    const x = tableColumnBoundaries(c, 29, 48041), pdf = [58.05, 131.09, 158.32, 231.96, 259.66, 334.26, 360.29, 437.17, 466.07, 538.15]
    const got = [0, 2, 5, 8, 12, 14, 17, 22, 26, 29].map(k => 58.05 + x[k] / 100 * 0.99935)
    got.forEach((v, i) => assert.ok(Math.abs(v - pdf[i]) < 0.1, `세로선 ${i + 1}: ${v.toFixed(2)}, PDF ${pdf[i]}`))
  })
  it("칸 너비 합이 표 너비와 같은 행이 없는 서식 표(머리 행 합 47,096·몸통 행 45,593, 표 47,664)", () => {
    const c = cells([
      [[0, 2, 7086], [2, 2, 8213], [4, 1, 7653], [5, 2, 7420], [7, 1, 7653], [8, 2, 9071]],
      [[2, 1, 2834], [3, 1, 4251], [5, 1, 2834], [6, 1, 4586], [8, 1, 2834], [9, 1, 5567]],
      [[0, 1, 7653], [1, 2, 2834], [3, 1, 4251], [4, 1, 7653], [5, 1, 2834], [6, 1, 4586], [7, 1, 7653], [8, 1, 2834], [9, 1, 5295]],
    ])
    assert.deepEqual(tableColumnBoundaries(c, 10, 47664), [0, 7653, 7653, 10487, 15866, 23519, 26353, 30939, 38592, 41426, 47663])
  })
  it("전체 폭 칸도 표의 끝을 정한다", () => {
    const c = cells([[[0, 2, 200]], [[0, 1, 50], [1, 1, 120]]])
    assert.deepEqual(longestPathBoundaries(c, 2), [0, 50, 200])
    assert.deepEqual(tableColumnBoundaries(c, 2, 200), [0, 50, 200])
  })
  it("어느 끝도 표 너비가 아니면 표 너비를 오른쪽 끝으로 두고 전파한다(rhwp 편람: 전체 폭 칸 39,267·간격을 뺀 표 너비 38,757)", () => {
    const c = cells([[[0, 4, 39267]], [[0, 1, 5259], [1, 1, 11166], [2, 1, 11166], [3, 1, 11166]]])
    assert.deepEqual(tableColumnBoundaries(c, 4, 38757), [0, 5259, 16425, 27591, 38757])
    assert.deepEqual(tableColumnBoundaries(c, 4), solveBoundaries(c, 4))
  })
  it("칸 10,000개·열 200개 표와 1행 64,000칸 표도 바로 풀린다", () => {
    const many = Array.from({ length: 10_000 }, (_, i) => { const a = i * 7 % 200; return { a, b: Math.min(200, a + 1 + i % 5), size: 50 + i % 400, min: 1303 } })
    const row = Array.from({ length: 64_000 }, (_, i) => ({ a: i, b: i + 1, size: 10, min: 283 })), t0 = performance.now()
    tableColumnBoundaries(many, 200, 1); tableColumnBoundaries(row, 64_000, 640_000)
    assert.ok(performance.now() - t0 < budget(1000), `${Math.round(performance.now() - t0)}ms`)
  })
  it("쪽 그림의 세로선도 그 경계에 선다. 칸 여백은 칸마다 제 것을 본다", async () => {
    const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
    const edge = ["left", "right", "top", "bottom"].map(k => `<hh:${k}Border type="SOLID" width="0.12 mm" color="#000000"/>`).join("")
    const para = (body: string): string => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${body}</hp:run></hp:p>`
    const cell = (col: number, w: number, m: number): string => `<hp:tc hasMargin="1" borderFillIDRef="1"><hp:subList>${para("<hp:t/>")}</hp:subList><hp:cellAddr colAddr="${col}" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="2000"/><hp:cellMargin left="${m}" right="${m}" top="0" bottom="0"/></hp:tc>`
    // 849 칸은 여백 510 씩이라 1303, 600 칸은 여백 100 씩이라 그대로다
    const tbl = `<hp:tbl rowCnt="1" colCnt="3" cellSpacing="0" borderFillIDRef="1"><hp:sz width="6903" height="2000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:tr>${cell(0, 849, 510)}${cell(1, 600, 100)}${cell(2, 5000, 510)}</hp:tr></hp:tbl>`
    const z = new JSZip()
    z.file("Contents/header.xml", `<hh:head ${ns}><hh:borderFills><hh:borderFill id="1">${edge}</hh:borderFill></hh:borderFills><hh:charProperties><hh:charPr id="0" height="1000"/></hh:charProperties><hh:paraProperties><hh:paraPr id="0"/></hh:paraProperties></hh:head>`)
    z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr></hp:run></hp:p>${para(tbl)}</hs:sec>`)
    const svg = (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }), { reflow: true })).pageSvgs.get(1) ?? ""
    const xs = [...svg.matchAll(/<line x1="([\d.]+)" y1="[\d.]+" x2="\1"/g)].map(m => Number(m[1]))
    assert.deepEqual([...new Set(xs)].sort((a, b) => a - b), [10, 23.03, 29.03, 79.03])
  })
})
