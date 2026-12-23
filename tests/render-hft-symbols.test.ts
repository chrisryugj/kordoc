/**
 * 한컴 전용(HFT) 글꼴의 기호. HFT 는 다른 프로그램이 쓸 글꼴 파일이 없어 같은 모양의 TTF 로 그리는데, 글이 닮은 글꼴(휴먼명조)의 기호는
 * 모양과 크기가 달랐다. 기대값은 한컴 PDF 106문서에서 잰 기호 잉크 상자(em: 왼쪽·오른쪽·기준선 위 아래끝·위끝)다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { DEFAULT_CHAR, hwpFaceToCssStack, type RenderCharStyle } from "../src/render/head-styles.js"
import { NO_SPREAD, partAttrs, textParts } from "../src/render/text-run.js"

const style = (face: string, more: Partial<RenderCharStyle> = {}): RenderCharStyle => ({ ...DEFAULT_CHAR, face, fontFamily: hwpFaceToCssStack(face), height: 1000, hft: true, ...more })

type Box = [number, number, number, number]
/** 대신 그리는 글꼴의 잉크 상자와 글자 폭(em) */
const INK: Record<string, Record<string, [...Box, number]>> = {
  "Haansoft Batang": {
    "·": [.12, .23, .30, .42, .333], "×": [.10, .72, .11, .65, .812], "±": [.09, .71, .04, .72, .812], "÷": [.09, .71, .07, .64, .812], "○": [.09, .91, -.05, .77, 1], "□": [.11, .89, -.02, .74, 1],
    "■": [.11, .88, -.02, .74, 1], "△": [.10, .89, .10, .70, 1], "▲": [.10, .89, .10, .70, 1], "▷": [.23, .83, -.02, .76, 1], "▶": [.23, .83, -.02, .76, 1], "▴": [.30, .70, .20, .51, 1], "▪": [.30, .69, .16, .55, 1],
    "◦": [.30, .70, .16, .56, 1], "∘": [.13, .37, .23, .48, .5], "•": [.04, .41, .17, .54, .463], "→": [0, .99, .22, .58, 1], "↑": [.32, .68, -.10, .89, 1], "⇒": [0, .99, .12, .68, 1], "⇨": [.03, .97, .01, .79, 1],
    "∼": [.17, .84, .29, .43, 1], "～": [.17, .85, .30, .42, 1], "〜": [.16, .86, .26, .41, 1], "※": [.06, .70, .05, .69, .76], "㎡": [.12, .91, 0, .72, 1], "㎜": [.07, .94, 0, .49, 1], "℃": [.12, .84, -.02, .77, 1],
    "Ⅰ": [.36, .63, 0, .72, 1], "Ⅱ": [.21, .79, 0, .72, 1], "Ⅲ": [.08, .92, 0, .72, 1], "①": [.05, .95, -.09, .80, 1], "＋": [.21, .79, .06, .65, 1], "－": [.18, .76, .33, .38, 1], "＝": [.21, .79, .24, .49, 1], "–": [0, .43, .34, .39, .431], "\u2014": [0, .86, .345, .39, .86],
    "➡": [.145, .86, .09, .56, 1], "：": [.45, .55, .11, .61, 1], "―": [0, 1, .34, .39, 1], "√": [.05, .86, -.09, .84, 1], "㉠": [.05, .96, -.12, .77, 1], "㈜": [.07, .95, -.09, .71, 1], "〇": [.13, .87, -.04, .68, 1],
    "‘": [.07, .19, .57, .80, .27], "’": [.08, .19, .57, .80, .27], "“": [.07, .32, .57, .80, .37], "”": [.06, .31, .57, .80, .37],
  },
  "Haansoft Dotum": {
    "～": [.21, .81, .29, .42, 1], "·": [.12, .20, .31, .40, .333], "｢": [.19, .46, .33, .82, .5], "｣": [.04, .31, -.11, .38, .5], "‘": [.10, .19, .62, .85, .29], "’": [.10, .19, .60, .83, .29], "“": [.10, .36, .62, .85, .46], "”": [.10, .36, .60, .83, .46],
  },
  Gulim: {
    "「": [.62, .88, .33, .82, 1], "」": [.06, .38, -.12, .36, 1], "『": [.65, .94, .33, .82, 1], "』": [.06, .38, -.12, .36, 1], "【": [.64, .91, -.06, .79, 1], "】": [.06, .34, -.07, .79, 1],
    "〈": [.52, .89, -.07, .80, 1], "〉": [.12, .49, -.07, .80, 1], "《": [.54, .93, -.08, .81, 1], "》": [.07, .46, -.08, .81, 1],
    "…": [.13, .87, .30, .42, 1], "①": [.05, .95, -.09, .81, 1], "㎜": [.07, .93, -.02, .47, 1], "㎞": [.12, .895, -.02, .63, 1], "㎏": [.12, .92, -.18, .63, 1],
  },
  "Palatino Linotype": {
    "‘": [.025, .21, .44, .695, .278], "’": [.025, .21, .44, .695, .278], "“": [.055, .45, .44, .695, .5], "”": [.03, .42, .44, .695, .5],
    "+": [.015, .485, .075, .542, .5], "=": [.015, .485, .207, .41, .5], "<": [.015, .485, .058, .56, .5], ">": [.015, .485, .058, .56, .5], "%": [.045, .795, -.035, .72, .84],
  },
  "HCR Batang": { "/": [.018, .53, -.145, .77, .55] },
  "Times New Roman": { "~": [.01, .53, .195, .33, .541], "<": [.018, .542, .092, .573, .564], ">": [.018, .542, .092, .573, .564] },
  "Times New Roman|i": { "'": [.133, .26, .393, .677, .214], "\"": [.142, .453, .393, .677, .42] },
  Arial: { "’": [.055, .155, .49, .723, .222], ")": [.063, .297, -.21, .728, .335], "%": [.058, .828, -.028, .728, .89] },
  "Arial|i": { "'": [.128, .258, .463, .715, .191], "\"": [.135, .427, .463, .715, .355] },
  "Arial|b": { "~": [.033, .552, .255, .45, .584] },
  "Arial|i|b": { "'": [.152, .328, .463, .715, .238] },
  "HY견고딕": { "(": [.115, .393, -.085, .85, .458], ")": [.048, .328, -.085, .85, .458], "[": [.145, .40, -.085, .85, .458], "]": [.055, .31, -.085, .85, .458], "-": [.105, .563, .333, .45, .665], "/": [.01, .40, -.085, .85, .415] },
}
/** 한컴바탕·한컴돋움의 아스키 부호 */
Object.assign(INK["Haansoft Batang"], { "*": [.072, .42, .158, .56, .5] })
Object.assign(INK["Haansoft Dotum"], { "~": [.087, .693, .287, .417, .79], "*": [.105, .475, .195, .54, .583], "<": [.063, .563, .063, .64, .625], ">": [.063, .563, .063, .64, .625], "[": [.168, .347, -.105, .81, .5], "]": [.15, .33, -.105, .81, .5] })
/** 조각 하나가 그려질 잉크 상자(em). 글자 크기 10pt, 조각은 x 10pt·기준선 50pt 에 놓는다 */
function inkOf(face: string, ch: string, more: Partial<RenderCharStyle> = {}): { box: Box; family: string; cell: number } {
  const st = style(face, more), parts = textParts(`가${ch}나`, st), at = parts.findIndex(p => p.text !== "가")
  assert.equal(parts.length, 3, `${face} ${ch}: 기호가 제 토막이 아니다`)
  const p = parts[at], attrs = partAttrs(p, 1000, 5000, st, NO_SPREAD, s => s).attrs.join(" ")
  const attr = (n: string): string | undefined => new RegExp(`(?:^| )${n}="([^"]*)"`).exec(attrs)?.[1]
  assert.equal(attr("textLength"), undefined, `${face} ${ch}: 칸에 눌러 맞추지 않는다`)
  const m = /matrix\(([\d.]+) 0 0 1 ([\d.]+) ([\d.]+)\)/.exec(attrs), k = m ? Number(m[1]) : 1
  const x = m ? Number(m[2]) : Number(attr("x")), y = m ? Number(m[3]) : Number(attr("y")), size = Number(attr("font-size"))
  // HFT 이름의 글꼴 파일은 어디에도 없어 그다음 이름으로 그려진다
  const family = attr("font-family")!.split(",").map(f => f.replace(/'/g, "")).find(f => !/^(한양|신명|HCI)/.test(f))!
  const ink = (INK[family + (attr("font-style") ? "|i" : "") + (attr("font-weight") ? "|b" : "")] ?? INK[family])?.[p.text]
  assert.ok(ink, `${face} ${ch}: ${family} 의 상자를 모른다`)
  const from = attr("text-anchor") === "middle" ? -ink[4] / 2 : attr("text-anchor") === "end" ? -ink[4] : 0
  const X = (v: number): number => (x + (from + v) * size * k - 10) / 10, Y = (v: number): number => (50 - y + v * size) / 10
  return { box: [X(ink[0]), X(ink[1]), Y(ink[2]), Y(ink[3])], family, cell: p.base / 1000 }
}
const close = (got: Box, want: Box, tol: number, what: string): void =>
  assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= tol), `${what}: 그림 [${got.map(v => v.toFixed(3))}] 한컴 PDF [${want}]`)

