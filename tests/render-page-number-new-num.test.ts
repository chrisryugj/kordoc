import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray>`
const para = (body: string, pageBreak = 0) => `<hp:p paraPrIDRef="0" pageBreak="${pageBreak}"><hp:run charPrIDRef="0">${body}</hp:run>${seg}</hp:p>`

describe("render: 쪽 번호 새로 시작(hp:newNum)", () => {
  it("새 번호 컨트롤이 든 쪽부터 그 번호로 다시 센다", async () => {
    const sec = `<hs:sec ${ns}>` +
      para(`<hp:secPr><hp:pagePr width="59528" height="84189"><hp:margin header="0" footer="0" left="5669" right="5669" top="5669" bottom="2834"/></hp:pagePr></hp:secPr>` +
        `<hp:ctrl><hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT" sideChar="-"/></hp:ctrl><hp:t>표지</hp:t>`) +
      para(`<hp:t>목차</hp:t>`, 1) +
      para(`<hp:ctrl><hp:newNum num="1" numType="PAGE"/></hp:ctrl><hp:t>본문</hp:t>`, 1) +
      para(`<hp:t>본문 둘째 쪽</hp:t>`, 1) + `</hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
    const pages = (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs
    const label = (n: number) => pages.get(n)?.match(/>(- \d+ -)<\/text>/)?.[1]
    assert.deepEqual([1, 2, 3, 4].map(label), ["- 1 -", "- 2 -", "- 1 -", "- 2 -"])
  })
})

describe("render: 머리말의 전체 쪽 수 필드(autoNum TOTAL_PAGE)", () => {
  it("쪽 번호 필드 옆 전체 쪽 수 필드에 문서 쪽 수를 적는다", async () => {
    // rhwp issue9873 master-number 한컴 2020 PDF: 바탕쪽 "바탕쪽 1/2"·"2/2" — 전체 쪽 수 필드를 비워 "1/" 로 찍었다
    const field = (type: string) => `<hp:ctrl><hp:autoNum num="1" numType="${type}"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="" supscript="0"/></hp:autoNum></hp:ctrl>`
    const header = `<hp:ctrl><hp:header id="0" applyPageType="BOTH"><hp:subList vertAlign="TOP">${para(`<hp:t>머리 </hp:t>${field("PAGE")}<hp:t>/</hp:t>${field("TOTAL_PAGE")}`)}</hp:subList></hp:header></hp:ctrl>`
    const sec = `<hs:sec ${ns}>` +
      para(`<hp:secPr><hp:pagePr width="59528" height="84189"><hp:margin header="4000" footer="0" left="5669" right="5669" top="5669" bottom="2834"/></hp:pagePr></hp:secPr>${header}<hp:t>첫 쪽</hp:t>`) +
      para(`<hp:t>둘째 쪽</hp:t>`, 1) + para(`<hp:t>셋째 쪽</hp:t>`, 1) + `</hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
    const pages = (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs
    assert.deepEqual([1, 2, 3].map(n => [...(pages.get(n) ?? "").matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map(m => m[1]).join("").match(/머리 ?\d+\/\d*/)?.[0].replace(/ /g, "")), ["머리1/3", "머리2/3", "머리3/3"])
  })

  /** 쪽마다 "앞 쪽/전체" 꼴 글 */
  const labels = (pages: Map<number, string>, word: string) => [...pages.values()].map(svg => [...svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g)].map(m => m[1]).join("").replace(/ /g, "").match(new RegExp(`${word}\\d*/\\d*`))?.[0])
  const field = (type: string) => `<hp:ctrl><hp:autoNum num="1" numType="${type}"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="" supscript="0"/></hp:autoNum></hp:ctrl>`
  const secPr = `<hp:secPr><hp:pagePr width="59528" height="84189"><hp:margin header="4000" footer="0" left="5669" right="5669" top="5669" bottom="2834"/></hp:pagePr></hp:secPr>`

  it("구역이 여럿이면 앞 구역에도 문서 전체 쪽 수를 적는다(앞 구역에는 그 구역까지의 쪽 수가 찍혔다)", async () => {
    const header = `<hp:ctrl><hp:header id="0" applyPageType="BOTH"><hp:subList vertAlign="TOP">${para(`<hp:t>머리 </hp:t>${field("PAGE")}<hp:t>/</hp:t>${field("TOTAL_PAGE")}`)}</hp:subList></hp:header></hp:ctrl>`
    const z = new JSZip()
    z.file("Contents/header.xml", head)
    z.file("Contents/section0.xml", `<hs:sec ${ns}>${para(`${secPr}${header}<hp:t>가</hp:t>`)}${para("<hp:t>나</hp:t>", 1)}</hs:sec>`)
    z.file("Contents/section1.xml", `<hs:sec ${ns}>${para(`${secPr}${header}<hp:t>다</hp:t>`)}</hs:sec>`)
    z.file("Contents/section2.xml", `<hs:sec ${ns}>${para(`${secPr}${header}<hp:t>라</hp:t>`)}${para("<hp:t>마</hp:t>", 1)}</hs:sec>`)
    const pages = (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs
    assert.deepEqual(labels(pages, "머리"), ["머리1/5", "머리2/5", "머리3/5", "머리4/5", "머리5/5"])
  })

  it("본문 문단과 표 칸 안의 쪽 번호·전체 쪽 수 필드도 그리는 쪽의 값으로 적는다(rhwp issue6986 한컴 2020 PDF 칸 글 \"- 1 / 1 -\")", async () => {
    const line = (word: string) => `<hp:t>${word}</hp:t>${field("PAGE")}<hp:t>/</hp:t>${field("TOTAL_PAGE")}`
    const cell = `<hp:tbl rowCnt="1" colCnt="1" textWrap="TOP_AND_BOTTOM"><hp:sz width="20000" height="3000"/><hp:pos treatAsChar="1" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList vertAlign="TOP">${para(line("칸"))}</hp:subList>` +
      `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="20000" height="3000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const z = new JSZip()
    z.file("Contents/header.xml", head)
    z.file("Contents/section0.xml", `<hs:sec ${ns}>${para(`${secPr}${line("본문")}`)}${para(line("본문"), 1)}${para(cell, 1)}</hs:sec>`)
    z.file("Contents/section1.xml", `<hs:sec ${ns}>${para(`${secPr}${line("본문")}`)}</hs:sec>`)
    const pages = (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs
    assert.deepEqual(labels(pages, "본문"), ["본문1/4", "본문2/4", undefined, "본문4/4"])
    assert.equal(labels(pages, "칸")[2], "칸3/4")
  })

  it("쪽 수를 미리 구하느라 그림 정의가 빠지지 않는다", async () => {
    const header = `<hp:ctrl><hp:header id="0" applyPageType="BOTH"><hp:subList vertAlign="TOP">${para(field("TOTAL_PAGE"))}</hp:subList></hp:header></hp:ctrl>`
    const pic = `<hp:pic id="1" textWrap="TOP_AND_BOTTOM"><hp:offset x="0" y="0"/><hp:orgSz width="2000" height="2000"/><hp:curSz width="2000" height="2000"/><hc:img binaryItemIDRef="image1"/><hp:sz width="2000" height="2000"/><hp:pos treatAsChar="1" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const z = new JSZip()
    z.file("Contents/header.xml", head)
    z.file("Contents/section0.xml", `<hs:sec ${ns}>${para(`${secPr}${header}${pic}`)}</hs:sec>`)
    z.file("Contents/section1.xml", `<hs:sec ${ns}>${para(`${secPr}${pic}`)}</hs:sec>`)
    z.file("BinData/image1.png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
    const pages = (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs
    for (const svg of pages.values()) assert.equal((svg.match(/<symbol id="bin\d+"/g) ?? []).length, 1)
  })
})
