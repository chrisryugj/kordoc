/**
 * 쪽 그림의 글자 자리: 그리기와 래스터(fitTextLength)가 같은 폭표를 쓰는지, 폭이 다른 글자가 토막 폭 맞춤을 흔들지 않는지.
 * 값은 rhwp issue10455 cheonan-waste-plan-full-252p 24~27쪽의 한컴 2020 PDF 와 견준 것이다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { DEFAULT_CHAR, hwpFaceToCssStack, parseRenderStyles, type RenderCharStyle } from "../src/render/head-styles.js"
import { drawnWidth, glyphWidth } from "../src/render/reflow-glyph.js"
import { NO_SPREAD, partAttrs, textParts, type RunSpread, type TextPart } from "../src/render/text-run.js"
import { faceClassForRaster, faceClassForReflow, firstFamily, fontBlankEm, fontSpaceOf, measureTextWidth } from "../src/hwpx/text-metrics.js"
import { fitTextLength, strokeSyntheticBold } from "../src/render/rasterize.js"
import { renderHwpxPages } from "../src/render/svg-render.js"

const style = (face: string, more: Partial<RenderCharStyle> = {}): RenderCharStyle => ({ ...DEFAULT_CHAR, face, fontFamily: hwpFaceToCssStack(face), height: 1000, ...more })
const esc = (s: string): string => s
const attrsOf = (p: TextPart, st: RenderCharStyle, sp: RunSpread = NO_SPREAD): string => partAttrs(p, 1000, 5000, st, sp, esc).attrs.join(" ")
const num = (attrs: string, name: string): number | undefined => { const m = new RegExp(`(?:^| )${name}="(-?[\\d.]+)"`).exec(attrs); return m ? Number(m[1]) : undefined }
/** transform 의 가로 배율과 옮김(matrix)을 안쪽부터 건 x */
const placed = (svg: string, x: number): number => [...svg.matchAll(/matrix\(([\d.]+) 0 0 1 (-?[\d.]+) -?[\d.]+\)/g)].reverse().reduce((v, m) => v * Number(m[1]) + Number(m[2]), x)
/** 글자마다 제 칸 가운데를 적은 토막(x 목록)이면 글자마다의 왼쪽 x(pt): 가운데에서 글꼴의 제 폭 절반을 뺀 자리다 */
const listXs = (p: TextPart, st: RenderCharStyle, at: string): number[] | undefined => {
  const xs = /(?:^| )x="([^"]* [^"]*)"/.exec(at)?.[1].split(" ").map(Number)
  if (!xs) return undefined
  assert.match(at, / text-anchor="middle"/)
  assert.doesNotMatch(at, /textLength|-spacing|data-/)
  const size = num(at, "font-size")!, faceClass = faceClassForRaster((p.lang ?? st).face)
  return [...p.text].map((ch, i) => placed(at, xs[i] - measureTextWidth(ch, 1000, 100, { faceClass }) * size / 2000))
}
/** 토막을 래스터 글로 바꿨을 때 글자마다의 x(pt). 배율이 걸린 글은 배율 뒤 자리 */
const rasterXs = (p: TextPart, st: RenderCharStyle, sp: RunSpread = NO_SPREAD): number[] => {
  const at = attrsOf(p, st, sp), out = fitTextLength(`<text ${at}>${p.text}</text>`), list = listXs(p, st, at)
  if (list) {
    assert.equal([...out.matchAll(/<tspan x="(-?[\d.]+)"/g)].map(t => t[1]).join(" "), /(?:^| )x="([^"]*)"/.exec(at)![1])
    return list
  }
  return [...out.matchAll(/<tspan x="(-?[\d.]+)"/g)].map(t => placed(out, Number(t[1])))
}
/** 브라우저가 같은 토막을 놓는 글자마다의 x(pt): 글꼴의 제 폭에 letter-spacing 을, 빈칸과 U+00A0 에는 word-spacing 도 더한다. textLength 와의 차이는
 *  spacing 이면 글자 사이(n − 1)에 똑같이 나누고 spacingAndGlyphs 면 전체에 배율을 건다(Chromium 151·WebKit 26.5 에 그려 잰 규칙) */
