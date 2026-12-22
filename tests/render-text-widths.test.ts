/**
 * 쪽 그림의 글자 자리: 그리기와 래스터(fitTextLength)가 같은 폭표를 쓰는지, 폭이 다른 글자가 토막 폭 맞춤을 흔들지 않는지.
 * 값은 rhwp issue10455 cheonan-waste-plan-full-252p 24~27쪽의 한컴 2020 PDF 와 견준 것이다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { DEFAULT_CHAR, hwpFaceToCssStack, type RenderCharStyle } from "../src/render/head-styles.js"
import { drawnWidth, glyphWidth } from "../src/render/reflow-glyph.js"
import { NO_SPREAD, partAttrs, textParts, type TextPart } from "../src/render/text-run.js"
import { faceClassForRaster, faceClassForReflow, measureTextWidth } from "../src/hwpx/text-metrics.js"
import { fitTextLength } from "../src/render/rasterize.js"
import { renderHwpxPages } from "../src/render/svg-render.js"

const style = (face: string, more: Partial<RenderCharStyle> = {}): RenderCharStyle => ({ ...DEFAULT_CHAR, face, fontFamily: hwpFaceToCssStack(face), height: 1000, ...more })
const esc = (s: string): string => s
const attrsOf = (p: TextPart, st: RenderCharStyle): string => partAttrs(p, 1000, 5000, st, NO_SPREAD, esc).attrs.join(" ")
const num = (attrs: string, name: string): number | undefined => { const m = new RegExp(`(?:^| )${name}="(-?[\\d.]+)"`).exec(attrs); return m ? Number(m[1]) : undefined }
/** 토막을 래스터 글로 바꿨을 때 글자마다의 x(pt). 배율이 걸린 글은 배율 뒤 자리 */
const rasterXs = (p: TextPart, st: RenderCharStyle): number[] => {
  const out = fitTextLength(`<text ${attrsOf(p, st)}>${p.text}</text>`), m = /matrix\(([\d.]+) 0 0 1 (-?[\d.]+) 0\)/.exec(out)
  return [...out.matchAll(/<tspan x="(-?[\d.]+)"/g)].map(t => m ? Number(t[1]) * Number(m[1]) + Number(m[2]) : Number(t[1]))
}
const near = (a: number, b: number, tol: number, what = ""): void => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} ≈ ${b}`)

describe("render: 폭표 없는 글꼴의 글자 자리", () => {
  const st = style("가는둥근제목체")
  it("글꼴이 없으면 한컴이 한컴바탕으로 찍은 폭으로 놓는다. 따옴표가 전각 자리를 차지해 둘레 글자가 눌렸다", () => {
    const em = (ch: string): number => drawnWidth(ch, st).w / 1000
    for (const [ch, want] of [["‘", 0.27], ["’", 0.27], [",", 0.291], ["(", 0.5], [")", 0.5], ["2", 0.583], ["~", 0.79], ["-", 0.833], ["기", 1], [" ", 0.5]] as const) near(em(ch), want, 0.004, ch)
  })
  it("다시 짜기가 쓰는 폭은 그대로다", () => {
    assert.equal(glyphWidth("‘", st).w, 1000)
    assert.equal(glyphWidth("2", st).w, 552)
  })
  it("래스터 폭표도 같은 폭이라 토막 안 글자 자리가 조판 자리와 같다", () => {
    assert.equal(faceClassForRaster("가는둥근제목체"), "font:한컴바탕")
    assert.equal(faceClassForReflow("가는둥근제목체"), "cjk")
    for (const s of [st, style("가는둥근제목체", { ratio: 90, spacing: -5 })]) {
      const parts = textParts("‘기본구상’, 2", s)
      assert.equal(parts.length, 1)
      const xs = rasterXs(parts[0], s)
      let at = 10
      for (const [i, ch] of [...parts[0].text].entries()) { near(xs[i], at, 0.08, `${s.ratio}% ${ch}`); at += drawnWidth(ch, s).w / 100 }
    }
  })
  it("영문 이름으로 적힌 글꼴도 제 폭표로 놓는다", () => {
    const en = style("Malgun Gothic")
    near(drawnWidth("·", en).w, 219, 4)
    near(drawnWidth("8", en).w, 551, 4)
    assert.equal(drawnWidth("8", en).w, measured("8", "Malgun Gothic"))
  })
})
const measured = (ch: string, face: string): number => 4 * Math.round(measureTextWidth(ch, 1000, 100, { faceClass: faceClassForRaster(face) }) / 4)

describe("render: 글자 하나짜리 토막", () => {
  it("장평이 걸린 글자 하나는 자간을 뺀 제 폭에 맞춘다. 자간까지 뺀 폭이면 눌려 안 보였다", () => {
    const st = style("바탕", { ratio: 90, latin: { face: "돋움", ratio: 90, spacing: -40, rel: 100, fontFamily: hwpFaceToCssStack("돋움") } })
    const a = textParts("가A나", st)[1], at = attrsOf(a, st)
    assert.equal(a.text, "A")
    assert.ok(a.w < a.base * 0.7, "자간이 폭을 줄인다")
    near(num(at, "textLength")!, a.base / 100, 0.01)
    assert.equal(num(at, "letter-spacing"), undefined)
    const k = /matrix\(([\d.]+) /.exec(fitTextLength(`<text ${at}>A</text>`))!
    near(Number(k[1]), 0.9, 0.01, "래스터 배율")
  })
  it("글자 둘 이상은 자간까지 넣어 맞추고 배율은 장평 그대로다", () => {
    const st = style("바탕", { ratio: 90, spacing: -20 }), [p] = textParts("가나", st), at = attrsOf(p, st)
    near(num(at, "textLength")!, p.w / 100, 0.01)
    assert.ok(num(at, "letter-spacing")! < 0)
    near(Number(/matrix\(([\d.]+) /.exec(fitTextLength(`<text ${at}>가나</text>`))![1]), 0.9, 0.01)
  })
})

describe("render: 대체 글꼴로 찍는 문장부호", () => {
  it("가운뎃점 U+2024·U+2027 은 제 칸 가운데에 제 모양으로 찍는다. 한양신명조의 1em 칸에 맞춰 3.3배로 늘였다", () => {
    for (const [ratio, cp] of [[100, "․"], [98, "․"], [90, "‧"]] as const) {
      const st = style("한양신명조", { ratio, hft: true }), parts = textParts(`가${cp}${cp}나`, st)
      assert.deepEqual(parts.map(p => p.text), ["가", "·", "·", "나"])
      const at = attrsOf(parts[1], st)
      assert.equal(num(at, "textLength"), undefined)
      assert.match(at, /text-anchor="middle"/)
      assert.match(at, /'Haansoft Batang'/)
      near(ratio === 100 ? num(at, "x")! : Number(/matrix\([\d.]+ 0 0 1 ([\d.]+) /.exec(at)![1]), 10 + parts[1].base / 200, 0.01)
    }
  })
  it("글꼴에 없는 문장부호의 대체 글꼴은 글꼴 갈래를 따른다(맑은 고딕은 함초롬돋움, 돋움은 한컴돋움)", () => {
    const family = (face: string, ch: string): string => attrsOf(textParts(ch, style(face))[0], style(face))
    assert.match(family("맑은 고딕", "∘"), /font-family="'HCR Dotum'/)
    assert.match(family("돋움", "‣"), /font-family="'Haansoft Dotum'/)
    assert.match(family("휴먼명조", "∘"), /font-family="'Haansoft Batang'/)
    assert.match(family("함초롬바탕", "‧"), /font-family="'HCR Batang'/)
  })
})

describe("render: 저장 판에 따라 폭이 다른 글자", () => {
  it("2024 이전 판의 명조 가운뎃점(0.5em)은 지금 글꼴(1em)과 폭이 달라 제 칸 가운데에 따로 찍는다", () => {
    const old = style("명조", { before2024: true, hft: true }), now = style("명조", { hft: true })
    assert.deepEqual(textParts("가·나", old).map(p => p.text), ["가", "·", "나"])
    const dot = textParts("가·나", old)[1]
    assert.equal(dot.base, 500)
    assert.match(attrsOf(dot, old), /text-anchor="middle"/)
    assert.deepEqual(textParts("가·나", now).map(p => p.text), ["가·나"])
  })
  it("폭이 거의 같은 글자는 토막을 나누지 않는다", () => {
    const old = style("휴먼명조", { before2024: true })
    assert.deepEqual(textParts("가ㆍ나□다…라", old).map(p => p.text), ["가ㆍ나□다…라"])
  })
  it("Batang 은 2024 판 문서도 바탕 폭으로 그린다. 다시 짜기는 한컴바탕 폭 그대로다", () => {
    const st = style("Batang")
    for (const [ch, want] of [["(", 0.377], [")", 0.377], ["1", 0.596]] as const) near(drawnWidth(ch, st).w / 1000, want, 0.004, ch)
    assert.equal(glyphWidth("(", st).w, 500)
  })
  it("진하게 HFT 의 굵은 폭표와 폭이 크게 다른 글자(HCI Poppy \"/\")는 제 칸 앞에서 제 폭으로 찍는다", () => {
    const st = style("HCI Poppy", { bold: true, hft: true }), parts = textParts("a/b", st)
    assert.deepEqual(parts.map(p => p.text), ["a", "/", "b"])
    const at = attrsOf(parts[1], st)
    assert.equal(num(at, "x"), 10)
    assert.doesNotMatch(at, /textLength|text-anchor/)
    assert.deepEqual(textParts("a/b", style("HCI Poppy", { hft: true })).map(p => p.text), ["a/b"])
  })
})

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const LANGS = ["hangul", "latin", "hanja", "japanese", "other", "symbol", "user"]
const all = (v: number): string => LANGS.map(l => `${l}="${v}"`).join(" ")
const seg = (textpos: number, vertpos: number, w: number): string => `<hp:lineseg textpos="${textpos}" vertpos="${vertpos}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${w}"/>`
/** 한 문단짜리 쪽: 바탕 10pt, 본문 왼쪽 끝 10pt */
async function page(t: string, segs: string, align: string, o: { squeeze?: "칸" | "문단" } = {}): Promise<string> {
  const head = `<hh:head ${ns}><hh:fontfaces>${LANGS.map(l => `<hh:fontface lang="${l.toUpperCase()}"><hh:font id="0" face="바탕" type="TTF"/></hh:fontface>`).join("")}</hh:fontfaces><hh:borderFills><hh:borderFill id="1"/></hh:borderFills>` +
    `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef ${all(0)}/><hh:ratio ${all(100)}/><hh:spacing ${all(0)}/><hh:relSz ${all(100)}/><hh:offset ${all(0)}/></hh:charPr></hh:charProperties>` +
    `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr><hh:paraPr id="1"><hh:align horizontal="${align}"/>${o.squeeze === "문단" ? '<hh:breakSetting lineWrap="SQUEEZE"/>' : ""}</hh:paraPr></hh:paraProperties></hh:head>`
  const para = (runs: string, lines: string, id: number): string => `<hp:p paraPrIDRef="${id}">${runs}<hp:linesegarray>${lines}</hp:linesegarray></hp:p>`
  const body = `<hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>`
  const tbl = `<hp:tbl rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1"><hp:sz width="38000" height="4000"/><hp:pos treatAsChar="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="0" right="0" top="0" bottom="0"/>` +
    `<hp:tr><hp:tc borderFillIDRef="1"><hp:subList lineWrap="${o.squeeze === "칸" ? "SQUEEZE" : "BREAK"}" vertAlign="TOP">${para(body, segs, 1)}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="38000" height="4000"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
  const sec = `<hs:sec ${ns}>${para(`<hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr>${tbl}</hp:run>`, '<hp:lineseg textpos="0" vertpos="0" vertsize="4000" textheight="4000" baseline="3400" spacing="600" horzpos="0" horzsize="38000"/>', 0)}</hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? ""
}
const texts = async (...a: Parameters<typeof page>): Promise<{ text: string; x: number; attrs: string }[]> =>
  [...(await page(...a)).matchAll(/<text ([^>]*)>([^<]*)<\/text>/g)].map(m => ({ text: m[2], x: num(m[1], "x")!, attrs: m[1] }))
const found = (list: { text: string; x: number; attrs: string }[], text: string): { x: number; attrs: string } => { const t = list.find(o => o.text === text); assert.ok(t, `글 "${text}": ${list.map(o => o.text).join("|")}`); return t }

describe("render: 줄 앞 빈칸과 오른쪽 탭", () => {
  it("늘인 줄의 앞 빈칸은 제 폭이고 글이 거기서 시작한다. 한 토막이면 늘인 몫이 앞 빈칸에도 걸려 앞 글자가 밀렸다", async () => {
    const list = await texts(" 가 나 다라마바", seg(0, 0, 9000) + seg(6, 1600, 9000), "JUSTIFY"), t = found(list, "가 나 다")
    near(t.x, 15, 0.01)
    // 90 − (빈칸 5 + 글 40) = 45 를 빈칸 둘에 나눈다
    near(num(t.attrs, "word-spacing")!, 22.5, 0.01)
  })
  it("넘친 줄도 앞 빈칸은 제 폭 그대로다. 한 줄로 입력하는 칸·문단은 앞 빈칸도 20% 까지 함께 줄인다", async () => {
    // 자연 폭 5 + 10 + 5 + 30 = 50pt 를 49pt 에: 앞 빈칸을 빼면 뒤 빈칸이 1pt, 함께면 둘이 0.5pt 씩 준다
    for (const [squeeze, text, x, ws] of [[undefined, "가 나다라", 15, -1], ["칸", " 가 나다라", 10, -0.5], ["문단", " 가 나다라", 10, -0.5]] as const) {
      const t = found(await texts(" 가 나다라", seg(0, 0, 4900), "LEFT", { squeeze }), text)
      near(t.x, x, 0.01, squeeze ?? "보통 칸")
      near(num(t.attrs, "word-spacing")!, ws, 0.01, squeeze ?? "보통 칸")
    }
  })
  // "제목" 20pt, 줄 끝 390pt, 숫자 하나 5.96pt
  const digit = drawnWidth("2", style("바탕")).w / 100, tab = (w: number, after: string): string => `제목<hp:tab width="${w}" leader="3" type="2"/>${after}`
  const line = (w: number, after: string): ReturnType<typeof texts> => texts(tab(w, after), seg(0, 0, 38000), "LEFT")
  it("오른쪽 탭은 저장 폭 그대로다. 조금 넘친 뒤 글은 줄 끝까지 눌린다(한컴 PDF 차례 1,073줄)", async () => {
    near(found(await line(30000, "217"), "217").x, 330, 0.01)
    // 14pt 자리에 17.9pt: 줄인 몫은 글자 사이 둘에만 든다(textLength 는 끝 글자 뒤 몫까지)
    const t = found(await line(34600, "217"), "217")
    near(t.x, 376, 0.01)
    near(num(t.attrs, "textLength")! - num(t.attrs, "letter-spacing")!, 14, 0.02)
  })
  it("저장 폭 뒤에 글이 4분의 3도 못 들어가면 줄 끝에 맞춘다. 두 자리 쪽 번호가 겹쳐 읽을 수 없었다", async () => {
    for (const w of [35200, 36500]) {
      const t = found(await line(w, "217"), "217")
      near(t.x + 3 * digit, 390, 0.01)
      near(num(t.attrs, "textLength")!, 3 * digit, 0.01)
    }
  })
  it("쪽 번호가 든 줄은 번호 자릿수가 저장 때와 달라도 뒤 글이 줄 끝에서 끝난다. 줄 가운데 선 탭은 그대로다", async () => {
    const field = '번</hp:t></hp:run><hp:run charPrIDRef="0"><hp:ctrl><hp:autoNum num="1" numType="PAGE"><hp:autoNumFormat type="DIGIT"/></hp:autoNum></hp:ctrl></hp:run><hp:run charPrIDRef="0"><hp:t>'
    const room = 36000 - 1000 - 100 * digit
    for (const d of [-200 * digit, -100 * digit, 0, 100 * digit]) near(found(await line(Math.round(room + d), field), "번").x + 10 + digit, 390, 0.02, `${d}`)
    near(found(await line(20000, field), "번").x, 230, 0.01)
  })
  it("뒤 글이 다음 줄로 넘어간 오른쪽 탭은 저장 폭만큼 채운다", async () => {
    // 실선 채움은 탭 끝(10 + 20 + 370)에서 1/4 글자 앞까지다
    const svg = await page(tab(37000, "40").replace('leader="3"', 'leader="1"'), seg(0, 0, 38000) + seg(10, 1600, 38000), "LEFT")
    assert.match(svg, /<line [^>]*x2="397.5"/)
  })
})
