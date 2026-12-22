/**
 * 렌더: 칸 안 위아래 배치 표가 쪽을 넘으면 그 칸의 다음 부분은 표가 끝나는 쪽(표 끝보다 위에 저장됐으면 그다음 쪽)이다. 이 판정은 표를 품은 칸의
 * 다음 부분 첫 줄로만 한다. 다른 칸의 다음 부분(쪽 맨 위부터)은 표 끝과 상관없다.
 *
 * rhwp issue1891 external_bindata_link(한컴 2020 PDF 70쪽): 45~47쪽 2열 조문 대비표의 오른쪽 칸 "4. 장애인 탈의실 설치기준" 표가 46쪽까지
 * 이어지고 뒤 칸 줄 "5. 장비기준" 은 46쪽 표 아래, 왼쪽 칸 둘째 부분("5. <신 설>")도 46쪽이다. 왼쪽 칸 둘째 부분 첫 줄(쪽 맨 위)이 표 끝보다 위라고
 * 보아 한 쪽을 더 건너뛰어 46쪽이 빈 칸 틀만 남고 끝까지 한 쪽 늘었다.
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
const tc = (body: string, r: number, c: number, w: number, h: number) => `<hp:tc><hp:subList>${body}</hp:subList><hp:cellAddr colAddr="${c}" rowAddr="${r}"/>` +
  `<hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`

describe("render: 칸 안 쪽을 넘는 표 뒤 다음 부분", () => {
  it("표 없는 칸의 다음 부분이 쪽 맨 위여도 다음 부분은 표 끝 쪽", async () => {
    // 오른쪽 칸: "우1" 0, 1600 의 빈 문단에 2행(40000 둘) 표(저장 = 첫 쪽 몫 40000), 표 뒤 "우2" 는 다음 쪽 표 나머지 아래 40600 에 저장
    const nested = `<hp:tbl id="9" textWrap="TOP_AND_BOTTOM" pageBreak="TABLE" rowCnt="2" colCnt="1"><hp:sz width="9000" height="40000"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
      `<hp:tr>${tc(cp("중첩1", 0), 0, 0, 9000, 40000)}</hp:tr><hp:tr>${tc(cp("중첩2", 0), 1, 0, 9000, 40000)}</hp:tr></hp:tbl>`
    // 왼쪽 칸: "좌1" 0 과 빈 줄 마흔 개(64000 까지) 뒤 다음 쪽 0 에 되돌려 저장한 "좌2"
    const left = cp("좌1", 0) + Array.from({ length: 40 }, (_, k) => cp("", 1600 * (k + 1))).join("") + cp("좌2", 0)
    const right = cp("우1", 0) + cp("", 1600, nested) + cp("우2", 40600)
    const outer = `<hp:tbl id="7" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="1" colCnt="2"><hp:sz width="19000" height="67000"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
      `<hp:tr>${tc(left, 0, 0, 9500, 67000)}${tc(right, 0, 1, 9500, 67000)}</hp:tr></hp:tbl>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", `<hs:sec ${ns}>${cp("", 0, secPr + outer)}</hs:sec>`)
    const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
    const names = ["좌1", "우1", "중첩1", "좌2", "중첩2", "우2"]
    assert.deepEqual([...r.pageSvgs.values()].map(s => names.filter(t => s.includes(`>${t}<`))), [["좌1", "우1", "중첩1"], ["좌2", "중첩2", "우2"]])
  })

  it("칸 안 표가 끝나는 쪽의 행 조각은 그 표 바닥까지 서고 다음 행은 그 아래다", async () => {
    // rhwp issue6776 78494 한컴 2020 PDF 37쪽: 둘째 행 오른쪽 칸 안 표가 37쪽 중간에서 끝나고 셋째 행은 그 아래. 이웃 칸 둘째 부분(한 줄) 높이만 세면
    // 셋째 행이 칸 안 표 위에 겹친다. 오른쪽 칸 표 둘째 행 다음 쪽 0~40000, 왼쪽 칸 둘째 부분은 한 줄
    const nested = `<hp:tbl id="9" textWrap="TOP_AND_BOTTOM" pageBreak="TABLE" rowCnt="2" colCnt="1"><hp:sz width="9000" height="40000"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
      `<hp:tr>${tc(cp("중첩1", 0), 0, 0, 9000, 40000)}</hp:tr><hp:tr>${tc(cp("중첩2", 0), 1, 0, 9000, 40000)}</hp:tr></hp:tbl>`
    const left = cp("좌1", 0) + Array.from({ length: 40 }, (_, k) => cp("", 1600 * (k + 1))).join("") + cp("좌2", 0)
    const right = cp("우1", 0) + cp("", 1600, nested)
    const outer = `<hp:tbl id="7" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" rowCnt="2" colCnt="2"><hp:sz width="19000" height="67000"/>` +
      `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
      `<hp:tr>${tc(left, 0, 0, 9500, 67000)}${tc(right, 0, 1, 9500, 67000)}</hp:tr><hp:tr>${tc(cp("다음행", 0), 1, 0, 9500, 2000)}${tc(cp("", 0), 1, 1, 9500, 2000)}</hp:tr></hp:tbl>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", `<hs:sec ${ns}>${cp("", 0, secPr + outer)}</hs:sec>`)
    const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))
    const p2 = [...r.pageSvgs.values()][1] ?? ""
    const yOf = (t: string) => Number(new RegExp(`<text x="[^"]+" y="([^"]+)"[^>]*>${t}<`).exec(p2)?.[1] ?? NaN)
    // 중첩2 칸은 0~40000(400pt), 다음 행 글은 그 아래
    assert.ok(yOf("다음행") > yOf("중첩2") + 380, `중첩2 ${yOf("중첩2")} 다음행 ${yOf("다음행")}`)
  })
})