describe("render: 한양 HFT 글꼴의 기호", () => {
  it("크기와 자리가 한컴 PDF 의 기호와 같다. 글이 닮은 휴먼명조의 기호는 ○ 가 1.4배, 「 가 한 글자 높이였고 ～ 는 글자 위, 가운뎃점은 칸 밖에 놓였다", () => {
    const PDF: Record<string, Box> = {
      "·": [.13, .25, .29, .41], "○": [.19, .81, .04, .66], "□": [.08, .91, -.06, .76], "■": [.08, .91, -.06, .76], "△": [.17, .84, .09, .66], "▲": [.01, .96, -.01, .76], "▷": [.14, .89, -.14, .83], "▶": [.14, .89, -.14, .83],
      "▴": [.26, .74, .20, .57], "◦": [.27, .73, .12, .57], "∘": [.38, .62, .23, .47], "→": [0, .98, .17, .54], "↑": [.32, .68, -.15, .84], "⇒": [0, 1, .07, .62], "⇨": [.03, .97, -.04, .76],
      "∼": [.17, .84, .29, .42], "～": [.17, .84, .30, .43], "〜": [.17, .84, .30, .43], "×": [.11, .50, .16, .56], "±": [.09, .54, .09, .62], "÷": [.09, .53, .15, .55], "※": [.17, .82, .03, .68],
      "㎡": [.12, .91, -.01, .71], "㎜": [.07, .94, -.01, .48], "℃": [.15, .84, -.02, .77], "Ⅰ": [.36, .63, -.01, .71], "Ⅱ": [.18, .78, -.01, .73], "Ⅲ": [.10, .91, -.01, .71], "①": [.05, .95, -.10, .80],
      "＋": [.18, .82, .02, .68], "－": [.16, .81, .34, .37], "＝": [.15, .84, .24, .45], "–": [.34, .67, .33, .37], "：": [.45, .56, .10, .61], "―": [.02, .96, .34, .38], "√": [.05, .86, -.10, .83], "㉠": [.05, .96, -.10, .82], "㈜": [.07, .95, -.07, .73],
      "「": [.62, .94, .35, .83], "」": [.06, .38, -.13, .35], "『": [.61, .94, .35, .85], "』": [.06, .37, -.13, .36], "【": [.66, .94, -.10, .77], "】": [.06, .35, -.10, .77], "〈": [.55, .95, -.10, .77], "〉": [.05, .44, -.10, .77],
      "｢": [.13, .37, .36, .75], "｣": [.09, .33, -.12, .26], "…": [.11, .85, .30, .42],
    }
    for (const [ch, want] of Object.entries(PDF)) close(inkOf("한양신명조", ch).box, want, .065, ch)
    // 자주 쓰는 것은 더 가깝게(em 의 3%)
    for (const ch of "·○□■△→∼～×±※㎡㎜Ⅱ①」▷") close(inkOf("한양신명조", ch).box, PDF[ch], .032, ch)
  })
  it("한양중고딕도 같은 기호를 쓴다. 가운뎃점과 ｢｣ 는 돋움이고 작은 네모(▪)는 한컴바탕의 절반이다", () => {
    close(inkOf("한양중고딕", "○").box, [.19, .81, .04, .66], .032, "○")
    close(inkOf("한양중고딕", "▪").box, [.40, .60, .24, .45], .032, "▪")
    close(inkOf("한양중고딕", "•").box, [.32, .69, .16, .53], .032, "•")
    close(inkOf("한양중고딕", "·").box, [.15, .23, .31, .39], .032, "·")
    assert.equal(inkOf("한양중고딕", "·").family, "Haansoft Dotum")
  })
  it("전각 칸의 가운뎃점(U+2024)은 한컴바탕의 점보다 1.3배 크다. ➡ 는 글자 높이만 하다", () => {
    for (const face of ["한양신명조", "한양중고딕"]) {
      close(inkOf(face, "\u2024").box, [.43, .57, .28, .42], .015, `${face} U+2024`)
      close(inkOf(face, "➡").box, [.03, .97, -.04, .74], .09, `${face} ➡`)
    }
    assert.equal(inkOf("한양신명조", "\u2024").cell, 1)
  })
  it("줄표(U+2014)는 전각 칸 가운데의 짧은 선(0.625em)이다. 한컴바탕의 줄표는 0.86em 이라 옆 글자에 붙어 보였다", () => {
    for (const face of ["한양신명조", "한양중고딕"]) close(inkOf(face, "\u2014").box, [.19, .812, .33, .364], .008, `${face} U+2014`)
  })
  it("# 글꼴의 기호는 한양 글꼴과 같고, 신명 태그래픽의 ～ 는 칸을 채우는 제 모양이다", () => {
    close(inkOf("#신명조", "「").box, [.60, .92, .37, .84], .065, "「")
    close(inkOf("#신명조", "」").box, [.045, .355, -.13, .34], .032, "」")
    close(inkOf("신명 태그래픽", "～").box, [.03, .93, .23, .49], .065, "～")
  })
  it("한양중고딕의 원 숫자와 단위 기호는 고딕이다", () => {
    close(inkOf("한양중고딕", "①").box, [.07, .92, -.07, .77], .032, "①")
    close(inkOf("한양중고딕", "㎜").box, [.07, .92, .15, .53], .065, "㎜")
    close(inkOf("한양중고딕", "㎏").box, [.12, .91, -.05, .75], .032, "㎏")
    close(inkOf("한양중고딕", "㎞").box, [.10, .87, .17, .82], .032, "㎞")
    for (const ch of "①㎜㎏") assert.equal(inkOf("한양중고딕", ch).family, "Gulim", ch)
  })
  it("반각 ｢｣ 는 획이 전각의 두 배로 굵어 진하게 찍는다", () => {
    const st = style("한양신명조"), bold = (ch: string): boolean => partAttrs(textParts(ch, st)[0], 0, 0, st, NO_SPREAD, s => s).attrs.includes(`font-weight="bold"`)
    assert.deepEqual([..."｢｣「」○"].map(bold), [true, true, false, false, false])
  })
  it("따옴표는 제 칸 가운데이고 높이도 같다", () => {
    const serif: Record<string, Box> = { "‘": [.05, .17, .53, .78], "’": [.06, .17, .54, .79], "“": [.07, .37, .53, .78], "”": [.07, .37, .54, .79] }
    const gothic: Record<string, Box> = { "‘": [.07, .17, .54, .78], "’": [.06, .16, .55, .79], "“": [.07, .32, .54, .78], "”": [.06, .31, .55, .79] }
    for (const [ch, want] of Object.entries(serif)) close(inkOf("한양신명조", ch).box, want, .032, `신명조 ${ch}`)
    for (const [ch, want] of Object.entries(gothic)) close(inkOf("한양중고딕", ch).box, want, .032, `중고딕 ${ch}`)
    // HCI Poppy 의 따옴표는 Palatino 의 것과 모양이 같고 0.035em 높다(한컴 PDF 40문서)
    const poppy: Record<string, Box> = { "‘": [.01, .21, .47, .73], "’": [.01, .21, .46, .73], "“": [.03, .41, .47, .73], "”": [.03, .41, .47, .73] }
    for (const [ch, want] of Object.entries(poppy)) close(inkOf("HCI Poppy", ch).box, want, ch === "“" ? .045 : .016, `Poppy ${ch}`)
  })
  it("영문 HCI 글꼴의 ' 와 ` 는 둥근 따옴표다. 대신 그리는 글꼴의 곧은 획으로 그려 '24 의 어깻점이 달랐다(156782269 6쪽)", () => {
    close(inkOf("HCI Poppy", "'").box, [.02, .21, .46, .72], .016, "Poppy '")
    close(inkOf("HCI Hollyhock", "'").box, [.06, .17, .47, .73], .021, "Hollyhock '")
    for (const face of ["HCI Poppy", "HCI Hollyhock", "HCI Tulip"]) assert.deepEqual(textParts("('24`)", style(face)).map(p => p.text), ["(", "’", "24", "‘", ")"], face)
    // 다른 글꼴의 것은 그대로다
    assert.deepEqual(textParts("('24`)", style("Palatino Linotype", { hft: undefined })).map(p => p.text), ["('24`)"])
  })
  it("영문 HCI 글꼴의 + = < > / % 는 대신 그리는 글꼴의 것보다 크거나 좁다. HCI Poppy 의 / 는 칸을 채우는데 Palatino Linotype 의 것은 칸 왼쪽 절반에 있었다(156776048 3쪽)", () => {
    const poppy: Record<string, [Box, number]> = { "+": [[.04, .59, .07, .60], .04], "=": [[.04, .59, .24, .48], .04], "<": [[.04, .56, .08, .60], .02], ">": [[.04, .56, .08, .60], .02], "/": [[.04, .50, -.22, .71], .036], "%": [[.11, .74, -.04, .72], .06] }
    for (const [ch, [want, tol]] of Object.entries(poppy)) close(inkOf("HCI Poppy", ch).box, want, tol, `Poppy ${ch}`)
    // 진하게 / 는 칸이 0.3em 으로 좁아도 같은 자리에서 시작한다
    close(inkOf("HCI Poppy", "/", { bold: true }).box, inkOf("HCI Poppy", "/").box, .001, "진하게 /")
    close(inkOf("HCI Hollyhock", ")").box, [.01, .25, -.23, .72], .026, "Hollyhock )")
    close(inkOf("HCI Hollyhock", "%").box, [.09, .80, -.01, .71], .02, "Hollyhock %")
  })
  it("한양 글꼴의 아스키 부호는 제 모양과 높이로 그린다. 휴먼명조의 \" 는 “ 모양이고 ~ 는 글자 가운데, * 는 글자 위쪽이었다", () => {
    const serif: Record<string, Box> = { "'": [.13, .26, .43, .71], "\"": [.06, .37, .44, .72], "~": [.02, .49, .59, .72], "<": [.07, .67, .01, .69], ">": [.07, .67, .01, .69], "*": [.07, .45, .14, .55] }
    const gothic: Record<string, Box> = { "'": [.06, .18, .47, .70], "\"": [.08, .35, .47, .71], "~": [.03, .49, .59, .72], "<": [.05, .54, .11, .60], ">": [.05, .54, .11, .60], "*": [.04, .32, .21, .49], "[": [.07, .23, -.08, .79], "]": [.04, .20, -.09, .79] }
    const heavy: Record<string, Box> = { "'": [.06, .20, .45, .71], "~": [.01, .49, .53, .73], "(": [.07, .35, -.10, .79], ")": [.03, .32, -.10, .79], "[": [.06, .32, -.10, .79], "]": [.03, .28, -.10, .79], "-": [.04, .50, .29, .42], "/": [.01, .37, -.10, .78] }
    for (const [ch, want] of Object.entries(serif)) close(inkOf("한양신명조", ch).box, want, .045, `신명조 ${ch}`)
    for (const [ch, want] of Object.entries(gothic)) close(inkOf("한양중고딕", ch).box, want, .042, `중고딕 ${ch}`)
    for (const [ch, want] of Object.entries(heavy)) close(inkOf("한양견고딕", ch).box, want, .03, `견고딕 ${ch}`)
    // 장평을 걸면 옮긴 몫도 준다
    const [left, right, ...height] = inkOf("한양신명조", "\"").box
    close(inkOf("한양신명조", "\"", { ratio: 80 }).box, [left * .8, right * .8, ...height], .002, "장평 80% \"")
  })
  it("한양견고딕의 영문과 숫자는 Arial 의 굵은 글꼴로 그린다. HY견고딕의 것은 더 크고 넓다", () => {
    const st = style("한양견고딕"), parts = textParts("제1조 A, 2(가)", st), at = parts.map(p => partAttrs(p, 0, 0, st, NO_SPREAD, s => s).attrs.join(" "))
    assert.deepEqual(parts.map(p => p.text), ["제", "1", "조 ", "A, 2", "(", "가", ")"])
    for (const [i, bold] of [false, true, false, true, false, false, false].entries()) {
      assert.match(at[i], bold ? /font-family="Arial,/ : /font-family="'한양견고딕','HY견고딕',/)
      assert.equal(at[i].includes(`font-weight="bold"`), bold, parts[i].text)
    }
    assert.deepEqual(textParts("제1조 A, 2(가)", style("HY견고딕", { hft: undefined })).map(p => p.text), ["제1조 A, 2(가)"])
  })
  it("대신 그리는 Arial·Times New Roman 의 진하게는 굵은 파일이 아니라 크기 2% 의 테두리다(한컴 PDF 의 진하게 한양견고딕 40자: 굵은 Arial 만 쓰면 다른 넓이 6.1%, 테두리까지 4.9%)", () => {
    const at = (face: string, ch: string, bold: boolean): string => { const st = style(face, { bold }); return partAttrs(textParts(ch, st)[0], 0, 0, st, NO_SPREAD, s => s).attrs.join(" ") }
    for (const [face, ch, heavy, width] of [["한양견고딕", "A", true, "0.2"], ["한양견고딕", "~", true, "0.19"], ["한양신명조", "\"", false, "0.2"], ["한양신명조", "<", false, "0.25"], ["한양중고딕", "'", false, "0.19"]] as const) {
      const bold = at(face, ch, true)
      assert.equal(bold.includes(`font-weight="bold"`), heavy, `${face} ${ch}`)
      assert.ok(bold.endsWith(`stroke="#000000" stroke-width="${width}"`), bold)
      assert.doesNotMatch(at(face, ch, false), /stroke/)
    }
    // 한컴바탕·한컴돋움으로 그리는 것은 래스터가 테두리로 바꾼다
    assert.ok(at("한양중고딕", "~", true).endsWith(`font-weight="bold"`))
  })
  it("진하게 HFT 글자의 넓힌 폭(0.05em)은 기호 뒤에 있다. 한컴 PDF 의 진하게 □·※·○·‘ 는 보통 굵기와 가운데가 같다(21종, 차이 0.002em)", () => {
    for (const ch of "□※○‘’」→×") close(inkOf("한양신명조", ch, { bold: true }).box, inkOf("한양신명조", ch).box, .003, `진하게 ${ch}`)
    close(inkOf("한양신명조", "□", { bold: true, ratio: 80 }).box, inkOf("한양신명조", "□", { ratio: 80 }).box, .003, "장평 80%")
    // 여는 따옴표를 칸 오른쪽 끝에 맞추는 글꼴도 같다
    const end = (bold: boolean): number => {
      const st = style("한양견고딕", { bold }), a = partAttrs(textParts("‘", st)[0], 0, 0, st, NO_SPREAD, s => s).attrs.join(" ")
      return Number(/^x="([\d.]+)" .* text-anchor="end"/.exec(a)?.[1])
    }
    assert.ok(Math.abs(end(true) - end(false)) < .05, `견고딕 ‘ 오른쪽 끝: 진하게 ${end(true)}pt, 보통 ${end(false)}pt`)
  })
  it("장평은 가로만 줄이고, 크기 배율과 올림은 글자 크기를 따른다", () => {
    const { box } = inkOf("한양신명조", "○", { ratio: 90 })
    close(box, [.19 * .9, .81 * .9, .04, .66], .032, "장평 90%")
    const st = style("한양신명조", { rel: 80 }), p = textParts("○", st)[0], a = partAttrs(p, 0, 5000, st, NO_SPREAD, s => s).attrs.join(" ")
    assert.match(a, /font-size="6.08"/)
  })
  it("ㆍ(U+318D)는 한컴이 바탕·돋움으로 찍는다. 함초롬바탕의 ㆍ 는 옛한글 아래아 획이라 뒤에 둔다", () => {
    const family = (face: string): string => partAttrs(textParts("ㆍ", style(face))[0], 0, 0, style(face), NO_SPREAD, s => s).attrs.join(" ")
    assert.match(family("한양신명조"), /font-family="'Batang','Haansoft Batang',/)
    assert.match(family("한양견고딕"), /font-family="'Dotum','Haansoft Dotum',/)
  })
})

describe("render: 기호를 빌려 찍는 HFT 글꼴과 TTF 글꼴", () => {
  it("신명 계열 HFT 에는 기호가 없어 한컴이 한컴바탕의 글자를 그대로 찍는다", () => {
    for (const ch of "○□→㎡") {
      const { box, family } = inkOf("신명 중고딕", ch), own = INK["Haansoft Batang"][ch]
      assert.equal(family, "Haansoft Batang")
      close(box, own.slice(0, 4) as Box, .005, ch)
    }
  })
  it("글꼴 파일이 있는 글꼴의 기호는 제 글꼴로 이어서 그린다", () => {
    for (const face of ["휴먼명조", "HY신명조", "맑은 고딕", "함초롬바탕", "바탕"]) {
      const parts = textParts("가○나", style(face, { hft: undefined }))
      assert.deepEqual(parts.map(p => p.text), ["가○나"], face)
    }
  })
  it("빈칸 종류와 전각 숫자·그리스 글자는 나누지 않는다", () => {
    assert.deepEqual(textParts("가\u3000나\u2005다", style("한양신명조")).map(p => p.text), ["가\u3000나\u2005다"])
    assert.deepEqual(textParts("가１Ａα나", style("한양신명조")).map(p => p.text), ["가１Ａα나"])
  })
})