const browserXs = (p: TextPart, st: RenderCharStyle, sp: RunSpread = NO_SPREAD): number[] => {
  const list = listXs(p, st, attrsOf(p, st, sp))
  if (list) return list
  const at = attrsOf(p, st, sp), size = num(at, "font-size")!, len = num(at, "textLength"), ls = num(at, "letter-spacing") ?? 0, ws = num(at, "word-spacing") ?? 0
  const face = firstFamily(/font-family="([^"]*)"/.exec(at)![1]), faceClass = faceClassForRaster(/data-face="([^"]*)"/.exec(at)?.[1] ?? face)
  const adv =[...p.text].map(ch => ls + (/[ \u00a0]/.test(ch) ? fontBlankEm(face) * size / 1000 + ws : measureTextWidth(ch, 1000, 100, { faceClass }) * size / 1000))
  const nat = adv.reduce((a, b) => a + b, 0), glyphs = at.includes("spacingAndGlyphs")
  const k = len !== undefined && glyphs ? len / nat : 1, more = len !== undefined && !glyphs ? (len - nat) / (adv.length - 1) : 0
  // 간격만 맞출 때 끝 글자 뒤 letter-spacing 을 Chromium 은 글 폭에 넣고 WebKit 은 뺀다
  if (!glyphs) assert.equal(ls, 0, `간격만 맞추는 글에 letter-spacing (${at})`)
  let x = num(at, "x")!
  return adv.map(a => { const r = placed(at, x); x += (a + more) * k; return r })
}
const near = (a: number, b: number, tol: number, what = ""): void => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} ≈ ${b}`)

describe("render: 폭표 없는 글꼴의 글자 자리", () => {
  const st = style("가는둥근제목체")
  it("글꼴이 없으면 한컴이 한컴바탕으로 찍은 폭으로 놓는다. 따옴표가 전각 자리를 차지해 둘레 글자가 눌렸다", () => {
    const em = (ch: string): number => drawnWidth(ch, st).w / 1000
    for (const [ch, want] of [["‘", 0.27], ["’", 0.27], [",", 0.291], ["(", 0.5], [")", 0.5], ["2", 0.583], ["~", 0.79], ["-", 0.833], ["기", 1], [" ", 0.5]] as const) near(em(ch), want, 0.004, ch)
  })
  it("다시 짤 때도 같은 폭이다. 그 글꼴이 없던 PC 의 저장된 줄이 모두 맞는다(rhwp online-search-rfp·research-536·prism-1351000-202000035)", () => {
    for (const face of ["문체부 바탕체", "문체부 돋음체", "-윤명조120", "산돌명조 L", "-소망M"]) {
      const s = style(face)
      for (const [ch, want] of [["‘", 268], ["(", 500], ["2", 584], ["-", 832], ["기", 1000]] as const) assert.deepEqual([glyphWidth(ch, s).w, drawnWidth(ch, s).w], [want, want], `${face} ${ch}`)
    }
  })
  it("가는둥근제목체는 다시 짤 때만 가는각진제목체의 폭이다. 그 글꼴로 저장된 줄은 한글이 0.8em 이고, 글꼴이 없는 PC 의 PDF 는 1em 이다(rhwp cheonan-waste-plan)", () => {
    assert.deepEqual(["기", "2", "("].map(ch => glyphWidth(ch, st).w), [800, 580, 400])
  })
  it("나눔명조·나눔스퀘어·Pretendard 는 다시 짤 때 글꼴 파일의 폭이다(저장된 줄: 21761835 의 118문단, rhwp title-table-after-empty-paragraph·issue-986-receipt)", () => {
    const chs = [..."가1A(·“○ "]
    for (const [names, want] of [["나눔명조|나눔명조 ExtraBold|NanumMyeongjo", [950, 537, 727, 365, 289, 440, 950, 300]],
      ["나눔스퀘어|나눔스퀘어 Bold|나눔스퀘어 ExtraBold", [910, 600, 658, 313, 421, 350, 910, 250]], ["Pretendard|Pretendard Medium", [864, 438, 646, 341, 254, 439, 871, 251]]] as const) {
      for (const face of names.split("|")) {
        const s = style(face, { fontSpace: true })
        chs.forEach((ch, i) => near(glyphWidth(ch, s).w, want[i], 4, `${face} ${ch}`))
        // 한컴 PDF 는 모두 그 글꼴이 없는 PC 의 것이라 한컴바탕 폭으로 찍혔다
        assert.deepEqual(chs.map(ch => drawnWidth(ch, s).w), chs.map(ch => drawnWidth(ch, style("한컴바탕", { fontSpace: true })).w), face)
        assert.equal(fontBlankEm(face), 1000 / 3, face)
      }
    }
    assert.equal(glyphWidth("가", style("NanumGothic")).w, glyphWidth("가", style("나눔고딕")).w)
  })
  it("래스터 폭표도 같은 폭이라 토막 안 글자 자리가 조판 자리와 같다", () => {
    assert.equal(faceClassForRaster("가는둥근제목체"), "font:한컴바탕")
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

describe("render: 영문 이름으로 적힌 글꼴과 폭표가 없던 글꼴", () => {
  const em = (face: string, ch: string): number => measureTextWidth(ch, 1000, 100, { faceClass: faceClassForReflow(face) })
  const SAME = [["Malgun Gothic", "맑은 고딕"], ["BatangChe", "바탕체"], ["DotumChe", "돋움체"], ["GulimChe", "굴림체"], ["Gungsuh", "궁서"], ["GungsuhChe", "궁서체"], ["HYHeadLine M", "HY헤드라인M"],
    ["HYGothic-Extra", "HY견고딕"], ["HYGothic-Medium", "HY중고딕"], ["HYMyeongJo-Extra", "HY견명조"], ["New Gulim", "굴림"], ["새굴림", "굴림"]] as const
  it("같은 글꼴의 영문 이름은 다시 짜기도 한글 이름의 폭표로 잰다", () => {
    for (const [en, ko] of SAME) {
      assert.notEqual(faceClassForReflow(ko), "font:한컴바탕", ko)
      assert.equal(faceClassForReflow(en), faceClassForReflow(ko), en)
      assert.equal(faceClassForRaster(en), faceClassForReflow(ko), en)
    }
    // 영문 이름으로 따로 맞춘 표는 그대로다
    for (const face of ["Batang", "Dotum", "Gulim", "HYSinMyeongJo-Medium"]) assert.equal(faceClassForReflow(face), `font:${face}`)
  })
  it("영문 이름으로 적힌 한양 HFT 글꼴은 대체 글꼴 칸의 한글 이름이다(rhwp issue10520 의 HY Junggothic)", () => {
    const st = (type: string): RenderCharStyle => parseRenderStyles(`<hh:head ${ns}><hh:fontfaces>${LANGS.map(l => `<hh:fontface lang="${l.toUpperCase()}"><hh:font id="0" face="HY Junggothic" type="${type}"><hh:substFont face="한양중고딕" type="HFT"/></hh:font></hh:fontface>`).join("")}</hh:fontfaces>` +
      `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef ${all(0)}/></hh:charPr></hh:charProperties></hh:head>`).charPr.get("0")!
    assert.deepEqual([st("HFT").face, st("HFT").hft, st("TTF").face], ["한양중고딕", true, "HY Junggothic"])
    assert.equal(glyphWidth("․", st("HFT")).w, 1000)
  })
  it("한컴·윈도우에 없는 글꼴에 대체 글꼴이 적혀 있으면 그 글꼴이 없는 PC 에서 짠 줄이라 대체 글꼴로 잰다(rhwp cheongju-taxi-report-173p 의 378문단, prism-1351000-202000035)", () => {
    const st = (face: string, sub: string): RenderCharStyle => parseRenderStyles(`<hh:head ${ns}><hh:fontfaces>${LANGS.map(l => `<hh:fontface lang="${l.toUpperCase()}"><hh:font id="0" face="${face}" type="TTF">${sub && `<hh:substFont face="${sub}" type="TTF"/>`}</hh:font></hh:fontface>`).join("")}</hh:fontfaces>` +
      `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef ${all(0)}/></hh:charPr></hh:charProperties></hh:head>`).charPr.get("0")!
    for (const [face, own] of [["가는둥근제목체", 800], ["나눔명조", 952]] as const) {
      assert.deepEqual([st(face, "한컴바탕").face, st(face, "").face], ["한컴바탕", face])
      assert.deepEqual([glyphWidth("기", st(face, "한컴바탕")).w, glyphWidth("기", st(face, "")).w], [1000, own], face)
    }
    assert.equal(st("하이텔울릉도제목체", "HCR Batang").face, "HCR Batang")
    // 그 글꼴이 있는 PC 도 대체 글꼴을 적는다: 이 글꼴들의 저장된 줄은 제 폭이라야 맞는다
    for (const face of ["휴먼명조", "나눔고딕", "Pretendard"]) assert.equal(st(face, "한컴바탕").face, face)
  })
  it("같은 이름의 HFT 가 대체로 적힌 TTF 글꼴의 진하게 글자는 찍을 때만 HFT 폭이다(보도자료 156776048 3쪽 한컴 PDF 의 휴먼명조 1.05em)", () => {
    const st = (face: string, type: string, sub = "", subType = "HFT", bold = "<hh:bold/>"): RenderCharStyle => parseRenderStyles(`<hh:head ${ns}><hh:fontfaces>${LANGS.map(l => `<hh:fontface lang="${l.toUpperCase()}"><hh:font id="0" face="${face}" type="${type}">${sub && `<hh:substFont face="${sub}" type="${subType}"/>`}</hh:font></hh:fontface>`).join("")}</hh:fontfaces>` +
      `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef ${all(0)}/>${bold}</hh:charPr></hh:charProperties></hh:head>`).charPr.get("0")!
    const TEXT = "가나1b※", widths = (s: RenderCharStyle, of: typeof drawnWidth): number[] => [...TEXT].map(ch => of(ch, s).w), xs = (s: RenderCharStyle): number[] => textParts("가1나.다", s).flatMap(p => rasterXs(p, s))
    for (const face of ["휴먼명조", "휴먼고딕", "HCI Poppy"]) {
      const hft = st(face, "HFT"), ttf = st(face, "TTF"), same = st(face, "TTF", face)
      assert.notDeepEqual(widths(hft, drawnWidth), widths(ttf, drawnWidth), face)
      assert.deepEqual([widths(same, drawnWidth), xs(same)], [widths(hft, drawnWidth), xs(hft)], face)
      // 저장된 줄은 TTF 가 있는 PC 에서 짠 것이 섞여 있다: 다시 짜는 폭은 그대로
      assert.deepEqual(widths(same, glyphWidth), widths(ttf, glyphWidth), face)
      // 다른 글꼴이나 TTF 가 대체로 적힌 항목은 그 글꼴이 있는 PC 도 적는다. 보통 굵기는 두 글꼴의 폭이 같다
      for (const s of [st(face, "TTF", "한양신명조"), st(face, "TTF", face, "TTF")]) assert.deepEqual(widths(s, drawnWidth), widths(ttf, drawnWidth), face)
      assert.deepEqual(widths(st(face, "TTF", face, "HFT", ""), drawnWidth), widths(st(face, "TTF", "", "", ""), drawnWidth), face)
    }
    // 언어 칸마다 제 글꼴 항목대로다: 한글·영문은 그런 TTF, 한자는 HFT, 기호는 대체 글꼴이 없는 TTF
    const entry = (id: number, face: string, type: string, sub = false): string => `<hh:font id="${id}" face="${face}" type="${type}">${sub ? `<hh:substFont face="${face}" type="HFT"/>` : ""}</hh:font>`
    const mixed = parseRenderStyles(`<hh:head ${ns}><hh:fontfaces>${LANGS.map(l => `<hh:fontface lang="${l.toUpperCase()}">${entry(0, "휴먼명조", "TTF", true)}${entry(1, "휴먼명조", "TTF")}${entry(2, "휴먼명조", "HFT")}${entry(3, "HCI Poppy", "TTF", true)}</hh:fontface>`).join("")}</hh:fontfaces>` +
      `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef ${all(1).replace('hangul="1" latin="1" hanja="1"', 'hangul="0" latin="3" hanja="2"')}/><hh:bold/></hh:charPr></hh:charProperties></hh:head>`).charPr.get("0")!
    for (const [ch, face, drawnWide, laidWide] of [["가", "휴먼명조", true, false], ["b", "HCI Poppy", true, false], ["漢", "휴먼명조", true, true], ["※", "휴먼명조", false, false]] as const) {
      const plain = glyphWidth(ch, st(face, "TTF")).w
      assert.deepEqual([drawnWidth(ch, mixed).w > plain, glyphWidth(ch, mixed).w > plain], [drawnWide, laidWide], ch)
    }
  })
  it("HY 글꼴의 영문 이름은 한글 이름을 바로 뒤에 두고, 새굴림이 없으면 굴림으로 그린다", () => {
    for (const [en, ko] of SAME.filter(([en]) => /^HY/.test(en))) assert.ok(hwpFaceToCssStack(en).replace(/'/g, "").startsWith(`${en},${ko},`), hwpFaceToCssStack(en))
    for (const face of ["새굴림", "New Gulim"]) assert.match(hwpFaceToCssStack(face), /^'New Gulim','새굴림','Gulim','굴림',/)
  })
  it("제 글꼴로 찍힌 한컴 PDF 의 폭: 고정폭 영문 글꼴과 Arial Black", () => {
    for (const ch of "iMe.é") near(em("Courier New", ch), 600.1, 0.1, ch)
    for (const ch of "iW(\"") near(em("Lucida Console", ch), 602.5, 0.1, ch)
    for (const [ch, want] of [["A", 777], ["P", 722], ["a", 666], ["i", 333], ["t", 443], ["w", 943], ["5", 666], [" ", 500]] as const) near(em("Arial Black", ch), want, 1, ch)
    for (const [ch, want] of [["A", 719], ["0", 594], ["m", 884]] as const) near(em("Arial Rounded MT Bold", ch), want, 1, ch)
  })
  it("영문을 일부만 잰 글꼴의 나머지는 함초롬 폭이고 빈칸은 모르는 것으로 둔다. 영문이 반각인 HFT 는 반각이다", () => {
    assert.deepEqual([em("시스템", "%"), em("휴먼옛체", "A"), fontSpaceOf("시스템")], [830, 706, undefined])
    for (const face of ["고딕", "산세리프", "신명 태그래픽"]) for (const ch of "%Am") assert.equal(em(face, ch), 500, `${face} ${ch}`)
  })
  it("제 글꼴로 찍힌 한컴 PDF 의 폭: 휴먼·HY·한컴 글꼴", () => {
    for (const [face, ch, want] of [["휴먼엑스포", "0", 863], ["휴먼엑스포", ".", 203], ["휴먼엑스포", "가", 1000], ["HY수평선B", "2", 625], ["휴먼둥근헤드라인", "4", 714], ["휴먼옛체", "3", 535],
      ["한컴 윤고딕 760", "T", 644], ["한컴 솔잎 M", ".", 350], ["한컴 솔잎 M", "가", 900]] as const) assert.equal(em(face, ch), want, `${face} ${ch}`)
  })
  it("영문 글꼴의 로마자 부호·그리스 글자는 전각이 아니라 제 폭이다", () => {
    for (const [ch, want] of [["é", 443.8], ["§", 500], ["·", 333], ["×", 564], ["α", 523.9], ["&", 777.8], ["~", 541]] as const) near(em("Times New Roman", ch), want, 0.3, ch)
    for (const [ch, want] of [["ü", 556.2], ["§", 556.2], ["@", 1015.1], ["[", 277.8], ["β", 575.2]] as const) near(em("Arial", ch), want, 0.3, ch)
  })
  it("한컴바탕·바탕의 중괄호와 로마자 부호도 제 폭이다. 글꼴에 없는 ⁃ 는 한컴바탕 폭이다", () => {
    for (const [face, ch, want] of [["한컴바탕", "{", 583], ["한컴바탕", "`", 583], ["한컴바탕", "é", 541], ["한컴바탕", "§", 500], ["한컴바탕", "α", 540], ["바탕", "}", 500], ["바탕", "÷", 812.5], ["돋움", "▪", 375],
      ["함초롬바탕", "⦁", 970], ["함초롬바탕", "⁝", 291], ["휴먼명조", "⁃", 223], ["휴먼명조", "ᐧ", 575], ["휴먼명조", "‑", 360], ["한양중고딕", "∘", 1000]] as const) assert.equal(em(face, ch), want, `${face} ${ch}`)
  })
  it("표에 빠져 근사 폭으로 재던 글자도 한컴 PDF 의 폭이다", () => {
    for (const [face, ch, want] of [["한컴바탕", "#", 833], ["바탕", "≥", 812], ["바탕", "Ω", 716], ["돋움", ";", 339], ["돋움", "≥", 833], ["맑은 고딕", "【", 518], ["함초롬돋움", "∘", 970], ["함초롬돋움", "￭", 485],
      ["나눔고딕", "%", 1090], ["나눔고딕", "Y", 666], ["KoPub돋움체 Bold", ".", 300], ["궁서", "€", 708], ["궁서", "№", 959], ["Palatino Linotype", "“", 500], ["Palatino Linotype", "·", 250],
      ["한컴 고딕", "×", 800], ["한컴 윤고딕 240", "!", 408], ["HY그래픽", "%", 958], ["휴먼고딕", "W", 835], ["휴먼고딕", "=", 500]] as const) near(em(face, ch), want, 1, `${face} ${ch}`)
  })
  it("부호가 붙은 로마자는 밑글자의 폭이고, 글꼴에 없으면 한컴바탕 밑글자의 폭이다", () => {
    for (const [face, text, want] of [["함초롬바탕", "éöüş", 536 + 588 + 635 + 496], ["함초롬돋움", "ōø", 582 * 2], ["맑은 고딕", "éøú", 535.2 + 599.1 + 578.1], ["Times New Roman", "ė", 443.8], ["Arial", "ô", 556.2],
      ["한컴바탕", "ộậĐị", 541 + 500 + 708 + 291], ["바탕", "éäü", 541 + 500 + 541], ["휴먼명조", "ö", 541], ["HY중고딕", "é", 541], ["없는 글꼴", "é", 541]] as const) near([...text].reduce((a, ch) => a + em(face, ch), 0), want, 1, `${face} ${text}`)
    assert.equal(em("한컴바탕", "×"), em("한컴바탕", "÷")) // 글자가 아닌 부호는 그대로
  })
  it("저장된 줄 나눔이 가리키는 폭: 전각이나 반각으로 재던 부호", () => {
    for (const [face, ch, want] of [["HCI Poppy", "´", 376], ["한양견고딕", "‘", 300], ["한양견고딕", "’", 300], ["한양신명조", "￭", 1000], ["한양중고딕", "‣", 1000], ["휴먼고딕", "•", 464], ["휴먼명조", "․", 176],
      ["한컴바탕", "…", 830], ["한컴바탕", "․", 173]] as const) assert.equal(em(face, ch), want, `${face} ${ch}`)
  })
  it("글에 든 U+00A0 은 글꼴의 제 폭이다: 함초롬 0.3em, 맑은 고딕 0.35em, 바탕 0.5em. 컨트롤로 넣은 묶음 빈칸은 다른 빈칸과 같다", () => {
    const nb = String.fromCharCode(0xa0)
    for (const [face, want] of [["함초롬바탕", 300], ["함초롬돋움", 300], ["맑은 고딕", 352], ["바탕", 500], ["한양신명조", 500], ["휴먼명조", 500]] as const) {
      near(glyphWidth(nb, style(face)).w, want, 4, face)
      near(drawnWidth(nb, style(face)).w, want, 4, face)
      assert.equal(glyphWidth(" ", style(face)).w, 500, face)
    }
    // 영문 칸의 글자다: 글꼴·상대 크기·장평·자간을 모두 영문 칸 것으로 받는다
    const g = glyphWidth(nb, style("휴먼명조", { ratio: 90, latin: { face: "함초롬바탕", ratio: 80, spacing: -10, rel: 150, fontFamily: hwpFaceToCssStack("함초롬바탕") } }))
    near(g.w, 1500 * 0.3 * 0.8 * 0.9, 4)
    near(g.sp, -1500 * 0.3 * 0.8 * 0.1, 4)
  })
})

