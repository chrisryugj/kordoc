/**
 * 변경 추적 넣은 구간 — ViewText 영역 태그 종류 0x10(값 = 변경 번호)은 한글 저장본에서 hp:insertBegin·insertEnd 이고,
 * DocInfo 변경 기록 종류 0x10 은 trackChange type="Insert" 다(한글이 .hwp·.hwpx 로 함께 저장한 짝에서 확인)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { hwpToHwpx } from "../src/index.js"
import { rec, utf16, paragraph, rangeTag, buildHwp, partsOf, corpusPair } from "./score-h2x-helpers.js"

const TRACKED = 1 << 14

function change(type: number): Buffer {
  const d = Buffer.alloc(26)
  d.writeUInt32LE(type, 0)
  ;[2026, 5, 8, 11, 19].forEach((v, i) => d.writeUInt16LE(v, 4 + 2 * i))
  d.writeUInt32LE(1, 14)
  return rec(0x60, 0, d)
}
const author = rec(0x61, 0, Buffer.concat([Buffer.from([4, 0, 0, 0]), utf16("user"), Buffer.from([1, 0, 0, 0, 0, 0, 0, 0])]))

describe("score-h2x 변경 추적 넣은 구간", () => {
  it("영역 태그 종류 0x10 은 insertBegin·insertEnd 로, 변경 기록 종류 0x10 은 Insert 로 쓴다", async () => {
    const body = paragraph("붙임 1. 학술토론회 일정표")
    const view = Buffer.concat([paragraph("붙임 1. 학술토론회 일정표"), rangeTag([6, 15, 0x10, 1])])
    const hwp = buildHwp(body, Buffer.concat([author, change(0x10)]), { "/ViewText/Section0": view }, TRACKED)
    const [section, header] = await partsOf(hwp, "Contents/section0.xml", "Contents/header.xml")
    assert.ok(section.includes('<hp:t>붙임 1. <hp:insertBegin Id="1" TcId="1"/>학술토론회 일정표<hp:insertEnd Id="1" TcId="1" paraend="0"/></hp:t>'), section)
    assert.match(header, /<hh:trackChange type="Insert" date="[^"]+" authorID="1" hide="0" id="1"\/>/)
    // 넣은 글은 지금 내용이다 — 다시 읽어도 남는다
    assert.ok((await parse(await hwpToHwpx(hwp))).markdown.includes("붙임 1. 학술토론회 일정표"))
  })

  it("코퍼스 짝(156776157): 넣은 구간 표시와 변경 종류가 한글 저장본과 같다", async t => {
    const pair = corpusPair("korea-kr-pairs2/156776157_26-3_저지종_젖소산업활성화모색관·학한자리에(낙농과)")
    if (!pair) return t.skip("코퍼스 없음")
    const truth = await JSZip.loadAsync(pair.hwpx)
    const [section, header] = await partsOf(pair.hwp, "Contents/section0.xml", "Contents/header.xml")
    const want = /<hp:t>붙임 1\. <hp:insertBegin[^>]*\/>학술토론회 일정표<hp:insertEnd[^>]*\/><\/hp:t>/
    assert.ok(want.test(await truth.file("Contents/section0.xml")!.async("string")), "정답에 넣은 구간 표시")
    assert.ok(want.test(section), "변환본에 넣은 구간 표시")
    assert.ok(header.includes('<hh:trackChange type="Insert"'), "변환본 변경 종류 Insert")
  })
})
