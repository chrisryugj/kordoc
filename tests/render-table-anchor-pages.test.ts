/**
 * 문단에 앵커한 위아래 배치 표의 자리와 쪽 나눔: 아래 캡션 자리, 문단 위 간격, 앞 표에 밀린 줄, 다음 쪽에 쌓기 (hwpspec·rhwp 표본 한컴 PDF 대조).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/index.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"

/** 본문 위(위 여백 + 머리말)·본문 높이: markdownToHwpx 기본 쪽 */
const TOP = 11339, BODY = 65762
/** 첫 문단 줄 0 뒤에 문단 XML 을 붙인 문서. 문단 모양 8·9 는 위 간격 500·1500 */
async function render(after: string, columns = 1) {
  const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
  const sec = await zip.file("Contents/section0.xml")!.async("string"), head = await zip.file("Contents/header.xml")!.async("string")
  zip.file("Contents/section0.xml", sec.replace('colCount="1"', `colCount="${columns}"`).replace(/<\/hp:p>/, `${seg(0)}</hp:p>`).replace("</hs:sec>", `${after}</hs:sec>`))
  const plain = /<hh:paraPr id="0"[\s\S]*?<\/hh:paraPr>/.exec(head)![0]
  const spaced = [500, 1500].map((v, i) => plain.replace('id="0"', `id="${8 + i}"`).replace('<hc:prev value="0"', `<hc:prev value="${v}"`)).join("")
  zip.file("Contents/header.xml", head.replace('<hh:paraProperties itemCnt="8">', '<hh:paraProperties itemCnt="10">').replace("</hh:paraProperties>", `${spaced}</hh:paraProperties>`))
  return renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
}
const line = (v: number, w = 48188) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${w}" flags="393216"/>`
const seg = (v: number) => `<hp:linesegarray>${line(v)}</hp:linesegarray>`
/** 줄이 v 에 저장된 문단. before = 위 간격 */
const para = (v: number, inner = "", before: 0 | 500 | 1500 = 0, attrs = "") => `<hp:p paraPrIDRef="${{ 0: 0, 500: 8, 1500: 9 }[before]}" styleIDRef="0" ${attrs}><hp:run charPrIDRef="0">${inner}</hp:run>${seg(v)}</hp:p>`
const cap = (side: string) => `<hp:caption side="${side}" fullSz="0" width="40000" gap="850" lastWidth="40000"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP"><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>캡션</hp:t></hp:run><hp:linesegarray>${line(0, 40000)}</hp:linesegarray></hp:p></hp:subList></hp:caption>`
/** 칸의 둘째 문단(줄 9600)에 앵커한 그림 11000 */
const PICTURE = `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:pic id="9" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM"><hp:sz width="5000" height="11000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic></hp:run><hp:linesegarray>${line(9600, 38980)}</hp:linesegarray></hp:p>`
/** 행 높이가 h 인 n 행 표. 바깥 여백 141, 칸 나눔. 칸 글은 id 와 행 번호 한 줄(줄 1000 + 칸 위아래 282 = 1282 보다 낮은 자리에는 갈라 넣지 못한다) */
const table = (id: string, n: number, h: number, o: { caption?: string; vert?: number; pageBreak?: string; pic?: boolean } = {}) =>
  `<hp:tbl id="${id}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="${o.pageBreak ?? "CELL"}" repeatHeader="0" rowCnt="${n}" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
  `<hp:sz width="40000" widthRelTo="ABSOLUTE" height="${n * h}" heightRelTo="ABSOLUTE" protect="0"/>` +
  `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="${o.vert ?? 0}" horzOffset="0"/>` +
  `<hp:outMargin left="141" right="141" top="141" bottom="141"/>${o.caption ? cap(o.caption) : ""}<hp:inMargin left="510" right="510" top="141" bottom="141"/>` +
  Array.from({ length: n }, (_, r) => `<hp:tr><hp:tc borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP"><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${id}행${r}</hp:t></hp:run><hp:linesegarray>${line(0, 38980)}</hp:linesegarray></hp:p>${o.pic ? PICTURE : ""}</hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="40000" height="${h}"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr>`).join("") + `</hp:tbl>`

