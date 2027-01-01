/** 문단 머리(글머리표·문단 번호·개요 번호)의 폭과 글이 시작하는 자리 — 한컴 저장본의 줄 시작과 한컴 PDF 좌표로 정한 규칙 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { DEFAULT_CHAR, DEFAULT_PARA_GEOM, parseRenderStyles, type HeadLook, type NumberHead, type RenderCharStyle } from "../src/render/head-styles.js"
import { lineLeads, nextParaHead, paraHeadWidth } from "../src/render/para-number.js"
import { reflowSection } from "../src/render/reflow.js"
import { renderHwpxToSvg } from "../src/render/svg-render.js"

const NS = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"'
const LOOK: HeadLook = { offset: 50, offsetPct: true, autoIndent: true, widthAdjust: 0, useInstWidth: false }
const char = (height: number, over: Partial<RenderCharStyle> = {}): RenderCharStyle => ({ ...DEFAULT_CHAR, height, face: "함초롬돋움", ...over })
const para = {} as Element
/** 번호 정의 하나의 첫 수준 머리. 앞 번호 before 개를 지난 자리 */
function numberHead(text: string, look: Partial<NumberHead> = {}, before = 0) {
  const heads = new Map([[1, { text, format: "DIGIT", start: 1, ...LOOK, ...look }]]), counters = new Map()
  const geom = { ...DEFAULT_PARA_GEOM, number: { id: "1", level: 1, heads } }
  for (let i = 0; i < before; i++) nextParaHead(counters, geom, para)
  return nextParaHead(counters, geom, para)!
}

