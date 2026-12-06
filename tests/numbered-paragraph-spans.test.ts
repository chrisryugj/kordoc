/**
 * 자동번호·글머리표 문단의 강조 span — HWP5 와 HWPX 가 같은 판정.
 * HWPX 는 접두(ph.prefix)가 있는 문단에서 span 을 아예 만들지 않아 "- **굵은 낱말** 보통 글" 의 강조가 사라졌고(HWP5 는 냄),
 * HWP5 칸 혼합 가드는 머리표 span("- ")을 보통 글로 셈해, 칸 전체가 굵은 부제("- **…**")에 표지를 달았다(HWPX 는 달지 않음).
 * 공개 HWP 93개를 HWPX 로 옮겨 읽은 비교에서 표 칸 굵은 부제 3개 문서가 갈라졌다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { emitParagraphBlocks, cellTextFromBlocks } from "../src/hwp5/ir-assemble.js"

const NS = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"'
const REF = `<hh:borderFills itemCnt="1"><hh:borderFill id="1">${["leftBorder", "rightBorder", "topBorder", "bottomBorder"].map(n => `<hh:${n} type="NONE" width="0.12 mm" color="#000000"/>`).join("")}</hh:borderFill></hh:borderFills>` +
  `<hh:charProperties itemCnt="2"><hh:charPr id="0" height="1000"/><hh:charPr id="1" height="1000"><hh:bold/></hh:charPr></hh:charProperties>` +
  `<hh:bullets itemCnt="1"><hh:bullet id="1" char="-" useImage="0"><hh:paraHead level="0" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0"/></hh:bullet></hh:bullets>` +
  `<hh:paraProperties itemCnt="2"><hh:paraPr id="0"><hh:heading type="NONE" idRef="0" level="0"/></hh:paraPr><hh:paraPr id="1"><hh:heading type="BULLET" idRef="1" level="0"/></hh:paraPr></hh:paraProperties>`
const run = (text: string, cp: number) => `<hp:run charPrIDRef="${cp}"><hp:t>${text}</hp:t></hp:run>`
const bulleted = (...runs: string[]) => `<hp:p paraPrIDRef="1">${runs.join("")}</hp:p>`
const plain = (text: string) => `<hp:p paraPrIDRef="0">${run(text, 0)}</hp:p>`
const frame = (inner: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:tbl rowCnt="2" colCnt="1"><hp:tr><hp:tc borderFillIDRef="1"><hp:subList>${inner}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr><hp:tr><hp:tc borderFillIDRef="1"><hp:subList>${plain("둘째 칸")}</hp:subList><hp:cellAddr colAddr="0" rowAddr="1"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl></hp:run></hp:p>`

async function hwpx(body: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("META-INF/container.xml", '<?xml version="1.0"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf"/></ocf:rootfiles></ocf:container>')
  zip.file("Contents/content.hpf", '<?xml version="1.0"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="header" href="Contents/header.xml"/><opf:item id="section0" href="Contents/section0.xml"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>')
  zip.file("Contents/header.xml", `<?xml version="1.0"?><hh:head ${NS} version="1.4" secCnt="1"><hh:refList>${REF}</hh:refList></hh:head>`)
  zip.file("Contents/section0.xml", `<?xml version="1.0"?><hs:sec ${NS}>${body}</hs:sec>`)
  return zip.generateAsync({ type: "arraybuffer" })
}

test("HWPX 글머리표 문단도 부분 강조 span 을 낸다 — 머리표는 강조 없는 첫 span", async () => {
  const r = await parse(await hwpx(bulleted(run("굵은 낱말", 1), run(" 보통 글", 0)) + plain("본문")))
  assert.ok(r.success)
  const b = r.blocks.find(x => x.text?.includes("굵은 낱말"))!
  assert.deepEqual(b.spans, [{ text: "- " }, { text: "굵은 낱말", bold: true }, { text: " 보통 글" }])
  assert.match(r.markdown, /^- \*\*굵은 낱말\*\* 보통 글$/m)
})

test("HWPX 표 칸의 전체 굵은 글머리표 부제는 표지 없이, 부분 강조는 표지와 함께", async () => {
  const r = await parse(await hwpx(frame(bulleted(run("전체가 굵은 부제", 1)) + bulleted(run("굵은 말", 1), run(" 뒤 글", 0)))))
  assert.ok(r.success)
  assert.ok(!r.markdown.includes("**전체가 굵은 부제**"), r.markdown)
  assert.ok(r.markdown.includes("**굵은 말**"), r.markdown)
})

test("HWP5 칸 혼합 가드는 머리표 span 을 셈하지 않는다 — 전체 굵은 부제는 표지 없이, 부분 강조는 그대로", () => {
  const para = (spans: Array<{ text: string; bold?: boolean }>) =>
    emitParagraphBlocks({ text: spans.map(s => s.text).join(""), headMarker: "-", headingLevel: 0, footnotes: [], objects: [], spans })
  const whole = para([{ text: "전체가 굵은 부제", bold: true }])
  assert.deepEqual(whole[0].spans, [{ text: "- " }, { text: "전체가 굵은 부제", bold: true }])
  cellTextFromBlocks(whole)
  assert.equal(whole[0].spans, undefined)
  const partial = para([{ text: "굵은 말", bold: true }, { text: " 뒤 글" }])
  cellTextFromBlocks(partial)
  assert.deepEqual(partial[0].spans, [{ text: "- " }, { text: "굵은 말", bold: true }, { text: " 뒤 글" }])
})
