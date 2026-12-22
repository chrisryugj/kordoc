/**
 * 렌더: 갈린 칸 마지막 조각은 그 조각 줄에 앵커한 위아래 배치 표 바닥까지 서는데, 앵커 줄이 표에 밀려 표 아래에 저장됐으면(빈 문단 줄 = 앞 줄 끝 +
 * 표 몫) 표는 줄 위에 있다. 줄 아래로 다시 더하지 않는다.
 *
 * rhwp issue6795 1371000 정책연구 신청서(한컴 2020 PDF 10쪽): 9쪽 칸 마지막 부분의 조직도 표(26502)가 문단 위에 있고 그 빈 문단 줄이 29784 에
 * 밀려 저장됐다. 표를 줄 아래로 더해 마지막 조각이 56850 이 되었고, 표 끝(32848)에 저장된 "2. 유사 용역실적" 이 다음 쪽으로 밀려 한 쪽 늘었다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface><hh:fontface lang="LATIN"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
// 용지 71000 × 20000, 여백 500·500·500·3000: 본문 19000 × 67500
const secPr = `<hp:secPr><hp:pagePr width="20000" height="71000"><hp:margin header="0" footer="0" left="500" right="500" top="500" bottom="3000"/></hp:pagePr></hp:secPr>`
const seg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="9000"/></hp:linesegarray>`
const cp = (t: string, v: number, lead = "") => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${lead}<hp:t>${t}</hp:t></hp:run>${seg(v)}</hp:p>`
const tc = (body: string, r: number, h: number) => `<hp:tc><hp:subList>${body}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/>` +
  `<hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="9000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`

describe("render: 갈린 칸 마지막 조각의 밀린 앵커 줄 표", () => {
  it("표가 앵커 줄 위에 있으면 조각은 줄까지만, 표 끝에 저장된 뒤 문단은 같은 쪽", async () => {
    // 칸 첫 부분: 0~60800 줄 서른여덟, 둘째 부분(다음 쪽): "끝1" 0, 표(20000)에 밀린 빈 문단 줄 21600, "끝2" 23200
    const nested = `<hp:tbl id="9" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="9000" height="20000"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
      `<hp:tr>${tc(cp("중첩", 0), 0, 20000)}</hp:tr></hp:tbl>`
    const body = Array.from({ length: 38 }, (_, k) => cp(k ? "" : "첫", 1600 * k)).join("") + cp("끝1", 0) + cp("", 21600, nested) + cp("끝2", 23200)
    const outer = `<hp:tbl id="7" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="9000" height="67000"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr>${tc(body, 0, 67000)}</hp:tr></hp:tbl>`
    // 표 끝(24200) 아래 24300 에 저장된 뒤 문단
    const sec = `<hs:sec ${ns}>${cp("", 0, secPr + outer)}${cp("뒷글", 24300)}</hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
    const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
    const names = ["첫", "끝1", "중첩", "끝2", "뒷글"]
    assert.deepEqual([...r.pageSvgs.values()].map(s => names.filter(t => s.includes(`>${t}<`))), [["첫"], ["끝1", "중첩", "끝2", "뒷글"]])
  })

  it("쪽 중간에서 시작한 칸의 다음 쪽 부분에서도 밀린 앵커 줄의 표는 줄 위(앞 줄 바로 아래)에 그린다", async () => {
    // 같은 1371000 9쪽: 표가 7쪽 중간(40173)에서 시작해 9쪽 부분 문단 줄을 첫 조각 기준으로 바꾸면 음수가 되어 표를 줄 자리(쪽 아래)에 그렸다
    const nested = `<hp:tbl id="9" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="9000" height="20000"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
      `<hp:tr>${tc(cp("중첩", 0), 0, 20000)}</hp:tr></hp:tbl>`
    // 표는 30000 에서 시작: 칸 첫 부분 0~35200 줄 스물셋, 둘째 부분(다음 쪽): "끝1" 0, 표에 밀린 빈 문단 줄 21600, "끝2" 23200
    const body = Array.from({ length: 23 }, (_, k) => cp(k ? "" : "첫", 1600 * k)).join("") + cp("끝1", 0) + cp("", 21600, nested) + cp("끝2", 23200)
    const outer = `<hp:tbl id="7" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="1"><hp:sz width="9000" height="37000"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr>${tc(body, 0, 37000)}</hp:tr></hp:tbl>`
    const sec = `<hs:sec ${ns}>${cp("앞글", 28400, secPr)}${cp("", 30000, outer)}</hs:sec>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
    const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
    const p2 = [...r.pageSvgs.values()][1] ?? ""
    const yOf = (t: string) => Number(new RegExp(`<text x="[^"]+" y="([^"]+)"[^>]*>${t}<`).exec(p2)?.[1] ?? NaN)
    // 끝1 은 쪽 맨 위 줄(13.5pt), 중첩 표 칸 글은 그 바로 아래(끝1 끝 1600 = 16pt 아래), 끝2 는 표 아래
    assert.ok(yOf("중첩") > yOf("끝1") && yOf("중첩") < yOf("끝1") + 30 && yOf("끝2") > yOf("중첩") + 190, `끝1 ${yOf("끝1")} 중첩 ${yOf("중첩")} 끝2 ${yOf("끝2")}`)
  })
})
