/**
 * 61차 리뷰: HWPX 글상자 목차·글맵시·수식 캡션.
 * - 글상자 안 목차: 글상자 문단(extractDrawTextStory)은 목차 항목 표시(TOC_ENTRY_BLOCKS·tocTexts)를 하지 않아 글자 크기 휴리스틱
 *   (detectHwpxHeadings)이 목차 줄을 제목으로 올려 "## Ⅰ. 휴머노이드 생태계 육성 재정투자 1" 이 됐다
 *   (korea-kr-pairs2/156775776 "순 서" 쪽: rect > drawText 안 채움 탭 + 쪽 번호 줄)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { parseSection } from "../src/hwp5/body.js"
import { TAG_CTRL_HEADER, TAG_PARA_HEADER, TAG_SHAPE_COMPONENT, type HwpRecord } from "../src/hwp5/record.js"
import type { ParseWarning } from "../src/types.js"

const ab = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer

async function hwpxWithRun(runInner: string): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("MARKERTEXT"))
  const xml = (await zip.file("Contents/section0.xml")!.async("string")).replace("<hp:t>MARKERTEXT</hp:t>", () => runInner)
  zip.file("Contents/section0.xml", xml)
  return ab(await zip.generateAsync({ type: "uint8array" }))
}

// 글맵시: 글이 text 속성에만 있는데(자식은 모양·글꼴 설정) 섹션 워커에 textart 갈래가 없어 경고 없이 통째로 빠졌다. 코퍼스에 표본이 없어 합성 입력
const textart = (text: string) => `<hp:textart id="5" zOrder="1" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="1" text="${text}">` +
  `<hp:offset x="0" y="0"/><hp:orgSz width="10000" height="3000"/><hp:curSz width="0" height="0"/><hp:sz width="10000" widthRelTo="ABSOLUTE" height="3000" heightRelTo="ABSOLUTE" protect="0"/>` +
  `<hp:pos treatAsChar="1"/><hp:shapeComment>글맵시입니다.</hp:shapeComment><hp:textartPr fontName="굴림" fontStyle="REGULAR" fontType="TTF" textShape="WAVE1" lineSpacing="120" charSpacing="100" align="LEFT"/><hp:outline cnt="0"/></hp:textart>`

test("HWPX 글맵시 글이 나온다 (모양 설명 \"글맵시입니다.\" 는 아니다)", async () => {
  const r = await parse(await hwpxWithRun(textart("광진구 소식") + "<hp:t>본문</hp:t>"))
  assert.ok(r.success)
  assert.match(r.markdown, /광진구 소식 본문/, JSON.stringify(r.markdown))
  assert.doesNotMatch(r.markdown, /글맵시입니다/)
  const lit = await parse(await hwpxWithRun(textart("$5 &lt;sub&gt;")))
  assert.match(lit.markdown, /\\\$5 \\<sub>/, JSON.stringify(lit.markdown))
})

test("HWPX 글맵시 캡션은 종전처럼 나온다 (회귀 막이)", async () => {
  const cap = `<hp:caption side="BOTTOM" fullSz="0" width="8504" gap="850" lastWidth="8504"><hp:subList><hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>[그림 3] 글맵시 캡션</hp:t></hp:run></hp:p></hp:subList></hp:caption>`
  const r = await parse(await hwpxWithRun(textart("광진구 소식").replace("<hp:shapeComment>", `${cap}<hp:shapeComment>`)))
  assert.match(r.markdown, /\[그림 3\] 글맵시 캡션/, JSON.stringify(r.markdown))
  assert.match(r.markdown, /광진구 소식/, JSON.stringify(r.markdown))
})

test("HWP 글맵시 개체는 글을 내지 않지만 빠졌다는 경고를 문서당 한 번 낸다", () => {
  const rec = (tagId: number, level: number, data: Buffer): HwpRecord => ({ tagId, level, size: data.length, data })
  const gso = () => [rec(TAG_CTRL_HEADER, 1, Buffer.concat([Buffer.from(" osg", "ascii"), Buffer.alloc(40)])),
    rec(TAG_SHAPE_COMPONENT, 2, Buffer.concat([Buffer.from("tat$", "ascii"), Buffer.alloc(40)])), rec(0x5a, 3, Buffer.alloc(16))]
  const warnings: ParseWarning[] = []
  parseSection([rec(TAG_PARA_HEADER, 0, Buffer.alloc(12)), ...gso(), rec(TAG_PARA_HEADER, 0, Buffer.alloc(12)), ...gso()], null, warnings, 1)
  assert.equal(warnings.filter(w => /글맵시/.test(w.message)).length, 1, JSON.stringify(warnings))
})
const TOC_DOC = new URL("../bench/corpus/korea-kr-pairs2/156775776_(★안건) 제2회 재정운용전략협의회 안건(배포).hwpx", import.meta.url)

test("글상자 안 목차 줄(채움 탭 + 쪽 번호)은 제목이 아니다", { skip: !existsSync(TOC_DOC) && "코퍼스 없음" }, async () => {
  const r = await parse(ab(readFileSync(TOC_DOC)))
  assert.ok(r.success)
  const lines = r.markdown.split("\n")
  const tocHeadings = lines.filter(l => /^#{1,6} [ⅠⅡⅢⅣⅤ]\. .*\s\d{1,3}$/.test(l))
  assert.deepEqual(tocHeadings, [])
  assert.ok(lines.some(l => /^Ⅰ\. 휴머노이드 생태계 육성 재정투자\s+1$/.test(l)), "목차 줄은 문단 글로 남는다")
})
