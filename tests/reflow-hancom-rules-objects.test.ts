/**
 * reflow 한컴 조판 규칙, 개체·컨트롤·다단·하위 목록 묶음 (1/4):인라인 표·컨트롤·글머리표·들여쓰기·테두리 글자·진하게 폭·어울림 개체·글꼴 줄 높이.
 * 공통 머리 XML·도우미는 helpers/reflow-hancom.ts.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { hancomCharWidth, syntheticBoldEm } from "../src/hwpx/text-metrics.js"
import { fontAdvanceEm1000 } from "../src/hwpx/font-metrics.js"
import { reflowSection, glyphWidth } from "../src/render/reflow.js"
import { parseRenderStyles } from "../src/render/head-styles.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { NS, HEAD, reflowed, tbl } from "./helpers/reflow-hancom.js"

describe("reflow 한컴 조판 규칙 — 개체·컨트롤·다단·하위 목록", () => {
  it("본문 폭 인라인 표 둘은 한 줄에 하나씩 — 표는 그 폭의 글자다", () => {
    const [p] = reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${tbl(41700)}${tbl(41700)}<hp:t/></hp:run></hp:p>`)
    assert.deepEqual(p.map(s => s[0]), [0, 8])
  })
  it("쪽 번호 컨트롤 뒤 넓은 표는 다음 줄 — 구역·단 정의가 아닌 컨트롤은 줄의 내용", () => {
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr/><hp:ctrl><hp:colPr colCount="1"/></hp:ctrl></hp:run><hp:run charPrIDRef="0"><hp:ctrl><hp:pageNum/></hp:ctrl>${tbl(41700)}<hp:t/></hp:run></hp:p>`
    assert.deepEqual(reflowed(body)[0].map(s => s[0]), [0, 24])
  })
  it("2단 구역은 단 폭으로 채운다", () => {
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:ctrl><hp:colPr colCount="2" sameSz="1" sameGap="2000"/></hp:ctrl><hp:t>${"가".repeat(30)}</hp:t></hp:run></hp:p>`
    const [p] = reflowed(body)
    assert.equal(p[0][1], 20000) // (42000 − 2000) ÷ 2
    assert.deepEqual(p.map(s => s[0]), [0, 28]) // 컨트롤 8칸 + 20자(1000 씩)
  })
  it("미주 안 문단도 줄 정보를 만든다", () => {
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:ctrl><hp:endNote><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(50)}</hp:t></hp:run></hp:p></hp:subList></hp:endNote></hp:ctrl><hp:t>본문</hp:t></hp:run></hp:p>`
    const ps = reflowed(body)
    assert.deepEqual(ps[1].map(s => s[0]), [0, 42])
  })
  it("강제 줄바꿈(lineBreak) 뒤는 새 줄 — 줄바꿈은 앞 줄 끝 한 칸", () => {
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가나다<hp:lineBreak/>라마<hp:lineBreak/><hp:lineBreak/>바</hp:t></hp:run></hp:p>`
    assert.deepEqual(reflowed(body)[0].map(s => s[0]), [0, 4, 7, 8])
  })
  it("글머리표 문단은 글머리표 폭 + 간격(글자 크기의 textOffset%)만큼 좁게 채운다 — autoIndent 면 둘째 줄부터도", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:heading type="BULLET" idRef="1" level="0"/><hh:breakSetting breakNonLatinWord="KEEP_WORD"/></hh:paraPr></hh:paraProperties>`)
      .replace("<hh:charProperties>", `<hh:bullets itemCnt="1"><hh:bullet id="1" char="가" useImage="0"><hh:paraHead level="0" autoIndent="1" textOffsetType="PERCENT" textOffset="50" charPrIDRef="4294967295"/></hh:bullet></hh:bullets><hh:charProperties>`)
    const para = (pp: number) => `<hp:p paraPrIDRef="${pp}"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(90)}</hp:t></hp:run></hp:p>`
    assert.deepEqual(reflowed(para(0), 42000, head)[0].map(s => s[0]), [0, 42, 84])
    assert.deepEqual(reflowed(para(1), 42000, head)[0].map(s => s[0]), [0, 40, 80]) // 42000 − (1000 + 500) → 40자
    assert.deepEqual([...new Set(reflowed(para(1), 42000, head)[0].map(s => s[1]))], [42000]) // lineseg 폭은 그대로
  })
  it("줄 중간에 앵커한 어울림 개체가 그 줄 위보다 아래서 시작하면 앵커 줄은 온 폭", () => {
    const pic = `<hp:pic textWrap="SQUARE"><hp:sz width="20000" height="5000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" horzAlign="LEFT" vertOffset="1800" horzOffset="22000"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const segs = reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(60)}</hp:t>${pic}<hp:t/></hp:run></hp:p>`)
    assert.deepEqual(segs[0].map(s => [s[0], s[1]]), [[0, 42000], [42, 42000]]) // 둘째 줄(1600~2600)은 그림 위 1800 과 겹쳐도 온 폭 — 종전엔 22000 으로 좁혀 셋째 줄이 생겼다
  })
  it("글 없이 수식만 든 줄은 수식 높이가 줄 높이(글자보다 낮아도) — 줄 간격은 글자 높이로", () => {
    const eq = `<hp:equation baseLine="1"><hp:sz width="5000" height="32"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:script>a</hp:script></hp:equation>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${eq}</hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>뒤</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
    const segs = Array.from(root.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(e => [Number(e.getAttribute("vertpos")), Number(e.getAttribute("vertsize"))])
    assert.deepEqual(segs, [[0, 32], [632, 1000]]) // 32 + 간격 600(1000 × 60%) — 종전엔 1000 줄로 1600
  })
  it("들여쓰기나 내어쓰기를 빼고 줄 폭이 1440 보다 적게 남으면 그것을 두지 않는다", () => {
    const lines = (intent: number, n: number): number[] => {
      const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:breakSetting breakNonLatinWord="KEEP_WORD"/><hh:margin><hc:intent value="${intent}" unit="HWPUNIT"/></hh:margin></hh:paraPr></hh:paraProperties>`)
      return reflowed(`<hp:p paraPrIDRef="1"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(n)}</hp:t></hp:run></hp:p>`, 42000, head)[0].map(s => s[0])
    }
    assert.deepEqual(lines(50000, 10), [0]) // 종전엔 첫 줄 폭 500 이라 한 글자마다 줄이 바뀌었다
    // 남는 폭 1440 이면 들여쓰고 1439 면 온 줄을 채운다. 종전엔 줄 폭을 넘지 않는 한 들여써 첫 줄에 한 글자만 들어갔다
    assert.deepEqual([lines(40560, 10), lines(40561, 10)], [[0, 1], [0]])
    assert.deepEqual([lines(-40560, 45), lines(-40561, 45)], [[0, 42, 43, 44], [0, 42]])
  })
  it("자동 내어쓰기 글머리표는 들여쓰기와 머리 폭 가운데 큰 쪽만, 아니면 둘을 더해 첫 줄을 좁힌다(판과 상관없다)", () => {
    const head = (auto: number) => HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:heading type="BULLET" idRef="1" level="0"/><hh:breakSetting breakNonLatinWord="KEEP_WORD"/><hh:margin><hc:intent value="1000" unit="HWPUNIT"/></hh:margin></hh:paraPr></hh:paraProperties>`)
      .replace("<hh:charProperties>", `<hh:bullets itemCnt="1"><hh:bullet id="1" char="가" useImage="0"><hh:paraHead level="0" autoIndent="${auto}" textOffsetType="PERCENT" textOffset="50" charPrIDRef="4294967295"/></hh:bullet></hh:bullets><hh:charProperties>`)
    const second = (appMajor: number, auto: number) => {
      const root = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="1"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(90)}</hp:t></hp:run></hp:p></hs:sec>`, "text/xml").documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head(auto), { appMajor }), { BODY_W: 42000, BODY_H: 80000 })
      return Number((root.getElementsByTagName("hp:lineseg")[1] as unknown as Element).getAttribute("textpos"))
    }
    for (const major of [12, 13]) {
      assert.equal(second(major, 1), 40) // 42000 − max(1000, 1000 + 500)
      assert.equal(second(major, 0), 39) // 42000 − 1000 − (1000 + 500)
    }
  })
  it("테두리 있는 글자는 글자 상자가 테두리만큼 커서 줄을 높인다", () => {
    const head = HEAD.replace("</hh:charProperties>", `<hh:charPr id="7" height="1000" borderFillIDRef="9"><hh:fontRef hangul="0" latin="0"/></hh:charPr><hh:charPr id="8" height="1100"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>`)
      .replace("<hh:charProperties>", `<hh:borderFills itemCnt="1"><hh:borderFill id="9"><hh:topBorder type="SOLID" width="0.15 mm" color="#000000"/><hh:bottomBorder type="SOLID" width="0.15 mm" color="#000000"/></hh:borderFill></hh:borderFills><hh:charProperties>`)
    const seg = (runs: string) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0">${runs}</hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 80000 })
      const e = root.getElementsByTagName("hp:lineseg")[0] as unknown as Element
      return ["vertsize", "textheight"].map(a => Number(e.getAttribute(a)))
    }
    assert.deepEqual(seg(`<hp:run charPrIDRef="0"><hp:t>가나 </hp:t></hp:run><hp:run charPrIDRef="7"><hp:t>예</hp:t></hp:run>`), [1042, 1084]) // 0.15mm = 42
    assert.deepEqual(seg(`<hp:run charPrIDRef="8"><hp:t>가나 </hp:t></hp:run><hp:run charPrIDRef="7"><hp:t>예</hp:t></hp:run>`), [1100, 1100]) // 1100 글자 줄의 1000 테두리 글자(1084)는 그대로
  })
  it("한글 2024 저장본의 글머리표·번호 문단은 공백 압축 없이 채운다 — 초기 빌드(3622 미만)는 압축한다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1" condense="50"><hh:align horizontal="LEFT"/><hh:heading type="BULLET" idRef="1" level="0"/><hh:breakSetting breakNonLatinWord="BREAK_WORD"/></hh:paraPr></hh:paraProperties>`)
      .replace("<hh:charProperties>", `<hh:bullets itemCnt="1"><hh:bullet id="1" char="가" useImage="0"><hh:paraHead level="0" autoIndent="1" textOffsetType="PERCENT" textOffset="0" charPrIDRef="4294967295"/></hh:bullet></hh:bullets><hh:charProperties>`)
    // 글머리표 1000 뒤 "가가가" 낱말 10개(공백 9개) = 34500 — 폭 35000 에 1000 + 34500 은 넘치고, 공백 4500 의 50% 를 줄이면 든다
    const starts = (appMajor: number, appBuild?: number) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="1"><hp:run charPrIDRef="0"><hp:t>${Array(10).fill("가가가").join(" ")}</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head, { appMajor, appBuild }), { BODY_W: 35000, BODY_H: 80000 })
      return Array.from(root.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(e => Number(e.getAttribute("textpos")))
    }
    assert.deepEqual(starts(12), [0]) // 2024 이전 판: 압축으로 한 줄
    assert.deepEqual(starts(13), [0, 36]) // 2024: 압축 없이 마지막 낱말이 다음 줄
    assert.deepEqual(starts(13, 3622), [0, 36])
    assert.deepEqual(starts(13, 3050), [0]) // 2024 초기 빌드: 압축으로 한 줄
  })
  it("글머리표 머리 글자 모양이 더 크면 첫 줄 높이가 그 크기다", () => {
    const head = (cp: string) => HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:heading type="BULLET" idRef="1" level="0"/><hh:breakSetting breakNonLatinWord="KEEP_WORD"/></hh:paraPr></hh:paraProperties>`)
      .replace("<hh:charProperties>", `<hh:bullets itemCnt="1"><hh:bullet id="1" char="가" useImage="0"><hh:paraHead level="0" autoIndent="1" textOffsetType="PERCENT" textOffset="50" charPrIDRef="${cp}"/></hh:bullet></hh:bullets><hh:charProperties>`)
      .replace("</hh:charProperties>", `<hh:charPr id="9" height="1200"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>`)
    const segs = (cp: string) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="1"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(60)}</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head(cp)), { BODY_W: 42000, BODY_H: 80000 })
      return Array.from(root.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(e => Number(e.getAttribute("vertsize")))
    }
    assert.deepEqual(segs("4294967295"), [1000, 1000])
    assert.deepEqual(segs("9"), [1200, 1000]) // 머리 글은 첫 줄에만 있다
  })
  it("미주는 구역 끝의 단 폭, 머리 번호(autoNum \"1)\")는 그 글 폭을 차지한다", () => {
    const note = (num: boolean) => `<hp:endNote><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${num ? `<hp:ctrl><hp:autoNum num="1" numType="ENDNOTE"><hp:autoNumFormat type="DIGIT" suffixChar=")"/></hp:autoNum></hp:ctrl>` : ""}<hp:t>${"가".repeat(20)}</hp:t></hp:run></hp:p></hp:subList></hp:endNote>`
    const body = (num: boolean) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:ctrl><hp:colPr colCount="1"/></hp:ctrl><hp:ctrl>${note(num)}</hp:ctrl><hp:t>본문</hp:t></hp:run></hp:p>` +
      `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:ctrl><hp:colPr colCount="2" sameSz="1" sameGap="2000"/></hp:ctrl><hp:t>둘째 단</hp:t></hp:run></hp:p>`
    const plain = reflowed(body(false))[1], numbered = reflowed(body(true))[1]
    assert.deepEqual(plain.map(s => s[1]), [20000]) // (42000 − 2000) ÷ 2 — 미주가 걸린 1단 폭(42000)이 아니다
    assert.deepEqual(plain.map(s => s[0]), [0]) // 20자 × 1000 = 20000 에 꼭 찬다
    assert.equal(numbered.length, 2) // "1)" 몫만큼 넘친다
  })
  it("글꼴에 없는 가운뎃점(‧ ․)은 한컴바탕 대체 폭으로 잰다", () => {
    for (const fc of ["font:한컴바탕", "fixedPitch", "font:한컴 윤고딕 240"] as const) assert.equal(hancomCharWidth("‧", 1000, 100, 0, fc), 172, fc) // 4·MulDiv(173, 250, 1000)
    assert.equal(hancomCharWidth("‧", 1000, 100, 0, "font:휴먼명조"), 420) // 그 글자를 가진 글꼴은 제 폭
  })
  it("굵은 글꼴이 없는 옛 HFT 글꼴의 진하게는 글자마다 폭을 넓힌다", () => {
    assert.equal(hancomCharWidth("가", 1000, 100, 0, "font:한양신명조", syntheticBoldEm("한양신명조", true)), 1052) // 4·MulDiv(1050, 250, 1000)
    assert.deepEqual([syntheticBoldEm("한양해서"), syntheticBoldEm("한양해서", true)], [0, 50]) // TTF 한양 계열은 넓히지 않는다
    assert.equal(syntheticBoldEm("휴먼명조"), 0) // 굵은 글꼴이 있는 글꼴은 그대로
    assert.equal(syntheticBoldEm("휴먼명조", true), 50) // HFT 휴먼명조는 굵은 글꼴이 없다
    assert.deepEqual([syntheticBoldEm("휴먼고딕"), syntheticBoldEm("휴먼고딕", true)], [0, 50]) // 휴먼고딕도 TTF 는 굵은 글꼴이 있다
    assert.equal(syntheticBoldEm("#세나루", true), 50) // HWP 3 문서의 HFT 영문 글꼴
    for (const face of ["신명 태고딕", "신명 순명조", "신명 신그래픽", "신명 세고딕"]) assert.deepEqual([syntheticBoldEm(face, true), syntheticBoldEm(face)], [50, 0], face) // 한컴 PDF 의 진하게 글자 폭
    assert.equal(syntheticBoldEm("HCI Poppy", true), 0) // 굵은 글꼴이 있는 HFT 는 그대로
    // 진하게 HFT HCI Tulip 영문은 굵은 글꼴 폭(a 0.499·r 0.443em, 보통체 0.443·0.332) — 획 넓히기 50 을 더하지 않는다
    assert.deepEqual(["a", "r", "c"].map(c => fontAdvanceEm1000("HCI Tulip Bold", c.codePointAt(0)!)), [499, 443, 443])
    const tulip = (bold: boolean) => ({ ...parseRenderStyles(HEAD).charPr.get("0")!, face: "HCI Tulip", hft: true, bold, height: 1000, ratio: 100, spacing: 0, latin: undefined })
    assert.deepEqual([glyphWidth("a", tulip(true)).w, glyphWidth("a", tulip(false)).w], [500, 444]) // 4·MulDiv(499, 250, 1000) · 4·MulDiv(443, 250, 1000)
    const holly = { ...tulip(true), face: "HCI Hollyhock" }
    assert.equal(glyphWidth("b", holly).w, 612) // 진하게 HCI Hollyhock b 0.610em(보통 0.555) — 4·MulDiv(610, 250, 1000)
    const poppy = (bold: boolean) => ({ ...tulip(bold), face: "HCI Poppy" })
    assert.deepEqual(["b", "·", "é"].map(c => glyphWidth(c, poppy(true)).w), [608, 432, 540]) // 진하게 HCI Poppy 도 굵은 글꼴 폭(ASCII 밖 영문 포함)
    assert.deepEqual(["·", "é", "°"].map(c => glyphWidth(c, poppy(false)).w), [384, 492, 408]) // ASCII 밖 영문도 제 폭(1em 이 아니다)
    const hftHead = HEAD.replace('<hh:font id="0" face="바탕"/></hh:fontface><hh:fontface lang="LATIN">', '<hh:font id="0" face="바탕"/><hh:font id="1" face="휴먼명조" type="HFT"/><hh:font id="2" face="휴먼명조" type="TTF"/></hh:fontface><hh:fontface lang="LATIN">')
      .replace("</hh:charProperties>", `<hh:charPr id="5" height="1000"><hh:fontRef hangul="1" latin="0"/><hh:bold/></hh:charPr><hh:charPr id="6" height="1000"><hh:fontRef hangul="2" latin="0"/><hh:bold/></hh:charPr></hh:charProperties>`)
    const boldLines = (cpr: number) => reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="${cpr}"><hp:t>${"가".repeat(41)}</hp:t></hp:run></hp:p>`, 42000, hftHead)[0].length
    assert.equal(boldLines(5), 2) // HFT 항목 휴먼명조 진하게: 41 × 1048 > 42000
    assert.equal(boldLines(6), 1) // TTF 항목은 그대로 41 × 1000
    assert.equal(syntheticBoldEm("바탕"), 0)
    const head = HEAD.replace('<hh:font id="0" face="바탕"/></hh:fontface><hh:fontface lang="LATIN">', '<hh:font id="0" face="바탕"/><hh:font id="1" face="한양신명조" type="HFT"/></hh:fontface><hh:fontface lang="LATIN">')
      .replace("</hh:charProperties>", `<hh:charPr id="2" height="1000"><hh:fontRef hangul="1" latin="0"/><hh:bold/></hh:charPr><hh:charPr id="3" height="1000"><hh:fontRef hangul="1" latin="0"/></hh:charPr></hh:charProperties>`)
    const lines = (cpr: number) => reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="${cpr}"><hp:t>${"가".repeat(41)}</hp:t></hp:run></hp:p>`, 42000, head)[0].length
    assert.equal(lines(3), 1) // 41 × 1000
    assert.equal(lines(2), 2) // 41 × 1048 > 42000
  })
  it("한글 2024 는 왼쪽 어울림 개체가 깎은 줄을 문단 왼쪽 여백만큼 더 좁힌다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="1"><hh:align horizontal="LEFT"/><hh:margin><hc:left value="1000" unit="HWPUNIT"/></hh:margin></hh:paraPr></hh:paraProperties>`)
    const pic = `<hp:pic textWrap="SQUARE" textFlow="BOTH_SIDES"><hp:sz width="3000" height="5000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0" horzRelTo="COLUMN" horzAlign="LEFT" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const segs = reflowed(`<hp:p paraPrIDRef="1"><hp:run charPrIDRef="0">${pic}<hp:t>${"가".repeat(45)}</hp:t></hp:run></hp:p>`, 42000, head)[0]
    assert.deepEqual(segs.map(x => x[0]), [0, 46]) // 개체 끝 3000 ~ 42000(폭 39000)에서 왼쪽 여백 1000 을 더 빼 46자(종전 47자)
    assert.deepEqual(segs[0].slice(1), [39000, 3000]) // 저장 horzsize·horzpos 는 개체 끝 기준 그대로
  })
  it("글 있는 문단 아래 띠로 놓인 표는 띠 위에서 끝나는 뒤 문단을 밀지 않는다", () => {
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="10000" height="5000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="3000"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="5000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const para = (body: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${body}</hp:run></hp:p>`
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${para(`${tbl}<hp:t>호스트</hp:t>`)}${para("<hp:t/>")}${para("<hp:t>뒤</hp:t>")}</hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
    const vps = Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(q => { const lsa = Array.from(q.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:linesegarray")!; return Number((lsa.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute("vertpos")) })
    // 띠 3000~8000: 빈 문단(1600~2600)은 제자리, 띠에 닿는 다음 문단은 띠 아래 8000(종전엔 빈 문단부터 8000)
    assert.deepEqual(vps, [0, 1600, 8000])
  })
  it("쪽 바닥을 넘는 어울림 그림은 이 쪽 줄을 좁히지 않고 다음 쪽 맨 위부터 좁힌다", () => {
    const pic = `<hp:pic textWrap="SQUARE" textFlow="BOTH_SIDES"><hp:sz width="10000" height="5000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0" horzRelTo="COLUMN" horzAlign="LEFT" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const para = (body: string) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${body}</hp:run></hp:p>`
    const body = Array.from({ length: 4 }, (_, i) => para(`<hp:t>앞${i}</hp:t>`)).join("") + para(`${pic}<hp:t>호스트</hp:t>`) + para("<hp:t>뒤0</hp:t>") + para("<hp:t>뒤1</hp:t>")
    const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${body}</hs:sec>`, "text/xml")
    const root = doc.documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 10000 })
    const segs = Array.from(root.getElementsByTagName("hp:lineseg") as unknown as Element[]).map(s => [Number(s.getAttribute("vertpos")), Number(s.getAttribute("horzpos"))])
    // 호스트 6400 + 그림 5000 > 10000 — 호스트·뒤0 은 온 폭(horzpos 0), 다음 쪽 뒤1 은 그림 옆(10000)
    assert.deepEqual(segs.slice(4), [[6400, 0], [8000, 0], [0, 10000]])
  })
  it("글 있는 문단의 어울림 개체가 줄 자리를 다 덮으면 글은 개체 아래에서 시작한다", () => {
    const pic = `<hp:pic textWrap="SQUARE" textFlow="BOTH_SIDES"><hp:sz width="41800" height="5000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0" horzRelTo="COLUMN" horzAlign="LEFT" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const segs = reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${pic}<hp:t>${"가".repeat(10)}</hp:t></hp:run></hp:p>`)[0]
    assert.deepEqual(segs.map(x => x[0]), [0]) // 틈 200 에 한 글자씩 넣지 않고 그림 아래 한 줄(종전엔 10줄)
  })
  it("어울림 개체는 앵커 글자가 놓인 줄보다 위로 가지 않는다", () => {
    const pic = `<hp:pic textWrap="SQUARE" textFlow="LARGEST_ONLY"><hp:sz width="20000" height="3000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0" horzRelTo="COLUMN" horzAlign="RIGHT" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const segs = reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${"가".repeat(90)}</hp:t>${pic}<hp:t>${"가".repeat(60)}</hp:t></hp:run></hp:p>`)[0]
    // 앵커(91번째 슬롯)는 셋째 줄 — 첫 두 줄은 온 폭(42000 = 42자), 셋째 줄부터 그림 옆 22000(22자). 종전엔 첫 줄부터 좁았다
    assert.deepEqual(segs.slice(0, 3).map(x => x[1]), [42000, 42000, 22000])
  })
  it("한 문단의 떠 있는 위아래 배치 표는 차례로 쌓이고, 둘 이상이면 빈 줄도 그 아래로 간다", () => {
    const tbl = (h: number, vo = 0) => `<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="10000" height="${h}"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="${vo}"/><hp:outMargin left="0" right="0" top="100" bottom="100"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const firstV = (objs: string, text: string) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${objs}<hp:t>${text}</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
      const segs = Array.from(root.getElementsByTagName("hp:lineseg") as unknown as Element[])
      return Number(segs[segs.length - 1].getAttribute("vertpos"))
    }
    assert.equal(firstV(tbl(1000) + tbl(2000), "가"), 3400) // (100 + 1000 + 100) + (100 + 2000 + 100) — 종전엔 큰 쪽 하나(2200)
    assert.equal(firstV(tbl(1000) + tbl(2000, 4294960072), "가"), 3400) // vertOffset −7224(부호 없는 32비트 저장)는 앞 표 바닥에서 멈춘다
    assert.equal(firstV(tbl(1000) + tbl(2000), ""), 3400) // 둘 이상이면 빈 줄도 그 아래
    assert.equal(firstV(tbl(1000), ""), 0) // 하나면 빈 줄은 제자리
    assert.equal(firstV(tbl(1000), "   "), 1200) // 공백뿐인 글은 글처럼 — 오프셋 0 이면 줄이 표 아래(한컴 저장본: 오프셋 0 공백 호스트 5개 모두)
  })
  it("위아래 배치 개체는 문단 위 간격 앞에 놓이고, 글은 위 간격과 개체 바닥 중 아래에서 시작한다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="3"><hh:align horizontal="LEFT"/><hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar"><hh:margin><hc:prev value="1000" unit="HWPUNIT"/></hh:margin></hp:case></hp:switch></hh:paraPr></hh:paraProperties>`)
    const tbl = `<hp:tbl textWrap="TOP_AND_BOTTOM" rowCnt="1" colCnt="1"><hp:sz width="10000" height="5000"/><hp:pos treatAsChar="0" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="100" bottom="100"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="5000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
    const vps = (body: string) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}>${body}</hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 80000 })
      return Array.from(root.childNodes as unknown as Element[]).filter(c => c.nodeName === "hp:p").map(p => Number((p.getElementsByTagName("hp:lineseg")[p.getElementsByTagName("hp:lineseg").length - 1] as unknown as Element).getAttribute("vertpos")))
    }
    const lead = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>앞</hp:t></hp:run></hp:p>`
    // 앞 문단 바닥 1600 + 위 간격 1000 = 2600, 표는 1600 에 놓여 바닥 6800 → 글은 6800(종전엔 2600 + 5200 = 7800)
    assert.deepEqual(vps(lead + `<hp:p paraPrIDRef="3"><hp:run charPrIDRef="0">${tbl}<hp:t>글</hp:t></hp:run></hp:p>`), [0, 6800])
    // 글 없는 문단의 표 바닥 6800 이 다음 문단(위 간격 1000)의 첫 줄 — 빈 줄 바닥 4200 + 1000 보다 아래, 표 바닥에 위 간격을 더하지 않는다(종전 7800 + 1000)
    assert.deepEqual(vps(lead + `<hp:p paraPrIDRef="3"><hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run></hp:p><hp:p paraPrIDRef="3"><hp:run charPrIDRef="0"><hp:t>다음</hp:t></hp:run></hp:p>`).slice(2), [6800])
  })
  it("글꼴에 어울리는 줄 높이는 글꼴의 위·아래 높이로 줄 높이·기준선을 정한다", () => {
    const head = HEAD.replace('<hh:font id="0" face="바탕"/></hh:fontface><hh:fontface lang="LATIN">', '<hh:font id="0" face="바탕"/><hh:font id="1" face="맑은 고딕"/></hh:fontface><hh:fontface lang="LATIN">')
      .replace('<hh:font id="0" face="바탕"/></hh:fontface></hh:fontfaces>', '<hh:font id="0" face="바탕"/><hh:font id="1" face="맑은 고딕"/></hh:fontface></hh:fontfaces>')
      .replace("</hh:charProperties>", `<hh:charPr id="2" height="1200"><hh:fontRef hangul="1" latin="1"/></hh:charPr><hh:charPr id="3" height="2000"><hh:fontRef hangul="1" latin="1"/></hh:charPr><hh:charPr id="4" height="2100"><hh:fontRef hangul="1" latin="1"/></hh:charPr></hh:charProperties>`)
      .replace("</hh:paraProperties>", `<hh:paraPr id="1" fontLineHeight="1"><hh:align horizontal="LEFT"/><hh:lineSpacing type="PERCENT" value="100"/></hh:paraPr></hh:paraProperties>`)
    const seg = (cpr: number, text: string) => {
      const doc = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="1"><hp:run charPrIDRef="${cpr}"><hp:t>${text}</hp:t></hp:run></hp:p></hs:sec>`, "text/xml")
      const root = doc.documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 80000 })
      return ["vertsize", "baseline"].map(a => Number((root.getElementsByTagName("hp:lineseg")[0] as unknown as Element).getAttribute(a)))
    }
    assert.deepEqual(seg(2, "가나"), [1598, 1307]) // 맑은 고딕 1200: round(1200 × 2230 / 2048) + round(1200 × 496 / 2048), 기준선 앞쪽
    assert.deepEqual([seg(3, "가나"), seg(4, "가나")], [[2662, 2178], [2796, 2287]]) // 2000 → 2178 + 484, 2100 → 2287 + 509
    assert.deepEqual(seg(0, "가나"), [1000, 858]) // 바탕 1000: 높이 그대로, 기준선 1758/2048
    assert.deepEqual(seg(0, ""), [1000, 850]) // 글 없는 줄은 종전대로
  })
  it("서울남산체 한글은 글자마다 제 폭으로 잰다(08 접두 이름도)", () => {
    const st = (face: string) => ({ face, height: 1000, ratio: 100, spacing: 0, rel: 100 }) as any
    assert.deepEqual(["가", "A", "○"].map(ch => glyphWidth(ch, st("08서울남산체 B")).w), [908, 652, 940]) // 종전엔 1000·708·1000
    assert.equal(glyphWidth("가", st("서울남산체 L")).w, 908)
  })
})
