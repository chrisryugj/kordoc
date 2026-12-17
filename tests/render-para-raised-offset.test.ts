/**
 * #389: 문단 기준 개체를 위로 올린 오프셋(부호 없는 32비트로 저장된 음수 vertOffset). 쪽 영역 안으로 제한을 끈(flowWithText 0) 개체는
 * 오프셋대로 문단 위에 그린다(원페이퍼 머리의 글 앞 로고 −2967 이 문단 위에서 멈춰 제목을 덮던 것). 제한한 개체(flowWithText 1·생략)는
 * 종전대로 문단 위에서 멈춘다(꼬리말 글상자 −12126 이 꼬리말 위 121pt 로 뜨던 것)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxToSvg } from "../src/render/index.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { buildPara } from "../src/render/para-model.js"
import { linePushedBy, squareStackTops } from "../src/render/object-anchor.js"

const posAttrs = (flow: string | null, vo: string, extra = "") =>
  `treatAsChar="0"${flow === null ? "" : ` flowWithText="${flow}"`} allowOverlap="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="${vo}" horzOffset="0"${extra}`

/** 본문 첫 문단(줄 3000)에 글 앞 글상자를 달고 그린 글상자 글의 y(pt) */
async function boxTextY(flow: string | null, vo: string): Promise<number> {
  const box = `<hp:rect textWrap="IN_FRONT_OF_TEXT"><hp:sz width="20000" height="5000"/><hp:pos ${posAttrs(flow, vo)}/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:drawText lastWidth="20000"><hp:textMargin left="0" right="0" top="0" bottom="0"/><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>상자글</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="19000" flags="393216"/></hp:linesegarray></hp:p></hp:subList></hp:drawText><hp:pt0 x="0" y="0"/><hp:pt1 x="20000" y="0"/><hp:pt2 x="20000" y="5000"/><hp:pt3 x="0" y="5000"/></hp:rect>`
  const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
  const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
  const sec = (await zip.file(secName)!.async("string")).replace("본문</hp:t>", `본문</hp:t>${box}`)
    .replace(/<\/hp:p>/, `<hp:linesegarray><hp:lineseg textpos="0" vertpos="3000" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="48188" flags="393216"/></hp:linesegarray></hp:p>`)
  zip.file(secName, sec)
  const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
  return Number(r.svg.match(/<text x="[\d.]+" y="([\d.-]+)"[^>]*>상자글</)![1])
}

const NS = `xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const para = (objs: string) => buildPara(createXmlParser().parseFromString(`<hp:p ${NS}><hp:run>${objs}</hp:run></hp:p>`, "text/xml").documentElement as unknown as Element)
const pic = (wrap: string, flow: string, vo: string, ho = "0") =>
  `<hp:pic textWrap="${wrap}"><hp:sz width="5000" height="2000"/><hp:pos ${posAttrs(flow, vo).replace('horzOffset="0"', `horzOffset="${ho}"`)}/><hp:outMargin top="0" bottom="0" left="0" right="0"/></hp:pic>`

describe("문단 기준 개체를 위로 올린 오프셋(#389)", () => {
  it("쪽 영역 제한을 끈 글 앞 개체는 오프셋대로 문단 위에 그린다", async () => {
    const y0 = await boxTextY("0", "0")
    const up = await boxTextY("0", "4294964329") // −2967
    assert.ok(Math.abs(up - (y0 - 29.67)) < 0.02, `${y0} → ${up}`)
  })
  it("쪽 영역 안으로 제한한 개체(꼬리말 글상자와 같은 flowWithText 1)는 문단 위에서 멈춘다", async () => {
    const y0 = await boxTextY("1", "0")
    assert.equal(await boxTextY("1", "4294964329"), y0)
    assert.equal(await boxTextY("1", "4294955170"), y0) // −12126
    assert.equal(await boxTextY(null, "4294955170"), y0) // 속성 생략은 제한으로 본다
  })
  it("밀린 줄 판정도 같은 오프셋: 제한을 끈 위아래 개체가 올라간 만큼 줄이 위다", () => {
    const m = para(pic("TOP_AND_BOTTOM", "0", "4294966796")) // −500
    assert.equal(linePushedBy(m.objs[0], 1500, 0), true) // 문단 위 0 − 500 + 그림 2000
    assert.equal(linePushedBy(para(pic("TOP_AND_BOTTOM", "1", "4294966796")).objs[0], 2000, 0), true)
  })
  it("겹침 금지 어울림 개체 쌓기는 앞 개체 없는 개체의 올린 오프셋을 문단 위로 되돌리지 않는다", () => {
    const m = para(pic("SQUARE", "0", "4294964329") + pic("SQUARE", "0", "0", "30000"))
    assert.equal(squareStackTops(m, { cell: new WeakMap(), table: new WeakMap() }).size, 0)
  })
})
