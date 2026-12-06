import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { buildPara } from "../src/render/para-model.js"

const NS = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'

describe("글상자 크기", () => {
  it("curSz 는 쪽마다 — 높이만 있으면 높이는 curSz, 너비는 sz(한컴 저장본: curSz 0×4066·sz 10100×2400 글상자 줄 높이 4066)", () => {
    const rect = (cw: number, ch: number) => `<hp:rect id="1" textWrap="IN_FRONT_OF_TEXT"><hp:orgSz width="10100" height="2400"/><hp:curSz width="${cw}" height="${ch}"/><hp:rotationInfo angle="0"/>` +
      `<hp:drawText><hp:subList><hp:p><hp:run><hp:t>상자</hp:t></hp:run></hp:p></hp:subList></hp:drawText><hp:sz width="10100" height="2400"/><hp:pos treatAsChar="1"/></hp:rect>`
    const obj = (cw: number, ch: number) => buildPara(createXmlParser().parseFromString(`<hp:p ${NS}><hp:run>${rect(cw, ch)}<hp:t/></hp:run></hp:p>`, "text/xml").documentElement as unknown as Element).objs[0]
    assert.deepEqual([obj(0, 4066).width, obj(0, 4066).height], [10100, 4066])
    assert.deepEqual([obj(7813, 0).width, obj(7813, 0).height], [7813, 2400])
  })
})
