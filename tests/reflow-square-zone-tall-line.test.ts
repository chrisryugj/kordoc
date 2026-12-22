/**
 * 다시 짜기: 어울림 개체 영역과 세로로 겹치는 줄만 좁힌다. 앞 줄의 글자처럼 놓은 개체가 줄을 키웠으면 뒤 줄은 그만큼 아래다.
 *
 * rhwp issue8282 tac_picture_square_picture_overlap(한컴 2020 PDF 1쪽): 첫 줄의 글자처럼 놓은 그림(4447)이 줄을 키우고, 용지 기준 어울림 그림은
 * 본문 좌표 −920~4749 다. 한컴은 첫 줄만 좁히고 둘째 줄(5047)부터 온 폭이라 문단이 세 줄(0·5047·6647)이다. 줄마다 줄 간격(1600)씩만
 * 내려간다고 보아 둘째·셋째 줄(1600·3200 으로 셈)도 좁혀 네 줄이 되고, 뒤 문단 저장 줄(6647)이 다시 짠 끝보다 2000 넘게 위라 새 쪽으로 읽혀 2쪽이었다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { parseRenderStyles } from "../src/render/head-styles.js"
import { reflowSection } from "../src/render/reflow.js"

const NS = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${NS}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="JUSTIFY"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
// A4, 왼쪽·오른쪽 8504, 위 5668 + 머리말 4252: 본문 원점 용지 (8504, 9920), 본문 폭 42520
const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84186"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr>`
const pic = (w: number, h: number, pos: string) => `<hp:pic id="0" textWrap="SQUARE" textFlow="BOTH_SIDES"><hp:sz width="${w}" height="${h}"/><hp:pos ${pos}/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
const text = "글 뒤에 이어지는 이 문단은 어울림 글상자 옆으로 여러 줄에 걸쳐 흐르도록 길게 쓴 문장입니다. 글상자가 줄과 겹치는 세로 범위에서는 줄 폭이 줄어듭니다. 끝."

describe("다시 짜기: 글자처럼 놓은 개체가 키운 줄 뒤 어울림 영역", () => {
  it("용지 기준 어울림 그림(−920~4749)은 그림 4447 줄만 좁히고 둘째 줄 5047 부터 온 폭(세 줄, 한컴 PDF 와 같다)", () => {
    const p0 = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}</hp:run><hp:run charPrIDRef="0"><hp:t>앞 </hp:t>` +
      pic(8504, 4447, 'treatAsChar="1" vertRelTo="PARA" horzRelTo="PARA" vertOffset="0" horzOffset="0"') + `<hp:t>${text}</hp:t>` +
      pic(17008, 5669, 'treatAsChar="0" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="9000" horzOffset="34016"') + `</hp:run></hp:p>`
    const root = createXmlParser().parseFromString(`<hs:sec ${NS}>${p0}</hs:sec>`, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(head), { BODY_W: 42520, BODY_H: 65762 })
    const segs = Array.from(root.getElementsByTagName("hp:lineseg"), s => [Number(s.getAttribute("vertpos")), Number(s.getAttribute("horzsize"))])
    assert.deepEqual(segs, [[0, 25512], [5047, 42520], [6647, 42520]])
  })
})
