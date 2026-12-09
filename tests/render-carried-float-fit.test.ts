import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
const seg = (textpos: number, v: number) => `<hp:lineseg textpos="${textpos}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="19000"/>`
/** 아래 캡션 달린 문단 기준 위아래 배치 그림(그림 바이트 없음: 캡션 글로 자리를 본다) */
const pic = (h: number, vo: number) => `<hp:pic textWrap="TOP_AND_BOTTOM"><hp:sz width="10000" height="${h}"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertOffset="${vo}" horzOffset="0"/>` +
  `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:caption side="BOTTOM" gap="500" width="10000" lastWidth="10000"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>캡션</hp:t></hp:run><hp:linesegarray>${seg(0, 0)}</hp:linesegarray></hp:p></hp:subList></hp:caption></hp:pic>`

async function render(picH: number) {
  // 본문 39000. 둘째 문단: 첫 줄은 1쪽 36000, 둘째 줄(그림 앵커 글자)은 2쪽 0 으로 넘어갔다
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="20000" height="40000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="500"/></hp:pagePr></hp:secPr><hp:t>처음</hp:t></hp:run><hp:linesegarray>${seg(0, 0)}</hp:linesegarray></hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가나</hp:t>${pic(picH, 2000)}<hp:t>다라</hp:t></hp:run><hp:linesegarray>${seg(0, 36000)}${seg(2, 0)}</hp:linesegarray></hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
  const at = (n: number) => { const m = /<text[^>]*\by="([\d.]+)"[^>]*>[^<]*캡션/.exec(r.pageSvgs.get(n) ?? ""); return m ? Number(m[1]) : undefined }
  return { p1: at(1), p2: at(2) }
}

describe("render: 다음 쪽으로 넘어간 줄에 앵커한 위아래 배치 개체", () => {
  it("앞 쪽 남은 자리(줄 끝 37600 뒤)에 들지 않으면 앵커 줄 쪽에서 쪽 맨 위를 문단 위로 보아 세로 오프셋 자리에 둔다", async () => {
    // 그림 20000 + 오프셋 2000 + 캡션: 앞 쪽 37600 뒤에는 안 들어 2쪽: 캡션 = 본문 위 5pt + 오프셋 20pt + 그림 200pt + 간격 5pt + 기준선
    const r = await render(20000)
    assert.equal(r.p1, undefined)
    assert.ok(r.p2 !== undefined && r.p2 > 200 && r.p2 < 260, `2쪽 캡션 y=${r.p2}`)
  })
})