describe("문단 머리 폭", () => {
  // 맑은 고딕 10pt 글머리표 "❍", 줄 폭 38520: [너비 보정, 거리 %, 들여쓰기, 자동 내어쓰기, 둘째·셋째 줄 시작]
  const SAVED = [
    [0, 50, 0, 1, 44, 86], [0, 50, -1200, 1, 44, 84], [0, 50, 1000, 1, 44, 88], [0, 0, 0, 1, 44, 86], [0, 0, -1200, 1, 44, 85], [0, 0, 1000, 1, 44, 88],
    [0, 100, 0, 1, 42, 84], [0, 100, -1200, 1, 42, 82], [0, 100, 1000, 1, 42, 85], [-1000, 50, 0, 1, 44, 88], [-1000, 50, -1200, 1, 44, 85], [-1000, 50, 1000, 1, 44, 88],
    [-1000, 0, 0, 1, 45, 89], [-1000, 0, -1200, 1, 45, 88], [-1000, 0, 1000, 1, 44, 88], [-1000, 100, 0, 1, 44, 86], [-1000, 100, -1200, 1, 44, 85], [-1000, 100, 1000, 1, 44, 88],
    [1000, 50, 0, 1, 42, 84], [1000, 50, -1200, 1, 42, 81], [1000, 50, 1000, 1, 42, 84], [1000, 0, 0, 1, 42, 84], [1000, 0, -1200, 1, 42, 82], [1000, 0, 1000, 1, 42, 85],
    [1000, 100, 0, 1, 41, 81], [1000, 100, -1200, 1, 41, 80], [1000, 100, 1000, 1, 41, 82], [3000, 50, 0, 1, 40, 78], [3000, 50, -1200, 1, 40, 77], [3000, 50, 1000, 1, 40, 80],
    [3000, 0, 0, 1, 40, 80], [3000, 0, -1200, 1, 40, 77], [3000, 0, 1000, 1, 40, 80], [3000, 100, 0, 1, 40, 78], [3000, 100, -1200, 1, 40, 76], [3000, 100, 1000, 1, 40, 80],
    [0, 50, 0, 0, 44, 88], [0, 50, -1200, 0, 44, 86], [0, 50, 1000, 0, 42, 86],
  ]
  it("한글 2024 가 저장한 줄 시작과 같다 — 보정·거리·들여쓰기·자동 내어쓰기 조합 39문단", () => {
    const head = `<hh:head ${NS}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="맑은 고딕" type="TTF"/></hh:fontface><hh:fontface lang="LATIN"><hh:font id="0" face="맑은 고딕" type="TTF"/></hh:fontface></hh:fontfaces>` +
      `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties><hh:bullets>${SAVED.map(([adj, off, , auto], i) =>
        `<hh:bullet id="${i + 1}" char="❍" useImage="0"><hh:paraHead level="0" align="LEFT" useInstWidth="0" autoIndent="${auto}" widthAdjust="${adj}" textOffsetType="PERCENT" textOffset="${off}" charPrIDRef="4294967295"/></hh:bullet>`).join("")}</hh:bullets>` +
      `<hh:paraProperties>${SAVED.map(([, , intent], i) => `<hh:paraPr id="${i}"><hh:align horizontal="JUSTIFY"/><hh:heading type="BULLET" idRef="${i + 1}" level="0"/><hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD"/><hh:margin><hc:intent value="${intent}" unit="HWPUNIT"/></hh:margin></hh:paraPr>`).join("")}</hh:paraProperties></hh:head>`
    const text = "B00 가나다 라마바 사아자 차카타 파하거 너더러 머버서 어저처 커터퍼 허고노 도로모 보소오 조초가 나다라 마바사 아자차 카타파 하거너 더러머 버서어 저처커 터퍼허 고노도"
    const root = createXmlParser().parseFromString(`<hs:sec ${NS}>${SAVED.map((_, i) => `<hp:p paraPrIDRef="${i}"><hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run></hp:p>`).join("")}</hs:sec>`, "text/xml").documentElement as unknown as Element
    reflowSection(root, parseRenderStyles(head, { appMajor: 13, appBuild: 564 }), { BODY_W: 38520, BODY_H: 200000 })
    const got = Array.from(root.getElementsByTagName("hp:p") as unknown as Element[], p => Array.from(p.getElementsByTagName("hp:lineseg") as unknown as Element[], s => Number(s.getAttribute("textpos"))))
    assert.deepEqual(got, SAVED.map(r => [0, r[4], r[5]]))
  })
  it("예약 폭은 글꼴·장평·자간과 상관없이 전각 1em·반각 0.5em 이다", () => {
    for (const st of [char(1400), char(1400, { ratio: 95, spacing: -5 }), char(1400, { face: "휴먼명조" })]) {
      assert.equal(paraHeadWidth(nextParaHead(new Map(), { ...DEFAULT_PARA_GEOM, bullet: { ...LOOK, ch: "○" } }, para)!, st).w, 2100)
      assert.equal(paraHeadWidth(nextParaHead(new Map(), { ...DEFAULT_PARA_GEOM, bullet: { ...LOOK, ch: "-" } }, para)!, st).w, 1400)
    }
  })
  it("예약 폭 번호는 형식 글자대로고 번호는 자릿수와 상관없이 한 글자 몫이다", () => {
    for (const before of [0, 9]) {
      const h = numberHead("^1", { offsetPct: false, offset: 2000 }, before)
      assert.equal(h.ch, before ? "10" : "1")
      assert.equal(paraHeadWidth(h, char(2000)).w, 3000) // 한컴 PDF: "1"·"10" 모두 30pt
    }
    assert.equal(paraHeadWidth(numberHead("0^1"), char(1200)).w, 1800)
    assert.equal(paraHeadWidth(numberHead("^1.", {}, 25), char(1000, { ratio: 98 })).w, 1500)
  })
  it("10수준 번호(^10)는 1수준 번호와 0 으로 읽지 않는다", () => {
    const heads = new Map([[1, { text: "^1", format: "DIGIT", start: 1, ...LOOK }], [10, { text: "(^10)", format: "DIGIT", start: 3, ...LOOK }]])
    assert.equal(nextParaHead(new Map(), { ...DEFAULT_PARA_GEOM, number: { id: "1", level: 10, heads } }, para)!.ch, "(3)")
  })
  it("실제 폭은 장평·자간을 따르고 마지막 글자 뒤에는 자간을 두지 않는다", () => {
    const w = (text: string, st: RenderCharStyle) => paraHeadWidth(numberHead(text, { useInstWidth: true, offset: 0 }), st).w
    // 한컴 PDF: 함초롬돋움 진하게 95%·−5% "1." 이 0.753em, 돋움 자간 −10% "2." 이 0.894em
    assert.ok(Math.abs(w("1.", char(1000, { bold: true, ratio: 95, spacing: -5 })) - 753) <= 5)
    assert.ok(Math.abs(w("2.", char(1000, { face: "돋움", spacing: -10 })) - 894) <= 10)
  })
  it("번호 머리의 • 는 영문 칸 글꼴의 폭이고 글머리표와 다른 기호는 기호 칸 글꼴의 폭이다", () => {
    // rhwp issue8483 report 한컴 2024 PDF: 휴먼명조·HCI Poppy·한양신명조 11pt 개요 머리 "•" 뒤의 글이 0.462em + 0.5em 에서 시작한다
    const slot = (face: string) => ({ face, hft: true, ratio: 100, spacing: 0, rel: 100, fontFamily: face })
    const st = char(1100, { face: "휴먼명조", hft: true, latin: slot("HCI Poppy"), symbol: slot("한양신명조") })
    const w = (head: Parameters<typeof paraHeadWidth>[0]) => paraHeadWidth(head, st).w
    assert.ok(Math.abs(w(numberHead("•", { useInstWidth: true })) - 1058) <= 4)
    assert.equal(w(numberHead("□", { useInstWidth: true })), 1650)
    assert.equal(w({ ...LOOK, useInstWidth: true, ch: "•" }), 1650)
  })
  it("거리 %는 머리 글자 크기의 % 이고 보정이 커도 폭은 0 아래로 내려가지 않는다", () => {
    const h = (over: Partial<HeadLook>) => ({ ...LOOK, ch: "○", cells: 2, ...over })
    assert.equal(paraHeadWidth(h({ offset: 30 }), char(1500)).w, 1950)
    assert.equal(paraHeadWidth(h({ offset: 0, widthAdjust: -3000 }), char(1000)).w, 0)
    assert.deepEqual([undefined, "CENTER", "RIGHT"].map(align => paraHeadWidth(h({ widthAdjust: 3000, align: align as HeadLook["align"] }), char(1000)).at), [0, 1500, 3000])
  })
  it("첫 줄과 다음 줄의 시작 자리", () => {
    const auto = { ...LOOK, ch: "○" }, manual = { ...auto, autoIndent: false }
    assert.deepEqual([0, 1000, 2000, -1200].map(i => lineLeads(i, 42000, auto, 1500)), [{ first: 1500, cont: 1500 }, { first: 1500, cont: 500 }, { first: 2000, cont: 0 }, { first: 1500, cont: 2700 }])
    assert.deepEqual([0, 1000, -1200].map(i => lineLeads(i, 42000, manual, 1500)), [{ first: 1500, cont: 0 }, { first: 2500, cont: 0 }, { first: 1500, cont: 1200 }])
    assert.deepEqual([700, -700].map(i => lineLeads(i, 42000, undefined, 0)), [{ first: 700, cont: 0 }, { first: 0, cont: 700 }])
  })
  it("들여쓰기나 내어쓰기를 빼고 1440 이 안 남는 줄에는 두지 않는다", () => {
    const W = 45356, none = { first: 0, cont: 0 }
    assert.deepEqual([43106, 43916, 43917, 44306, W, 51110].map(i => lineLeads(i, W, undefined, 0)), [{ first: 43106, cont: 0 }, { first: 43916, cont: 0 }, none, none, none, none])
    assert.deepEqual([-43916, -43917, -51110].map(i => lineLeads(i, W, undefined, 0)), [{ first: 0, cont: 43916 }, none, none])
    assert.deepEqual(lineLeads(-43917, W, { ...LOOK, ch: "○" }, 1500), { first: 1500, cont: 1500 })
    // 한컴 저장본: 줄 폭 2492 에 들여쓰기 1000 은 두고, 줄 폭 1440 에 들여쓰기 16 은 두지 않는다
    assert.deepEqual([lineLeads(1000, 2492, undefined, 0), lineLeads(16, 1440, undefined, 0)], [{ first: 1000, cont: 0 }, none])
  })
})

