/**
 * 들여쓰기·내어쓰기를 뺀 줄 폭이 1440 HWPUNIT 보다 적게 남으면 한컴은 그것을 두지 않는다. 줄이 저장된 문서도 같은 규칙으로 그려야 글이
 * 줄 상자 안에서 시작한다(rhwp issue7702 curly_quote_latin_slot 1쪽 "경력사항" 은 들여쓰기가 줄 폭을 넘어 용지 밖에 그려졌다)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'

/** 폭 180pt 본문에 두 줄 문단 하나. 줄마다 글이 시작하는 x(pt, 본문 왼쪽 끝 기준) */
async function starts(intent: number, widths: [number, number], segs = true): Promise<number[]> {
  const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
    `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0"/></hh:charPr></hh:charProperties>` +
    `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/><hh:breakSetting breakNonLatinWord="KEEP_WORD"/><hh:margin><hc:intent value="${intent}" unit="HWPUNIT"/></hh:margin></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
  const seg = (at: number, y: number, w: number): string => `<hp:lineseg textpos="${at}" vertpos="${y}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${w}" flags="393216"/>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="20000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr>` +
    `<hp:t>가나다라마바사아자차카타파하거너더러</hp:t></hp:run>${segs ? `<hp:linesegarray>${seg(0, 0, widths[0])}${seg(16, 1600, widths[1])}</hp:linesegarray>` : ""}</hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const svg = (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }), segs ? {} : { reflow: true })).pageSvgs.get(1) ?? ""
  return [...svg.matchAll(/<text x="([\d.]+)"/g)].map(m => Number(m[1]) - 10)
}

describe("render: 줄 폭이 남지 않는 들여쓰기", () => {
  it("저장된 줄도 남는 폭이 1440 보다 적으면 왼쪽 끝에서 시작한다", async () => {
    assert.deepEqual(await starts(16560, [18000, 18000]), [165.6, 0])
    assert.deepEqual(await starts(16561, [18000, 18000]), [0, 0])
    assert.deepEqual(await starts(30000, [18000, 18000]), [0, 0])
  })
  it("내어쓰기는 둘째 줄부터 그 줄의 폭으로 본다", async () => {
    assert.deepEqual(await starts(-5000, [18000, 18000]), [0, 50])
    assert.deepEqual(await starts(-16561, [18000, 18000]), [0, 0])
    assert.deepEqual(await starts(-5000, [18000, 6000]), [0, 0])
  })
  it("다시 짠 줄도 용지 밖으로 나가지 않는다", async () => {
    assert.deepEqual(await starts(17000, [0, 0], false), [0])
  })
})
