/**
 * 줄 정보 없는 문서에서 쪽 바닥을 넘는 떠 있는 표의 앵커 줄과 뒤 문단. 한컴 저장본의 앵커 줄(글 있는 앵커 507개, 빈 앵커 3,900여 개)과 PDF 로 정한 규칙이다.
 * - 표가 갈리면 표 자리부터 쪽 바닥까지 막힌다. 그 위에 드는 줄은 이 쪽, 나머지는 표가 끝난 쪽의 표 아래(rhwp issue8573 picture-cell-page-boundary-text)
 * - 표째 다음 쪽으로 가면 이 쪽은 막히지 않는다. 앵커 줄과 뒤 문단이 이어진다(rhwp issue8485 police_university_plan 49쪽)
 * - 빈 앵커 줄은 표와 상관없이 제자리다
 * - 둘째 줄 이후에 앵커한 개체의 오프셋은 문단 위가 아니라 그 줄 위에서 잰다(rhwp issue8483 report, unmunsan_ch5 등 서로 다른 문서 7건)
 * - 표 뒤 문단의 첫 줄은 제 위 간격을 더하지 않은 표 바닥이다(저장본 261곳)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/><hh:lineSpacing type="PERCENT" value="100"/></hh:paraPr>` +
  `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:breakSetting keepWithNext="1"/><hh:lineSpacing type="PERCENT" value="100"/></hh:paraPr>` +
  `<hh:paraPr id="2"><hh:align horizontal="LEFT"/><hh:margin><hc:prev value="500"/></hh:margin><hh:lineSpacing type="PERCENT" value="100"/></hh:paraPr></hh:paraProperties></hh:head>`
const text = (t: string) => `<hp:t>${t}</hp:t>`
/** 줄 정보 없는 문단. 한 줄 1000, 줄 간격 0 */
const raw = (inner: string, attr = "") => `<hp:p paraPrIDRef="0"${attr}><hp:run charPrIDRef="0">${inner}</hp:run></hp:p>`
const cell = (t: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${text(t)}</hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="0" horzpos="0" horzsize="9000"/></hp:linesegarray></hp:p>`

interface Opt { vo?: number; mode?: string; flow?: 0 | 1; top?: number; bottom?: number; caption?: "TOP" | "BOTTOM" }
/** 높이 h 인 한 칸짜리 행 n 개. 글은 R0, R1, … 캡션은 한 줄 1000 + 간격 200 */
const rows = (n: number, h: number, o: Opt = {}, name = "R") => `<hp:tbl rowCnt="${n}" colCnt="1" textWrap="TOP_AND_BOTTOM" pageBreak="${o.mode ?? "CELL"}"><hp:sz width="9000" height="${n * h}"/>` +
  `<hp:pos treatAsChar="0" flowWithText="${o.flow ?? 1}" vertRelTo="PARA" horzRelTo="PARA" vertOffset="${o.vo ?? 0}" horzOffset="0"/><hp:outMargin left="0" right="0" top="${o.top ?? 0}" bottom="${o.bottom ?? 0}"/>` +
  (o.caption ? `<hp:caption side="${o.caption}" width="9000" gap="200" lastWidth="9000"><hp:subList>${cell("표제")}</hp:subList></hp:caption>` : "") +
  Array.from({ length: n }, (_, r) => `<hp:tr><hp:tc><hp:subList vertAlign="TOP">${cell(name + r)}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/>` +
    `<hp:cellSz width="9000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`).join("") + `</hp:tbl>`

/** 본문 0~39000. 줄 정보 없는 한 줄 문단 lead 개 뒤에 body 가 온다 */
const doc = (lead: number, ...body: string[]): Promise<string[]> => docWith("", lead, ...body)
async function docWith(visibility: string, lead: number, ...body: string[]): Promise<string[]> {
  const secPr = `<hp:secPr>${visibility}<hp:pagePr width="20000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr>`
  const z = new JSZip()
  z.file("Contents/header.xml", head)
  z.file("Contents/section0.xml", `<hs:sec ${ns}>${raw(secPr + text("HEAD"))}${Array.from({ length: lead - 1 }, () => raw(text("앞"))).join("")}${body.join("")}</hs:sec>`)
  const { pageSvgs } = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }), { reflow: true })
  return [...pageSvgs.values()].map(String)
}
/** 글이 그려진 [쪽, 줄 위 자리(본문 기준 HWPUNIT)] */
const at = (pages: string[], t: string): [number, number] | undefined => pages.flatMap((svg, i) =>
  [...svg.matchAll(new RegExp(`<text x="[^"]*" y="([^"]*)"[^>]*>${t}</text>`, "g"))].map(m => [i + 1, Math.round(Number(m[1]) * 100 - 850 - 500)] as [number, number]))[0]