type Rendered = Awaited<ReturnType<typeof render>>
/** 쪽마다 표 id 의 행 [첫 행, 끝 행, 첫 행 위(본문 위 기준)] */
const rowsOf = (r: Rendered, id: string) => [...r.pageSvgs].flatMap(([page, svg]) => {
  const at = [...svg.matchAll(new RegExp(`<text[^>]*? y="([\\d.]+)"[^>]*>${id}행(\\d+)<`, "g"))].map(m => [Number(m[2]), Math.round(Number(m[1]) * 100) - TOP - 141 - 850])
  return at.length ? [[page, at[0][0], at[at.length - 1][0], at[0][1]]] : []
})

describe("render: 아래 캡션 표의 쪽 나눔", () => {
  it("캡션을 그리지 않는 쪽에서도 캡션 자리(줄 1000 + 간격 850)를 비우고 행을 놓는다", async () => {
    // 1쪽: 표 위 45141, 바깥 아래 141 과 101 을 뺀 20379 에 1282 행 15개, 캡션 1850 도 빼면 14개. 2쪽: 65379 에 50개, 캡션을 빼면 49개
    const rows = async (caption?: string) => rowsOf(await render(para(45000, table("가", 69, 1282, { caption }))), "가")
    assert.deepEqual(await rows(), [[1, 0, 14, 45141], [2, 15, 64, 141], [3, 65, 68, 141]])
    assert.deepEqual(await rows("BOTTOM"), [[1, 0, 13, 45141], [2, 14, 62, 141], [3, 63, 68, 141]])
  })

  it("표 전체가 아래 여백에서 끝나는 표도 아래 캡션이 있으면 그 쪽에 다 두지 않는다", async () => {
    // 표 위 61041, 5행 6410 이 아래 여백(본문 바닥 65762 아래 1689)에서 끝난다. 캡션이 있으면 65762 − 61041 − 141 − 1850 − 101 = 2629 에 드는 두 행만
    const rows = async (caption?: string) => rowsOf(await render(para(60900, table("가", 5, 1282, { caption }))), "가")
    assert.deepEqual(await rows(), [[1, 0, 4, 61041]])
    assert.deepEqual(await rows("BOTTOM"), [[1, 0, 1, 61041], [2, 2, 4, 141]])
    // 세 행은 본문에 들지만 캡션은 들지 않는 표: 끝 행이 캡션과 함께 다음 쪽
    assert.deepEqual(rowsOf(await render(para(60900, table("가", 3, 1282, { caption: "BOTTOM" }))), "가"), [[1, 0, 1, 61041], [2, 2, 2, 141]])
  })
})

describe("render: 위 간격이 있는 문단에 앵커한 표", () => {
  /** 앞 표(위 1600, 행 k 개)와 그 바닥(1600 + 282 + 2000k)에 밀린 줄의 표 */
  const pushed = (k: number, inner: string, before: 500 | 1500 = 500) => para(1600, table("앞", k, 2000)) + para(1882 + 2000 * k, inner, before)

  it("표는 문단 위 + 세로 오프셋에 놓고, 앞 표에 밀린 줄이면 그 줄 위로 올라가지 않는다", async () => {
    const top = async (doc: string) => rowsOf(await render(doc), "나")[0][3]
    // 앞 문단 바로 뒤 제자리 줄: 문단 위 1600 = 줄 2100 − 위 간격 500
    assert.equal(await top(para(2100, table("나", 2, 2000), 500)), 1600 + 141)
    assert.equal(await top(para(2100, table("나", 2, 2000, { vert: 300 }), 500)), 1600 + 300 + 141)
    // 쪽·단 맨 위 줄 500 도 제자리다
    assert.equal(await top(para(500, table("나", 2, 2000), 500, `pageBreak="1"`)), 141)
    assert.equal(rowsOf(await render(para(60000, "<hp:t>앞 단</hp:t>") + para(500, table("나", 2, 2000), 500), 2), "나")[0][3], 141)
    // 앞 표 바닥 21882 에 밀린 줄: 위 간격 500 은 오프셋이 있는 만큼만 뺀다
    assert.equal(await top(pushed(10, table("나", 2, 2000))), 21882 + 141)
    assert.equal(await top(pushed(10, table("나", 2, 2000, { vert: 300 }))), 21882 + 141)
    assert.equal(await top(pushed(10, table("나", 2, 2000, { vert: 800 }))), 21882 + 300 + 141)
    // 오프셋이 줄 높이에 가까워 줄 아래에 놓이는 표도 같다
    assert.equal(await top(pushed(10, table("나", 2, 2000, { vert: 900 }), 1500)), 21882 + 141)
  })

  it("밀린 줄의 표가 첫 쪽에 남길 행은 줄 − 위 간격에서 정하고 줄 자리에 그린다", async () => {
    // 줄 45882: 줄 자리에서 재면 65762 − 46023 − 141 − 캡션 1850 − 101 = 17647, 위 간격만큼 위에서 재면 18147 이라 1295 행이 13개가 아니라 14개(18130)
    assert.deepEqual(rowsOf(await render(pushed(22, table("나", 20, 1295, { caption: "BOTTOM" }))), "나"), [[1, 0, 13, 46023], [2, 14, 19, 141]])
  })

  it("그 행이 줄 자리에서 본문에 들지 않으면 줄 자리에서 다시 정한다", async () => {
    // 줄 45882, 캡션 없음: 바깥 아래 여백과 101 을 빼고 줄 자리에서 남은 19497, 위 간격만큼 위에서 재면 19997. 1310 행 15개(19650)는 위에서 재면 들지만
    // 줄 자리에서는 14개만 든다
    assert.deepEqual(rowsOf(await render(pushed(22, table("나", 25, 1310))), "나"), [[1, 0, 13, 46023], [2, 14, 24, 141]])
    // rhwp issue8627 row461·row462 한컴 2020 PDF: 칸 그림이 저장 높이를 넘는 1행 표는 저장 높이가 줄 자리에 꼭 들면 그 쪽, 1 이 모자라면 표째 다음 쪽
    const rows = async (h: number) => rowsOf(await render(pushed(22, table("나", 1, h, { pic: true }))), "나").map(([page]) => page)
    assert.deepEqual(await rows(19598), [1])
    assert.deepEqual(await rows(19599), [2])
  })
})

