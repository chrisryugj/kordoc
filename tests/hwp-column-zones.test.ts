/**
 * 다단 구역의 쪽과, 구역 중간 단 영역(다단 설정 나누기)의 줄 자리 (HWP·HWPX 파서, 렌더).
 *
 * - 영역 줄은 영역 위부터 0 으로 다시 적힌다: 되돌아갈 때마다 쪽으로 세면 단마다 쪽이 늘었다(rhwp treatise sample 한컴 2020 PDF 7쪽이 파서 15쪽)
 * - 영역 위 = 앞 줄 바닥 + 구역 정의의 단 사이 간격(rhwp shortcut 간격 2000, wide_paper_table_two_columns 간격 1134)
 * - 배분 다단의 단 나누기는 여기까지를 단마다 나누고 그 아래에서 새로 시작하라는 뜻이다(rhwp shortcut 한컴 2020 PDF 3쪽)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { placeColumnZones, type ZoneColumns, type ZoneParagraph } from "../src/hwp-column-zones.js"
import { cols, longTable, p, pack, readBoth, sectionPr, unequalCols } from "./helpers/line-cache-doc.js"

const columns = (n: number, balanced = false): ZoneColumns => ({ n, w: 20000, balanced, left: c => c * 21000 })
const line = (v: number, h = 0): ZoneParagraph["lines"][number] => ({ v, h, vs: 1000, hs: 20000 })
const zp = (vs: number[], o: Partial<ZoneParagraph> = {}): ZoneParagraph => ({ pageBreak: false, columnBreak: false, lines: vs.map(v => line(v)), ...o })

describe("placeColumnZones", () => {
  it("영역은 앞 줄 바닥에서 단 사이 간격만큼 아래에서 시작하고, 되돌아간 줄은 다음 단이다", () => {
    const at = placeColumnZones(columns(1), [zp([0, 1600]), zp([0, 1600, 0], { columns: columns(2) }), zp([0], { columns: columns(1) })], 60000, 2000)
    assert.deepEqual(at?.map(p => p.map(l => [l.v, l.h, l.turn])), [
      [[0, 0, false], [1600, 0, false]],
      [[4600, 0, false], [6200, 0, false], [4600, 21000, true]],
      [[9200, 0, false]],
    ])
  })

  it("배분 다단의 단 나누기는 같은 쪽 아래에서 새로 시작하고, 앞 줄과 같은 자리의 줄은 다음 단이다", () => {
    const b = columns(2, true)
    const at = placeColumnZones(columns(1), [zp([0]), zp([0, 1400], { columns: b }), zp([0, 1400]), zp([0], { columnBreak: true, lines: [line(0, 1000)] }), zp([], { lines: [line(0, 2000)] })], 60000, 2000)
    assert.deepEqual(at?.map(p => p.map(l => [l.v, l.h, l.turn])), [
      [[0, 0, false]],
      [[3000, 0, false], [4400, 0, false]],
      [[3000, 21000, true], [4400, 21000, false]],
      [[7400, 1000, false]],
      [[7400, 23000, true]],
    ])
  })

  it("쪽 나누기 문단은 앞 줄과 같은 0 에 저장돼도 새 쪽 맨 위이고, 다음 영역은 그 아래다", () => {
    const at = placeColumnZones(columns(1), [zp([0]), zp([0], { columns: columns(1) }), zp([0], { pageBreak: true }), zp([0], { columns: columns(2) })], 60000, 2000)
    assert.deepEqual(at?.map(p => p[0].v), [0, 3000, 0, 3000])
  })

  it("단 수가 바뀌지 않으면 옮기지 않는다", () => {
    assert.equal(placeColumnZones(columns(1), [zp([0]), zp([0], { columns: columns(1) })], 60000, 2000), null)
  })
})

const secPr = sectionPr(2000), half = { w: 20760 }
/** 글 있는 문단마다 쪽 (HWPX 와, 그것을 옮긴 HWP) */
const pagesOf = (body: string): Promise<{ hwpx: number[]; hwp: number[] }> => readBoth(body, r => r.blocks.filter(b => b.text).map(b => b.pageNumber ?? 0))
const same = (pages: number[]): { hwpx: number[]; hwp: number[] } => ({ hwpx: pages, hwp: pages })
const yOf = (svg: string, ch: string): number => Number(new RegExp(`<text[^>]*\\by="([\\d.]+)"[^>]*>[^<]*${ch}`).exec(svg)?.[1] ?? Number.NaN)

