import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { fitTextLength } from "../src/render/rasterize.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface><hh:fontface lang="LATIN"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr><hh:charPr id="1" height="1000"><hh:fontRef hangul="0" latin="0"/><hh:bold/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="JUSTIFY"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = (tp: number, v: number, w: number) => `<hp:lineseg textpos="${tp}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${w}"/>`

// 양쪽 정렬 두 줄 문단의 첫 줄 "가나다라 마바사아|자차카타" — 함초롬바탕 한글 972·빈칸 500, 자연 폭 12,164. 둘째 run 의 x(pt)
async function secondRunX(width: number): Promise<number> {
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr><hp:t>머리</hp:t></hp:run><hp:linesegarray>${seg(0, 0, 30000)}</hp:linesegarray></hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가나다라 마바사아</hp:t></hp:run><hp:run charPrIDRef="1"><hp:t>자차카타</hp:t></hp:run><hp:run charPrIDRef="0"><hp:t>파하</hp:t></hp:run>` +
    `<hp:linesegarray>${seg(0, 1600, width)}${seg(13, 3200, width)}</hp:linesegarray></hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const svg = String((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? "")
  return Number(svg.match(/<text x="([\d.]+)"[^>]*>자차카타<\/text>/)?.[1])
}

describe("render: 넘친 양쪽 정렬 줄 줄이기", () => {
  it("남는 폭은 빈칸에만 나눈다(+336)", async () => {
    assert.ok(Math.abs(await secondRunX(12500) - (5 + (8276 + 336) / 100)) < 0.01)
  })
  it("모자라면 빈칸은 제 폭의 20% 까지만, 나머지는 글자 사이마다 똑같이(모자람 1164 → 빈칸 −100, 글자 12개의 사이 11곳 −96.73)", async () => {
    // 한컴 PDF 넘친 줄 587개: 줄 끝 글자 뒤에는 줄이는 몫이 없다(글자 수로 나누면 끝 글자 자리가 가운데값 55, 사이 수로 나누면 4 HWPUNIT 다르다)
    const x = await secondRunX(11000)
    assert.ok(Math.abs(x - (5 + (8276 - 100 - 8 * 1064 / 11) / 100)) < 0.01, String(x))
  })
})

describe("render: 넘친 가운데 정렬 줄", () => {
  it("빈칸 없는 가운데 정렬 마지막 줄도 모자람을 글자 사이마다 똑같이 줄인다", async () => {
    const ns2 = ns
    const head2 = head.replace('<hh:align horizontal="JUSTIFY"/>', '<hh:align horizontal="CENTER"/>')
    const sec = `<hs:sec ${ns2}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr><hp:t>머리</hp:t></hp:run><hp:linesegarray>${seg(0, 0, 30000)}</hp:linesegarray></hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가나다라</hp:t></hp:run><hp:run charPrIDRef="1"><hp:t>마바</hp:t></hp:run><hp:linesegarray>${seg(0, 1600, 5232)}</hp:linesegarray></hp:p></hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head2); z.file("Contents/section0.xml", sec)
    const svg = String((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? "")
    // 자연 폭 5832(972 × 6) 이 줄 폭 5232 를 600 넘친다 — 글자 6개의 사이 다섯 곳 −120, 둘째 run 은 줄 시작 + (972 − 120) × 4
    const x = Number(svg.match(/<text x="([\d.]+)"[^>]*>마바<\/text>/)?.[1])
    assert.ok(Math.abs(x - (5 + (972 - 120) * 4 / 100)) < 0.01, String(x))
  })
})

describe("render: 배분 정렬·빈칸 없는 양쪽 정렬 줄 벌리기", () => {
  /** 한 문단(줄마다 글 하나)을 래스터 직전 꼴로 바꿔 글자마다 x(pt, 줄 왼쪽 끝 기준) */
  async function glyphX(align: string, lines: string[], width: number): Promise<string> {
    let at = 0
    const segs = lines.map((l, i) => { const t = seg(at, 1600 * (i + 1), width); at += l.length; return t }).join("")
    const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr></hp:run></hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${lines.join("")}</hp:t></hp:run><hp:linesegarray>${segs}</hp:linesegarray></hp:p></hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head.replace('horizontal="JUSTIFY"', `horizontal="${align}"`)); z.file("Contents/section0.xml", sec)
    const svg = fitTextLength(String((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? ""))
    return [...svg.matchAll(/<tspan x="([\d.]+)"[^>]*>([^<]+)<\/tspan>/g)].filter(m => m[2].trim()).map(m => `${m[2]}${(Number(m[1]) - 5).toFixed(1)}`).join(" ")
  }
  it("배분 정렬은 남는 폭을 빈칸까지 모든 글자 사이에 똑같이 나눠 끝 글자가 줄 끝에 닿는다(licbyl 18253769 1쪽)", async () => {
    // "가1 다" 자연 폭 972 + 550 + 500 + 972 = 2994, 줄 폭 5994: 사이 세 곳에 1000 씩
    assert.equal(await glyphX("DISTRIBUTE", ["가1 다"], 5994), "가0.0 119.7 다50.2")
  })
  it("빈칸 없는 양쪽 정렬 중간 줄은 글자 사이에 나누고, 마지막 줄은 벌리지 않는다(licbyl 15971359 1쪽 '제공')", async () => {
    // 종전에는 글자 폭을 배율로 늘여 끝 글자 뒤에도 남는 폭이 생겼다('제 공 ')
    assert.equal(await glyphX("JUSTIFY", ["가나", "다라"], 3944), "가0.0 나29.7 다0.0 라9.7")
  })
  it("나눔 정렬은 빈칸에만 나누고, 빈칸 없는 마지막 줄은 제 폭 그대로다(rhwp 21_언어_기출 2쪽 '<보 기>')", async () => {
    // 글꼴 폭 970 과 조판 폭 972 의 차이만큼 끝 글자가 0.02pt 뒤(19.44 → 19.46, 54.44 → 54.46)다
    assert.equal(await glyphX("DISTRIBUTE_SPACE", ["가나다"], 6416), "가0.0 나9.7 다19.5")
    assert.equal(await glyphX("DISTRIBUTE_SPACE", ["가나 다"], 6416), "가0.0 나9.7 다54.5")
  })
})

/** 같은 줄의 보통 빈칸이 늘거나 줄어도 묶음 빈칸(0.5em)과 고정폭 빈칸(0.25em)은 제 폭이다. 한컴 PDF: exam_eng 의 묶음 빈칸은 다른 빈칸이 4.4~8.8pt 인
 *  줄마다 5.4pt, 편람의 눌린 줄은 빈칸 앞 글자까지만 줄었다. 고정폭 빈칸은 156775822 2쪽(글자 사이로 벌린 줄)·36361137 3쪽(배분 정렬)도 그렇다 */
describe("render: 묶음 빈칸·고정폭 빈칸은 줄 맞춤에서 제 폭 그대로다", () => {
  const NB = "<hp:nbSpace/>", FW = "<hp:fwSpace/>"
  /** 두 줄 문단의 첫 줄(글 두 run)을 그린 토막마다 [글, x(pt, 줄 왼쪽 끝 기준)]. 한글 972·빈칸 500 */
  async function drawn(first: string, second: string, width: number, align = "JUSTIFY", highlights?: string[]): Promise<{ texts: [string, number][]; marks: number[]; pics: number[] }> {
    // 둘째 줄이 시작하는 글자 자리(그림은 여덟 자리)
    const at = (first + second).replace(/<\/hp:t><hp:pic>.*<\/hp:pic><hp:t>/, "_".repeat(8)).replace(/<[^>]*>/g, "_").length
    const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr></hp:run></hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${first}</hp:t></hp:run><hp:run charPrIDRef="1"><hp:t>${second}</hp:t></hp:run><hp:run charPrIDRef="0"><hp:t>끝</hp:t></hp:run><hp:linesegarray>${seg(0, 1600, width)}${seg(at, 3200, width)}</hp:linesegarray></hp:p></hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head.replace('horizontal="JUSTIFY"', `horizontal="${align}"`)); z.file("Contents/section0.xml", sec)
    z.file("BinData/p.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
    const svg = String((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }), { highlights })).pageSvgs.get(1) ?? "")
    const x = (v: string): number => Math.round((Number(v) - 5) * 100) / 100
    return {
      texts: [...svg.matchAll(/<text x="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].filter(t => t[2] !== "끝").map(t => [t[2], x(t[1])]),
      marks: [...svg.matchAll(/<rect x="([\d.]+)"[^>]* width="([\d.]+)"[^>]*fill="#ffd54f"/g)].flatMap(r => [x(r[1]), Number(r[2])]),
      pics: [...svg.matchAll(/<use href="#[^"]*" x="([\d.]+)" y="[\d.]+" width="7"/g)].map(r => x(r[1])),
    }
  }
  const texts = async (...a: Parameters<typeof drawn>): Promise<[string, number][]> => (await drawn(...a)).texts

  it("늘어난 줄: 남는 폭 600 은 보통 빈칸 하나가 모두 받는다", async () => {
    // 묶음 빈칸에도 나누면 "다라" 가 3pt 오른쪽(27.44)이었다
    assert.deepEqual(await texts(`가나${NB}다라 마바`, "사아", 9376), [["가나", 0], ["다라 마바", 24.44], ["사아", 74.32]])
  })
  it("눌린 줄: 보통 빈칸은 20%, 나머지는 빈칸 아닌 글자만 받는다", async () => {
    // 모자람 1200 = 빈칸 100 + 글자 사이 일곱 곳 157.14
    assert.deepEqual(await texts(`가나${NB}다라 마바`, "사아", 7576), [["가나", 0], ["다라 마바", 21.3], ["사아", 57.89]])
    assert.deepEqual(await texts(`가나${FW}다라 마바`, "사아", 7324), [["가나", 0], ["다라 마바", 18.78], ["사아", 55.37]]) // 고정폭 빈칸 248
  })
  it("보통 빈칸이 없는 줄과 배분 정렬: 벌리는 몫도 글자 사이에만 든다", async () => {
    // 남는 폭 1200 을 사이 세 곳에 400 씩, 배분 정렬은 1500 을 글자 사이 두 곳과 보통 빈칸에 500 씩
    assert.deepEqual(await texts(`가${FW}나다`, "라", 5336), [["가", 0], ["나다", 16.2], ["라", 43.64]])
    assert.deepEqual(await texts(`가${NB}나다`, "라", 5588), [["가", 0], ["나다", 18.72], ["라", 46.16]])
    assert.deepEqual(await texts(`가${FW}나 `, "다", 5164, "DISTRIBUTE"), [["가", 0], ["나 ", 17.2], ["다", 41.92]])
  })
  it("늘지도 줄지도 않는 줄은 토막을 나누지 않는다", async () => {
    assert.deepEqual(await texts(`가나${NB}다라 마바`, "사아", 9376, "LEFT"), [["가나 다라 마바", 0], ["사아", 68.32]])
  })
  it("줄 끝 그림의 자리에도 묶음 빈칸의 몫은 없다", async () => {
    // 972 × 3 + 묶음 빈칸 500 + 보통 빈칸 500 + 남는 폭 600
    const pic = `</hp:t><hp:pic><hp:sz width="700" height="700"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img binaryItemIDRef="p"/></hp:pic><hp:t>`
    assert.deepEqual((await drawn(`가${NB}나 다`, pic, 5216)).pics, [45.16])
  })
  it("형광펜 낱말은 묶음 빈칸을 넘어서도 한 덩이로 칠한다", async () => {
    // "나 다" = 972 + 500 + 972
    assert.deepEqual((await drawn(`가나${NB}다라 마바`, "사아", 9376, "JUSTIFY", ["나 다"])).marks, [9.72, 24.44])
  })
})

describe("render: 글자처럼 취급하는 개체가 든 줄의 줄 맞춤", () => {
  /** 글의 "□" 자리마다 7pt 네모를 둔 줄. 그린 차례가 아니라 x 차례로 [글 또는 □, x(pt, 줄 왼쪽 끝 기준)]. next 는 다음 줄의 글(없으면 이 줄이 마지막) */
  async function line(text: string, width: number, align: string, next = ""): Promise<[string, number][]> {
    const box = `</hp:t><hp:rect textWrap="TOP_AND_BOTTOM"><hp:orgSz width="700" height="700"/><hp:sz width="700" height="700"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:lineShape color="#FF0000" width="20" style="SOLID"/></hp:rect><hp:t>`
    const at = text.replace(/□/g, "_".repeat(8)).length
    const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr></hp:run></hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${text.replace(/□/g, box)}${next}</hp:t></hp:run><hp:linesegarray>${seg(0, 1600, width)}${next ? seg(at, 3200, width) : ""}</hp:linesegarray></hp:p></hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head.replace('horizontal="JUSTIFY"', `horizontal="${align}"`)); z.file("Contents/section0.xml", sec)
    const svg = String((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? "")
    const x = (v: string): number => Math.round((Number(v) - 5) * 100) / 100
    return [...svg.matchAll(/<text x="([\d.]+)"[^>]*>([^<]*)<\/text>|<rect x="([\d.]+)"[^>]*stroke="#FF0000"/gi)].filter(t => t[2] === undefined || t[2] !== next)
      .map((t): [string, number] => t[3] ? ["□", x(t[3])] : [t[2], x(t[1])]).sort((a, b) => a[1] - b[1])
  }
  it("배분 정렬은 개체도 글자 하나로 쳐서 남는 폭을 나눈다(rhwp basic/request.hwp 의 라디오 단추 줄)", async () => {
    // 개체 둘과 빈칸: 700 + 500 + 700, 남는 폭 2000 을 사이 두 곳에. 종전에는 빈칸 하나만 세어 줄 끝을 넘었다
    assert.deepEqual(await line("□ □", 3900, "DISTRIBUTE"), [["□", 0], ["□", 32]])
    assert.deepEqual(await line("□□", 3400, "DISTRIBUTE"), [["□", 0], ["□", 27]])
    assert.deepEqual(await line("가□나", 4644, "DISTRIBUTE"), [["가", 0], ["□", 19.72], ["나", 36.72]])
  })
  it("맨 앞이 개체이면 그 뒤 빈칸은 줄 앞 빈칸이 아니다(한컴 PDF: gumi-public-work-notice-2026 1·4쪽, 36388711 4쪽, exam_science 2쪽)", async () => {
    // 700 + 500 + 972 + 500 + 972 = 3644: 남는 600 은 빈칸 둘에 300 씩, 모자란 100 은 빈칸 둘이 50 씩
    assert.deepEqual(await line("□ 가 나", 4244, "JUSTIFY", "끝"), [["□", 0], [" 가 나", 7]])
    assert.deepEqual(await line("□ 가 나", 3544, "LEFT"), [["□", 0], [" 가 나", 7]])
  })
  it("양쪽 정렬과 넘친 줄에서는 개체를 글자로 치지 않는다(한컴 PDF: textbox_tac_tables_two_lines, moe-digital-safety-2026 4쪽)", async () => {
    assert.deepEqual(await line("□□", 3400, "JUSTIFY", "끝"), [["□", 0], ["□", 7]])
    // 972 × 3 + 700 = 3616, 모자란 300 은 글자 사이 두 곳에만
    assert.deepEqual(await line("가□나다", 3316, "LEFT"), [["가", 0], ["□", 8.22], ["나다", 15.22]])
  })
})