describe("render: HFT 글꼴에 없어 한컴이 빌려 찍는 글자", () => {
  const w = (face: string, ch: string, bold = false): number => glyphWidth(ch, style(face, { hft: true, bold })).w
  it("신명 계열의 따옴표는 제 폭이고, 기호는 빌려 찍는 한컴바탕의 폭이다(rhwp hft-sinmyeong 시험지 3편)", () => {
    for (const [face, ch, want] of [["신명 중고딕", "‘", 200], ["신명 중고딕", "”", 300], ["신명 순명조", "’", 200], ["신명 순명조", "“", 400], ["신명 순명조", "·", 384], ["한양견명조", "‘", 300],
      ["신명 신명조", "·", 384], ["신명 신신명조", "‘", 200], ["신명 신신명조", "“", 300], ["신명 신신명조", "”", 300], ["신명 태명조", "’", 200], ["신명 태명조", "”", 400]] as const) near(w(face, ch), want, 4, `${face} ${ch}`)
    for (const face of ["신명 중고딕", "신명 순명조", "신명 신명조"]) for (const [ch, want] of [["…", 830], ["※", 761], ["\u3000", 500], ["‧", 173], ["○", 1000]] as const) near(w(face, ch), want, 4, `${face} ${ch}`)
  })
  it("신명 견명조는 기호도 제 글자(1em)라 빌리지 않는다. 0.465em 으로 잡혀 줄 앞 ‣ 뒤의 글이 줄마다 0.53em 왼쪽에 그려졌다", () => {
    // 한컴 PDF 글자 간격: … 76자, ※ 28자(8문서), ‣ 23자. 다른 신명 글꼴은 한컴바탕의 ‣ 다
    for (const ch of "…※‣") near(w("신명 견명조", ch), 1000, 4, ch)
    near(w("신명 태명조", "‣"), 465, 4)
  })
  it("신명 계열의 × 는 전각이 아니라 한양신명조와 같은 0.616em 이다", () => {
    // 한컴 PDF 글자 간격: 신명 태명조 22자, 신명 태고딕 진하게 11자, 신명 신명조 6자
    for (const face of ["신명 태명조", "신명 태고딕", "신명 신명조", "한양신명조"]) near(w(face, "×"), 616, 4, face)
  })
  it("기호를 가진 신명 견명조·신명 태그래픽은 진하게 기호도 0.05em 넓어진다(한컴 PDF: □ 35자, ○ 30자)", () => {
    for (const face of ["신명 견명조", "신명 태그래픽"]) for (const ch of "□○") near(w(face, ch, true) - w(face, ch), 50, 4, `${face} ${ch}`)
  })
  it("빌려 찍는 글자는 진하게여도 폭이 그대로다: 신명 계열은 기호 칸 전부, 한양 계열은 ㆍ 와 、。〒〓", () => {
    for (const ch of "…※○→「、㎡") assert.equal(w("신명 순명조", ch, true), w("신명 순명조", ch), ch)
    for (const face of ["한양신명조", "한양견고딕"]) for (const ch of "ㆍ、。〒〓") assert.equal(w(face, ch, true), w(face, ch), `${face} ${ch}`)
    for (const [face, ch] of [["신명 순명조", "가"], ["신명 순명조", "‘"], ["한양신명조", "※"], ["한양신명조", "가"]] as const) near(w(face, ch, true) - w(face, ch), 50, 4, `${face} ${ch}`)
  })
})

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

