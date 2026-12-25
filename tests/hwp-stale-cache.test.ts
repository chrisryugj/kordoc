/**
 * 한컴이 저장한 쪽 좌표일 수 없는 최상위 줄 (hwp-stale-cache.ts). 렌더러는 문단 셋부터, 파서는 다섯부터 걸러 문단마다 새 쪽으로 셌다
 * (rhwp issue7218 outline_headings_pagebreak_after_fix 한컴 2020 PDF 2쪽 → 4쪽). 걸린 구역은 파서도 렌더러가 다시 짠 쪽을 쓴다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { objectHeight, overrunTop, staleTop, type TopPara } from "../src/hwp-stale-cache.js"
import { detectHwp5SectionPages } from "../src/hwp5/page-boundary.js"
import { storedTops } from "../src/hwp5/page-stale.js"
import { TAG_CTRL_HEADER, TAG_PARA_HEADER, TAG_PARA_LINE_SEG } from "../src/hwp5/record.js"
import { sizeHeight } from "../src/hwpx/page-dom.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { box, cols, p, pack, readBoth, sectionPr } from "./helpers/line-cache-doc.js"

const at = (v: number, o: Partial<TopPara> = {}): TopPara => ({ lines: [v], end: v + 1600, fresh: false, tallest: 0, ...o })

describe("staleTop", () => {
  it("나누기 없이 0 에 저장된 문단이 셋 잇달면 쓸 수 없다. 둘이나 사이에 다른 자리가 있으면 쓴다", () => {
    assert.equal(staleTop([at(0), at(0), at(0)], 10000), true)
    assert.equal(staleTop([at(0), at(0)], 10000), false)
    assert.equal(staleTop([at(0), at(0), at(1600), at(0), at(0)], 10000), false)
  })
  it("쪽·단 나누기나 새 단 영역으로 0 부터 시작하는 문단은 세지 않는다", () => {
    assert.equal(staleTop([at(0), at(0), at(0, { fresh: true }), at(0)], 10000), false)
  })
  it("앞 문단들이 본문 절반을 채웠으면 쪽마다 한 문단이다. 개체 높이로도 본다", () => {
    assert.equal(staleTop([at(0, { end: 2500 }), at(0, { end: 2501 }), at(0)], 10000), false)
    assert.equal(staleTop([at(0, { tallest: 9000 }), at(0, { tallest: 9000 }), at(0, { tallest: 9000 })], 10000), false)
  })
  it("높이 0 으로 저장된 문단은 수에 넣지 않는다", () => {
    // rhwp 30307 지방 공공서비스 개편: 첫 두 문단이 줄 높이 0, 셋째 문단 제목이 같은 0 에서 시작한다
    const flat = at(0, { end: 0 })
    assert.equal(staleTop([flat, flat, at(0), at(1600)], 10000), false)
    assert.equal(staleTop([flat, flat, at(0), at(0), at(0)], 10000), true)
  })
})

describe("objectHeight", () => {
  it("종이·쪽 비율로 적은 높이는 0.01% 단위로 푼다", () => {
    const sheet = { paper: 84188, body: 65764 }
    assert.deepEqual([0, 1, 2].map(rel => objectHeight(22238, rel, sheet)), [187217, 146246, 22238])
    const sz = (rel: string) => createXmlParser().parseFromString(`<sz height="22238"${rel}/>`, "text/xml").documentElement as unknown as Element
    assert.deepEqual([` heightRelTo="PAPER"`, ` heightRelTo="PAGE"`, ` heightRelTo="ABSOLUTE"`, ""].map(r => sizeHeight(sz(r), sheet)), [187217, 146246, 22238, 22238])
  })
})

describe("overrunTop", () => {
  it("본문을 넘는 줄이 연달아 셋이고 본문 두 배 너머까지 있어야 한다", () => {
    const run = (...v: number[]) => overrunTop([{ lines: v, end: 0, fresh: false, tallest: 0 }], 10000)
    assert.deepEqual([run(11000, 12000, 20001), run(11000, 20001), run(11000, 12000, 20000), run(11000, 0, 12000, 20001)], [true, false, false, false])
  })
})

describe("HWP 5 최상위 문단의 줄", () => {
  it("구역 첫 문단의 단 정의는 새 단 영역이 아니고, 중간의 것은 새 영역이다", () => {
    const rec = (tagId: number, level: number, data: Buffer) => ({ tagId, level, size: data.length, data })
    const cold = Buffer.alloc(16)
    cold.write("dloc", 0, "latin1")
    const para = [rec(TAG_PARA_HEADER, 0, Buffer.alloc(24)), rec(TAG_PARA_LINE_SEG, 1, Buffer.alloc(36)), rec(TAG_CTRL_HEADER, 1, cold)]
    assert.deepEqual(storedTops([...para, ...para] as never, { paper: 0, body: 0 }).map(t => t.fresh), [false, true])
  })
  it("종이 비율로 적은 그림 높이를 푼다", () => {
    // rhwp p122 한컴 2020 PDF 3쪽: 빈 문단·그림 문단·빈 문단이 모두 0. 그리기 개체 속성 bit 18~19 가 0 이면 높이 22238 은 종이 높이의 222.38%, 2 면 HWPUNIT
    const rec = (tagId: number, level: number, data: Buffer) => ({ tagId, level, size: data.length, data })
    const para = (vs: number, ...ctrl: Array<ReturnType<typeof rec>>) => {
      const seg = Buffer.alloc(36)
      for (const [o, n] of [[8, vs], [12, vs], [20, 600], [28, 42520]] as const) seg.writeInt32LE(n, o)
      return [rec(TAG_PARA_HEADER, 0, Buffer.alloc(24)), rec(TAG_PARA_LINE_SEG, 1, seg), ...ctrl]
    }
    const page = Buffer.alloc(40)
    for (const [k, n] of [59528, 84188, 8504, 8504, 5668, 4252, 4252, 4252].entries()) page.writeUInt32LE(n, k * 4)
    const section = (rel: number) => {
      const gso = Buffer.alloc(46)
      gso.writeUInt32LE(0x67736f20, 0)
      gso.writeUInt32LE((1 | (rel << 18)) >>> 0, 4)
      gso.writeUInt32LE(22238, 20)
      return [...para(1000, rec(TAG_CTRL_HEADER, 1, Buffer.from("dces", "latin1")), rec(0x49, 2, page)), ...para(22238, rec(TAG_CTRL_HEADER, 1, gso)), ...para(1000)]
    }
    const read = (rel: number) => { const d = detectHwp5SectionPages(section(rel)); return [d.usable, d.pages] }
    assert.deepEqual([0, 1, 2].map(r => storedTops(section(r), { paper: 84188, body: 65764 })[1]!.tallest), [187217, 146246, 22238])
    assert.deepEqual([read(0), read(1), read(2)[0]], [[true, 3], [true, 3], false])
  })
})

describe("줄 자리가 모두 0 인 문서의 쪽", () => {
  const read = async (body: string) => {
    const { hwpx, hwp } = await readBoth(body, r => [r.metadata!.pageCount!, r.metadata!.pageMode!])
    return { hwpx, hwp, svg: (await renderHwpxPages(await pack(body))).pageSvgs.size }
  }
  const head = p("제목", 0, { pre: sectionPr() })

  it("문단 셋이면 다시 짠 한 쪽이다", async () => {
    assert.deepEqual(await read(head + p("가", 0) + p("나", 0)), { hwpx: [1, "reflow"], hwp: [1, "reflow"], svg: 1 })
  })
  it("쪽 높이 그림이 하나씩 든 문단 셋은 세 쪽이다", async () => {
    const pic = (pre = "") => p("", 0, { pre: pre + box(60000) })
    // HWP 로 옮길 때 글 없는 문단의 줄 자리가 빠져 HWP 는 다시 짠 쪽이다
    assert.deepEqual(await read(pic(sectionPr()) + pic() + pic()), { hwpx: [3, "layout"], hwp: [3, "reflow"], svg: 3 })
  })
  it("한 줄짜리 단 영역이 잇달아 0 에 저장된 것은 정상이다", async () => {
    const zone = (n: number, t: string) => p(t, 0, { pre: cols(n), w: n > 1 ? 20760 : 42520 })
    const r = await read(head + zone(2, "가") + zone(1, "나") + zone(2, "다") + zone(1, "라"))
    assert.deepEqual([r.hwpx, r.hwp, r.svg], [[1, "layout"], [1, "layout"], 1])
  })
})