describe("render: 다음 쪽으로 넘어간 표", () => {
  // 쪽 바닥의 두 줄에 앵커한, 아래 여백에도 들지 않는 나누지 않는 표 둘: 모두 다음 쪽으로 간다
  const two = async (a: string, b: string) => { const r = await render(para(62400, a) + para(64000, b)); return [rowsOf(r, "가"), rowsOf(r, "나")] }
  const whole = (id: string, n: number) => table(id, n, 1282, { pageBreak: "NONE" })

  it("앞 문단의 표가 그 쪽에서 끝나면 그 아래에 쌓는다", async () => {
    // hwpspec 한컴 2020 PDF 52쪽: 51쪽 바닥의 두 줄에 앵커한 16행 표 둘이 52쪽 위부터 차례로
    assert.deepEqual(await two(whole("가", 10), whole("나", 10)), [[[2, 0, 9, 141]], [[2, 0, 9, 12820 + 282 + 141]]])
  })

  it("앞 표 아래에도 들지 않으면 그다음 쪽 맨 위로 간다", async () => {
    assert.deepEqual(await two(whole("가", 45), whole("나", 12)), [[[2, 0, 44, 141]], [[3, 0, 11, 141]]])
  })

  it("아래 캡션이 있는 표 아래에 쌓을 때는 캡션 몫도 내려간다", async () => {
    // 앞 표는 65762 − 62541 − 141 − 캡션 1850 = 1230 이라 첫 행도 들지 않는다
    assert.deepEqual(await two(table("가", 5, 1282, { caption: "BOTTOM" }), whole("나", 10)), [[[2, 0, 4, 141]], [[2, 0, 9, 6410 + 282 + 1850 + 141]]])
  })
})

describe("render: 컨트롤만 든 문서 끝 문단", () => {
  it("쪽 감추기 같은 컨트롤이 든 빈 문단의 쪽은 찍고, 단 설정뿐인 빈 문단의 쪽은 찍지 않는다", async () => {
    // 앞 쪽은 표로 끝난다(hwpspec 판권 표 쪽). 글 문단으로 끝난 쪽 뒤 쪽 나누기 빈 문단의 쪽은 컨트롤이 없어도 찍는다(render-trail-pages)
    const pages = async (inner: string) => (await render(para(60000, table("끝", 1, 2000)) + para(0, inner, 0, `pageBreak="1"`))).pageSvgs.size
    assert.equal(await pages(`<hp:ctrl><hp:pageHiding hideHeader="1" hideFooter="1" hideMasterPage="0" hideBorder="0" hideFill="0" hidePageNum="1"/></hp:ctrl>`), 2)
    assert.equal(await pages(`<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`), 1)
    assert.equal(await pages(""), 1)
  })
})