describe("render: 진하게 HCI 글꼴", () => {
  it("굵은 파일로 그리지 않고 보통 글자에 크기 2% 테두리를 두른다. Times New Roman 굵은 파일은 세로획이 한컴 PDF 의 1.4배였다(rhwp hwp3-sample16 1쪽 (RFP))", () => {
    const latin = { face: "HCI Poppy", ratio: 100, spacing: 0, rel: 100, fontFamily: hwpFaceToCssStack("HCI Poppy"), hft: true as const }
    const st = style("한양신명조", { bold: true, hft: true, height: 2600, latin }), [ko, en] = textParts("서(RFP)", st).map(p => attrsOf(p, st))
    assert.match(ko, /font-weight="bold"/)
    assert.doesNotMatch(en, /font-weight/)
    assert.match(en, / stroke="#000000" stroke-width="0\.52"/)
    assert.match(attrsOf(textParts("RFP", st)[0], { ...st, color: "#C00000" }), / fill="#C00000" stroke="#C00000" stroke-width="0\.52"/)
    // 래스터가 테두리를 더하지 않는다
    assert.equal(strokeSyntheticBold(`<text ${en}>(RFP)</text>`), `<text ${en}>(RFP)</text>`)
  })
  it("외곽선 글자는 테두리가 둘레 선 하나다. 보통 굵기와 다른 영문 글꼴은 그대로다", () => {
    for (const face of ["HCI Poppy", "HCI Hollyhock", "HCI Tulip"]) {
      const st = style(face, { bold: true, hft: true, outline: true }), at = attrsOf(textParts("RFP", st)[0], st)
      assert.equal([...at.matchAll(/ stroke="/g)].length, 1, face)
      assert.match(at, / stroke-width="0\.12"/, face)
      assert.match(attrsOf(textParts("RFP", st)[0], { ...st, outline: undefined }), / stroke="#000000" stroke-width="0\.2"/, face)
      assert.doesNotMatch(attrsOf(textParts("RFP", style(face, { hft: true }))[0], style(face, { hft: true })), /stroke/, face)
    }
    const times = style("Times New Roman", { bold: true }), at = attrsOf(textParts("RFP", times)[0], times)
    assert.match(at, /font-weight="bold"/)
    assert.doesNotMatch(at, /stroke/)
  })
})

describe("render: 진하게와 장평", () => {
  /** 래스터가 글자 모양에 거는 가로 배율(토막마다) */
  const scales = (text: string, st: RenderCharStyle, sp?: RunSpread): number[] =>
    textParts(text, st, sp).map(p => Number(/matrix\(([\d.]+) /.exec(fitTextLength(`<text ${attrsOf(p, st, sp)}>${p.text}</text>`))?.[1] ?? 1))
  const is = (got: number[], want: number[]): void => { assert.equal(got.length, want.length); got.forEach((g, i) => near(g, want[i], 0.004)) }
  it("굵은 파일이 따로 있는 글꼴은 글자 모양이 장평보다 좁다. 장평대로 그리면 쉼표가 앞 글자에 닿았다(rhwp 1192000_hydrogen_policy_research 12쪽)", () => {
    const st = style("맑은 고딕", { bold: true, ratio: 90 })
    for (const text of ["가", "가나", "3개소, 나"]) is(scales(text, st), [0.9 * 0.948])
    // 글자 하나는 줄인 폭에 맞춘다. 제 폭에 맞추고 간격으로 줄이면 끝 글자 뒤 간격을 빼는 WebKit 에서 줄지 않는다
    assert.doesNotMatch(attrsOf(textParts("가", st)[0], st), /letter-spacing/)
    is(scales("가나", { ...st, spacing: -5 }), [0.9 * 0.948])
    is(scales("가 나", st, { spaceAdd: 300, charAdd: 2000, skipLead: 0, tail: -1 }), [0.9 * 0.948])
  })
  it("보통 굵기·장평 100·평균 폭이 같은 글꼴은 장평 그대로다", () => {
    is(scales("가나", style("맑은 고딕", { ratio: 90 })), [0.9])
    is(scales("가나", style("맑은 고딕", { bold: true })), [1])
    for (const face of ["함초롬돋움", "함초롬바탕", "휴먼명조"]) is(scales("가나", style(face, { bold: true, ratio: 90 })), [0.9])
  })
  it("언어 칸마다 제 글꼴로 보고, 글꼴에 없어 빌린 글자는 줄이지 않는다", () => {
    const latin = { face: "Times New Roman", ratio: 90, spacing: 0, rel: 100, fontFamily: hwpFaceToCssStack("Times New Roman") }
    is(scales("가A나", style("함초롬바탕", { bold: true, ratio: 90, latin })), [0.9, 0.9 * 0.939, 0.9])
    is(scales("가\u2024나", style("맑은 고딕", { bold: true, ratio: 90 })), [0.9 * 0.948, 0.9, 0.9 * 0.948])
  })
})

describe("render: 빈칸 폭", () => {
  const latin = { face: "바탕", ratio: 100, spacing: 0, rel: 100, fontFamily: hwpFaceToCssStack("바탕") }
  const spread: RunSpread = { spaceAdd: 300, charAdd: 100, skipLead: 0, tail: -1 }
  const HAN = "가나다 라 마바", ENG = "in the end"
  /** 글자마다의 조판 자리(글꼴 빈칸이 아니라 한컴의 빈칸)를 차례로 더한 x(pt) */
  const wanted = (p: TextPart, st: RenderCharStyle, sp: RunSpread): number[] => {
    let at = 10
    return [...p.text].map(ch => { const r = at; at += (drawnWidth(ch, st).w + (ch === " " ? sp.spaceAdd : sp.charAdd)) / 100; return r })
  }
  const cases: [string, string, RenderCharStyle, RunSpread?][] = [
    ["조판 0.5em, 글꼴 0.333em", HAN, style("바탕")],
    ["글꼴 빈칸을 쓰는 문서(useFontSpace)", HAN, style("KoPub바탕체 Light", { fontSpace: true })],
    ["고정폭", HAN, style("돋움체")],
    ["장평과 자간", HAN, style("바탕", { ratio: 80, spacing: -10 })],
    ["넓은 자간", HAN, style("바탕", { spacing: 50 })],
    ["영문 칸만 장평이 다름", ENG, style("바탕", { ratio: 80, latin: { ...latin, ratio: 120 } })],
    ["영문 칸만 상대 크기가 다름", ENG, style("바탕", { latin: { ...latin, rel: 140 } })],
    ["첨자", HAN, style("바탕", { script: "sup" })],
    ["진하게 HFT", HAN, style("한양신명조", { hft: true, bold: true })],
    ["진하게 HFT, 장평", HAN, style("한양신명조", { hft: true, bold: true, ratio: 80 })],
    ["굵은 Arial 로 그리는 한양견고딕의 영문", "Certificate fill", style("한양견고딕", { hft: true })],
    ["굵은 Arial 로 그리는 한양견고딕의 진하게 영문, 장평", "Certificate fill", style("한양견고딕", { hft: true, bold: true, ratio: 90 })],
    ["진하게 맑은 고딕", HAN, style("맑은 고딕", { bold: true })],
    ["진하게 맑은 고딕, 장평", HAN, style("맑은 고딕", { bold: true, ratio: 90 })],
    ["진하게 맑은 고딕, 장평과 줄 맞춤", HAN, style("맑은 고딕", { bold: true, ratio: 90 }), spread],
    ["줄 맞춤", HAN, style("바탕"), spread],
    ["장평과 줄 맞춤", HAN, style("바탕", { ratio: 80 }), spread],
    ["장평과 작은 줄 맞춤", HAN, style("바탕", { ratio: 80 }), { ...spread, charAdd: -10, spaceAdd: -90 }],
  ]
  for (const [name, text, st, sp = NO_SPREAD] of cases)
    it(`브라우저와 래스터가 모두 조판 자리에 놓는다: ${name}`, () => {
      const parts = textParts(text, st, sp)
      assert.equal(parts.length, 1)
      const want = wanted(parts[0], st, sp), at = attrsOf(parts[0], st, sp)
      for (const [who, xs] of [["래스터", rasterXs(parts[0], st, sp)], ["브라우저", browserXs(parts[0], st, sp)]] as const) {
        assert.equal(xs.length, want.length)
        // 빈칸은 그릴 것이 없다. 폭이 맞는지는 뒤 글자의 자리로 안다
        xs.forEach((x, i) => parts[0].text[i] === " " || near(x, want[i], 0.06, `${who} ${i}번째 "${parts[0].text[i]}" (${at})`))
      }
    })
  it("굵은 Arial 로 그리는 한양견고딕의 글자 하나도 장평 그대로 좁힌다. Arial 보통 굵기의 폭으로 재면 t 가 1.2배로 넓어진다", () => {
    const st = style("한양견고딕", { hft: true, ratio: 90 }), at = attrsOf(textParts("t", st)[0], st)
    near(num(at, "textLength")!, 3, 0.05)
    const out = fitTextLength(`<text ${at}>t</text>`)
    near(Number(/matrix\(([\d.]+) /.exec(out)![1]), 0.9, 0.02)
    assert.doesNotMatch(out, /data-/)
  })
  it("줄 맞춤이 글자마다 더한 몫은 장평 토막에서도 글자 폭과 상관없이 같다. 래스터가 폭에 비례해 나눠 배분 정렬 칸의 쉼표 뒤가 밀렸다", () => {
    const st = style("바탕", { ratio: 80 }), sp = { ...spread, charAdd: 2000 }, [p] = textParts("사망,나", st, sp), want = wanted(p, st, sp)
    for (const xs of [rasterXs(p, st, sp), browserXs(p, st, sp)]) xs.forEach((x, i) => near(x, want[i], 0.06, `${i}`))
    assert.match(attrsOf(p, st, sp), /transform="matrix\(0\.8 0 0 1 10 50\)"/)
  })
  it("진하게 HFT 글자의 넓힌 몫(0.05em)은 글자마다 같다. 래스터가 폭에 비례해 나눠 좁은 괄호·쉼표가 0.04em 까지 밀렸다", () => {
    for (const face of ["한양신명조", "한양중고딕", "신명 태고딕"]) for (const more of [{}, { ratio: 90 }, { spacing: -5 }]) {
      const st = style(face, { bold: true, hft: true, ...more }), [p] = textParts("(가), 나[다].라", st)
      let at = 10
      const want = [...p.text].map(ch => { const x = at; at += drawnWidth(ch, st).w / 100; return x })
      for (const [who, xs] of [["래스터", rasterXs(p, st)], ["브라우저", browserXs(p, st)]] as const) xs.forEach((x, i) => p.text[i] === " " || near(x, want[i], 0.08, `${face} ${JSON.stringify(more)} ${who} ${i}번째 "${p.text[i]}"`))
    }
  })
  it("굵은 모양이 따로 있는 HCI 글꼴에는 글자마다 더한 몫이 없다", () => {
    const st = style("HCI Poppy", { bold: true, hft: true }), [p] = textParts("xvr {x}", st)
    assert.ok((p.odd ?? 0) < -50, `굵은 폭이 보통 폭보다 좁은 글자들: ${p.odd}`)
    assert.doesNotMatch(attrsOf(p, st), /data-gap/)
  })
  it("글에 그대로 든 U+00A0 은 따로 놓는다. 브라우저는 word-spacing 을 여기에도 더하는데 한컴은 늘이지 않는다", () => {
    const st = style("바탕"), parts = textParts("가\u00a0나 다", st, spread)
    assert.deepEqual(parts.map(p => p.text), ["가", "\u00a0", "나 다"])
    assert.equal(parts[1].w, 500 + spread.charAdd)
  })
  it("옛한글 자모 묶음은 글자 하나로 센다. 자모마다 세면 자간의 평균이 작아져 빈칸 폭이 틀린다", () => {
    const st = style("함초롬바탕", { spacing: 40 }), [p] = textParts("\u1112\u119e\u11ab글 말", st), w = (ch: string): number => drawnWidth(ch, st).w / 100
    assert.equal(p.chars, 4)
    const xs = rasterXs(p, st)
    assert.equal(xs.length, 4)
    near(xs[3], 10 + w("\u1112") + w("글") + w(" "), 0.06)
  })
  it("밑줄 친 빈칸뿐인 글도 래스터에서 밑줄이 폭 끝까지 간다", () => {
    const out = fitTextLength(`<text x="10" y="20" font-size="10" font-family="'Batang'" text-decoration="underline" textLength="40" lengthAdjust="spacing">    </text>`)
    assert.match(out, /<clipPath[^>]*><rect x="10" y="-100000" width="40"/)
  })
  it("글꼴 파일의 빈칸 폭: 영문 이름도 같은 값이고 고정폭은 0.5em, 모르는 글꼴은 1/3em", () => {
    for (const [face, want] of [["Batang", 333], ["바탕", 333], ["HCR Batang", 300], ["Malgun Gothic", 351.6], ["KoPub바탕체 Light", 312], ["DotumChe", 500], ["바탕체", 500], ["휴먼명조", 500], ["없는글꼴", 333.3], [undefined, 333.3]] as const) near(fontBlankEm(face), want, 0.1, String(face))
    assert.equal(firstFamily("'Haansoft Batang','Batang',serif"), "Haansoft Batang")
  })
  it("폭표에 빈칸이 있는 글꼴은 그 값이고, 한컴 안에만 있는 HFT 이름은 1/3em 이다(뒤에 적은 HY 글꼴로 그려진다)", () => {
    assert.equal(fontBlankEm("KoPubWorld돋움체 Bold"), 290)
    assert.equal(fontBlankEm("한양해서"), 333.0078125)
    for (const face of ["한양신명조", "신명 신명조", "#디나루", "명조", "고딕"]) assert.equal(fontBlankEm(face), 1000 / 3, face)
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
  it("한양중고딕의 ․(U+2024)도 한양신명조처럼 1em 칸이다", () => {
    // 저장된 줄 635개(66문서): 0.173em 으로 재면 30줄에 다음 낱말이 더 들고, 1em 이면 7줄. 한컴 PDF(chungbuk-childcare-schedule-2026 6쪽)도 1em
    for (const face of ["한양신명조", "한양중고딕"]) assert.equal(glyphWidth("․", style(face, { hft: true })).w, 1000, face)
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
    assert.equal(textParts("가·나", now)[1].base, 1000)
    assert.deepEqual(textParts("가·나", style("휴먼명조")).map(p => p.text), ["가·나"])
  })
  it("2024 초기 빌드(3050) 저장본은 휴먼명조 ‘ ’ 를 1em 으로 잰다. 새 빌드는 0.312em 이고 다른 글꼴과 “ ” 는 그대로다", () => {
    const HEAD = `<hh:head ${ns}><hh:fontfaces>${LANGS.map(l => `<hh:fontface lang="${l.toUpperCase()}"><hh:font id="0" face="휴먼명조" type="TTF"/></hh:fontface>`).join("")}</hh:fontfaces>` +
      `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef ${all(0)}/><hh:ratio ${all(100)}/><hh:relSz ${all(100)}/></hh:charPr></hh:charProperties></hh:head>`
    const st = (appMajor?: number, appBuild?: number): RenderCharStyle => parseRenderStyles(HEAD, { appMajor, appBuild }).charPr.get("0")!
    const quotes = (s: RenderCharStyle): number[] => [..."‘’“"].map(ch => glyphWidth(ch, s).w)
    assert.deepEqual([quotes(st(13, 3050)), quotes(st(13, 3901)), quotes(st(12, 4426))], [[1000, 1000, 1000], [312, 312, 500], [1000, 1000, 1000]])
    assert.equal(drawnWidth("‘", st(13, 3050)).w, 1000)
    // 빌드를 모르는 문서(만든 HWPX 등)는 폭표 그대로다
    assert.deepEqual(quotes(st()), quotes(style("휴먼명조")))
    assert.notEqual(quotes(st())[0], 1000)
    assert.equal(glyphWidth("‘", { ...st(13, 3050), face: "바탕", latin: undefined }).w, glyphWidth("‘", style("바탕")).w)
  })
  it("KoPub바탕체 ‧ 는 다시 짤 때 0.173em 이고 그릴 때는 제 글자의 0.9em 이다(rhwp 1490000-201900079 의 저장된 줄 60문단과 한컴 PDF)", () => {
    // 그 문서는 한글 8.0 저장본이다. 저장 판이 2024 이전이어도 같은 폭이다
    for (const face of ["KoPub바탕체 Light", "KoPub바탕체 Medium"]) for (const before2024 of [false, true]) {
      const st = style(face, { before2024 })
      assert.deepEqual([glyphWidth("‧", st).w, drawnWidth("‧", st).w], [172, 900], `${face} ${before2024}`)
    }
    assert.equal(glyphWidth("·", style("KoPub바탕체 Light")).w, 440)
    near(glyphWidth("‧", style("KoPub돋움체 Light")).w, 174, 4)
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
  it("진하게 HFT 의 굵은 폭표와 폭이 크게 다른 글자(HCI Tulip \"%\")는 제 칸 앞에서 제 폭으로 찍는다", () => {
    const st = style("HCI Tulip", { bold: true, hft: true }), parts = textParts("a%b", st)
    assert.deepEqual(parts.map(p => p.text), ["a", "%", "b"])
    const at = attrsOf(parts[1], st)
    assert.equal(num(at, "x"), 10)
    assert.doesNotMatch(at, /textLength|text-anchor/)
    assert.deepEqual(textParts("a%b", style("HCI Tulip", { hft: true })).map(p => p.text), ["a%b"])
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
    // 90 − (빈칸 5 + 글 40) = 45 를 빈칸 둘에 나눈다. 조판의 빈칸 5 와 글꼴의 빈칸 3.33 의 차이도 함께 적는다
    near(num(t.attrs, "word-spacing")!, 22.5 + 5 - 3.33, 0.01)
  })
  it("넘친 줄도 앞 빈칸은 제 폭 그대로다. 한 줄로 입력하는 칸·문단은 앞 빈칸도 20% 까지 함께 줄인다", async () => {
    // 자연 폭 5 + 10 + 5 + 30 = 50pt 를 49pt 에: 앞 빈칸을 빼면 뒤 빈칸이 1pt, 함께면 둘이 0.5pt 씩 준다
    for (const [squeeze, text, x, ws] of [[undefined, "가 나다라", 15, -1], ["칸", " 가 나다라", 10, -0.5], ["문단", " 가 나다라", 10, -0.5]] as const) {
      const t = found(await texts(" 가 나다라", seg(0, 0, 4900), "LEFT", { squeeze }), text)
      near(t.x, x, 0.01, squeeze ?? "보통 칸")
      near(num(t.attrs, "word-spacing")!, ws + 5 - 3.33, 0.01, squeeze ?? "보통 칸")
    }
  })
  // "제목" 20pt, 줄 끝 390pt, 숫자 하나 5.96pt
  const digit = drawnWidth("2", style("바탕")).w / 100, tab = (w: number, after: string): string => `제목<hp:tab width="${w}" leader="3" type="2"/>${after}`
  const line = (w: number, after: string): ReturnType<typeof texts> => texts(tab(w, after), seg(0, 0, 38000), "LEFT")
  it("오른쪽 탭은 저장 폭 그대로다. 조금 넘친 뒤 글은 줄 끝까지 눌린다(한컴 PDF 차례 1,073줄)", async () => {
    near(found(await line(30000, "217"), "217").x, 330, 0.01)
    // 14pt 자리에 17.9pt: 줄인 몫은 글자 사이 둘에만 든다
    const t = found(await line(34600, "217"), "217")
    near(t.x, 376, 0.01)
    near(num(t.attrs, "textLength")!, 14, 0.02)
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
