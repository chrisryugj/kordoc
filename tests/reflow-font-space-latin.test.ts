import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { drawnWidth, glyphWidth } from "../src/render/reflow-glyph.js"
import type { RenderCharStyle, RenderLangStyle } from "../src/render/head-styles.js"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { HEAD, NS, reflowed } from "./helpers/reflow-hancom.js"

/** 글꼴 빈칸을 쓰는 글자 모양(장평 100·자간 0). 영문 칸을 안 주면 한글 칸과 같다 */
const style = (face: string, latin?: Partial<RenderLangStyle>, over: Partial<RenderCharStyle> = {}): RenderCharStyle =>
  ({ height: 1000, bold: false, italic: false, underline: false, ratio: 100, spacing: 0, face, fontSpace: true, ...(latin ? { latin: { face, ratio: 100, spacing: 0, rel: 100, ...latin } } : {}), ...over })
const blank = (st: RenderCharStyle): number => glyphWidth(" ", st).w

describe("reflow: 글꼴 빈칸(useFontSpace=1)은 영문 칸 글꼴의 빈칸", () => {
  it("영문 상대 크기·장평으로 잰다(신명 중명조 + Times New Roman 106% → 0.25em × 1219 = 304)", () => {
    const over = { height: 1150, ratio: 95, spacing: -5, hft: true }
    assert.equal(blank(style("신명 중명조", { face: "Times New Roman", rel: 106 }, over)), 304)
    assert.equal(blank(style("신명 중명조", { face: "Times New Roman", rel: 106, ratio: 90 }, over)), 272) // 4·⌊250·304·90/10⁵⌋
    assert.equal(blank(style("신명 중명조", { face: "Times New Roman", rel: 106, spacing: -10 }, over)), 272) // 자간도 영문 값: 304 + 4·MulDiv(76, −10, 100)
  })
  it("한글 글꼴의 빈칸 폭을 알아도 영문 글꼴의 것이다", () => {
    // 한컴 PDF 의 빈칸: 휴먼명조(제 빈칸 0.5em) + HCI Poppy 0.251em 34곳, + AmeriGarmnd BT 0.243em 108곳, 함초롬바탕(0.3em) + 굴림 0.333em
    assert.equal(blank(style("휴먼명조", { face: "HCI Poppy" })), 252) // 4·MulDiv(250, 250, 1000)
    assert.equal(blank(style("휴먼명조", { face: "AmeriGarmnd BT" })), 248)
    assert.equal(blank(style("함초롬바탕", { face: "굴림" })), 332)
    assert.equal(blank(style("맑은 고딕", { face: "휴먼명조" })), 500)
    assert.equal(blank(style("함초롬바탕", { face: "한양신명조", hft: true })), 500)
    assert.equal(blank(style("함초롬바탕", { face: "돋움체" })), 500) // 고정폭
  })
  it("글꼴 파일에서 뽑은 폭표의 빈칸도 쓴다", () => {
    // 한컴 PDF: 한컴바탕 0.333em 13곳, HY견고딕 0.334em 44곳, KoPubWorld돋움체 Bold 0.296em 11곳, HY울릉도M 0.331em 8곳
    assert.deepEqual(["한컴바탕", "HY견고딕", "KoPubWorld돋움체 Bold", "HY울릉도M", "Haansoft Batang", "돋움체"].map(f => blank(style(f))), [332, 332, 292, 332, 332, 500])
  })
  it("영문 글꼴의 빈칸 폭을 모르면 한글 글꼴의 것, 그것도 모르면 반각으로 둔다", () => {
    assert.equal(blank(style("함초롬바탕", { face: "모르는 글꼴" })), 300)
    assert.equal(blank(style("함초롬바탕", { face: "신명 중고딕", hft: true })), 300) // 폭표는 있지만 빈칸은 안 잰 글꼴
    assert.equal(blank(style("모르는 글꼴")), 500)
    assert.equal(blank(style("신명 세고딕", undefined, { hft: true })), 500)
  })
  it("쪽 그림에서 폭표 없는 글꼴의 빈칸은 다른 글자처럼 한컴바탕의 0.333em 이다", () => {
    // 글꼴 없는 PC 의 한컴 PDF: -윤명조110·120, a로케트, 나눔스퀘어, 휴먼우린체 자리의 빈칸 326곳이 Haansoft Batang 0.333em
    assert.equal(drawnWidth(" ", style("-윤명조110")).w, 332)
    assert.equal(drawnWidth(" ", style("함초롬바탕", { face: "모르는 글꼴" })).w, 332)
    assert.equal(drawnWidth(" ", style("신명 세고딕", undefined, { hft: true })).w, 500)
    assert.equal(drawnWidth(" ", style("휴먼명조", { face: "HCI Poppy" })).w, 252)
  })
})