const where = (pages: string[], ...ts: string[]) => ts.map(t => at(pages, t))
const NEXT = raw(text("NEXT"))
/** 앵커 글이 있는 문단과 빈 문단. 둘 다 1쪽 20000 에서 시작한다 */
const inked = (tbl: string, ...more: string[]) => doc(20, raw(text("CAP") + tbl), NEXT, ...more)
const empty = (tbl: string, ...more: string[]) => doc(20, raw(tbl + "<hp:t/>"), NEXT, ...more)

describe("render: 줄 정보 없는 문서에서 쪽을 넘는 떠 있는 표", () => {
  // 행 7000 넷: 20000 부터 이 쪽 맨 아래 38899(본문 바닥 − 101)까지 18899 가 서고 나머지 28000 − 18899 = 9101 은 2쪽
  it("갈린 표에 밀린 앵커 글은 표가 끝난 쪽의 표 바로 아래에 서고 뒤 문단이 이어진다", async () => {
    assert.deepEqual(where(await inked(rows(4, 7000)), "R0", "R2", "CAP", "NEXT"), [[1, 20000], [1, 34000], [2, 9101], [2, 10101]])
    // 빈 앵커 문단은 줄이 1쪽에 남고 뒤 문단이 표 바로 아래다
    assert.deepEqual(where(await empty(rows(4, 7000)), "R0", "NEXT"), [[1, 20000], [2, 9101]])
  })
  it("캡션과 바깥 여백까지 표의 끝이다. 위 캡션은 첫 쪽에, 아래 캡션 자리는 쪽마다 둔다", async () => {
    // 위 캡션 1200: 첫 행이 21200 부터, 이 쪽에 17699, 나머지 10301
    assert.deepEqual(where(await inked(rows(4, 7000, { caption: "TOP" })), "R0", "CAP", "NEXT"), [[1, 21200], [2, 10301], [2, 11301]])
    // 아래 캡션 1200: 이 쪽 맨 아래 37699, 나머지 10301 뒤에 캡션
    assert.deepEqual(where(await inked(rows(4, 7000, { caption: "BOTTOM" })), "R0", "CAP", "NEXT"), [[1, 20000], [2, 11501], [2, 12501]])
    // 바깥 여백 위 300·아래 500: 20300 부터 38399 까지 18099, 나머지 9901 은 300 아래에서
    assert.deepEqual(where(await inked(rows(4, 7000, { top: 300, bottom: 500 })), "R0", "CAP", "NEXT"), [[1, 20300], [2, 10701], [2, 11701]])
  })
  it("표째 다음 쪽으로 가면 앵커 글과 뒤 문단은 앞 쪽에 이어진다", async () => {
    // 나누지 않는 표 24000 은 2쪽 맨 위
    const none = rows(3, 8000, { mode: "NONE" })
    assert.deepEqual(where(await inked(none), "CAP", "R0", "NEXT"), [[1, 20000], [2, 0], [1, 21000]])
    assert.deepEqual(where(await empty(none), "R0", "NEXT"), [[2, 0], [1, 21000]])
    // 앞 쪽이 차면 뒤 문단은 다음 쪽의 표 아래(38000 이 마지막으로 드는 줄 자리지만 바닥과 꼭 같으면 다음 쪽이라 37000 까지)
    const more = Array.from({ length: 17 }, (_, i) => raw(text(`M${String.fromCharCode(65 + i)}`)))
    assert.deepEqual(where(await inked(none, ...more), "MP", "MQ"), [[1, 37000], [2, 24000]])
  })
  it("앵커 줄보다 아래에 띄운 표 위에는 드는 줄까지 선다", async () => {
    // 오프셋 3000: 표는 23000 부터 15899, 나머지 12101. 앵커 줄 20000, 뒤 문단 둘이 21000·22000 에 들고 셋째는 표 아래
    const tail = [raw(text("TWO")), raw(text("THREE"))]
    assert.deepEqual(where(await inked(rows(4, 7000, { vo: 3000 }), ...tail), "CAP", "NEXT", "TWO", "THREE"), [[1, 20000], [1, 21000], [1, 22000], [2, 12101]])
    assert.deepEqual(where(await empty(rows(4, 7000, { vo: 3000 }), ...tail), "NEXT", "TWO", "THREE"), [[1, 21000], [1, 22000], [2, 12101]])
    // 쪽을 넘지 않는 표도 같다: 23000~30000
    assert.deepEqual(where(await empty(rows(1, 7000, { vo: 3000 }), ...tail), "NEXT", "TWO", "THREE"), [[1, 21000], [1, 22000], [1, 30000]])
    // 1 이라도 모자라면 표 아래다
    assert.deepEqual(where(await empty(rows(1, 7000, { vo: 1999 })), "NEXT"), [[1, 28999]])
  })
  it("앵커 줄이 여럿이면 표 위에 드는 줄만 앞 쪽이고 나머지는 표가 끝난 쪽이다", async () => {
    const lines = `<hp:t>CAP<hp:lineBreak/>TWO<hp:lineBreak/>THREE</hp:t>`
    assert.deepEqual(where(await doc(20, raw(rows(4, 7000, { vo: 2500 }) + lines), NEXT), "CAP", "TWO", "THREE", "NEXT"), [[1, 20000], [1, 21000], [2, 11601], [2, 12601]])
    // 표째 넘어가면 모두 앞 쪽이다
    assert.deepEqual(where(await doc(20, raw(rows(3, 8000, { mode: "NONE" }) + lines), NEXT), "CAP", "TWO", "THREE", "NEXT"), [[1, 20000], [1, 21000], [1, 22000], [1, 23000]])
    // 셋째 줄에 앵커한 표는 그 줄 위에 온다. 표가 마지막이라 글이 닿지 않는 쪽도 그린다
    const last = await doc(20, raw(lines + rows(3, 8000, { mode: "NONE" })))
    assert.deepEqual(where(last, "CAP", "TWO", "R0"), [[1, 20000], [1, 21000], [2, 0]])
  })
  it("표가 끝난 쪽에 줄이 안 들면 그다음 쪽 맨 위다", async () => {
    // 행 7000 여덟: 18899 + 나머지 37101. 첫 이어진 쪽은 38899 까지라 다 들고 줄 1000 은 38101 이라 든다. 여덟째 행이 8000 이면 안 든다
    assert.deepEqual(where(await inked(rows(8, 7000)), "CAP", "NEXT"), [[2, 37101], [3, 0]])
    assert.deepEqual(where(await inked(rows(8, 7200)), "CAP", "NEXT"), [[3, 0], [3, 1000]])
    assert.deepEqual(where(await empty(rows(8, 7200)), "NEXT"), [[3, 0]])
  })
  it("새 쪽으로 옮긴 문단은 제 표에 밀린 줄이 앞 쪽 끝 줄보다 아래여도 새 쪽이다", async () => {
    // 38000 에서 시작하는 문단의 줄은 1쪽에 안 든다. 2쪽 맨 위에서 시작한 표 38000 아래 줄도 안 들어 3쪽
    const page = await doc(38, raw(text("CAP") + rows(1, 37000, { mode: "NONE" })), NEXT)
    assert.deepEqual(where(page, "R0", "CAP", "NEXT"), [[2, 0], [2, 37000], [3, 0]])
  })
  it("쪽 나누기 문단은 표가 끝난 다음 쪽이다", async () => {
    const brk = raw(text("BRK"), ' pageBreak="1"')
    assert.deepEqual(where(await doc(20, raw(rows(4, 7000) + "<hp:t/>"), brk), "BRK"), [[3, 0]])
    assert.deepEqual(where(await doc(20, raw(rows(3, 8000, { mode: "NONE" }) + "<hp:t/>"), brk), "BRK"), [[3, 0]])
  })
  // rhwp issue8471 pushed_none 한컴 2020 PDF 2~5쪽, issue7216 tall_table_before 한컴 2020 PDF 2쪽
  it("나누지 않는 표는 쪽보다 높아도 가르지 않는다. 쪽 맨 위에서도 다음 쪽으로 가고, 쪽 영역 제한을 끈 표는 제자리다", async () => {
    const tall = rows(4, 10000, { mode: "NONE" }), brk = raw(text("BRK"), ' pageBreak="1"')
    assert.deepEqual(where(await inked(tall), "CAP", "NEXT", "R0", "R3"), [[1, 20000], [1, 21000], [2, 0], [2, 30000]])
    // 쪽 나누기 문단에 앵커한 표는 3쪽, 그 앵커 줄과 뒤 문단은 2쪽, 다음 쪽 나누기 문단은 4쪽
    const top = raw(tall + "<hp:t/>", ' pageBreak="1"')
    assert.deepEqual(where(await doc(3, top, NEXT, brk), "NEXT", "R0", "R3", "BRK"), [[2, 1000], [3, 0], [3, 30000], [4, 0]])
    const free = await empty(rows(4, 10000, { mode: "NONE", flow: 0 }))
    assert.deepEqual(where(free, "R0", "R1", "NEXT"), [[1, 20000], [1, 30000], [2, 0]])
    assert.equal(free.length, 2)
  })
  // rhwp issue8312 order 한컴 2020 PDF 1쪽
  it("표를 여럿 쌓은 문단의 첫 표는 줄이 표들에 밀려 쪽을 넘어도 앵커 쪽에 남는다", async () => {
    assert.deepEqual(where(await doc(5, raw(rows(3, 8000) + rows(2, 15000, {}, "S") + "<hp:t/>")), "앞", "R0", "S0"), [[1, 1000], [1, 5000], [2, 0]])
  })
  // rhwp issue8521 keep_with_next_unstored 한컴 2020 PDF 2·3쪽
  it("다음 문단과 함께인 문단은 뒤 문단과 같은 새 쪽에 선다", async () => {
    const keep = raw(text("KEEP")).replace('paraPrIDRef="0"', 'paraPrIDRef="1"')
    assert.deepEqual(where(await doc(37, keep, raw(text("ONE") + "<hp:t>" + "가".repeat(30) + "</hp:t>"), NEXT), "KEEP", "NEXT"), [[2, 0], [2, 3000]])
    // 뒤 문단이 쪽을 넘는 표를 품어도 같다: 1000 부터 37899, 나머지 2101
    assert.deepEqual(where(await doc(37, keep, raw(rows(4, 10000) + "<hp:t/>"), NEXT), "KEEP", "R0", "NEXT"), [[2, 0], [2, 1000], [3, 2101]])
    assert.deepEqual(where(await doc(37, keep, raw(text("CAP") + rows(4, 10000)), NEXT), "KEEP", "R0", "CAP", "NEXT"), [[2, 0], [2, 1000], [3, 2101], [3, 3101]])
  })
  it("둘째 줄에 앵커한 표는 그 줄 위에서 오프셋을 잰다. 쪽을 넘으면 가르고, 앵커 줄이 다음 쪽으로 가면 함께 간다", async () => {
    const two = (tbl: string) => raw(`<hp:t>ONE<hp:lineBreak/>TWO</hp:t>${tbl}`), more = raw(text("MORE"))
    // 앵커 줄 21000 + 오프셋 2000 = 23000 부터 6000. 뒤 문단은 22000 에 들고 그다음은 표 바닥
    assert.deepEqual(where(await doc(20, two(rows(2, 3000, { vo: 2000 })), NEXT, more), "ONE", "TWO", "R0", "NEXT", "MORE"), [[1, 20000], [1, 21000], [1, 23000], [1, 22000], [1, 29000]])
    // 28000 짜리는 이 쪽에 15899 가 서고 나머지 12101 은 2쪽
    assert.deepEqual(where(await doc(20, two(rows(4, 7000, { vo: 2000 })), NEXT, more), "R0", "NEXT", "MORE"), [[1, 23000], [1, 22000], [2, 12101]])
    // 앵커 줄 38000 은 바닥이 본문 바닥과 같아 2쪽 0 이고, 표는 그 아래 2000
    assert.deepEqual(where(await doc(37, two(rows(2, 3000, { vo: 2000 })), NEXT, more), "ONE", "TWO", "R0", "NEXT", "MORE"), [[1, 37000], [2, 0], [2, 2000], [2, 1000], [2, 8000]])
  })
  it("둘째 줄에 앵커한 그림이 쪽 바닥을 넘으면 다음 쪽 맨 위고, 뒤 글은 앵커 쪽에 이어진다", async () => {
    const pic = (h: number) => `<hp:rect textWrap="TOP_AND_BOTTOM"><hp:sz width="9000" height="${h}"/><hp:pos treatAsChar="0" flowWithText="1" vertRelTo="PARA" horzRelTo="PARA" vertOffset="2000" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:rect>`
    const more = Array.from({ length: 11 }, (_, i) => raw(text(`M${String.fromCharCode(65 + i)}`)))
    // 앵커 줄 27000, 그림 29000 + 11000 이 39000 을 넘는다. 뒤 문단 열은 28000~37000 에 들고 열한째는 2쪽 그림 아래
    assert.deepEqual(where(await doc(26, raw(`<hp:t>ONE<hp:lineBreak/>TWO</hp:t>${pic(11000)}`), ...more), "TWO", "MA", "MJ", "MK"), [[1, 27000], [1, 28000], [1, 37000], [2, 11000]])
  })
  it("새 쪽으로 옮긴 표 문단의 뒤 문단도 위 간격 없이 표 바닥에서 시작한다", async () => {
    // 빈 앵커 줄 38000 이 안 들어 문단째 2쪽: 표 0~8000, 위 간격 500 인 뒤 문단 8000
    const gap = raw(text("NEXT")).replace('paraPrIDRef="0"', 'paraPrIDRef="2"')
    assert.deepEqual(where(await doc(38, raw(rows(2, 4000) + "<hp:t/>"), gap), "R0", "NEXT"), [[2, 0], [2, 8000]])
    // 제자리 표도 같다
    assert.deepEqual(where(await doc(20, raw(rows(2, 4000) + "<hp:t/>"), gap), "R0", "NEXT"), [[1, 20000], [1, 28000]])
  })
  it("쪽 첫 빈 줄 감추기는 앞 쪽에서 넘어온 표 아래 빈 줄을 감추지 않고, 그 쪽에 안 드는 빈 줄은 거기서 감춘다", async () => {
    const hide = `<hp:visibility hideFirstEmptyLine="1"/>`, blank = raw("<hp:t/>")
    // 2쪽 9101 에서 끝난 표 아래 빈 줄 하나, 다음 글 10101 (rhwp synam-001 저장본: 표 끝 14956, 빈 문단 14956, 글 15716)
    assert.deepEqual(where(await docWith(hide, 20, raw(rows(4, 7000) + "<hp:t/>"), blank, NEXT), "NEXT"), [[2, 10101]])
    // 7150 짜리 행 여덟: 1쪽 18899, 2쪽은 나머지 38301 까지. 빈 줄 둘은 2쪽 바닥에 감추고 글은 3쪽 맨 위
    assert.deepEqual(where(await docWith(hide, 20, raw(rows(8, 7150) + "<hp:t/>"), blank, blank, NEXT), "R7", "NEXT"), [[2, 31151], [3, 0]])
  })
  it("쪽 끝에 안 드는 빈 문단도 컨트롤이 들었으면 감추지 않고 새 쪽에 둔다", async () => {
    const hide = `<hp:visibility hideFirstEmptyLine="1"/>`
    assert.deepEqual(where(await docWith(hide, 38, raw("<hp:t/>"), NEXT), "NEXT"), [[2, 0]])
    // 시장구조조사 저장본: 머리말과 쪽 감추기가 든 빈 문단이 새 쪽 0, 한컴 PDF 145쪽이 빈 쪽
    assert.deepEqual(where(await docWith(hide, 38, raw(`<hp:ctrl><hp:pageHiding hidePageNum="1"/></hp:ctrl><hp:t/>`), NEXT), "NEXT"), [[2, 1000]])
  })
  it("둘째 줄에 앵커한 나누지 않는 표가 안 들면 표만 다음 쪽 맨 위로 가고 줄은 제자리다", async () => {
    const two = (tbl: string) => raw(`<hp:t>ONE<hp:lineBreak/>TWO</hp:t>${tbl}`), more = Array.from({ length: 16 }, (_, i) => raw(text(`M${String.fromCharCode(65 + i)}`)))
    // 드는 표는 줄 위에 낀다
    assert.deepEqual(where(await doc(20, two(rows(2, 5000, { mode: "NONE" })), NEXT), "R0", "TWO", "NEXT"), [[1, 21000], [1, 31000], [1, 32000]])
    assert.deepEqual(where(await doc(20, two(rows(3, 8000, { mode: "NONE" })), NEXT, ...more), "R0", "TWO", "NEXT", "MO", "MP"), [[2, 0], [1, 21000], [1, 22000], [1, 37000], [2, 24000]])
    // 본문 39000 보다 높은 표는 그 쪽을 다 막는다(rhwp 1341000 사이버대학 저장본: 표 54699, 본문 53292, 뒤 문단은 그다음 쪽 0)
    const tall = await doc(20, two(rows(5, 8000, { mode: "NONE" })), NEXT, ...more)
    assert.deepEqual([tall.length, ...where(tall, "R0", "TWO", "NEXT", "MO", "MP")], [3, [2, 0], [1, 21000], [1, 22000], [1, 37000], [3, 0]])
  })
  it("새 쪽으로 옮긴 문단의 둘째 줄 표가 드는지는 새 쪽 자리에서 본다", async () => {
    const inline = rows(1, 10000, {}, "I").replace('treatAsChar="0"', 'treatAsChar="1"'), body = (n: number) => raw(`${inline}<hp:t>ONE<hp:lineBreak/>TWO</hp:t>${rows(n, 8000, { mode: "NONE" })}`)
    // 1쪽 37000 에 안 드는 줄(표 10000)과 함께 2쪽으로. 24000 은 그 아래에 들고, 32000 은 3쪽
    assert.deepEqual(where(await doc(37, body(3), NEXT), "I0", "R0", "TWO", "NEXT"), [[2, 0], [2, 10000], [2, 34000], [2, 35000]])
    assert.deepEqual(where(await doc(37, body(4), NEXT), "I0", "R0", "TWO", "NEXT"), [[2, 0], [3, 0], [2, 10000], [2, 11000]])
  })
  it("넘친 개체가 둘째 줄로 내려간 첫 줄은 개체 높이가 아니라 글자 높이로 쪽에 든다", async () => {
    // 제어 문자만 든 첫 줄 37000 은 이 쪽, 본문 폭보다 넓은 표 줄은 2쪽 맨 위(한컴 저장본: 저장 줄 높이 68525, 글자 높이 1100 인 줄 68223 이 본문 70018 인 쪽에 남는다)
    const wide = rows(1, 5000).replace('treatAsChar="0"', 'treatAsChar="1"').replace('<hp:sz width="9000"', '<hp:sz width="19500"')
    const pages = await doc(37, raw(`<hp:ctrl><hp:bookmark name="b"/></hp:ctrl>${wide}<hp:t/>`), NEXT)
    assert.deepEqual([pages.length, ...where(pages, "R0", "NEXT")], [2, [2, 0], [2, 5000]])
  })
})
