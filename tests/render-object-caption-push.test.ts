import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { linePushedBy } from "../src/render/object-anchor.js"
import type { ParaObj } from "../src/render/para-model.js"

const hp = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"'
/** 아래 캡션(한 줄 1000, 간격 852)이 달린 문단 기준 위아래 배치 그림: 바깥 여백 852, 높이 35580 */
const pic = (caption: boolean) => createXmlParser().parseFromString(
  `<hp:pic ${hp} textWrap="TOP_AND_BOTTOM"><hp:sz width="40020" height="35580"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/>` +
  `<hp:outMargin left="852" right="852" top="852" bottom="852"/>` +
  (caption ? `<hp:caption side="BOTTOM" gap="852" width="8504" lastWidth="40020"><hp:subList><hp:p><hp:run><hp:t>그림 1</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="40020"/></hp:linesegarray></hp:p></hp:subList></hp:caption>` : "") +
  `</hp:pic>`, "text/xml").documentElement as unknown as Element
const obj = (el: Element): ParaObj => ({ el, tag: "pic", index: 0, inline: false, width: 40020, height: 35580, omL: 852, omR: 852 })

describe("render: 그림에 밀린 앵커 줄 판정", () => {
  it("아래 캡션 몫(캡션 줄 + 간격)까지 더해 줄이 그림 아래로 밀렸는지 본다: 빼면 그림을 줄 아래에 두어 캡션이 용지 밖으로 갔다", () => {
    // 한컴 저장본: 쪽 첫 줄 39136 = 바깥 위 852 + 그림 35580 + 캡션 1000 + 간격 852 + 바깥 아래 852
    assert.equal(linePushedBy(obj(pic(true)), 39136, 0), true)
    // 캡션 없는 그림은 종전 그대로(줄 37284)
    assert.equal(linePushedBy(obj(pic(false)), 37284, 0), true)
    assert.equal(linePushedBy(obj(pic(true)), 37284, 0), false)
  })
})
