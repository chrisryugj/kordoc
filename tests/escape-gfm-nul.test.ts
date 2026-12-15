/**
 * escapeGfm 은 보호 스팬(그림 참조·링크 주소·수식·맨 주소)을 "NUL 번호 NUL" 로 가렸다가 되돌린다. 입력 글에 날 NUL 이 있으면
 * 가림 표지와 섞여 "가␀0␀나" 가 "가undefined나" 가 되거나 앞 스팬 글이 엉뚱한 자리에 다시 나왔다. 각주처럼 sanitizeText 를
 * 거치지 않는 글은 파서 기본 출력에서도 그대로 닿는다. 원문 NUL 은 글자 그대로 둔다(종전 출력과 같다)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { escapeGfm } from "../src/table/md-escape.js"

const NUL = String.fromCharCode(0)
const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`

describe("escapeGfm: 입력 NUL 과 가림 표지", () => {
  it("입력 NUL 이 가림 표지 꼴이어도 undefined·다른 스팬 글로 바뀌지 않는다", () => {
    assert.equal(escapeGfm(`가${NUL}0${NUL}나`), `가${NUL}0${NUL}나`)
    assert.equal(escapeGfm(`![image](a.png) 가${NUL}0${NUL}나`), `![image](a.png) 가${NUL}0${NUL}나`)
    // 보호 스팬 안 NUL 도 글자 그대로
    assert.equal(escapeGfm(`$a${NUL}1${NUL}b$ *`), `$a${NUL}1${NUL}b$ \\*`)
  })

  it("NUL 이 없는 글·외따로 선 NUL 은 종전과 같다", () => {
    assert.equal(escapeGfm("snake_case *강조* ![image](a_b.png) https://a.kr/x_y"), "snake_case \\*강조\\* ![image](a_b.png) https://a.kr/x_y")
    assert.equal(escapeGfm(`a${NUL}_b_ https://a.kr/x${NUL}y`), `a${NUL}\\_b\\_ https://a.kr/x${NUL}y`)
  })

  it("HWPX 각주 글의 날 NUL 이 기본 출력에서 undefined 가 되지 않는다", async () => {
    const note = `<hp:ctrl><hp:footNote number="1" instId="1"><hp:subList id=""><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>각주${NUL}0${NUL}글</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
    const zip = new JSZip()
    zip.file("mimetype", "application/hwp+zip")
    zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<hs:sec ${SEC_NS}><hp:p id="0" paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>본문</hp:t>${note}</hp:run></hp:p></hs:sec>`)
    const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
    assert.ok(r.success)
    assert.ok(!r.markdown.includes("undefined"), JSON.stringify(r.markdown))
    assert.ok(r.markdown.includes(`각주${NUL}0${NUL}글`), JSON.stringify(r.markdown))
  })
})