describe("처음부터 2단인 구역의 쪽", () => {
  const two = secPr.replace(cols(1), cols(2)), at = (t: string, v: number, h: number): string => p(t, v, half).replace('horzpos="0"', `horzpos="${h}"`)

  it("되돌아간 줄이 앞 줄보다 오른쪽이면 옆 단이고, 왼쪽으로 돌아가면 새 쪽이다", async () => {
    const body = p("가", 0, { pre: two, ...half }) + at("나", 1600, 0) + at("다", 0, 21760) + at("라", 1600, 21760) + at("마", 0, 0) + at("바", 1600, 0) + at("사", 0, 21760)
    assert.deepEqual(await pagesOf(body), same([1, 1, 1, 1, 2, 2, 2]))
  })

  it("단마다 가로 0 부터 저장된 구역은 다음 단 첫 줄을 들여 써도 단이 넘어간다", async () => {
    const body = p("가", 0, { pre: two, ...half }) + at("나", 1600, 0) + at("다", 0, 1000) + at("라", 1600, 0) + at("마", 0, 1000) + at("바", 1600, 0)
    assert.deepEqual(await pagesOf(body), same([1, 1, 1, 1, 2, 2]))
  })

  it("너비가 다른 단은 첫 단 폭(10000)으로 쪽 좌표인지 정한다: 오른쪽 단을 비운 쪽 다음도 새 쪽이다", async () => {
    const body = p("가", 0, { pre: secPr.replace(cols(1), unequalCols), w: 10000 }) + at("나", 1600, 0) + at("다", 0, 11000) + at("라", 0, 0) + at("마", 1600, 0) + at("바", 0, 0)
    assert.deepEqual(await pagesOf(body), same([1, 1, 1, 2, 2, 3]))
  })
})

describe("구역 중간 단 영역이 있는 문서의 쪽", () => {
  it("제목 1단 뒤 2단 영역: 단이 바뀔 때마다 쪽이 늘지 않고, 마지막 단 다음에서 되돌아가면 새 쪽이다", async () => {
    const body = p("제", 0, { pre: secPr }) + p("가", 0, { pre: cols(2), ...half }) + p("나", 60000, half) + p("다", 0, half) + p("라", 60000, half) + p("마", 0, half) + p("바", 0, { brk: "column", ...half })
    assert.deepEqual(await pagesOf(body), same([1, 1, 1, 1, 1, 2, 2]))
  })

  it("뒤에 2단 영역이 있어도 1단 부분의 여러 쪽 표는 행 높이로 쪽을 넘긴다", async () => {
    // 1600 에서 시작하는 2000 × 40행: 1쪽에 32행, 나머지 16000 은 2쪽. 표 문단 줄은 그 아래
    const body = p("제", 0, { pre: secPr }) + p("", 16000, { pre: longTable(40000) }) + p("뒤", 17600) + p("가", 0, { pre: cols(2), ...half }) + p("나", 0, half)
    assert.deepEqual(await pagesOf(body), same([1, 2, 2, 2]))
  })

  it("2단 영역의 긴 표는 옆 단에서 계속된다: 1단으로 시작한 구역이어도 쪽을 넘기지 않는다", async () => {
    // 영역 위 3000 아래 왼쪽 단에 31행, 나머지 18000 은 오른쪽 단. 표 문단 줄은 그 아래
    const body = p("제", 0, { pre: secPr }) + p("", 18000, { pre: cols(2) + longTable(20000), ...half }) + p("뒤", 19600, half) + p("끝", 0, { pre: cols(1) })
    assert.deepEqual(await pagesOf(body), same([1, 1, 1]))
  })

  it("배분 다단의 단 나누기는 쪽을 넘기지 않고, 한 줄씩 나뉜 단도 같은 쪽이다", async () => {
    const two = cols(2, "BALANCED_NEWSPAPER")
    const body = p("제", 0, { pre: secPr }) + p("가", 0, { pre: two, ...half }) + p("나", 1600, half) + p("다", 0, half) + p("라", 1600, half) + p("마", 0, { brk: "column", ...half }) + p("바", 0, half) + p("끝", 0, { pre: cols(1) })
    assert.deepEqual(await pagesOf(body), same(Array(8).fill(1)))
    const r = await renderHwpxPages(await pack(body))
    assert.equal(r.pageSvgs.size, 1)
    const svg = r.pageSvgs.get(1)!, y = (ch: string): number => Math.round((yOf(svg, ch) - yOf(svg, "제")) * 100)
    // 줄 높이 1000 + 간격 2000 아래마다 새 영역
    assert.deepEqual(["가", "나", "다", "라", "마", "바", "끝"].map(y), [3000, 4600, 3000, 4600, 7600, 7600, 10600])
  })

  it("한 줄짜리 단 영역이 잇달아 모두 0 에 저장돼도 망가진 줄 캐시가 아니다: 저장 자리 그대로 한 쪽", async () => {
    const two = cols(2, "BALANCED_NEWSPAPER")
    const body = p("제", 0, { pre: secPr }) + p("가", 0, { pre: two, ...half }) + p("나", 0, half) + p("다", 0, { pre: cols(1) }) + p("라", 0, { pre: two, ...half }) + p("마", 0, half)
    assert.deepEqual(await pagesOf(body), same(Array(6).fill(1)))
    const r = await renderHwpxPages(await pack(body))
    assert.equal(r.pageSvgs.size, 1)
    assert.ok(!r.warnings?.length, r.warnings?.join())
    const svg = r.pageSvgs.get(1)!
    assert.deepEqual(["가", "나", "다", "라", "마"].map(ch => Math.round((yOf(svg, ch) - yOf(svg, "제")) * 100)), [3000, 3000, 6000, 9000, 9000])
  })
})
