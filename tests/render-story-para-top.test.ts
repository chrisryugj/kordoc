/**
 * 바탕쪽·머리말·꼬리말 문단의 문단 위(paraTops). 비어 있으면 "줄이 개체에 밀려 저장됐다" 판정(linePushedBy)이 늘 거짓이라 줄을 민
 * 위아래 개체를 줄 자리(제자리)에 그렸다. 한컴 PDF(바탕쪽 위아래 그림 −3136, 줄 8050 = −3136 + 그림 11186): 그림 위 = 영역 위 − 31.36pt,
 * 종전엔 줄 자리 − 31.36pt 라 80.5pt 아래였다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray>`
/** 위아래 배치 글상자(높이 h, 세로 오프셋 vo) 하나만 든 문단. 줄은 저장 자리 line */
const boxPara = (vo: number, h: number, line: number, flow = "0") =>
  `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:rect textWrap="TOP_AND_BOTTOM"><hp:sz width="9000" height="${h}"/>` +
  `<hp:pos treatAsChar="0" flowWithText="${flow}" allowOverlap="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="${vo < 0 ? vo + 2 ** 32 : vo}" horzOffset="0"/>` +
  `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:drawText lastWidth="9000"><hp:textMargin left="0" right="0" top="0" bottom="0"/><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>상자글</hp:t></hp:run>${seg(0)}</hp:p></hp:subList></hp:drawText>` +
  `<hp:pt0 x="0" y="0"/><hp:pt1 x="9000" y="0"/><hp:pt2 x="9000" y="${h}"/><hp:pt3 x="0" y="${h}"/></hp:rect><hp:t/></hp:run>${seg(line)}</hp:p>`
const textPara = (t: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>${seg(0)}</hp:p>`
const secPr = (extra = "") => `<hp:secPr><hp:pagePr width="20000" height="40000"><hp:margin header="4252" footer="2000" left="500" right="500" top="0" bottom="3000"/></hp:pagePr>${extra}</hp:secPr>`

/** 쪽 하나를 그려 "상자글" 글의 y(pt) */
async function boxTextY(story: "master" | "header", inner: string): Promise<number> {
  const z = new JSZip()
  z.file("Contents/header.xml", head)
  if (story === "master") {
    z.file("Contents/masterpage0.xml", `<masterPage ${ns} id="masterpage0" type="BOTH"><hp:subList>${inner}</hp:subList></masterPage>`)
    z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr('<hp:masterPage idRef="masterpage0"/>')}<hp:t>본문</hp:t></hp:run>${seg(0)}</hp:p></hs:sec>`)
  } else {
    const hdr = `<hp:ctrl><hp:header id="1" applyPageType="BOTH"><hp:subList>${inner}</hp:subList></hp:header></hp:ctrl>`
    z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr()}${hdr}<hp:t>본문</hp:t></hp:run>${seg(0)}</hp:p></hs:sec>`)
  }
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  const svg = String([...r.pageSvgs.values()][0])
  return Number(svg.match(/<text x="[\d.]+" y="([\d.-]+)"[^>]*>상자글</)![1])
}

describe("바탕쪽·머리말 문단의 문단 위", () => {
  it("바탕쪽 위아래 개체가 민 줄은 개체 바로 아래다(hwpctl 바탕쪽 그림 −3136 축소판)", async () => {
    // 바탕쪽 원점 = 위 여백 0 + 머리말 4252. 개체 위 = 42.52 − 31.36 = 11.16, 글 기준선 + 8.5
    const y = await boxTextY("master", boxPara(-3136, 11186, 8050))
    assert.ok(Math.abs(y - (42.52 - 31.36 + 8.5)) < 0.02, `${y}`)
  })
  it("머리말 둘째 문단의 위아래 개체도 앞 문단 끝에서 잰 문단 위로 줄을 민다", async () => {
    // 머리말 원점 = 위 여백 0. 첫 문단 줄 0~1600, 둘째 문단 위 1600, 개체 위 1600 + 500, 줄 = 1600 + 500 + 3000
    const y = await boxTextY("header", textPara("머리") + boxPara(500, 3000, 5100, "1"))
    assert.ok(Math.abs(y - (16 + 5 + 8.5)) < 0.02, `${y}`)
  })
})