/** rhwp exam_eng(신명 중명조 + Times New Roman, useFontSpace=1): 한컴 PDF 4쪽 "Contest: 11" 의 묶음 빈칸이 5.4pt = 0.5em 이고 다른 빈칸은 0.25em 이다.
 *  저장된 줄도 묶음 빈칸을 반각으로 세야 맞는다 */
describe("글꼴 빈칸을 쓰는 글자 모양의 묶음 빈칸 컨트롤(hp:nbSpace)은 반각이다", () => {
  const head = HEAD.replace('<hh:charPr id="1"', '<hh:charPr id="5" height="1000" useFontSpace="1"><hh:fontRef hangul="0" latin="0"/></hh:charPr><hh:charPr id="1"')
  const NB = "<hp:nbSpace/>"
  const para = (text: string, pr: number, segs = ""): string => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="${pr}"><hp:t>${text}</hp:t></hp:run>${segs}</hp:p>`
  it("다시 짤 때: 바탕 빈칸 0.333em 으로 세면 한 줄에 들던 글이 둘째 줄로 간다", () => {
    const lines = (text: string, pr: number): number => reflowed(para(text, pr), 42000, head)[0].length
    assert.equal(lines("가".repeat(40) + NB.repeat(3) + "나", 5), 2) // 40000 + 1500 + 1000
    assert.equal(lines("가".repeat(40) + NB.repeat(2) + "나", 5), 1) // 40000 + 1000 + 1000
    assert.equal(lines("가".repeat(20) + "   " + "가".repeat(21), 5), 1) // 보통 빈칸 셋은 996
  })
  it("오른쪽 탭 뒤의 글 폭도 같게 센다", () => {
    // 30000 + 5500 + 5000 + 4 × 500 은 500 넘쳐 탭을 줄여야 한 줄이다. 0.333em 으로 세면 넘치지 않는 줄로 보고 그대로 두었다
    assert.equal(reflowed(para(`${"가".repeat(30)}<hp:tab width="5500" leader="0" type="2"/>${"나".repeat(5)}${NB.repeat(4)}`, 5) , 42000, head)[0].length, 1)
  })
  /** 쪽 그림의 토막마다, 그리고 너비 7pt 그림 자리마다 [글, x(pt, 본문 왼쪽 끝 기준)] */
  const drawn = async (text: string, pr: number): Promise<[string, number][]> => {
    const z = new JSZip(), sec = `<hp:secPr><hp:pagePr width="44000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr>`
    z.file("Contents/header.xml", head)
    z.file("BinData/p.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
    z.file("Contents/section0.xml", `<hs:sec ${NS}>${para(text, pr, `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42000" flags="393216"/></hp:linesegarray>`).replace("<hp:t>", sec + "<hp:t>")}</hs:sec>`)
    const svg = (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? ""
    const at = (x: string): number => Math.round((Number(x) - 10) * 100) / 100
    return [...[...svg.matchAll(/<text x="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].map(m => [m[2], at(m[1])] as [string, number]),
      ...[...svg.matchAll(/<use href="#[^"]*" x="([\d.]+)" y="[\d.]+" width="7"/g)].map(m => ["그림", at(m[1])] as [string, number])]
  }
  it("그릴 때: 묶음 빈칸 뒤의 글은 반각 뒤에서, 보통 빈칸 뒤의 글은 글꼴 빈칸 뒤에서 시작한다", async () => {
    assert.deepEqual(await drawn(`가${NB}나`, 5), [["가", 0], ["나", 15]])
    assert.deepEqual(await drawn(`가${NB}${NB}나 다  라`, 5), [["가", 0], ["나 다", 20], ["라", 49.96]]) // 보통 빈칸 셋 996
    assert.deepEqual(await drawn(`가 ${NB}나`, 5), [["가", 0], ["나", 18.32]])
  })
  it("그릴 때: 탭 앞의 묶음 빈칸도, 글자처럼 취급하는 그림 앞의 묶음 빈칸도 반각이다", async () => {
    assert.deepEqual(await drawn(`가${NB}나<hp:tab width="500" leader="0" type="1"/>다`, 5), [["가", 0], ["나", 15], ["다", 30]])
    const pic = `<hp:pic><hp:sz width="700" height="700"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img binaryItemIDRef="p"/></hp:pic>`
    assert.deepEqual(await drawn(`가${NB}</hp:t>${pic}<hp:t>나`, 5), [["가", 0], ["나", 22], ["그림", 15]])
  })
  it("글꼴 빈칸을 쓰지 않는 글자 모양은 토막을 나누지 않는다", async () => {
    assert.deepEqual(await drawn(`가${NB}나 다`, 0), [["가 나 다", 0]])
  })
})
