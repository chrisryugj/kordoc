/**
 * 쪽 바닥을 넘는 떠 있는 그림·글상자. 쪽 영역 안으로 제한한 개체는 바깥 여백과 캡션까지 들지 않으면 그 개체만 다음 쪽 본문 맨 위로 가고(세로 오프셋은 버린다)
 * 앵커 글과 뒤 문단은 제자리다. 한컴 PDF 짝: rhwp issue8660 picture_top_and_bottom, issue8842 hpv_cohort_final_report 160~162쪽, issue5714 vietnam_labor_report 76·94쪽
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { flowSquareStack } from "../src/render/object-anchor.js"
import { buildPara } from "../src/render/para-model.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const text = (t: string) => `<hp:t>${t}</hp:t>`
/** 줄 자리(vertpos)를 저장한 문단 */
const para = (inner: string, ...lines: number[]) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${inner}</hp:run><hp:linesegarray>` +
  lines.map((v, k) => `<hp:lineseg textpos="${k}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="0" horzpos="0" horzsize="9000"/>`).join("") + `</hp:linesegarray></hp:p>`
/** 줄 정보가 없는 문단 */
const raw = (inner: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${inner}</hp:run></hp:p>`

interface Opt { wrap?: string; flow?: 0 | 1; top?: number; bottom?: number; caption?: number }
/** 문단 기준 세로 오프셋 vo, 높이 h 인 글상자. 글 t 는 상자 맨 위에 찍힌다 */
const box = (t: string, h: number, vo: number, o: Opt = {}) => `<hp:rect textWrap="${o.wrap ?? "TOP_AND_BOTTOM"}"><hp:sz width="9000" height="${h}"/>` +
  `<hp:pos treatAsChar="0" flowWithText="${o.flow ?? 1}" allowOverlap="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="${vo}" horzOffset="0"/>` +
  `<hp:outMargin left="0" right="0" top="${o.top ?? 0}" bottom="${o.bottom ?? 0}"/>` +
  (o.caption ? `<hp:caption side="BOTTOM" width="9000" gap="${o.caption}"><hp:subList>${para(text("그림 설명"), 0)}</hp:subList></hp:caption>` : "") +
  `<hp:drawText lastWidth="9000"><hp:textMargin left="0" right="0" top="0" bottom="0"/><hp:subList vertAlign="TOP">${para(text(t), 0)}</hp:subList></hp:drawText>` +
  `<hc:pt0 x="0" y="0"/><hc:pt1 x="9000" y="0"/><hc:pt2 x="9000" y="${h}"/><hc:pt3 x="0" y="${h}"/></hp:rect>`

/** 본문 0~39000(용지 위에서 500) */
async function pagesOf(...body: string[]): Promise<string[]> {
  const secPr = `<hp:secPr><hp:pagePr width="20000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
  const z = new JSZip()
  z.file("Contents/header.xml", head)
  z.file("Contents/section0.xml", `<hs:sec ${ns}>${para(secPr + text("HEAD"), 0)}${body.join("")}</hs:sec>`)
  const { pageSvgs } = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  return [...pageSvgs.values()].map(String)
}
/** 글이 그려진 [쪽, 줄 위 자리(본문 기준 HWPUNIT)] */
const at = (pages: string[], t: string): [number, number] | undefined => pages.flatMap((svg, i) =>
  [...svg.matchAll(new RegExp(`<text x="[^"]*" y="([^"]*)"[^>]*>${t}</text>`, "g"))].map(m => [i + 1, Math.round(Number(m[1]) * 100 - 850 - 500)] as [number, number]))[0]
const where = (pages: string[], ...ts: string[]) => ts.map(t => at(pages, t))
/** 1쪽 34000 에 앵커한 글상자. 뒤 문단 NEXT 는 1쪽 35000 에 저장됐다 */
const anchored = async (b: string) => where(await pagesOf(para(text("FILL"), 33000), para(text("CAP") + b, 34000), para(text("NEXT"), 35000)), "BOX", "CAP", "NEXT")
const KEPT: [number, number][] = [[1, 34000], [1, 35000]]

describe("render: 쪽 바닥을 넘는 떠 있는 개체", () => {
  it("본문 아래 끝에 꼭 맞으면 그 쪽, 1 이라도 넘으면 다음 쪽 맨 위다. 앵커 글과 뒤 문단은 그대로다", async () => {
    for (const wrap of ["TOP_AND_BOTTOM", "SQUARE", "BEHIND_TEXT", "IN_FRONT_OF_TEXT"]) {
      assert.deepEqual(await anchored(box("BOX", 3000, 2000, { wrap })), [[1, 36000], ...KEPT], wrap)
      assert.deepEqual(await anchored(box("BOX", 3000, 2001, { wrap })), [[2, 0], ...KEPT], wrap)
    }
  })
  it("바깥 여백과 캡션도 들어야 한다. 넘어간 쪽에서는 바깥 위 여백만큼 아래에 선다", async () => {
    assert.deepEqual((await anchored(box("BOX", 3000, 1500, { top: 300, bottom: 200 })))[0], [1, 35800])
    assert.deepEqual((await anchored(box("BOX", 3000, 1501, { top: 300, bottom: 200 })))[0], [2, 300])
    // 캡션 한 줄 1000 + 간격 100
    assert.deepEqual((await anchored(box("BOX", 2900, 1000, { caption: 100 })))[0], [1, 35000])
    assert.deepEqual((await anchored(box("BOX", 2900, 1001, { caption: 100 })))[0], [2, 0])
  })
  it("쪽 영역 제한을 끈 개체(flowWithText 0)는 넘쳐도 그 쪽에 남는다", async () => {
    assert.deepEqual((await anchored(box("BOX", 3000, 2001, { flow: 0 })))[0], [1, 36001])
  })
  it("한 쪽 바닥에서 차례로 넘어간 위아래 배치 개체는 쌓이고, 거기도 안 들면 그다음 쪽이다", async () => {
    const two = async (h: number) => where(await pagesOf(para(text("ONE") + box("BOX", 20000, 3000), 33000), para(text("TWO") + box("BAX", h, 3000), 34000)), "BOX", "BAX", "TWO")
    assert.deepEqual(await two(19000), [[2, 0], [2, 20000], [1, 34000]])
    assert.deepEqual(await two(19001), [[2, 0], [3, 0], [1, 34000]])
  })
  it("한 문단의 겹치지 않는 어울림 그림도 첫 그림부터 안 들면 다음 쪽 맨 위에서 쌓인다", () => {
    // 문단 위 34000, 본문 39000
    const flow = (h: number, flowWith = 1) => {
      const pic = (id: string, h: number) => box(id, h, 2000, { wrap: "SQUARE", flow: flowWith as 0 | 1 }).replaceAll("hp:rect", "hp:pic").replace("<hp:pic ", `<hp:pic id="${id}" `)
      const p = createXmlParser().parseFromString(`<hs:sec ${ns}>${para(text("CAP") + pic("A", h) + pic("B", 3001), 34000)}</hs:sec>`, "text/xml").documentElement!.firstChild as unknown as Element
      return [...flowSquareStack(buildPara(p), { cell: new WeakMap(), table: new WeakMap(), paraGeom: new Map() }, 34000, 39000)].map(([el, at]) => [el.getAttribute("id"), at.page, at.y])
    }
    assert.deepEqual(flow(5000), [["A", 1, 0], ["B", 1, 5000]])
    // 첫 그림이 들면 둘째만 넘어간다
    assert.deepEqual(flow(3000), [["B", 1, 0]])
    // 쪽 영역 제한을 끈 첫 그림은 넘친 채 제자리다
    assert.deepEqual(flow(5000, 0), [["B", 1, 0]])
  })
  it("앞 문단의 위아래 배치 개체 아래에서 시작하는 문단은 그 바닥이 문단 위다", async () => {
    // 앞 개체 1000~6000, 이 문단의 줄은 제 개체 3000 아래인 9000 에 저장됐다. 개체는 줄 위(6000)
    assert.deepEqual(where(await pagesOf(para(box("BOX", 5000, 0) + "<hp:t/>", 1000), para(text("CAP") + box("BAX", 3000, 0), 9000)), "BOX", "BAX", "CAP"), [[1, 1000], [1, 6000], [1, 9000]])
  })
})

describe("render: 줄 정보 없는 문서에서 쪽 바닥을 넘는 위아래 배치 개체", () => {
  const NAMES = ["AA", "BB", "CC", "DD", "EE", "FF", "GG"]
  const doc = async (inner: string) => pagesOf(para(text("FILL"), 30000), raw(inner), ...NAMES.map(n => raw(text(n))))
  it("앵커 쪽에는 자리를 남기지 않고, 다음 쪽 글이 넘어간 개체 아래에서 시작한다", async () => {
    // 개체가 없는 같은 문서와 비교한다: 1쪽 글은 같은 자리, 2쪽 글은 개체 높이 + 바깥 여백만큼 아래
    const plain = where(await doc(text("CAP")), "CAP", ...NAMES)
    assert.deepEqual([plain[0], plain[plain.length - 1]![0]], [[1, 31000], 2])
    const moved = plain.map(q => q![0] === 2 ? [2, q![1] + 5500] : q)
    for (const vo of [4000, 7000]) {
      const pages = await doc(text("CAP") + box("BOX", 5000, vo, { top: 200, bottom: 300 }))
      assert.deepEqual([at(pages, "BOX"), ...where(pages, "CAP", ...NAMES)], [[2, 200], ...moved], `오프셋 ${vo}`)
    }
  })
  it("드는 개체는 종전대로 글 사이의 띠다", async () => {
    const pages = await doc(text("CAP") + box("BOX", 5000, 3000))
    assert.deepEqual(where(pages, "BOX", "CAP"), [[1, 34000], [1, 31000]])
    assert.ok(NAMES.every(n => { const [p, y] = at(pages, n)!; return p === 2 || y + 1000 <= 34000 || y >= 39000 }))
  })
  it("한 문단의 두 개체가 다 넘어가면 다음 쪽 글은 둘의 아래다", async () => {
    const plain = where(await doc(text("CAP")), ...NAMES)
    const pages = await doc(text("CAP") + box("BOX", 5000, 4000) + box("BAX", 3000, 7000))
    assert.deepEqual(where(pages, "BOX", "BAX"), [[2, 0], [2, 5000]])
    assert.deepEqual(where(pages, ...NAMES), plain.map(q => q![0] === 2 ? [2, q![1] + 8000] : q))
  })
})
