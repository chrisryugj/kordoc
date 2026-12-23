import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { reflowSection } from "../src/render/reflow.js"
import { parseRenderStyles } from "../src/render/head-styles.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import JSZip from "jszip"
import { hwpToHwpx, renderDocumentToScene } from "../src/index.js"

const DOC_480 = join(import.meta.dirname, "..", "bench", "corpus", "korea-kr-pairs", "156782480_(참고자료)디지털경제통상과, 코스타리카, 디지털경제동반자협정 가입 발효.hwpx")

const NS = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const HEAD = `<hh:head ${NS}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="바탕"/></hh:fontface><hh:fontface lang="LATIN"><hh:font id="0" face="바탕"/></hh:fontface></hh:fontfaces>
<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>
<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`

describe("reflow: 본문 위로 삐져나온 용지 기준 띠", () => {
  it("용지 기준 위아래 배치 표는 앵커 줄을 따라 내려가지 않는다 — 첫 줄은 표 바닥 + 바깥 아래 여백(본문 좌표) 아래", () => {
    // 본문 위 16015(용지 위 여백), 표는 용지 위 10885 에서 높이 11058 + 바깥 아래 1132 → 본문 좌표 바닥 7060
    const secPr = `<hp:secPr><hp:pagePr width="84188" height="119052"><hp:margin header="0" footer="0" left="8788" right="8788" top="16015" bottom="8504"/></hp:pagePr></hp:secPr>`
    const cell = `<hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>머리</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="66616" height="11058"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="66616" height="11058"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="10885" horzOffset="8787"/><hp:outMargin left="0" right="0" top="0" bottom="1132"/><hp:tr>${cell}</hp:tr></hp:tbl>`
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}${tbl}<hp:t>첫 줄</hp:t></hp:run></hp:p>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${body}</hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 66612, BODY_H: 90705 })
    const p = Array.from(root.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:p")!
    const lsa = Array.from(p.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!
    const first = Array.from(lsa.getElementsByTagName("hp:lineseg") as unknown as Element[])[0]
    // 앵커 줄(0)로 띠를 끌어내리면 0 + 11058 + 1132 = 12190
    assert.equal(Number(first.getAttribute("vertpos")), 7060)
  })
})

describe("reflow: 2단 본문의 용지 기준 띠", () => {
  it("같은 쪽 다음 단(단 나누기)도 용지 기준 띠 아래에서 시작한다", () => {
    const secPr = `<hp:secPr><hp:pagePr width="84188" height="119052"><hp:margin header="0" footer="0" left="8788" right="8788" top="16015" bottom="8504"/></hp:pagePr></hp:secPr>` +
      `<hp:ctrl><hp:colPr type="NEWSPAPER" layout="LEFT" colCount="2" sameSz="1" sameGap="3120"/></hp:ctrl>`
    const cell = `<hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>머리</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="66616" height="11058"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="66616" height="11058"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="10885" horzOffset="8787"/><hp:outMargin left="0" right="0" top="0" bottom="1132"/><hp:tr>${cell}</hp:tr></hp:tbl>`
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}${tbl}<hp:t>왼쪽 단</hp:t></hp:run></hp:p>` +
      `<hp:p paraPrIDRef="0" columnBreak="1"><hp:run charPrIDRef="0"><hp:t>오른쪽 단</hp:t></hp:run></hp:p>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${body}</hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 66612, BODY_H: 94533 })
    const ps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p")
    const v = (p: Element) => Number(Array.from(p.getElementsByTagName("hp:lineseg") as unknown as Element[]).filter(s => s.parentNode?.parentNode === p)[0].getAttribute("vertpos"))
    assert.equal(v(ps[0]), 7060)
    // 띠를 버리면 오른쪽 단 첫 줄이 0
    assert.equal(v(ps[1]), 7060)
  })
})

describe("reflow: 쪽을 넘어 이어지는 위아래 배치 표의 앵커 줄", () => {
  it("한 쪽보다 큰 칸 나눔 표의 앵커 줄은 표가 끝나는 쪽의 표 바로 아래에 둔다", () => {
    const rows = Array.from({ length: 28 }, (_, r) => `<hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸${r}</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="30000" height="2000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr>`).join("")
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="28" colCnt="1"><hp:sz width="30000" height="9000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="200"/>${rows}</hp:tbl>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl}<hp:t>앵커</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 40000, BODY_H: 10000 })
    const p = Array.from(root.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:p")!
    const first = Array.from(p.getElementsByTagName("hp:lineseg") as unknown as Element[]).find(s => s.parentNode?.parentNode === p)!
    // 쪽마다 네 행 8000 과, 첫 줄이 드는 다섯째 행을 바닥 9699 까지(남은 301 은 버린다). 여섯째 쪽에는 남은 세 행 6000 + 바깥 아래 200
    // (한컴 저장본: 칸 글로 세 쪽에 걸친 틀 표 뒤 앵커 줄 68223 = 셋째 쪽에서 표가 끝나는 자리)
    assert.equal(Number(first.getAttribute("vertpos")), 6200)
  })
})

describe("reflow: 본문 바닥 아래에 앵커된 어울림 개체(코퍼스)", { skip: !existsSync(DOC_480) }, () => {
  it("쪽 영역 밖 허용(flowWithText=0) 사각형이 위부터 본문 바닥 아래면 다음 쪽으로 옮기지 않는다 — 줄을 지워 다시 짜도 한컴 PDF 6쪽", async () => {
    const zip = await JSZip.loadAsync(await hwpToHwpx(readFileSync(DOC_480)))
    for (const n of Object.keys(zip.files).filter(n => /^Contents\/section\d+\.xml$/.test(n))) zip.file(n, (await zip.file(n)!.async("string")).replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, ""))
    const { scene } = await renderDocumentToScene(Buffer.from(await zip.generateAsync({ type: "uint8array" })), { pages: [1] })
    assert.equal(scene.pages.length, 6)
  })
})
