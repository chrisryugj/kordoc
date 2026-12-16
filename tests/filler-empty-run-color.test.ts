/**
 * 빈 값 칸의 빈 run 에 서식에서 보이지 않던 색(파랑)이 남은 공개 서식: 채운 값은 이름표 글자 색으로 쓴다.
 * 종전엔 run 글자 모양을 그대로 써 성명만 파랗게 나왔다(자연공원법 토지출입증, 별지 268개 중 33개가 이런 빈 칸을 가짐)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { fillHwpx } from "../src/form/filler-hwpx.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const charPr = (id: number, color: string, height = 1200): string =>
  `<hh:charPr id="${id}" height="${height}" textColor="${color}" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="0"><hh:fontRef hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/></hh:charPr>`
const HEADER = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"><hh:refList><hh:charProperties itemCnt="2">${charPr(0, "#000000")}${charPr(1, "#0000FF", 1000)}</hh:charProperties></hh:refList></hh:head>`

function tc(row: number, col: number, run: string): string {
  return `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="0">
    <hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">
      <hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${run}</hp:p>
    </hp:subList>
    <hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="1" rowSpan="1"/>
    <hp:cellSz width="2000" height="500"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/>
  </hp:tc>`
}

/** 성명 옆 빈 칸은 파란 빈 run(빈 hp:t), 주소 옆은 파란 자기닫힘 run, 전화 옆은 검은 빈 run */
async function form(): Promise<ArrayBuffer> {
  const label = (t: string) => `<hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>`
  const rows = [
    [tc(0, 0, label("성명")), tc(0, 1, `<hp:run charPrIDRef="1"><hp:t></hp:t></hp:run>`)],
    [tc(1, 0, label("주소")), tc(1, 1, `<hp:run charPrIDRef="1"/>`)],
    [tc(2, 0, label("전화")), tc(2, 1, `<hp:run charPrIDRef="0"><hp:t></hp:t></hp:run>`)],
  ]
  const trs = rows.map(r => `<hp:tr>${r.join("")}</hp:tr>`).join("")
  const body = `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:tbl>${trs}</hp:tbl></hp:run></hp:p>`
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("Contents/header.xml", HEADER)
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<hs:sec ${SEC_NS}>${body}</hs:sec>`)
  return await zip.generateAsync({ type: "arraybuffer" })
}

/** 값 글을 담은 run 의 글자 색 */
function colorOfValue(section: string, header: string, value: string): string | undefined {
  const id = new RegExp(`charPrIDRef="(\\d+)"><hp:t>${value}</hp:t>`).exec(section)?.[1]
  return id === undefined ? undefined : new RegExp(`<hh:charPr id="${id}"[^>]*textColor="([^"]+)"`).exec(header)?.[1]
}

describe("fillHwpx — 빈 칸에 숨은 글자 색", () => {
  it("파란 빈 run 에 쓴 값은 이름표 색(검정)으로, 크기는 run 그대로 둔 짝을 하나만 더한다", async () => {
    const result = await fillHwpx(await form(), { 성명: "김하늘", 주소: "서울특별시 광진구 자양로 117", 전화: "02-000-0000" })
    const zip = await JSZip.loadAsync(result.buffer)
    const section = await zip.file("Contents/section0.xml")!.async("text")
    const header = await zip.file("Contents/header.xml")!.async("text")
    assert.equal(colorOfValue(section, header, "김하늘"), "#000000")
    assert.equal(colorOfValue(section, header, "서울특별시 광진구 자양로 117"), "#000000", "자기닫힘 빈 run 도 같다")
    assert.equal(colorOfValue(section, header, "02-000-0000"), "#000000")
    assert.equal((header.match(/<hh:charPr\b/g) ?? []).length, 3, "파랑 → 검정 짝 하나만 더한다")
    assert.match(header, /itemCnt="3"/)
    assert.match(header, /<hh:charPr id="2" height="1000" textColor="#000000"/)
  })

  it("색만 다른 글자 모양이 header 에 있으면 그것을 쓴다", async () => {
    const zip = await JSZip.loadAsync(await form())
    zip.file("Contents/header.xml", HEADER.replace('height="1000"', 'height="1200"'))
    const result = await fillHwpx(await zip.generateAsync({ type: "arraybuffer" }), { 성명: "김하늘" })
    const out = await JSZip.loadAsync(result.buffer)
    const section = await out.file("Contents/section0.xml")!.async("text")
    assert.match(section, /charPrIDRef="0"><hp:t>김하늘</)
    assert.equal(((await out.file("Contents/header.xml")!.async("text")).match(/<hh:charPr\b/g) ?? []).length, 2)
  })

  it("이름표도 같은 색이면 그대로 둔다", async () => {
    const buf = await form()
    const zip = await JSZip.loadAsync(buf)
    const sec = (await zip.file("Contents/section0.xml")!.async("text")).replace(`<hp:run charPrIDRef="0"><hp:t>성명</hp:t>`, `<hp:run charPrIDRef="1"><hp:t>성명</hp:t>`)
    zip.file("Contents/section0.xml", sec)
    const result = await fillHwpx(await zip.generateAsync({ type: "arraybuffer" }), { 성명: "김하늘" })
    const out = await JSZip.loadAsync(result.buffer)
    const header = await out.file("Contents/header.xml")!.async("text")
    assert.equal(colorOfValue(await out.file("Contents/section0.xml")!.async("text"), header, "김하늘"), "#0000FF")
    assert.equal((header.match(/<hh:charPr\b/g) ?? []).length, 2)
  })
})
