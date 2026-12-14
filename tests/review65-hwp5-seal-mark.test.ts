/**
 * 65차 리뷰: HWP5 는 한컴 기호 U+F0000대를 U+A000대로 접어 저장한다(서명란 "(인)" = U+F012B → U+A12B). 파서는 펴 읽는데 HWPX 변환은
 * 그대로 옮겨 변환본·렌더에 "ꄫ" 이 적히고 도장이 "(인)" 자리를 찾지 못했다. 한글이 저장한 HWPX 짝은 U+F012B·U+F00E1 이다.
 * 짝 없는 서로게이트 반쪽도 변환본에서 U+FFFD 가 됐다(한글 저장본과 파서는 □).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { convertToHwpx, parse } from "../src/index.js"
import { pack, para, sectionXmls, u16 } from "./review65-hwp5.js"

test("접힌 한컴 기호: 변환본은 본디 코드, parse(변환본) 은 parse(원본) 과 같다", async () => {
  const hwp = pack([Buffer.concat([para(["신청인 ꄫ"]), para(["병원장 ꃡ 귀하"])])])
  const conv = await convertToHwpx(hwp)
  const xml = await sectionXmls(conv.data)
  assert.ok(xml.includes("신청인 \u{f012b}"), "서명란 기호 U+F012B")
  assert.ok(xml.includes("병원장 \u{f00e1} 귀하"), "네모 안 인 U+F00E1")
  const a = await parse(hwp), b = await parse(Buffer.from(conv.data))
  assert.ok(a.success && b.success)
  assert.match(a.markdown, /신청인 \(인\)[\s\S]*병원장 \(인\) 귀하/)
  assert.equal(b.markdown, a.markdown)
})

test("짝 없는 서로게이트 반쪽은 □, 짝은 한 글자 그대로", async () => {
  const lone = u16(0xdfda).toString("utf16le"), high = u16(0xd83d).toString("utf16le")
  const xml = await sectionXmls((await convertToHwpx(pack([para([`가${lone}나${high}다😀라`])]))).data)
  assert.ok(xml.includes("가□나□다😀라"), xml.match(/<hp:t>[^<]*/)?.[0])
})
