/**
 * reflow 한컴 조판 규칙 — 한컴 저장본·PDF 와 대조해 확인한 규칙.
 *  1. 글자 폭은 글자마다 4 HWPUNIT 단위(hancomCharWidth) — 공백은 4·⌊크기/8⌋, 자간은 ⌊폭/4⌋ 의 %를 4 단위로
 *  2. 폭표 없는 한글 글꼴은 한글 1em(faceClassForReflow) — 함초롬만 함초롬 폭, 옛 HFT 명조·고딕은 고정폭
 *  3. KoPub 바탕·돋움 실측 폭표(한글 0.936em·0.872em, 굵기끼리 같음)
 *  4. 공백 최소값(condense): 줄 가용폭 + 그 줄 공백 폭 합 × condense%
 *  5. 한컴 기본 금칙 집합 — 닫는 작은따옴표(’)는 줄머리 금지
 *
 * 개체·컨트롤·다단·하위 목록 describe 묶음은 주제별로 reflow-hancom-rules-objects·-pages·-cells·-lines 에 있다.
 * 공통 머리 XML·도우미는 helpers/reflow-hancom.ts.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { hancomCharWidth, faceClassForReflow, simulateWrap, syntheticBoldEm } from "../src/hwpx/text-metrics.js"
import { fontAdvanceEm1000 } from "../src/hwpx/font-metrics.js"
import { simulateWrap as wrap } from "../src/hwpx/text-metrics.js"
import { reflowSection, glyphWidth } from "../src/render/reflow.js"
import { parseRenderStyles, hwpxAppMajor, hwpxAppBuild } from "../src/render/head-styles.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { NS, HEAD, reflowed } from "./helpers/reflow-hancom.js"

describe("reflow 한컴 조판 규칙", () => {
  it("글자 폭은 글자마다 4 단위로 양자화한다", () => {
    assert.equal(hancomCharWidth("가", 1000, 100, 0, "hcr"), 972) // 4·MulDiv(970, 250, 1000) — 실수 폭 970
    assert.equal(hancomCharWidth(" ", 1100, 100, 0, "hcr"), 548) // 4·⌊1100/8⌋ — 0.5em(550) 이 아니다
    assert.equal(hancomCharWidth("가", 1300, 98, -2, "fixedPitch"), 1248) // 4·⌊1000·325·98/10⁵⌋ = 1272, 자간 4·MulDiv(318, −2, 100) = −24
    for (const [ch, h] of [["가", 1000], ["A", 1100], [" ", 1300]] as const) assert.equal(hancomCharWidth(ch, h, 100, 0, "hcr") % 4, 0)
  })

  it("폭표 없는 글꼴은 한컴바탕 폭, 함초롬은 함초롬 폭, 명조·고딕은 고정폭", () => {
    assert.equal(faceClassForReflow("HY엽서M"), "font:한컴바탕")
    assert.equal(faceClassForReflow("신명조"), "font:한컴바탕")
    assert.equal(faceClassForReflow("바탕"), "font:바탕") // 한컴 저장본 맞춤 폭표
    assert.equal(faceClassForReflow("명조"), "fixedPitch") // 옛 HFT 기본 글꼴은 고정폭
    assert.equal(faceClassForReflow("고딕"), "font:고딕") // 고정폭 표 + ‘’“” 반각
    assert.deepEqual(["A", "가", "‘"].map(c => fontAdvanceEm1000("고딕", c.codePointAt(0)!)), [500, 1000, 500])
    // 반각 낫표 ｢｣ 는 한양신명조·휴먼명조에서도 반각 짝 — 여는 쪽만 좁으면 「선박…」 든 줄이 한 글자 일찍 넘어간다
    for (const f of ["한양신명조", "휴먼명조"]) assert.deepEqual(["｢", "｣"].map(c => fontAdvanceEm1000(f, c.codePointAt(0)!)), [500, 500])
    assert.equal(faceClassForReflow("함초롬바탕"), "hcr")
    assert.equal(faceClassForReflow("HCR Batang"), "hcr") // 영문 이름도 같은 글꼴
    assert.equal(faceClassForReflow("Haansoft Batang"), "font:한컴바탕")
    assert.equal(faceClassForReflow("Haansoft Dotum"), "font:한컴돋움")
    assert.equal(faceClassForReflow("돋움체"), "font:돋움체") // 굴림체와 같은 폭표
    assert.equal(faceClassForReflow("바탕체"), "fixedPitch")
    assert.equal(faceClassForReflow("KoPub바탕체 Light"), "font:KoPub바탕체 Light")
  })

  it("반각 형태(｢ ｣ ･)는 표에 따로 없으면 반각, 옛한글 조합 자모는 한 글자 폭", () => {
    for (const fc of ["font:한컴바탕", "fixedPitch", "hcr", "font:HY견고딕"] as const) assert.equal(hancomCharWidth("｢", 1000, 100, 0, fc), 500, fc)
    // ᄒ+ᆞ+ᆫ 세 자모가 한 글자 — 41자 폭(41000)에 꼭 차고 넘치지 않는다
    const old = "ᄒᆞᆫ"
    assert.deepEqual(reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>${old.repeat(42)}</hp:t></hp:run></hp:p>`)[0].map(s => s[0]), [0])
  })
  it("KoPub 실측 폭표 — 굵기끼리 같은 표", () => {
    const ga = "가".codePointAt(0)!
    for (const w of ["Light", "Medium", "Bold"]) {
      assert.equal(fontAdvanceEm1000(`KoPub바탕체 ${w}`, ga), 936)
      assert.equal(fontAdvanceEm1000(`KoPub돋움체 ${w}`, ga), 872)
    }
    assert.equal(fontAdvanceEm1000("KoPubWorld돋움체_Pro Light", ga), 872)
  })

  it("실측 폭표 없는 주요 글꼴은 한컴 저장본 맞춤 폭표", () => {
    const ga = "가".codePointAt(0)!
    for (const f of ["바탕", "한양신명조", "한컴바탕", "돋움"]) assert.ok(fontAdvanceEm1000(f, ga) !== null, f)
  })

  it("공백 최소값만큼 줄에 더 들어간다", () => {
    const text = "가가 가가 가가"
    const widths = [...text].map(c => (c === " " ? 50 : 100)) // 700
    assert.deepEqual(simulateWrap(text, 680, 680, 1000, 100, "keep", { widths }).starts, [0, 6])
    assert.deepEqual(simulateWrap(text, 680, 680, 1000, 100, "keep", { widths, condensePct: 50 }).starts, [0]) // 680 + 100·50% ≥ 700
    assert.deepEqual(simulateWrap(text, 680, 680, 1000, 100, "keep", { widths, condensePct: 10 }).starts, [0, 6]) // 680 + 10 < 700
    // 공백 최소값은 자간 전 공백 폭으로 잰다 — 공백 50(자간 −10 → 40) 둘: 662 + 100·20% = 682 ≥ 680(마지막 글자 자간 뺀 줄 폭), 자간 뒤로 재면 662 + 16 < 680
    const sp = [...text].map(c => (c === " " ? -10 : 0)), w2 = [...text].map(c => (c === " " ? 40 : 100))
    assert.deepEqual(simulateWrap(text, 662, 662, 1000, 100, "keep", { widths: w2, spacings: sp, condensePct: 20, kinsoku: "hancom" }).starts, [0])
  })

  it("한컴 금칙 — 닫는 작은따옴표는 줄머리에 오지 않는다", () => {
    const text = "가가가’"
    const widths = [100, 100, 100, 100]
    assert.deepEqual(simulateWrap(text, 300, 300, 1000, 100, "charAll", { widths }).starts, [0, 3])
    assert.deepEqual(simulateWrap(text, 300, 300, 1000, 100, "charAll", { widths, kinsoku: "hancom" }).starts, [0, 2])
  })
})

describe("보충 사용자 영역 기호 폭", () => {
  it("한컴 기호는 반각 0.5em, 글머리 동그라미 숫자(U+F02B1~F02B6)·U+F02FB 는 전각 1em", async () => {
    const { measureTextWidth } = await import("../src/hwpx/text-metrics.js")
    assert.equal(measureTextWidth(String.fromCodePoint(0xf080f), 1000, 100, { faceClass: "hcr" }), 500)
    assert.equal(measureTextWidth(String.fromCodePoint(0xf02fc), 1000, 100, { faceClass: "hcr" }), 500)
    for (const cp of [0xf02b1, 0xf02b5, 0xf02fb]) assert.equal(measureTextWidth(String.fromCodePoint(cp), 1000, 100, { faceClass: "hcr" }), 1000, cp.toString(16))
  })
  it("U+F0000~F02FB·U+F035F~F03F4 는 글꼴과 상관없이 전각(글머리 가운데점 U+F02EF 등), 그 사이·뒤는 반각", async () => {
    const { measureTextWidth } = await import("../src/hwpx/text-metrics.js")
    for (const fc of ["hcr", "font:맑은 고딕"] as const)
      for (const cp of [0xf00e1, 0xf012b, 0xf02ef, 0xf035f, 0xf03c5, 0xf03f4]) assert.equal(measureTextWidth(String.fromCodePoint(cp), 1000, 100, { faceClass: fc }), 1000, `${fc} ${cp.toString(16)}`)
    for (const cp of [0xf035e, 0xf03f5, 0xf0400]) assert.equal(measureTextWidth(String.fromCodePoint(cp), 1000, 100, { faceClass: "hcr" }), 500, cp.toString(16))
  })
})

describe("딩뱃 원문자 대체 폭", () => {
  it("❶~➓ 는 함초롬 글꼴엔 제 폭(970), 그 밖의 글꼴엔 한컴바탕 대체 폭 1em", async () => {
    const { measureTextWidth, faceClassOf } = await import("../src/hwpx/text-metrics.js")
    assert.equal(measureTextWidth("➌", 1000, 100, { faceClass: faceClassOf("한컴 윤고딕 230") }), 1000)
    assert.equal(measureTextWidth("❶", 1000, 100, { faceClass: faceClassOf("HY헤드라인M") }), 1000)
    assert.equal(measureTextWidth("➌", 1000, 100, { faceClass: faceClassOf("함초롬돋움") }), 970)
  })
})

describe("글꼴에 없는 기호의 한컴바탕 대체 폭", () => {
  it("– ⇨ ∘ ‣ 〇 는 그 글자를 따로 갖지 않은 글꼴에서 한컴바탕 폭", async () => {
    const { measureTextWidth, faceClassOf } = await import("../src/hwpx/text-metrics.js")
    const fc = faceClassOf("HY헤드라인M")
    assert.deepEqual(["–", "⇨", "∘", "‣", "〇"].map(c => measureTextWidth(c, 1000, 100, { faceClass: fc })), [430, 1000, 500, 465, 1000])
    // 그 글자를 가진 글꼴(맑은 고딕 – 1051/2048)은 제 폭
    assert.equal(measureTextWidth("–", 1000, 100, { faceClass: faceClassOf("맑은 고딕") }), 513.18359375)
  })
})

describe("reflow: 글꼴 줄 높이", () => {
  it("글꼴에 어울리는 줄 높이는 반올림한 ascent + 버린 descent — 맑은 고딕 11pt 1464, 12pt 1598", () => {
    const head = HEAD.replace(`<hh:font id="0" face="바탕"/></hh:fontface><hh:fontface lang="LATIN">`, `<hh:font id="0" face="바탕"/><hh:font id="1" face="맑은 고딕"/></hh:fontface><hh:fontface lang="LATIN">`)
      .replace("</hh:charProperties>", `<hh:charPr id="8" height="1100"><hh:fontRef hangul="1" latin="0"/></hh:charPr><hh:charPr id="9" height="1200"><hh:fontRef hangul="1" latin="0"/></hh:charPr></hh:charProperties>`)
      .replace("</hh:paraProperties>", `<hh:paraPr id="8" fontLineHeight="1"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties>`)
    const vs = (cpr: number) => {
      const root = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="8"><hp:run charPrIDRef="${cpr}"><hp:t>가나</hp:t></hp:run></hp:p></hs:sec>`, "text/xml").documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 80000 })
      const sg = root.getElementsByTagName("hp:lineseg")[0]
      return [sg.getAttribute("vertsize"), sg.getAttribute("baseline")]
    }
    assert.deepEqual([vs(8), vs(9)], [["1464", "1198"], ["1598", "1307"]])
  })
})

describe("reflow: 어울림 개체가 덮은 줄", () => {
  it("앞 문단의 어울림 그림이 줄 자리를 다 덮으면 다음 문단은 그림 아래에서 시작한다", () => {
    const pic = `<hp:pic id="1" textWrap="SQUARE" textFlow="BOTH_SIDES"><hp:sz width="43000" height="20000"/><hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`
    const xml = `<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${pic}<hp:t/></hp:run></hp:p><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가나다라</hp:t></hp:run></hp:p></hs:sec>`
    const root = createXmlParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
    const segs = Array.from(Array.from(root.getElementsByTagName("hp:p"))[1].getElementsByTagName("hp:lineseg"))
    assert.deepEqual(segs.map(sg => [sg.getAttribute("vertpos"), sg.getAttribute("horzsize")]), [["20000", "42000"]]) // 그림 바닥에서 본문 폭 한 줄
  })
})

describe("reflow: 필드 끝", () => {
  it("줄보다 넓은 개체 바로 뒤 필드 끝은 어절 단위 문단에서도 그 줄에 붙는다", () => {
    // 누름틀 시작(폭 0) + 줄보다 넓은 표 + 누름틀 끝 — 표와 필드 끝이 한 낱말로 묶여 쪼개질 때도 필드 끝은 다음 줄로 가지 않는다
    for (const mode of ["keep", "charAll"] as const)
      assert.deepEqual(wrap("\u2060\ufffc\ufdd0", 49608, 49608, 1100, 100, mode, { widths: [0, 50175, 0], kinsoku: "hancom" }).starts, [0, 1])
  })
  it("필드 끝 바로 뒤 줄보다 넓은 개체는 필드 끝을 앞 줄에 두고 넘어간다", () => {
    // 누름틀 시작 + " " + 누름틀 끝 + 넓은 표: 어절 단위에서 필드 끝과 표가 한 낱말이어도 필드 끝은 첫 줄 끝
    assert.deepEqual(wrap("\u2060 \ufdd0\ufffc", 48188, 48188, 1500, 100, "keep", { widths: [0, 500, 0, 47904], kinsoku: "hancom" }).starts, [0, 3])
  })
})

describe("reflow: 전각 빈칸", () => {
  it("줄 끝에서 넘치는 전각 빈칸(U+3000)은 공백처럼 그 줄에 건다", () => {
    const text = "100.0\u3000", widths = [552, 552, 552, 268, 552, 1100]
    assert.deepEqual(wrap(text, 3512, 3512, 1100, 100, "keep", { widths, kinsoku: "hancom" }).starts, [0]) // 어절 단위(한 단어)
    assert.deepEqual(wrap("가나\u3000", 2000, 2000, 1000, 100, "charAll", { widths: [1000, 1000, 1000], kinsoku: "hancom" }).starts, [0]) // 글자 단위
  })
})

describe("reflow: 오른쪽 탭", () => {
  it("오른쪽 탭 뒤 글이 줄 끝에 꼭 맞으면 마지막 글자 자간이 음수여도 한 줄", () => {
    const text = "가나\t 2", widths = [1000, 1000, 7000, 480, 520], spacings = [0, 0, 0, -20, -20]
    assert.deepEqual(wrap(text, 10000, 10000, 1000, 100, "charAll", { widths, spacings, kinsoku: "hancom" }).starts, [0, 4]) // 탭이 오른쪽이 아니면 넘친다
    assert.deepEqual(wrap(text, 10000, 10000, 1000, 100, "charAll", { widths, spacings, kinsoku: "hancom", rightTabs: new Set([2]) }).starts, [0])
  })
  it("오른쪽 탭의 저장 폭으로 탭 뒤 글이 줄 끝을 넘으면 줄 끝에서 끝나게 줄인다", () => {
    const [p] = reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>가나다<hp:tab width="39500" leader="3" type="2"/>12</hp:t></hp:run></hp:p>`)
    assert.deepEqual(p.map(s => s[0]), [0]) // 3000 + 39500 + 숫자 둘 > 42000 이지만 한 줄
  })
})

describe("reflow: 양식 컨트롤", () => {
  it("글자처럼 취급하는 체크 상자는 그 높이로 줄을 차지한다(기준선 85%)", () => {
    const cb = `<hp:checkBtn caption="" value="UNCHECKED"><hp:sz width="1295" height="1984"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:checkBtn>`
    const root = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${cb}<hp:t/></hp:run></hp:p></hs:sec>`, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(HEAD), { BODY_W: 42000, BODY_H: 80000 })
    const sg = root.getElementsByTagName("hp:lineseg")[0]
    assert.deepEqual([sg.getAttribute("vertsize"), sg.getAttribute("baseline")], ["1984", "1686"])
  })
})

describe("reflow: 고정 줄 간격 0", () => {
  it("줄 간격 고정값 0 이면 줄 간격 몫이 −줄 높이(줄이 겹친다)", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="9"><hh:align horizontal="LEFT"/><hh:lineSpacing type="FIXED" value="0"/></hh:paraPr></hh:paraProperties>`)
    const root = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="9"><hp:run charPrIDRef="0"><hp:t>가나</hp:t></hp:run></hp:p></hs:sec>`, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 80000 })
    assert.equal(root.getElementsByTagName("hp:lineseg")[0].getAttribute("spacing"), "-1000")
  })
})

describe("reflow: 세로 정렬 위", () => {
  it("문단 세로 정렬이 위(TOP)면 줄 기준선은 0 이다", () => {
    const head = HEAD.replace("</hh:paraProperties>", `<hh:paraPr id="7"><hh:align horizontal="LEFT" vertical="TOP"/></hh:paraPr></hh:paraProperties>`)
    const root = createXmlParser().parseFromString(`<hs:sec ${NS}><hp:p paraPrIDRef="7"><hp:run charPrIDRef="0"><hp:t>가나</hp:t></hp:run></hp:p></hs:sec>`, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(head), { BODY_W: 42000, BODY_H: 80000 })
    assert.equal(root.getElementsByTagName("hp:lineseg")[0].getAttribute("baseline"), "0")
  })
})

describe("reflow: 필드 끝", () => {
  it("필드 끝 컨트롤은 줄보다 넓은 표가 넘친 줄에도 붙는다(떠 있는 개체 앵커는 다음 줄)", () => {
    const tbl = `<hp:tbl rowCnt="1" colCnt="1"><hp:sz width="50000" height="2000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:tr><hp:tc><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸</hp:t></hp:run></hp:p></hp:subList><hp:cellSz width="50000" height="2000"/></hp:tc></hp:tr></hp:tbl>`
    const fb = `<hp:ctrl><hp:fieldBegin type="CLICK_HERE"/></hp:ctrl>`, fe = `<hp:ctrl><hp:fieldEnd/></hp:ctrl>`
    const [p] = reflowed(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${fb}${tbl}${fe}<hp:t/></hp:run></hp:p>`)
    assert.deepEqual(p.map(s => s[0]), [0, 8]) // 누름틀 시작 | 표 + 누름틀 끝
  })
})

describe("reflow: 언어 칸", () => {
  it("기호·한자·일어 글자는 그 언어 칸(fontRef)의 글꼴·장평으로 잰다", () => {
    const head = HEAD.replace(`<hh:fontface lang="LATIN"><hh:font id="0" face="바탕"/></hh:fontface>`,
      `<hh:fontface lang="LATIN"><hh:font id="0" face="바탕"/></hh:fontface><hh:fontface lang="SYMBOL"><hh:font id="0" face="바탕"/><hh:font id="1" face="굴림"/></hh:fontface>`)
      .replace("</hh:charProperties>", `<hh:charPr id="5" height="1000"><hh:fontRef hangul="0" latin="0" symbol="1"/><hh:ratio hangul="100" latin="100" hanja="80" japanese="90" symbol="100"/></hh:charPr></hh:charProperties>`)
    const st = parseRenderStyles(head).charPr.get("5")!
    assert.equal(st.symbol?.face, "굴림")
    assert.deepEqual(["◦", "가", "漢", "あ", "a"].map(c => glyphWidth(c, st).w), [376, 1000, 800, 900, 540]) // ◦ 굴림 0.375em · 한자 장평 80 · 일어 90
  })
})

describe("reflow: 영문 분류 글자 단어", () => {
  it("글자 단위 줄에서도 영문 분류 글자(‘’“”·, U+00A1~024F)는 ASCII 처럼 이어 한 단어가 된다", () => {
    const text = "가".repeat(5) + "it’s" + "가".repeat(5), widths = Array(text.length).fill(100)
    assert.deepEqual(wrap(text, 700, 700, 1000, 100, "charAll", { widths, kinsoku: "hancom" }).starts, [0, 5, 12]) // "it’s" 를 쪼개지 않고 다음 줄로
    const dots = "·".repeat(30), dw = Array(30).fill(100)
    assert.deepEqual(wrap(dots, 1000, 1000, 1000, 100, "charAll", { widths: dw, kinsoku: "hancom", before2024: true }).starts, [0, 10, 20]) // 긴 단어로 쪼개 금칙 없이
  })
})

describe("reflow: 주석 머리 번호", () => {
  it("주석 머리 번호에는 자간을 매기지 않는다", () => {
    const head = HEAD.replace("</hh:charProperties>", `<hh:charPr id="3" height="1000"><hh:fontRef hangul="0" latin="0"/><hh:spacing hangul="-50" latin="-50" hanja="-50" japanese="-50" other="-50" symbol="-50" user="-50"/></hh:charPr></hh:charProperties>`)
    // 단 폭 20000 = 번호 "1)"(자간 없이 872, 자간 −50% 면 436) + "가" 38자(자간 −50% 로 500씩, 마지막 글자 자간은 넘침 판정에서 뺀다)
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:ctrl><hp:colPr colCount="1"/></hp:ctrl><hp:ctrl><hp:endNote><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="3"><hp:ctrl><hp:autoNum num="1" numType="ENDNOTE"><hp:autoNumFormat type="DIGIT" suffixChar=")"/></hp:autoNum></hp:ctrl><hp:t>${"가".repeat(38)}</hp:t></hp:run></hp:p></hp:subList></hp:endNote></hp:ctrl><hp:t>본문</hp:t></hp:run></hp:p>`
    const root = createXmlParser().parseFromString(`<hs:sec ${NS}>${body}</hs:sec>`, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(head), { BODY_W: 20000, BODY_H: 80000 })
    assert.equal(root.getElementsByTagName("hp:endNote")[0].getElementsByTagName("hp:lineseg").length, 2) // 872 + 19000 + 500 > 20000
  })
})

describe("reflow: 한글 2024 이전 판 저장 문서", () => {
  const head = HEAD.replace(`<hh:fontface lang="HANGUL"><hh:font id="0" face="바탕"/>`, `<hh:fontface lang="HANGUL"><hh:font id="0" face="바탕"/><hh:font id="1" face="고딕" type="HFT"/>`)
    .replace(`<hh:fontface lang="LATIN"><hh:font id="0" face="바탕"/>`, `<hh:fontface lang="LATIN"><hh:font id="0" face="바탕"/><hh:font id="1" face="고딕" type="HFT"/>`)
    .replace("</hh:charProperties>", `<hh:charPr id="2" height="1000"><hh:fontRef hangul="1" latin="1"/><hh:bold/></hh:charPr></hh:charProperties>`)
  it("저장 판은 version.xml appVersion 첫 수 — 13 미만이면 2024 이전 판", () => {
    assert.equal(hwpxAppMajor(`<hv:HCFVersion appVersion="12, 0, 0, 535 WIN32LEWindows_10"/>`), 12)
    assert.equal(hwpxAppMajor(null), undefined)
    assert.equal(parseRenderStyles(head, { appMajor: 12 }).before2024, true)
    assert.equal(parseRenderStyles(head, { appMajor: 13 }).before2024, undefined)
    assert.equal(parseRenderStyles(head).before2024, undefined) // 판을 모르면 2024 규칙
  })
  it("주석 머리 번호의 진하게는 2024 이전 판만 폭에 넣는다", () => {
    // 단 폭 20000 = 번호 "1)"(고딕 반각 500 × 2) + 바탕 "가" 19자 — 진하게(+50씩)를 넣으면 넘친다
    const body = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:ctrl><hp:colPr colCount="1"/></hp:ctrl><hp:ctrl><hp:endNote><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="2"><hp:ctrl><hp:autoNum num="1" numType="ENDNOTE"><hp:autoNumFormat type="DIGIT" suffixChar=")"/></hp:autoNum></hp:ctrl></hp:run><hp:run charPrIDRef="0"><hp:t>${"가".repeat(19)}</hp:t></hp:run></hp:p></hp:subList></hp:endNote></hp:ctrl><hp:t>본문</hp:t></hp:run></hp:p>`
    const lines = (appMajor?: number) => {
      const root = createXmlParser().parseFromString(`<hs:sec ${NS}>${body}</hs:sec>`, "text/xml").documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head, { appMajor }), { BODY_W: 20000, BODY_H: 80000 })
      const p = root.getElementsByTagName("hp:endNote")[0].getElementsByTagName("hp:p")[0]
      return p.getElementsByTagName("hp:lineseg").length
    }
    assert.deepEqual([lines(), lines(13), lines(12)], [1, 1, 2])
  })
  it("한글 2024 의 미주 머리 번호는 진하게 숫자만 재고 뒤 장식 문자는 재지 않는다 — 각주는 괄호까지 잰다", () => {
    // 단 폭 20600 에 바탕 "가" 20자(20000): 미주 번호는 진하게 고딕 "1" 552 만 차지해 한 줄, 진하게 뺀 "1)" 1000 으로 재면 넘친다
    const note = (tag: string, type: string, n: number) => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:ctrl><hp:colPr colCount="1"/></hp:ctrl><hp:ctrl><hp:${tag}><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="2"><hp:ctrl><hp:autoNum num="1" numType="${type}"><hp:autoNumFormat type="DIGIT" suffixChar=")"/></hp:autoNum></hp:ctrl></hp:run><hp:run charPrIDRef="0"><hp:t>${"가".repeat(n)}</hp:t></hp:run></hp:p></hp:subList></hp:${tag}></hp:ctrl><hp:t>본문</hp:t></hp:run></hp:p>`
    const lines = (tag: string, type: string, n: number, appMajor?: number) => {
      const root = createXmlParser().parseFromString(`<hs:sec ${NS}>${note(tag, type, n)}</hs:sec>`, "text/xml").documentElement as unknown as Element
      reflowSection(root, parseRenderStyles(head, { appMajor }), { BODY_W: 20600, BODY_H: 80000 })
      return root.getElementsByTagName(`hp:${tag}`)[0].getElementsByTagName("hp:p")[0].getElementsByTagName("hp:lineseg").length
    }
    assert.deepEqual([lines("endNote", "ENDNOTE", 20), lines("endNote", "ENDNOTE", 20, 13)], [1, 1]) // 552 + 20000 ≤ 20600
    assert.equal(lines("footNote", "FOOTNOTE", 20, 13), 2) // 각주: 진하게 뺀 "1)" 1000 + 20000 > 20600
    assert.equal(lines("endNote", "ENDNOTE", 20, 12), 2) // 2024 이전 판: 진하게 "1)" 1100 + 20000 > 20600
  })
  it("2024 이전 판은 내린 글자도 줄머리 금지면 한 글자 더 내리고, 영문 단어 안 쪼개기엔 금칙이 없다", () => {
    const text = "가".repeat(9) + "…」가", widths = Array(12).fill(100)
    assert.deepEqual(wrap(text, 1000, 1000, 1000, 100, "charAll", { widths, kinsoku: "hancom" }).starts, [0, 9]) // "…」" 를 함께 내린다
    assert.deepEqual(wrap(text, 1000, 1000, 1000, 100, "charAll", { widths, kinsoku: "hancom", before2024: true }).starts, [0, 8]) // "가…」"
    const cell = "(92.5%)", cw = Array(7).fill(100)
    assert.deepEqual(wrap(cell, 600, 600, 1000, 100, "charAll", { widths: cw, kinsoku: "hancom", before2024: true }).starts, [0, 6]) // ")" 가 줄머리
    assert.deepEqual(wrap("(94.6%)", 500, 500, 1000, 100, "charAll", { widths: cw, kinsoku: "hancom" }).starts, [0, 5]) // 2024 도 쪼갤 땐 "%" 가 줄머리
    const word = "인구(명)", ww = [900, 900, 452, 900, 452]
    assert.deepEqual(wrap(word, 2452, 2452, 900, 100, "keep", { widths: ww, kinsoku: "hancom", before2024: true }).starts, [0, 3]) // 어절 단위 칸: "인구(" | "명)"
    assert.deepEqual(wrap(word, 2452, 2452, 900, 100, "keep", { widths: ww, kinsoku: "hancom" }).starts, [0, 2]) // 2024 는 "(" 를 함께 내린다
    const t3 = "가".repeat(8) + "(8.12)", w3 = Array(14).fill(100)
    // 영문도 글자로 끊는 문단의 단위 경계("(" | "8")는 쪼개기가 아니다 — 줄 끝 "(" 를 함께 내린다
    assert.deepEqual(wrap(t3, 1000, 1000, 1000, 100, "charAll", { widths: w3, kinsoku: "hancom", before2024: true, latinBreak: true }).starts, [0, 8])
  })
  it("2024 이전 판의 휴먼명조 ‘’ 는 전각, 기호 일부도 폭이 다르다", () => {
    const st = (before2024?: boolean) => ({ ...parseRenderStyles(HEAD).charPr.get("0")!, face: "휴먼명조", height: 1000, latin: undefined, ...(before2024 ? { before2024 } : {}) })
    assert.deepEqual(["‘", "’"].map(c => glyphWidth(c, st()).w), [220, 592])
    assert.deepEqual(["‘", "’"].map(c => glyphWidth(c, st(true)).w), [1000, 1000])
    assert.deepEqual(["□", "…", "•"].map(c => glyphWidth(c, st(true)).w), [1000, 864, 464]) // 2024 이전 판 기호 폭
    const bt = (before2024?: boolean) => ({ ...st(before2024), face: "Batang" })
    assert.deepEqual(["e", "s"].map(c => glyphWidth(c, bt(true)).w), ["e", "s"].map(c => glyphWidth(c, { ...st(true), face: "바탕" }).w)) // Batang = 바탕
    assert.notDeepEqual(["e", "s"].map(c => glyphWidth(c, bt()).w), ["e", "s"].map(c => glyphWidth(c, { ...st(), face: "바탕" }).w)) // 2024 는 따로
    assert.deepEqual(["e", "s", "1", "é"].map(c => glyphWidth(c, bt()).w), ["e", "s", "1", "é"].map(c => glyphWidth(c, { ...st(), face: "한컴바탕" }).w)) // 2024 는 한컴바탕
    assert.notDeepEqual(["□", "…", "•"].map(c => glyphWidth(c, st()).w), [1000, 864, 464])
  })
})
