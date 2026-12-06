/**
 * HWPX 목차 항목(채움 탭 + 쪽 번호)은 강조 span 없이 평문 — HWP5 목차 문단과 같다.
 * 목차 제목만 굵은 한글 저장본에서 HWPX 는 span 경로로 " **1. 제목**(부제) 3" 처럼 마커와 앞 빈칸을 냈고, 같은 문서의 HWP 는
 * "1. 제목(부제)\t3" 평문이었다(공개 HWP 93개를 HWPX 로 옮겨 읽은 비교: 2개 문서 목차 31줄).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const NS = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"'
const REF = `<hh:borderFills itemCnt="1"><hh:borderFill id="1">${["leftBorder", "rightBorder", "topBorder", "bottomBorder"].map(n => `<hh:${n} type="NONE" width="0.12 mm" color="#000000"/>`).join("")}</hh:borderFill></hh:borderFills>` +
  `<hh:charProperties itemCnt="2"><hh:charPr id="0" height="1000"/><hh:charPr id="1" height="1000"><hh:bold/></hh:charPr></hh:charProperties>`
const tab = '<hp:tab width="17235" leader="3" type="2"/>'
/** 한글 저장 목차 줄 꼴 — 굵은 제목 run + 보통 부제·채움 탭·쪽 번호 run */
const tocLine = (title: string, rest: string, page: number) =>
  `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="1"><hp:t> ${title}</hp:t></hp:run><hp:run charPrIDRef="0"><hp:t>${rest}${tab}${page}</hp:t></hp:run></hp:p>`
const mixed = '<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>본문 설명 </hp:t></hp:run><hp:run charPrIDRef="1"><hp:t>굵은 말</hp:t></hp:run></hp:p>'
const frame = (inner: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:tbl rowCnt="1" colCnt="1"><hp:tr><hp:tc borderFillIDRef="1"><hp:subList>${inner}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl></hp:run></hp:p>`

async function hwpx(body: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("META-INF/container.xml", '<?xml version="1.0"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf"/></ocf:rootfiles></ocf:container>')
  zip.file("Contents/content.hpf", '<?xml version="1.0"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="header" href="Contents/header.xml"/><opf:item id="section0" href="Contents/section0.xml"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>')
  zip.file("Contents/header.xml", `<?xml version="1.0"?><hh:head ${NS} version="1.4" secCnt="1"><hh:refList>${REF}</hh:refList></hh:head>`)
  zip.file("Contents/section0.xml", `<?xml version="1.0"?><hs:sec ${NS}>${body}</hs:sec>`)
  return zip.generateAsync({ type: "arraybuffer" })
}

test("목차 항목은 제목이 굵어도 span 없이 평문 — 마커·앞 빈칸이 없다", async () => {
  const r = await parse(await hwpx(tocLine("1. 성, 연령별 교육정도", "(6세 이상)", 66) + tocLine("2. 혼인상태", "", 73) + mixed))
  assert.ok(r.success)
  const toc = r.blocks.filter(b => b.text?.includes("교육정도") || b.text?.includes("혼인상태"))
  assert.equal(toc.length, 2)
  assert.ok(toc.every(b => b.spans === undefined), JSON.stringify(toc))
  assert.match(r.markdown, /^1\. 성, 연령별 교육정도\(6세 이상\) 66$/m)
  assert.match(r.markdown, /^2\. 혼인상태 73$/m)
  assert.ok(!/\*\*\d\./.test(r.markdown), r.markdown)
  // 목차가 아닌 문단의 부분 강조는 그대로
  assert.match(r.markdown, /^본문 설명 \*\*굵은 말\*\*$/m)
})

test("표 칸 안 목차 항목도 span 없이 평문", async () => {
  const r = await parse(await hwpx(frame(tocLine("1. 교육정도", "", 5) + tocLine("2. 혼인상태", "", 7) + mixed)))
  assert.ok(r.success)
  assert.ok(!/\*\*\d\./.test(r.markdown), r.markdown)
  assert.match(r.markdown, /\*\*굵은 말\*\*/)
})