describe("개요 번호", () => {
  const paraHead = (level: number, text: string, format = "DIGIT") => `<hh:paraHead start="1" level="${level}" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="${format}" charPrIDRef="4294967295">${text}</hh:paraHead>`
  const head = `<hh:head ${NS}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface><hh:fontface lang="LATIN"><hh:font id="0" face="함초롬바탕" type="TTF"/></hh:fontface></hh:fontfaces><hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
    `<hh:numberings><hh:numbering id="1">${paraHead(1, "^1.")}${paraHead(2, "^2)", "HANGUL_SYLLABLE")}</hh:numbering><hh:numbering id="2">${paraHead(1, "제^1장", "ROMAN_CAPITAL")}</hh:numbering><hh:numbering id="3">${paraHead(1, "")}</hh:numbering></hh:numberings>` +
    `<hh:paraProperties>${[0, 1, 2].map(l => `<hh:paraPr id="${l}"><hh:align horizontal="LEFT"/><hh:heading type="OUTLINE" idRef="0" level="${l}"/><hh:breakSetting breakNonLatinWord="BREAK_WORD"/></hh:paraPr>`).join("")}</hh:paraProperties></hh:head>`
  async function texts(outline: string, levels: number[]) {
    const p = (pr: number, i: number) => `<hp:p paraPrIDRef="${pr}"><hp:run charPrIDRef="0">${i ? "" : `<hp:secPr${outline}><hp:pagePr width="30000" height="60000"><hp:margin left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr>`}<hp:t>제목${i}</hp:t></hp:run></hp:p>`
    const z = new JSZip()
    z.file("Contents/header.xml", head); z.file("Contents/section0.xml", `<hs:sec ${NS}>${levels.map(p).join("")}</hs:sec>`)
    const { svg } = await renderHwpxToSvg(await z.generateAsync({ type: "uint8array" }), { reflow: true })
    return Array.from(createXmlParser().parseFromString(svg, "image/svg+xml").getElementsByTagName("text"), t => [t.textContent ?? "", Number(t.getAttribute("x"))] as const)
  }
  it("구역이 가리키는 정의로 번호를 그리고 글을 그 폭만큼 들인다", async () => {
    const got = await texts(' outlineShapeIDRef="2"', [0, 0])
    assert.deepEqual(got.map(t => t[0]), ["제I장", "제목0", "제II장", "제목1"])
    assert.deepEqual(got.map(t => t[1]), [10, 40, 10, 40]) // 10pt 머리: 전각 2 + 번호 0.5em + 거리 0.5em = 30pt. 번호 길이와 상관없다
  })
  it("번호 형식이 빈 개요도 본문과의 거리만큼 들인다", async () => {
    // rhwp issue3460 한컴 2024 PDF: 거리 50% 인 15pt 개요 문단이 왼쪽 여백에서 7.5pt 더 들어가 시작한다
    assert.deepEqual(await texts(' outlineShapeIDRef="3"', [0, 0]), [["제목0", 15], ["제목1", 15]])
  })
  it("구역에 정의가 없으면 1번 정의고, 정의에 없는 수준은 머리 없이 그린다", async () => {
    const got = await texts("", [0, 1, 1, 0, 1, 2])
    assert.deepEqual(got.map(t => t[0]), ["1.", "제목0", "가)", "제목1", "나)", "제목2", "2.", "제목3", "가)", "제목4", "제목5"])
    assert.equal(got.at(-1)![1], 10)
  })
})
