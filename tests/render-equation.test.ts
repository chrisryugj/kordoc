/**
 * 수식 조판(src/render/equation-*.ts): 한컴이 저장한 수식 상자(hp:sz·baseLine)와 한컴 PDF 글자 자리를 정답으로 삼는다.
 * 상자 값은 rhwp 표본(시험지·명령 목록)의 저장값 그대로다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxToSvg } from "../src/render/index.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { AXIS, axisOf, layout, type EqBox, type EqPart } from "../src/render/equation-box.js"
import { parseEquation } from "../src/render/equation-parse.js"
import { equationSvg } from "../src/render/equation-svg.js"
import { shapeInk } from "../src/render/equation-paths.js"
import { fitTextLength } from "../src/render/rasterize.js"
import { budget } from "./time-budget.js"

/** [스크립트, 글자 크기, 저장 폭, 저장 높이, 저장 기준선 %] */
type Stored = [string, number, number, number, number]
const RULES: Record<string, Stored[]> = {
  "글자 폭·빈칸": [["C`=4`", 900, 2402, 900, 86], ["∴~x", 900, 1875, 900, 86], ["pi", 2400, 1350, 2400, 86], ["PI", 1500, 1275, 1500, 86], ["90DEG", 900, 1575, 900, 86], ["bold pi", 1500, 900, 1500, 86], ["\"}\"", 900, 525, 900, 86],
    // 9pt 의 프라임은 2px 이다
    ["rm bar BM' = bar DM' = 3 over 2 root2", 900, 7536, 2070, 66]],
  "함수 이름·rm·it": [["cos theta", 900, 1875, 900, 86], ["costheta", 900, 1875, 900, 86], ["ln`2", 900, 1387, 900, 86], ["rm Q it `", 900, 787, 900, 86]],
  // 글자 뒤, 상자 뒤 연산자 낱말 다음의 함수 이름은 0.125em 띈다. 글에 이어진 연산자 낱말(x le) 다음의 cos 는 이탤릭이라 2px 좁다
  "낱말 뒤의 함수 이름": [["f left(x right)=a cos `b x+3`", 1100, 8300, 1125, 85], [" rm barCD = 2 times  barOD times cos pi over 6 = 2  times  6 times  root3 over 2 = 6 root3", 900, 17047, 2205, 68], ["cos`x le cos`5over14 pi", 900, 6602, 2070, 66], ["=2 times 1 over2 it a times sin pi over 3", 900, 6918, 2070, 66]],
  "연산자 앞뒤 간격": [["a`+`b", 900, 1976, 900, 86], ["=`-1`", 900, 2465, 900, 86], ["cos theta<0", 900, 3453, 900, 86], ["x=t+cos`2t", 900, 5092, 900, 86],
    // ∉ 는 앞뒤를 띄우고 ∈(initial 의 in)는 띄우지 않는다
    ["5 NOTIN  LEFT { f LEFT ( x RIGHT ) ` vert `x LEQ k RIGHT } `", 900, 6966, 900, 86], ["(V  ^{2} )  _{initial}", 1200, 3870, 1675, 75],
    // 근호와 큰 연산자 옆의 괄호, 쉼표 앞의 ⋯ 는 간격이 없다. 첨자가 달린 연산자는 오른쪽 간격을 첨자 앞에 둔다
    ["(2a,~ root3 )", 900, 3891, 1035, 87], ["sum _{k=1} ^{5} (3a  _{k} +5)=55", 900, 6699, 2438, 63], ["n=0,``1,``2,``cdots,``5", 900, 6515, 900, 86], ["=_{6} C", 900, 1839, 1078, 71]],
  "BIGG 는 혼자면 보통 글자 크기": [["BIGG (", 1500, 600, 1500, 86], ["BIGG x", 1500, 825, 1500, 86]],
  "첨자": [["x^2", 900, 825, 1050, 88], ["x^2", 2200, 2025, 2588, 88], ["a_6", 900, 750, 1078, 71], ["a _{i} ^{2}", 900, 750, 1228, 75], ["B^C `", 900, 1372, 1050, 88], ["=2^3-1", 900, 2532, 1050, 88], ["e^{2}+e", 900, 2181, 1050, 88], ["{}^{1)}", 1000, 724, 1015, 101], ["{} _{6} C", 900, 975, 1050, 73],
    // 대문자 뒤 윗첨자가 오른쪽으로 나간 몫은 아래첨자가 함께 있어도 뒤 연산자의 간격이 품는다
    ["a` rm XO _{4}^{2-} + it b rm Y ^{-} +` it c rm H ^{+} ` rarrow ` it `a rm X ^{it m+} `+ it d rm Y _{2} + it e` rm H _{2} O", 1100, 20329, 1538, 74]],
  "낱말 첨자": [["x LSUB y", 1500, 1350, 1821, 71], ["rm 3 TIMES   P LSUB {3} _{2}  =18", 900, 4686, 1078, 71]],
  "분수": [["9 over 2", 900, 900, 2070, 66], ["{x^2}over7 -{y^2}over6 =1", 900, 4590, 2220, 68], ["1 OVER 2 OVER 3", 1500, 2250, 5400, 78], ["1 ATOP 2", 1500, 1650, 3150, 67], ["n CHOOSE k", 1500, 2100, 3225, 67]],
  "근호": [["sqrt3", 900, 1503, 1035, 87], ["root 3 of x", 900, 1578, 1035, 87], ["root {3} of x", 900, 1578, 1035, 87], ["root {3} of {5}", 1300, 2246, 1468, 88], ["SQRT(3) x", 1500, 4635, 1725, 87], ["SQRT {1 OVER 2}", 1500, 3255, 3675, 68]],
  "큰 연산자": [["INT", 900, 1179, 1698, 66], ["SUM", 900, 1200, 1238, 76], ["lim_x->0 f(x)", 1500, 5610, 2850, 51], ["lim _{n->inf} {S  _{n}}", 900, 2475, 1650, 51],
    // 바로 뒤의 {…} 가 분자면 큰 연산자의 본체가 아니다
    ["lim_{x``->``1} {f(x) -1} over {x-1} `", 900, 5369, 2172, 63], ["=0+ sum _{k=2} ^{10} {1} over {(k-1)k}", 900, 7083, 2438, 63]],
  // § 는 반 글자, ‧(U+2027)는 1px 이다
  "본문 글꼴의 기호": [["LEFT ( pile{§#47} RIGHT )", 600, 1050, 1290, 67], ["LEFT ( pile{민법#§664} RIGHT )", 600, 1650, 1290, 67], ["LEFT ( pile{제10장#제3절,4‧라} RIGHT )", 600, 3117, 1290, 67]],
  "큰 괄호": [["LEFT ( x RIGHT )", 900, 1275, 900, 86], ["LEFT ( x OVER y RIGHT )", 1500, 2775, 3450, 66], ["LEFT ( x ^{3} +3 RIGHT ) ^5", 900, 3306, 1197, 89], ["X= LEFT { x``|``x RIGHT .", 900, 3826, 900, 86]],
  "격자": [["MATRIX{a & b # c & d}", 1500, 1875, 3225, 67], ["PMATRIX{a & b # c & d}", 1500, 3075, 3225, 67], ["DMATRIX{a & b # c & d}", 1500, 3375, 3225, 67], ["PILE{a # b # c}", 1500, 825, 4950, 61], ["EQALIGN{x &= 1 # y &= 2}", 1500, 3405, 3150, 41],
    ["= {cases{`-2x+a``&(x LEQ a)#`ax-6&(x>a)}}", 900, 8175, 1935, 67],
    // CASES 칸 안의 EQALIGN 은 줄 사이를 띄우지 않는다
    ["= {cases{~f LEFT ( x RIGHT )&~~~ LEFT ( x GEQ t RIGHT )#eqalign{#\n~-f LEFT ( x RIGHT ) +2f LEFT ( t RIGHT )}&eqalign{#\n~~~ LEFT ( x<t RIGHT )}}}", 900, 11550, 2835, 62],
    ["f LEFT ( x RIGHT ) = {cases{eqalign{``5x+a#\n}&&eqalign{~ LEFT ( x<`-2 RIGHT )#\n}#``x ^{2} -a&&~ LEFT ( x GEQ `-2 RIGHT )}}", 1100, 12785, 3703, 61],
    // 격자 뒤 연산자는 왼쪽 간격이 없다
    ["=2` LEFT [ pile{#} - {a+1} over {3} x ^{3} pile{#} RIGHT ] _{0}^{1}", 900, 7429, 2395, 63],
    // 격자 바로 뒤에 붙여 쓴 글자는 새 항이라 분자는 2 뿐이고, 붙여 쓴 rootx 는 근호다
    ["lim _{n rarrow  INF } {{1} over {n} sum _{k=1} ^{n} sqrt {1+ {3k} over {n}}} = 1 over 3 int _{ 1} ^{4 } {  root{x} dx }= 1 over 3  left[pile{`#`}2 over 3 x rootx  right]_{1}^{4}   = { 14} over { 9}", 900, 21991, 2438, 63]],
  "사다리 나눗셈": [["LADDER{a & b # c & d}", 1500, 2850, 3450, 66], ["SLADDER{a & b # c & d}", 1500, 2850, 3450, 66], ["LADDER", 1500, 1050, 1725, 81]],
  "긴 나눗셈": [["LONGDIV{3}{2}{6}", 1500, 2400, 3300, 66], ["LONGDIV{7}{12}{84}", 1500, 3150, 3300, 66], ["LONGDIV{a}{b}{c+d}", 1500, 4770, 3300, 66]],
  "빈 묶음은 한 줄 높이": [["{} OVER {}", 1500, 1500, 3450, 66], ["{} ATOP 2", 1500, 1650, 3150, 67], ["SQRT", 1500, 2505, 1725, 87], ["not {}", 900, 525, 900, 86]],
  "빈 첨자는 없는 것과 같다": [["=2a _{} +18d", 900, 4095, 900, 86], ["= int _{} ^{} {LEFT ( 6x ^{2} -4x+3 RIGHT ) `dx}", 900, 8488, 1698, 66]],
  "격자 밖 묶음의 # 뒤는 버린다": [["VMATRIX{a & b # c & d}", 1500, 8925, 1500, 86], ["VMATRIX", 1500, 7425, 1500, 86]],
  "장식·관계": [["bar{x}", 900, 615, 1080, 88], ["rm vec OP", 900, 1365, 1080, 88], ["H = hat {H}", 900, 2403, 1080, 88], ["a UNDER{x} b", 1500, 2475, 1800, 71], ["REL -> {f} {g}", 1500, 1575, 3525, 65]],
}

/** 글꼴이 HancomEQN 인 수식의 저장값: 보도자료와 연구 보고서, 글자 폭 표본 */
const EQN: Stored[] = [
  ["{Cb-Ct} over {Cb} TIMES 100", 1100, 6412, 2580, 65], ["{hat{p _{G}}}", 1200, 1125, 1690, 75], ["{hat{p _{G}}} = {1} over {N}  TIMES  {hat{H _{G}}}", 1200, 6270, 2760, 66], ["y _{i, G}", 1200, 1631, 1450, 71],
  ["{hat{d _{i}}} =N TIMES  {SIGMA  _{k} y _{ik}} over {SIGMA  _{k} N _{k}}", 1200, 7338, 3260, 63], ["y p d i n", 900, 2250, 900, 86], ["H = G + M TIMES N", 900, 5757, 900, 86], ["rm AQ~M", 900, 2700, 900, 86],
]

const build = (script: string, size: number, eqn = false): EqBox => layout(parseEquation(script)!, { u: size, p: size, eqn })

describe("수식 조판: 저장된 상자", () => {
  for (const [rule, list] of Object.entries({ ...RULES, "글꼴 HancomEQN": EQN })) {
    it(`${rule}: 폭·높이 0.02pt, 기준선 1% 안`, () => {
      for (const [script, size, w, h, bl] of list) {
        const b = build(script, size, list === EQN), high = b.up + b.dn
        assert.ok(Math.abs(b.w - w) <= 2, `${script}: 폭 ${b.w} ≠ ${w}`)
        // 첨자 괄호 높이는 화소 반올림 때문에 3 까지 다르다
        assert.ok(Math.abs(high - h) <= 3, `${script}: 높이 ${high} ≠ ${h}`)
        const line = 100 * (b.up + AXIS * size) / high
        assert.ok(Math.abs(line - bl) <= 1, `${script}: 기준선 ${line} ≠ ${bl}`)
      }
    })
  }
})

/** 옛 판(version 이 빈 수식)의 저장값: 법령 별지 서식과 보도자료, 재정분석 표본 */
const OLD: Stored[] = [
  ["B", 800, 786, 960, 84], ["X", 800, 846, 960, 84], ["l", 800, 426, 960, 84], ["A_1", 800, 1239, 1120, 72], ["b_O", 800, 1119, 1120, 72], ["mm^2", 1000, 2376, 1340, 86], ["(B-B_O )^2", 800, 4138, 1232, 75],
  ["cos b", 800, 2076, 960, 84], ["tan b prime = tan b / cos l", 1000, 9300, 1200, 84], ["Y=y⋅v", 1000, 4530, 1200, 84], ["L-L_O", 800, 2865, 1120, 72], ["l=a(L-L_O)", 1000, 6750, 1400, 72],
  ["sqrt {가구원수}", 1000, 4984, 1300, 85], ["SUM N", 1000, 2265, 1200, 84], ["K`=`{M_C over M_V} `>= `1", 800, 5678, 2192, 64], ["{[{sum X }over{sum S}]} over{[ {1}over{sum S}]}", 800, 3995, 3696, 59],
  ["pile{pile{연령`보정``#일일평균노출량}#(mg/kg/day)} `= {sum _{i} ^{N} 일일평생노출량  _{i}} over {sum _{i} ^{N} 평균기간  _{i}} `", 1000, 18433, 4900, 58],
]

describe("수식 조판: 옛 판 수식의 저장된 상자", () => {
  // 저장된 폭은 만든 컴퓨터의 화소로 반올림한 값이라 인쇄 폭으로 놓는 우리와 조금 다르다
  it("높이 0.02em, 기준선 1%, 폭(왼쪽 여백 2/9em 포함) 9% 안", () => {
    for (const [script, size, w, h, bl] of OLD) {
      const z = { u: size, p: size, old: size / 1000 }, b = layout(parseEquation(script, true)!, z), high = b.up + b.dn, wide = b.w + size * 2 / 9
      assert.ok(Math.abs(high - h) <= 0.02 * size, `${script}: 높이 ${high} ≠ ${h}`)
      const line = 100 * (b.up + axisOf(z)) / high
      assert.ok(Math.abs(line - bl) <= 1, `${script}: 기준선 ${line} ≠ ${bl}`)
      assert.ok(Math.abs(wide / w - 1) <= 0.09, `${script}: 폭 ${wide} ≠ ${w}`)
    }
  })
})

describe("수식 조판: 옛 판 수식의 그리기", () => {
  const frame = (w: number, h: number, baseLine: number, size: number) => ({ x: 1000, y: 1000, w, h, baseLine, size, color: "#000000", old: true })
  const tag = (svg: string, c: string): string => [...svg.matchAll(/<text ([^>]*)>(.*?)<\/text>/g)].find(m => m[2].includes(`>${c}</tspan>`))![1]
  const size = (svg: string, c: string): number => Number(/font-size="([\d.]+)"/.exec(tag(svg, c))![1])
  it("글자 모양은 그대로 두고 자리만 저장된 폭에 맞춰 펼친다. 글자가 겹칠 만큼 좁으면 누른다", () => {
    const at = (w: number): Array<[string, number]> => spans(equationSvg("B=x", frame(w, 960, 84, 800))!).sort((a, b) => a[1] - b[1]).map(s => [s[0], s[1] - 10])
    const one = at(2400), two = at(4800)
    assert.deepEqual(one.map(g => g[0]), ["B", "=", "x"])
    // 왼쪽 여백(2/9em)도 함께 늘어난다. 글자는 제 폭(10px·13px·7px)의 가운데이고 이탤릭은 0.08em 오른쪽
    const center = [300 + 64, 390, 210 + 64].map(v => v / 100)
    for (const i of [0, 1, 2]) assert.ok(Math.abs((two[i][1] - center[i]) / (one[i][1] - center[i]) - 2) < 0.05, `${one[i]} ${two[i]}`)
    assert.ok(!equationSvg("B=x", frame(4800, 960, 84, 800))!.includes("transform"))
    // 자연 폭은 2.78em 이다. 그 0.9 배까지는 자리만 좁힌다
    assert.deepEqual([0.92, 0.84].map(k => equationSvg("B=x", frame(Math.round(2.78 * 800 * k), 960, 84, 800))!.includes("transform")), [false, true])
    assert.match(equationSvg("B=x", frame(1200, 960, 84, 800))!, /^<g transform="matrix\(0\.\d+ 0 0 1 /)
  })
  it("글자와 연산 기호는 1.1배로, × 와 문장부호는 제 크기로 찍힌다. 곧은 글자는 새 판처럼 올려 그리고 마침표와 쉼표만 기준선에 둔다(좌표전환계산부·각주 표본의 인쇄)", () => {
    const svg = equationSvg("2.5 A(b)=c × 3+4-6/7,8", frame(18000, 1200, 84, 1000))!
    assert.deepEqual([..."25A(b)=c3+−/.×,"].map(c => size(svg, c)), [...Array(12).fill(11), 10, 10, 10])
    const y = (c: string): number => spans(svg).find(s => s[0] === c)![2]
    for (const c of "2(=+−/") assert.ok(Math.abs(y("A") - y(c) - 0.35) < 0.011, `${c} ${y(c)} ${y("A")}`)
    for (const c of ".,") assert.equal(y(c), y("A"), c)
    // = 는 폭이 0.75em 인 글꼴, × 는 0.41em 인 글꼴이다
    assert.ok(tag(svg, "=").includes(`font-family="'HancomEQN'`) && tag(svg, "×").includes(`font-family="'Times New Roman'`))
  })
  it("소괄호는 칸(0.375em) 가운데보다 안쪽 글자 가까이 놓인다(소비자물가·각주 표본의 인쇄)", () => {
    const own = layout(parseEquation("(가)", true)!, { u: 1000, p: 1000, old: 1 }).w, at = spans(equationSvg("(가)", frame(own + 1000 * 2 / 9, 1200, 84, 1000))!).sort((a, b) => a[1] - b[1]).map(s => s[1])
    // 여는 괄호 칸 0.375, 뒤 1/9, 한글 1, 앞 0.5/9, 닫는 괄호 칸 0.375
    assert.ok(Math.abs(at[1] - at[0] - (1.875 + 10 / 9 + 5 - 0.45)) < 0.02, `${at}`)
    assert.ok(Math.abs(at[2] - at[1] - (5 + 5 / 9 + 1.875 - 0.4)) < 0.02, `${at}`)
  })
  it("글자 자리의 비율(상자 폭을 1 로)이 한컴 인쇄와 같다. 묶음의 앞은 1.5/9em, 뒤는 1/9em 이고 묶음 사이에 연산자만 있으면 그 뒤는 2/9em 이다", () => {
    const PRINT: Array<[string, ...number[]]> = [
      ["A=B", 0.0704, 0.3926, 0.762], ["A+B", 0.0725, 0.3938, 0.7557], ["A/B", 0.0946, 0.4675, 0.6807], ["가=나", 0.0631, 0.3857, 0.7161], ["가+나", 0.0645, 0.387, 0.7093],
      ["A={B}", 0.07, 0.3926, 0.762], ["A+{B}", 0.0712, 0.3878, 0.7596], ["{가}", 0.3084], ["%△․", 0.0691, 0.3795, 0.6893],
      ["{A}=B", 0.1324, 0.4274, 0.7764], ["{가}=나", 0.1192, 0.4178, 0.7308], ["{A}+{B}", 0.13, 0.4214, 0.78], ["{가}+{나}", 0.118, 0.4118, 0.7344], ["A{=}B", 0.0704, 0.4062, 0.7588], ["가{=}나", 0.0631, 0.3965, 0.7132],
    ]
    for (const [script, ...want] of PRINT) {
      const size = 1200, lead = size * 2 / 9, b = layout(parseEquation(script, true)!, { u: size, p: size, old: size / 1000 }), got: number[] = []
      const walk = (box: EqBox, x: number): void => { for (const p of box.parts) if (p.k === "box") walk(p.box, x + p.x); else if (p.k === "glyph") got.push((x + p.x) / (lead + b.w)) }
      walk(b, lead)
      assert.ok(got.length === want.length && got.every((v, i) => Math.abs(v - want[i]) < 0.002), `${script}: ${got.map(v => v.toFixed(4))} ≠ ${want}`)
    }
    const wide = (script: string): number => layout(parseEquation(script, true)!, { u: 1000, p: 1000, old: 1 }).w
    // × 는 앞뒤 간격이 없다(배출량 산정 기준의 ×10: 0.631em)
    assert.ok(Math.abs(wide("3 TIMES 1") - 1631) < 10)
    // 가운뎃점 두 글자는 새 판에서는 좁지만 옛 판에서는 한 글자 폭이다. ″ 는 ′ 두 개로 찍힌다(좌표전환계산부의 31.″7245)
    assert.equal(wide("a‧b"), wide("a․b"))
    assert.equal(wide("a″b"), wide("a′′b"))
    // 앞에 글꼴 전환만 있는 묶음은 식의 처음이다
    assert.equal(wide("rm {A}"), wide("{rm A}"))
  })
  /** 옛 판 식의 글자마다 [글자, 첫 글자에서 잰 가로 자리, 기준선](em) */
  const oldGlyphs = (script: string): Array<[string, number, number]> => {
    const out: Array<[string, number, number]> = []
    const walk = (b: EqBox, x: number, y: number): void => { for (const p of b.parts) if (p.k === "box") walk(p.box, x + p.x, y + p.y); else if (p.k === "glyph") out.push([p.s, (x + p.x) / 1000, (y + p.y) / 1000]) }
    walk(layout(parseEquation(script, true)!, { u: 1000, p: 1000, old: 1 }), 0, 0)
    out.sort((a, b) => a[1] - b[1])
    return out.map(([s, x, y]) => [s, x - out[0][1], y])
  }
  it("여는 괄호 뒤는 1/9em, 닫는 괄호 앞은 그 반이다(각주 표본 12pt 식의 인쇄 자리)", () => {
    for (const [script, ...want] of [["rm (SFP - 7)", 0, 0.48, 1.11, 1.86, 2.72, 3.83, 4.38], ["rm (B+D)", 0, 0.49, 1.35, 2.46, 3.27]] as Array<[string, ...number[]]>) {
      const got = oldGlyphs(script).map(g => g[1])
      assert.ok(got.length === want.length && got.every((v, i) => Math.abs(v - want[i]) < 0.015), `${script}: ${got.map(v => v.toFixed(3))} ≠ ${want}`)
    }
  })
  it("한글과 그리스 글자는 수식 글꼴보다 0.06em 아래에, 도형 기호는 수식 글꼴과 같은 줄에 놓인다(격자 표본과 교점다각망계산부의 인쇄)", () => {
    const [ga, eq, na] = oldGlyphs("가=나").map(g => g[2]), [w, , theta] = oldGlyphs("W = theta").map(g => g[2])
    assert.ok(Math.abs(ga - eq - 0.06) < 0.001 && na === ga, `${ga} ${eq}`)
    assert.ok(Math.abs(theta - w - 0.06) < 0.001, `θ ${theta} ${w}`)
    const [percent, ...rest] = oldGlyphs("%△․‧").map(g => g[2])
    assert.ok(rest.length === 3 && rest.every(y => y === percent), `△․‧ ${rest} % ${percent}`)
  })
  it("상자 높이가 식보다 커도 상자 맨 위에서부터 놓는다. 저장된 기준선은 쓰지 않는다(격자 표본의 인쇄)", () => {
    for (const [size, h, want] of [[900, 2106, 8.5], [1200, 2808, 11.37], [1800, 4212, 17.08]]) {
      const [, , y] = spans(equationSvg("A=B", frame(5000, h, 67, size))!).find(s => s[0] === "A")!
      assert.ok(Math.abs(y - 10 - want) < 0.1, `${size}: ${y - 10} ≠ ${want}`)
    }
  })
  it("겹분수가 저장된 상자 안에 든다(교점다각망계산부: 위아래 식과 겹치지 않는다)", () => {
    const svg = equationSvg("{[{sum X }over{sum S}]} over{[ {1}over{sum S}]}", frame(3995, 3696, 59, 800))!
    for (const [c, , y] of spans(svg)) assert.ok(y > 10 + 5 && y < 10 + 36.96, `${c} ${y}`)
    for (const m of svg.matchAll(/<path d="([^"]*)"/g)) for (const p of m[1].matchAll(/(-?[\d.]+) (-?[\d.]+)/g)) assert.ok(Number(p[2]) > 9.9 && Number(p[2]) < 47, p[0])
  })
  it("붙여 쓴 닫는 소괄호는 첨자에 들고, 묶음 안의 rm 은 묶음에서 끝난다", () => {
    const paren = (old: boolean): number => size(equationSvg("l=a(L-L_O)", { ...frame(6750, 1400, 72, 1000), old })!, ")")
    assert.ok(paren(true) < 7.5 && paren(false) === 10, `${paren(true)} ${paren(false)}`)
    for (const [old, italic] of [[true, true], [false, false]]) assert.equal(tag(equationSvg("{rm a} b", { ...frame(1500, 1200, 84, 1000), old })!, "b").includes("italic"), italic)
  })
  it("{…} 없는 COL 과 COLOR 가 든 식은 비어 있다", () => {
    for (const s of ["g_coll = 1.2 ( P over {g} )", "a+coll", "COLOR{255,0,0}{x} y"]) {
      assert.equal(equationSvg(s, frame(3000, 1200, 84, 1000)), "", s)
      assert.notEqual(equationSvg(s, { ...frame(3000, 1200, 84, 1000), old: false }), "", s)
    }
    assert.notEqual(equationSvg("g_call", frame(3000, 1200, 84, 1000)), "")
  })
  it("그리스 글자는 곧은 본문 글꼴, U+2024 는 가운뎃점이다", () => {
    const svg = equationSvg("b = beta ․ C", frame(5000, 1200, 84, 1000))!
    assert.ok(!tag(svg, "β").includes("italic") && tag(svg, "β").includes(`font-family="'Haansoft Batang'`) && !tag(svg, "β").includes("HYhwpEQ"))
    assert.ok(tag(svg, "b").includes("italic") && svg.includes(">·</tspan>") && !svg.includes("․"))
  })
  it("한글이 든 식은 저장된 폭에 맞춰 칸을 줄인다. 오른쪽이 비어 있어도 넘치지 않는다", () => {
    const s = "평점 = 입찰가격평가 배점한도 TIMES LEFT ( {최저입찰가격} over {당해입찰가격}  RIGHT )", svg = equationSvg(s, { ...frame(20950, 2808, 67, 1200), room: () => 40000 })!
    assert.ok(!svg.includes("transform") && size(svg, "평") < 12)
    for (const [c, x] of spans(svg)) assert.ok(x < 10 + 209.5, `${c} ${x}`)
  })
  it("version 이 적혀 있고 비어 있을 때만 옛 판이다", async () => {
    const small = async (attrs: string): Promise<boolean> => size(await draw("l=a(L-L_O)", `baseLine="72" baseUnit="1000"${attrs}`, 6750, 1400), ")") < 7.5
    assert.deepEqual([await small(` version=""`), await small(""), await small(` version="Equation Version 60"`)], [true, false, false])
  })
})

/** 글자마다 [글자, 자리 왼쪽, 기준선]: 식의 왼쪽 끝과 기준선이 원점, 단위 em */
function glyphs(script: string, size = 900): Array<[string, number, number]> {
  const out: Array<[string, number, number]> = []
  const walk = (b: EqBox, x: number, y: number): void => {
    for (const p of b.parts) {
      if (p.k === "box") walk(p.box, x + p.x, y + p.y)
      else if (p.k === "glyph") out.push([p.s, (x + p.x) / size, (y + p.y) / size - AXIS])
    }
  }
  walk(build(script, size), 0, 0)
  return out
}
const parts = (b: EqBox): EqPart[] => b.parts.flatMap(p => (p.k === "box" ? parts(p.box) : [p]))
/** PDF 의 글자 자리는 0.12pt 눈금이라 0.02em 까지 본다 */
const near = (a: number, b: number, what: string): void => assert.ok(Math.abs(a - b) < 0.02, `${what}: ${a} ≠ ${b}`)

describe("수식 조판: 한컴 PDF 글자 자리(em)", () => {
  it("첨자: 윗첨자는 기준선 0.44 위, 아래첨자는 0.254 아래, 대문자 뒤 윗첨자는 0.15 오른쪽", () => {
    const up = glyphs("x^2")[1], down = glyphs("a_6")[1], cap = glyphs("B^C")
    near(up[2], -0.44, "윗첨자")
    near(down[2], 0.254, "아래첨자")
    // B 의 자리는 9px(675)
    near(cap[1][1] - 675 / 900, 0.15, "대문자 뒤")
    // 아래첨자가 더 넓으면 오른쪽으로 나간 몫이 없으니 연산자의 간격도 그대로다
    const gap = (s: string): number => { const g = glyphs(s); return g.find(x => x[0] === "+")![1] - g.find(x => x[0] === "b")![1] }
    near(gap("X_{ab}^2 +1"), gap("x_{ab}^2 +1"), "넓은 아래첨자 뒤")
  })
  it("분수: 분자 기준선은 0.65 위, 분모는 0.65 아래(축에서), 가로줄은 식 안에서 수평", () => {
    const g = glyphs("9 over 2"), top = g.find(x => x[0] === "9")!, bottom = g.find(x => x[0] === "2")!
    near(top[2], -0.65, "분자")
    near(bottom[2], 0.65, "분모")
    const rule = parts(build("9 over 2", 900)).find(p => p.k === "rule")
    assert.ok(rule && rule.k === "rule" && rule.y1 === rule.y2 && rule.x1 > 0 && rule.x2 < 900)
  })
  it("가로줄: 분수 줄은 축에서 0.05 아래(옛 판은 축), 근호 줄은 오른쪽 끝에서 0.03·윗줄은 0.07 안쪽, 화살표는 0.04 밖까지", () => {
    /** 화살촉 끝은 두 획이 꺾이는 곳이라 길의 끝보다 이만큼 더 나가 칠해진다 */
    const tip = 0.02 / Math.sin(Math.atan2(0.11, 0.13))
    /** 가로로 긋는 것마다 길의 [식 왼쪽 끝에서, 식 오른쪽 끝에서, 축에서](em) */
    const strokes = (script: string, old?: number): number[][] => {
      const box = layout(parseEquation(script, old !== undefined)!, { u: 1000, p: 1000, old }), out: number[][] = []
      const go = (b: EqBox, x: number, y: number): void => b.parts.forEach(p => {
        if (p.k === "box") go(p.box, x + p.x, y + p.y)
        else if (p.k === "rule") out.push([x + p.x1, x + p.x2, y + p.y1])
        else if (p.k === "shape") for (const ink of shapeInk({ ...p, x: x + p.x, y: y + p.y })) {
          const q = [...ink.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => [Number(m[1]) * 100, Number(m[2]) * 100]), xs = q.map(v => v[0])
          out.push([Math.min(...xs), Math.max(...xs), q[0][1]])
        }
      })
      go(box, 0, 0)
      return out.map(([a, b, y]) => [a / 1000, (b - box.w) / 1000, y / 1000])
    }
    near(strokes("9 over 2")[0][2], 0.05, "분수 줄")
    near(strokes("9 over 2", 1)[0][2], 0, "옛 판 분수 줄")
    near(strokes("9 over 2")[0][0], 0.104, "분수 줄 왼쪽")
    near(strokes("9 over 2")[0][1], -0.104, "분수 줄 오른쪽")
    near(strokes("sqrt{2x}").at(-1)![1], -0.03, "근호 줄 끝")
    // 옛 판의 근호는 상자가 본문에서 끝나므로 줄도 끝까지 간다
    assert.equal(strokes("sqrt{2x}", 1).at(-1)![1], 0)
    const [bar] = strokes("bar{rm AB}"), [vec] = strokes("vec{rm AB}"), [dyad] = strokes("dyad{rm AB}")
    for (const [got, left, right, what] of [[bar, 0.05, -0.07, "윗줄"], [vec, 0.03, 0.04 - tip, "화살표"], [dyad, -0.03 + tip, 0.06 - tip, "양쪽 화살표"]] as Array<[number[], number, number, string]>) {
      near(got[0], left, `${what} 왼쪽`)
      near(got[1], right, `${what} 오른쪽`)
    }
    near(bar[2] - vec[2], 0.1, "화살표는 윗줄보다 위")
    near(dyad[2], bar[2], "양쪽 화살표는 윗줄 높이")
    // 촉은 길이 0.13·반높이 0.11(칠해진 반높이 0.129)
    const [start, , upper, end, lower] = points("vec", 0.2, 1)
    for (const wing of [upper, lower]) { near(end[0] - wing[0], 0.13, "촉 길이"); near(Math.abs(wing[1] - start[1]), 0.11, "촉 반높이") }
  })
  it("적분은 첨자를 오른쪽에, 합은 위아래 가운데에 둔다", () => {
    const int = glyphs("int _{0} ^{1}"), sum = glyphs("sum _{3} ^{5}")
    near(int.find(x => x[0] === "1")![2], -0.995, "적분 위")
    near(int.find(x => x[0] === "0")![2], 0.894, "적분 아래")
    assert.ok(int.find(x => x[0] === "1")![1] > int.find(x => x[0] === "0")![1])
    near(sum.find(x => x[0] === "5")![2], -1.135, "합 위")
    near(sum.find(x => x[0] === "3")![2], 0.91, "합 아래")
    assert.equal(sum[0][1], sum[1][1])
  })
  it("붙여 쓴 첨자는 빈칸까지 모두, 띄어 쓴 연산자는 첨자 밖에", () => {
    assert.ok(glyphs("2^3-1").slice(1).every(g => g[2] < -0.4))
    const g = glyphs("2^3 -1")
    assert.ok(g[1][2] < -0.4 && g[2][2] === 0 && g[3][2] === 0)
  })
  it("rm 은 묶음을 넘어 이어지고 분수에서는 분모를 먼저 지난다", () => {
    const face = (s: string): string => parts(build(s, 900)).filter(p => p.k === "glyph").map(p => (p.k === "glyph" ? `${p.s}${p.face === "rm" ? "r" : "i"}` : "")).sort().join(" ")
    assert.equal(face("{rm a} b"), "ar br")
    assert.equal(face("{rm a} over {b} c"), "ar bi cr")
    assert.equal(face("rm a it b sin x"), "ar bi ir nr sr xi")
  })
  it("함수 이름은 숫자나 글자를 붙여 써도, 글자나 상자 뒤 연산자 낱말 다음에도 로만체다. 글에 이어진 연산자 낱말 다음이면 그때의 글꼴이다", () => {
    const letters = (s: string): string => parts(build(s, 900)).flatMap(p => (p.k === "glyph" && /[a-z]/i.test(p.s) ? [p.s + (p.face === "rm" ? "r" : "i")] : [])).join(" ")
    assert.equal(letters("=ln4-ln2"), "lr nr lr nr")
    assert.equal(letters("f(lnt)"), "fi lr nr ti")
    // 명세의 예약어 deg 는 로만체 글, DEG 는 도 기호다. or 는 명세에 없지만 PDF 에서 로만체다
    assert.equal(letters("deg`p"), "dr er gr pi")
    assert.equal(letters("90DEG"), "")
    assert.equal(letters("1`or~x"), "or rr xi")
    // 연산자 낱말이 글(글자·수·역따옴표 빈칸)에 이어 올 때
    assert.equal(letters("x LEQ sin y"), "xi si ii ni yi")
    assert.equal(letters("y TIMES 4 TIMES cos` a"), "yi ci oi si ai")
    assert.equal(letters("a ` cdot cos b"), "ai ci oi si bi")
    assert.equal(letters("rm A =2 TIMES 2 TIMES sin x"), "Ar sr ir nr xr")
    // 연산자 낱말 앞이 상자이거나, 연산자가 기호이거나, 사이에 빈칸 글자가 있을 때
    assert.equal(letters("bar{x} TIMES cos y"), "xi cr or sr yi")
    assert.equal(letters("x = cos y"), "xi cr or sr yi")
    assert.equal(letters("x TIMES `cos y"), "xi cr or sr yi")
    // 띄어 그린 함수 이름 뒤는 rm 상태가 풀린다
    assert.equal(letters("rm bar{A} cdot sin x cdot cos y"), "Ar sr ir nr xi ci oi si yi")
    assert.equal(letters("rm 2 sin x"), "sr ir nr xr")
  })
  it("글자 뒤의 함수 이름과 상자 뒤 연산자 낱말 다음의 함수 이름은 0.125em 띈다", () => {
    const at = (s: string, c: string): number => glyphs(s).find(g => g[0] === c)![1]
    near(at("a cos b", "c") - at("a b", "b"), 0.125, "글자 뒤")
    near(at("bar{x} TIMES cos b", "c") - at("bar{x} TIMES c", "c"), 0.125, "상자 뒤 연산자 낱말 다음")
    near(at("2 cos b", "c") - at("2 c", "c"), 0, "수 뒤")
    near(at("bar{x} cos b", "c") - at("bar{x} c", "c"), 0, "상자 뒤")
  })
  it("한컴처럼 initial 은 in 과 it 로 나눠 읽는다(PDF 의 (A-h_{initial}) 이 ∈ial)", () => {
    assert.equal(glyphs("initial").map(g => g[0]).join(""), "∈ial")
    assert.equal(glyphs("final").map(g => g[0]).join(""), "final")
  })
  it("명령 이름은 모두 대문자, 모두 소문자, 첫 글자만 대문자일 때만 읽는다. Vert 는 겹줄, vert 는 한 줄이다", () => {
    const drawn = (s: string): string => parts(build(s, 1100)).map(p => (p.k === "glyph" ? p.s : p.k === "shape" ? `<${p.name}>` : "-")).join("")
    assert.deepEqual(["Vert x Vert", "VERT", "vert", "vErT", "Rm A", "rM A", "a iT B", "1 Over 2", "1 oVer 2", "Bar {x}", "bAr {x}"].map(drawn), ["‖x‖", "‖", "|", "vErT", "A", "rMA", "aiTB", "21-", "1oVer2", "x<bar>", "bArx"])
  })
  it("== 는 앞뒤를 = 보다 좁은 0.14em 띄운다. 수식 글꼴에 없는 가운뎃점(U+2024·2027)과 프라임은 한컴바탕의 폭, § 는 0.5em 이다", () => {
    const at = (s: string, c: string): number => glyphs(s, 1500).find(g => g[0] === c)![1], s = "s _{j.c.m} ^{2007} ``` == `` {c _{j.m} ^{2007}} over {x _{j} ^{2007}}"
    near(at(s, "≡") - at(s, "s"), 2.56, "≡ 앞")
    near(at(s, "x") - at(s, "s"), 4.2, "≡ 뒤")
    /** 둘째 글자의 칸(em) */
    const slot = (script: string, size: number): number => { const g = glyphs(script, size); return g[2][1] - g[1][1] }
    // 저장된 상자는 6pt 에서 1px, PDF 본문은 15pt 에서 0.176em
    for (const dot of "․‧") { near(slot(`4${dot}가`, 600), 0.125, `6pt ${dot}`); near(slot(`4${dot}가`, 1200), 0.1875, `12pt ${dot}`) }
    for (const [c, em] of [["′", 0.27], ["″", 0.44], ["‴", 0.55]] as Array<[string, number]>) near(slot(`4${c}가`, 2400), em, c)
    near(slot("4§가", 600), 0.5, "§(PDF 311쪽)")
  })
  it("행렬은 줄마다 칸 수가 달라도 칸을 차례대로 채운다", () => {
    const order = (s: string): string => {
      const g = glyphs(s, 1500), ys = [...new Set(g.map(x => x[2]))].sort((a, b) => a - b)
      return ys.map(y => g.filter(x => x[2] === y).sort((a, b) => a[1] - b[1]).map(x => x[0]).join("")).join("/")
    }
    assert.equal(order("PMATRIX{a # b & c # d & e & f}"), "abc/def")
    assert.equal(order("MATRIX{a & b # c # d & e}"), "ab/cd/e")
    // 빈 줄도 칸 하나를 쓴다
    assert.equal(order("MATRIX{a & b # # c & d}"), "ab/c/d")
    assert.equal(order("MATRIX{a & b # c & d}"), "ab/cd")
    // 모자란 칸은 {} 를 적은 것과 같다
    const same = (s: string, full: string): void => {
      const [a, b] = [s, full].map(x => build(x, 1500))
      assert.deepEqual([a.w, a.up, a.dn, glyphs(s)], [b.w, b.up, b.dn, glyphs(full)], s)
    }
    same("MATRIX{a & i & j # c}", "MATRIX{a & i & j # c & {} & {}}")
    same("MATRIX{i & b & j # c # # # }", "MATRIX{i & b & j # c & {} & {} # {} & {} & {} # {} & {} & {} # {} & {} & {}}")
    same("MATRIX{i & i & i # i # i # i}", "MATRIX{i & i & i # i & i & i # {} & {} & {} # {} & {} & {}}")
    // 인자가 없는 명령은 칸이나 줄을 삼키지 않는다
    same("MATRIX{bar & b # sqrt # c & hat}", "MATRIX{bar{} & b # sqrt{} # c & hat{}}")
  })
  it("근호 바로 뒤의 (…) 는 OF 가 뒤따를 때만 지수이고 아니면 근호 본체다. 이어 쓴 글자는 근호 밖이다", () => {
    assert.ok(Math.abs(build("SQRT(3) of x", 1500).w - 2861) < 4, "명령 목록의 저장 폭")
    assert.deepEqual(glyphs("sqrt(x)y"), glyphs("sqrt{(x)} y"))
  })
  it("닫는 } 는 앞 명령의 글자가 되지 않는다. 버린 입력 뒤는 괄호 밖까지 버린다", () => {
    const names = (s: string): string => glyphs(s).map(g => g[0]).sort().join("")
    const not = glyphs("{a NOT} over {2}")
    assert.ok(names("{a NOT} over {2}") === "2a" && not.find(g => g[0] === "a")![2] < -0.5, JSON.stringify(not))
    assert.ok(!names("{sqrt} of 3").includes("}"))
    assert.deepEqual(["y^{a^} + b", "y(a^) + b", "y^(a^) + b"].map(s => names(s).includes("b")), [false, false, false])
  })
  it("LEFT 와 RIGHT 가 받은 괄호는 다른 괄호의 짝이 아니다", () => {
    const half = glyphs("x^( LEFT [ 0, 1 RIGHT ) ) + c")
    assert.ok(half.filter(g => g[0] === ")").every(g => g[2] < -0.3) && half.find(g => g[0] === "c")![2] === 0, JSON.stringify(half))
    const sum = glyphs("sum {LEFT { a RIGHT .} over 2")
    assert.ok(sum.find(g => g[0] === "a")![2] < -0.5, "합의 본체가 아니라 분자다")
  })
  it("{…} 가 뒤따르지 않는 col 은 낱말의 글자다(새 판)", () => {
    const names = (s: string): string => glyphs(s).sort((a, b) => a[1] - b[1]).map(g => g[0]).join("")
    assert.deepEqual(["T_{cold} + b", "column + b"].map(names), ["Tcold+b", "column+b"])
    assert.equal(names("matrix{col{a#b}col{c#d}}").length, 4)
    assert.deepEqual(glyphs("matrix{col & b # c & d}"), glyphs("matrix{{col} & b # c & d}"))
  })
  it("SCALE 은 식의 글자 크기에 대한 비율이라 겹쳐 써도 곱하지 않는다", () => {
    const sizes = (s: string): string => parts(build(s, 1000)).flatMap(p => (p.k === "glyph" ? [`${p.s}${Math.round(p.size)}`] : [])).join(" ")
    assert.equal(sizes("scale 50 {a scale 50 b} c"), "a500 b500 c500")
    assert.equal(sizes("scale 70 a scale 90 b"), "a700 b900")
    assert.equal(sizes("{scale 70 a} b"), "a700 b1000")
    assert.equal(sizes("{scale 50 a} scale 50 b"), "a500 b500")
    assert.equal(sizes("scale 1 {scale 1000 a}"), "a10000")
  })
  it("CASES·LPILE·EQALIGN 은 줄의 왼쪽을, RPILE 은 오른쪽을, PILE 은 가운데를 맞춘다", () => {
    for (const [how, at] of [["CASES", 0], ["LPILE", 0], ["EQALIGN", 0], ["RPILE", 1], ["PILE", 0.5]] as Array<[string, number]>) {
      const g = glyphs(`${how}{1 # 234}`)
      near(g.find(x => x[0] === "1")![1] - g.find(x => x[0] === "2")![1], at, how)
    }
  })
  it("겹친 첨자는 앞 첨자 안에 넣는다. 뒤를 버리지 않는다", () => {
    const g = glyphs("x_1^2_3")
    assert.deepEqual(g.map(x => x[0]), ["x", "1", "2", "3"])
    assert.ok(g[3][2] < g[1][2] && g[3][2] > g[2][2] && g[3][1] > g[2][1])
  })
  it("사다리 나눗셈은 제수 칸이 0.5 넓고 마지막 줄은 한 칸 오른쪽에서 시작한다", () => {
    const two = glyphs("LADDER{a & b # c & d}", 1500)
    assert.deepEqual(two.map(g => g[0]), ["a", "b", "c"])
    near(two[0][1], 0.248, "a")
    near(two[1][1], 1.247, "b")
    near(two[2][1], 1.247, "c")
    near(two[2][2] - two[0][2], 1.143, "줄 간격")
    const three = glyphs("LADDER{ 2 & 12 & 18 # 3 & 6 & 9 # 2 & 3 & }", 1600), xs = three.map(g => g[1])
    assert.equal(three.map(g => g[0]).join(""), "2121836923")
    near(xs[6], (xs[1] + xs[2]) / 2, "6 은 12 의 가운데")
    near(xs[8], xs[6], "마지막 줄의 2 는 6 아래")
    near(xs[9], xs[7], "마지막 줄의 3 은 9 아래")
  })
  it("사다리의 세로줄은 제수 오른쪽, 밑줄은 마지막 열까지다. SLADDER 는 나머지 앞에 점을 둔다", () => {
    const lines = (s: string): number[][] => parts(build(s, 1500)).flatMap(p => (p.k === "rule" ? [[p.x1, p.y1, p.x2, p.y2].map(v => v / 1500)] : []))
    const [down, across] = lines("LADDER{a & b # c & d}")
    near(down[0], 1.05, "세로줄")
    near(across[0], 1.03, "밑줄 왼쪽")
    near(across[2], 1.703, "밑줄 오른쪽")
    // a 의 기준선에서 0.206 아래
    near(across[1] - AXIS - glyphs("LADDER{a & b # c & d}", 1500)[0][2], 0.206, "밑줄 높이")
    assert.equal(lines("LADDER{2&12&28#2&6&14#3&7&}").length, 4)
    const short = glyphs("SLADDER{2&12&#2&6&0#2&3&0#1&1&}", 1500)
    assert.equal(short.map(g => g[0]).filter(c => c === "⋯").length, 3)
    const row = short.filter(g => Math.abs(g[2] - short.find(x => x[0] === "6")![2]) < 0.01).sort((a, b) => a[1] - b[1]).map(g => g[0]).join("")
    assert.equal(row, "26⋯0")
  })
  it("REL 의 <-> 는 양쪽 촉 화살표 하나, BIGG 를 단 빗금과 괄호는 그 줄의 높이까지 늘어난다(명세 그림)", () => {
    const shapes = (s: string): Array<[string, number]> => parts(build(s, 1500)).flatMap(p => (p.k === "shape" ? [[p.name, p.h]] : []))
    for (const s of ["A REL <-> {+2} {-5} B", "A BUILDREL <-> {+2} B"]) assert.deepEqual(shapes(s).map(p => p[0]), ["↔"], s)
    assert.equal(glyphs("A BUILDREL <-> {+2} B").map(g => g[0]).sort().join(""), "+2AB")
    for (const c of ["/", "("]) {
      const box = build(`{a+b} over {a-b} bigg ${c} {x+y} over {x-y}`, 1500)
      assert.deepEqual(shapes(`{a+b} over {a-b} bigg ${c} {x+y} over {x-y}`), [[c, box.up + box.dn]])
      assert.equal(box.w, build(`{a+b} over {a-b} ${c} {x+y} over {x-y}`, 1500).w)
    }
    // 옆에 높은 것이 없으면 글자 그대로다(저장된 상자도 보통 글자 크기). 늘릴 수 없는 글자도 그대로 둔다
    for (const s of ["BIGG (", "a bigg / b", "{a} over {b} bigg x"]) assert.deepEqual(shapes(s), [], s)
    const [x1, y1, x2, y2] = [...points("/", 2, 0.5)].flat()
    assert.ok(x1 < 0.1 && x2 > 0.4 && y1 > 1.8 && y2 < 0.2, "빗금은 왼쪽 아래에서 오른쪽 위로")
  })
  it("UNION 과 INTER 는 위아래 첨자를 받는 큰 기호, SMALL 을 붙인 것과 CUP·CAP 은 글자다(명세의 드모르간 그림, 16px)", () => {
    const shapes = (s: string): EqPart[] => parts(build(s, 1200)).filter(p => p.k === "shape")
    for (const [s, c] of [["UNION", "⋃"], ["INTER", "⋂"]]) {
      const [sign] = shapes(`A ${s} B`)
      assert.ok(sign?.k === "shape" && sign.name === c, s)
      // 칸 20px, 잉크는 칸 왼쪽 4px 에서 17px 까지, 축(기준선 5.76px 위)에서 위로 7px 아래로 9px
      assert.equal(build(`A ${s} B`, 1200).w - build("A B", 1200).w, 1500)
      const [ink] = shapeInk({ ...sign, x: 0, y: 0 }), at = [...ink.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => [Number(m[1]) * 100 / 75, (Number(m[2]) * 100 - sign.h / 2) / 75]), half = ink.t! / 150
      const xs = at.map(p => p[0]), ys = at.map(p => p[1]), got = [Math.min(...xs) - half, Math.max(...xs) + half, Math.min(...ys), Math.max(...ys)]
      got.forEach((v, i) => assert.ok(Math.abs(v - [4, 17, -6.7, 9][i]) < 1, `${s}: ${got.map(n => n.toFixed(1))}`))
    }
    for (const s of ["SMALLUNION", "SMALLINTER", "CUP", "CAP", "cup"]) assert.deepEqual(shapes(`A ${s} B`), [], s)
    const g = glyphs("UNION _{i} ^{n} A")
    assert.ok(g.find(x => x[0] === "n")![2] < -1 && g.find(x => x[0] === "i")![2] > 0.8)
  })
  it("긴 나눗셈은 몫을 오른쪽에 맞추고 풀이 줄을 몫의 자리마다 놓는다(명세 예시 둘이 같은 모양)", () => {
    // 줄마다 [글자, 피제수 왼쪽에서 숫자 몇 칸]
    const rows = (s: string): Array<[string, number]> => {
      const g = glyphs(s, 1500), x0 = g.find(x => x[0] === "5")![1] - 0.5
      return [...new Set(g.map(x => x[2]))].sort((a, b) => a - b).map(y => {
        const r = g.filter(x => x[2] === y && x[1] >= x0 - 0.01).sort((a, b) => a[1] - b[1])
        return [r.map(x => x[0]).join(""), Math.round((r[0][1] - x0) * 200) / 100]
      })
    }
    const auto = "LONGDIV {6}{422}{2532#24#13#12#12#12#0}", want = [["422", 1], ["2532", 0], ["24", 0], ["13", 1], ["12", 1], ["12", 2], ["12", 2], ["0", 3]]
    assert.deepEqual(rows(auto), want)
    assert.deepEqual(rows("LONGDIV {6}{422}{2532#24#~13#~12#~~12#~~12#~~~0}"), want)
    // 몫의 첫 자리가 피제수 첫 자리에 있으면 곱도 거기서 시작한다
    assert.deepEqual(rows("LONGDIV {7}{12}{85#7#15#14#1}"), [["12", 0], ["85", 0], ["7", 0], ["15", 0], ["14", 0], ["1", 1]])
    // 곱마다 밑줄 하나, 폭은 그 줄의 글만큼
    for (const s of [auto, "LONGDIV {6}{422}{2532#24#~13#~12#~~12#~~12#~~~0}"]) {
      const lines = parts(build(s, 1500)).flatMap(p => (p.k === "rule" ? [(p.x2 - p.x1) / 1500] : []))
      assert.deepEqual(lines.map(w => Math.round(w * 100) / 100), [1, 1, 1], s)
    }
  })
})

/** 높이 h·폭 w(em) 인 모양의 길을 이루는 점(em) */
const points = (name: string, h: number, w: number): Array<[number, number]> =>
  shapeInk({ k: "shape", name, x: 0, y: 0, w: w * 1000, h: h * 1000, u: 1000 }).flatMap(i => [...i.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m): [number, number] => [Number(m[1]) / 10, Number(m[2]) / 10]))

/** 모양의 가로 잉크 범위(em): 칸 왼쪽에서 */
function inkRange(name: string, em: number, w = 0.4): [number, number] {
  const u = 1000, xs: number[] = []
  for (const i of shapeInk({ k: "shape", name, x: 0, y: 0, w: w * u, h: em * u, u })) {
    for (const m of i.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)) xs.push(Number(m[1]) * 100 / u - (i.t ?? 0) / 2 / u, Number(m[1]) * 100 / u + (i.t ?? 0) / 2 / u)
  }
  return [Math.min(...xs), Math.max(...xs)]
}

describe("수식 조판: 큰 괄호의 자리(한컴 PDF 잉크, em)", () => {
  // [괄호, 높이, 칸 폭, 왼쪽 끝, 오른쪽 끝]
  const INK: Array<[string, number, number, number, number]> = [
    ["(", 2.3, 0.4, 0.1, 0.337], [")", 2.3, 0.4, 0.051, 0.288], ["(", 4, 0.4, 0.036, 0.42], [")", 4, 0.4, -0.036, 0.356],
    ["{", 2.3, 0.5, 0.111, 0.439], ["}", 2.3, 0.5, 0.112, 0.44], ["{", 4.6, 0.5, 0.013, 0.447], ["}", 4.6, 0.5, 0.013, 0.44],
    ["[", 1, 0.5, 0.247, 0.383], ["]", 1, 0.5, 0.143, 0.283], ["[", 2.1, 0.5, 0.219, 0.439], ["]", 2.1, 0.5, 0.06, 0.28], ["|", 2.1, 0.5, 0.219, 0.279],
  ]
  for (const [name, em, w, x0, x1] of INK) {
    it(`${name} 높이 ${em}em`, () => {
      const [a, b] = inkRange(name, em, w)
      near(a, x0, "왼쪽")
      near(b, x1, "오른쪽")
    })
  }
  it("한글이 조각을 쌓아 그리는 높은 괄호는 식의 위아래 끝보다 짧다", () => {
    // [괄호, 높이, 위에서 빈 만큼, 아래에서 빈 만큼]. 세로줄은 식보다 조금 아래로 내려온다. PDF 에서 글자 하나인 가장 높은 것과 조각을 쌓은 가장 낮은 것을 넣었다
    for (const [name, em, top, bottom] of [
      ["(", 2.61, 0, 0], [")", 2.61, 0, 0], ["(", 3.9, 0.2, 0.193], [")", 3.9, 0.2, 0.193],
      ["{", 2.51, 0, 0], ["}", 2.51, 0, 0], ["{", 3.2, 0.231, 0.211], ["}", 3.2, 0.231, 0.211], ["{", 4.75, 0.226, 0.202], ["}", 4.75, 0.226, 0.202],
      ["[", 1.17, 0, 0], ["]", 1.17, 0, 0], ["[", 2.15, 0.077, 0.041], ["]", 2.15, 0.077, 0.041], ["|", 1.2, 0.016, -0.016], ["|", 2.3, 0.03, -0.036], ["‖", 2.3, 0.03, -0.036],
    ] as Array<[string, number, number, number]>) {
      const [ink] = shapeInk({ k: "shape", name, x: 0, y: 0, w: 500, h: em * 1000, u: 1000 }), t = (ink.t ?? 0) / 2000, ys = points(name, em, 0.5).map(p => p[1])
      assert.ok(Math.abs(Math.min(...ys) - t - top) < 0.025 && Math.abs(em - Math.max(...ys) - t - bottom) < 0.025, `${name} ${em}: ${Math.min(...ys) - t} ${em - Math.max(...ys) - t}`)
    }
  })
  it("옛 판의 늘인 괄호는 보통 글자를 세로로만 늘인 것이라 식 아래 끝까지 내려오지 않는다", () => {
    // 분수를 싼 LEFT ( … RIGHT ): 축에서 위 1.163em, 아래 0.863em. 소괄호의 가로 자리는 글자와 같다
    const [open, close] = parts(layout(parseEquation("left( L over 80 right)", true)!, { u: 1000, p: 1000, old: 1 })).filter(p => p.k === "shape")
    for (const [p, x0, x1] of [[open, 0.067, 0.378], [close, 0, 0.31]] as Array<[Extract<EqPart, { k: "shape" }>, number, number]>) {
      const at = shapeInk(p).flatMap(i => [...i.d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(m => [Number(m[1]) / 10 - p.x / 1000, Number(m[2]) / 10])), xs = at.map(q => q[0]), ys = at.map(q => q[1])
      near(Math.min(...ys), -1.163, "위"); near(Math.max(...ys), 0.863, "아래")
      near(Math.min(...xs), x0, "왼쪽"); near(Math.max(...xs), x1, "오른쪽")
    }
    // 새 판의 분수 괄호는 식 높이를 다 쓴다. BIGG 를 단 괄호도 판을 따른다
    const last = (p: Extract<EqPart, { k: "shape" }>): number => Math.max(...shapeInk(p).flatMap(i => [...i.d.matchAll(/ (-?[\d.]+)/g)].map(m => Number(m[1]) * 100))) - p.y - p.h
    for (const s of ["left( L over 80 right)", "BIGG ( {L over 80}"]) for (const old of [undefined, 1]) {
      const p = parts(layout(parseEquation(s, !!old)!, { u: 1000, p: 1000, old })).find(q => q.k === "shape")!
      near(last(p as Extract<EqPart, { k: "shape" }>) / 1000, old ? -0.307 : 0, `${s} ${old ? "옛 판" : "새 판"}`)
    }
    // 식이 아무리 높아도 조각을 쌓은 모양이 되지 않는다
    for (const c of "([{|") {
      const [ink] = shapeInk({ k: "shape", name: c, x: 0, y: 0, w: 500, h: 5000, u: 1000, old: true }), ys = [...ink.d.matchAll(/ (-?[\d.]+)/g)].map(m => Number(m[1]) / 10), t = (ink.t ?? 0) / 2000
      near(Math.min(...ys) - t, 0, `${c} 위`); near(Math.max(...ys) + t, 5 * 0.87, `${c} 아래`)
    }
  })
  it("닫는 괄호는 여는 괄호를 좌우로 뒤집은 모양이다", () => {
    for (const pair of ["()", "{}", "[]", "⌈⌉", "⌊⌋", "⟨⟩"]) for (const h of [1.4, 5]) {
      const [l, r] = [...pair].map(c => { const p = points(c, h, 0.5), xs = p.map(q => q[0]), a = Math.min(...xs), w = Math.max(...xs) - a; return p.map(q => [(q[0] - a) / w, q[1]]) })
      assert.ok(l.length === r.length && l.every((p, i) => Math.abs(p[0] + r[i][0] - 1) < 0.02 && Math.abs(p[1] - r[i][1]) < 0.02), `${pair} ${h}`)
    }
  })
})

const NS = `xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const equationXml = (script: string, attrs: string, w: number, h: number, pos = `treatAsChar="1"`): string =>
  `<hp:equation ${NS}${attrs}><hp:sz width="${w}" height="${h}"/><hp:pos ${pos}/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:script>${script.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</hp:script></hp:equation>`
/** 구역 XML 을 고친 HWPX 를 그린다 */
async function drawSection(markdown: string, edit: (xml: string) => string): Promise<string> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(markdown))
  const name = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
  zip.file(name, edit(await zip.file(name)!.async("string")))
  return (await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })).svg
}
/** 본문 글 뒤에 수식 하나(와 뒤에 오는 글)를 넣은 HWPX 를 그린다 */
const draw = (script: string, attrs: string, w: number, h: number, after = "", markdown = "본문입니다.", before = "본문입니다."): Promise<string> =>
  drawSection(markdown, xml => xml.replace("본문입니다.</hp:t>", `${before}</hp:t>${equationXml(script, attrs, w, h)}${after}`))
/** 수식을 가로로 누르는 변환이 있는가 */
const squeezed = (svg: string): boolean => /<g transform="matrix\([^)]*\)"><text [^>]*text-anchor="middle">/.test(svg)
/** 그린 글자마다 [글자, x, y] */
function spans(svg: string): Array<[string, number, number]> {
  return [...svg.matchAll(/<text y="([\d.-]+)"[^>]*text-anchor="middle">(.*?)<\/text>/g)].flatMap(t =>
    [...t[2].matchAll(/<tspan x="([\d.-]+)">([^<]*)<\/tspan>/g)].map(s => [s[2], Number(s[1]), Number(t[1])] as [string, number, number]))
}

describe("수식 조판: 쪽에 그리기", () => {
  it("분수를 위아래로 쌓고 가로줄을 길로 긋는다. 식의 기준선은 상자 위 + 높이 × baseLine%", async () => {
    const svg = await draw("{9} over {2} = x", `baseLine="66" baseUnit="1000" textColor="#000000"`, 3000, 2250), g = spans(svg)
    const at = (c: string) => g.find(s => s[0] === c)!
    assert.ok(at("9")[2] < at("=")[2] && at("=")[2] < at("2")[2], JSON.stringify(g))
    // 곧은 글자는 0.035em 올려 그린다
    assert.ok(Math.abs(at("x")[2] - at("=")[2] - 0.35) < 0.011, `${at("x")[2]} ${at("=")[2]}`)
    assert.ok(Math.abs(at("9")[1] - at("2")[1]) < 0.01, "분자와 분모는 가운데가 같다")
    assert.match(svg, /<path d="M[\d. ]+L[\d. ]+" fill="none" stroke="#000000" stroke-width="0\.4"\/>/)
    assert.ok(!svg.includes(">9/2"), "한 줄 글로 눌러 그리지 않는다")
    // 본문 글과 수식의 기준선이 같다
    const text = /<text x="[\d.]+" y="([\d.]+)"[^>]*>본문/.exec(svg)
    assert.ok(text && Math.abs(Number(text[1]) - at("x")[2]) < 0.12, `${text?.[1]} ≠ ${at("x")[2]}`)
  })
  it("한컴이 아무것도 그리지 않는 식은 우리도 비워 둔다. 한 줄 글은 읽지 못한 식에만 쓴다", async () => {
    const f = { x: 0, y: 0, w: 750, h: 1500, baseLine: 86, size: 1500, color: "#000000" }
    for (const s of ["OVER 2", "PHANTOM{x}", "_x", "MATRIX{}", "LSUB{i}{A}"]) assert.equal(equationSvg(s, f), "", s)
    assert.equal(equationSvg("{".repeat(200) + "x", f), null)
    const svg = await draw("OVER 2", `baseLine="86" baseUnit="1000"`, 500, 1000)
    assert.ok(!svg.includes("OVER") && spans(svg).length === 0, "눌린 글이 없다")
  })
  it("평범한 괄호는 PDF 잉크 가운데로 옮기고 * 는 위쪽에 두는 글꼴로 그린다", () => {
    const f = { x: 0, y: 0, w: 9000, h: 1000, baseLine: 86, size: 1000, color: "#000000" }, at = (s: string, c: string): number => spans(equationSvg(s, f)!).find(g => g[0] === c)![1]
    // 1000 의 자리는 소괄호 5px(3.75pt), 대괄호 4px(3pt)
    assert.ok(Math.abs(at("(", "(") - 1.875) < 0.02)
    assert.ok(Math.abs(at(")", ")") - (1.875 - 0.4)) < 0.02)
    assert.ok(Math.abs(at("[", "[") - (1.5 + 0.6)) < 0.02)
    assert.ok(Math.abs(at("]", "]") - (1.5 - 0.35)) < 0.02)
    assert.match(equationSvg("a*b", f)!, /font-family="'Times New Roman'[^"]*" text-anchor="middle"><tspan x="[\d.]+">\*</)
    // 마침표와 쉼표도 곧은 글자라 0.035em 올린다
    const y = (c: string): number => spans(equationSvg("x.,=", f)!).find(g => g[0] === c)![2]
    assert.ok(y(".") === y("=") && y(",") === y("=") && y("x") > y("="))
  })
  it("글꼴 차례는 PDF 글자와 가장 가까운 순서다. 숫자·덧뺄셈은 HancomEQN, 로마자·등호는 HYhwpEQ, 이탤릭은 기울임체가 있는 글꼴, 수식 글꼴에 없는 한글·원문자·도형·프라임은 한컴바탕", () => {
    const f = { x: 0, y: 0, w: 9000, h: 1000, baseLine: 86, size: 1000, color: "#000000" }
    const first = (s: string, c: string): string => /font-family="'([^']+)'/.exec([...equationSvg(s, f)!.matchAll(/<text ([^>]*)>(.*?)<\/text>/g)].find(m => m[2].includes(`>${c}</tspan>`))![1])![1]
    for (const [s, c, want] of [["7", "7", "HancomEQN"], ["a+b", "+", "HancomEQN"], ["a-b", "−", "HancomEQN"], ["a=b", "=", "HYhwpEQ"], ["a<b", "&lt;", "HYhwpEQ"], ["a<b", "a", "Times New Roman"], ["rm A", "A", "HYhwpEQ"], ["a leq b", "≤", "HYhwpEQ"], ["theta", "θ", "Times New Roman"], ["가", "가", "Haansoft Batang"], ["triangle", "△", "Haansoft Batang"], ["①", "①", "Haansoft Batang"], ["∾", "∾", "Haansoft Batang"], ["f prime", "′", "Haansoft Batang"], ["f″", "″", "Haansoft Batang"], ["f‴", "‴", "Haansoft Batang"], ["a‧b", "·", "Haansoft Batang"], ["a․b", "·", "Haansoft Batang"], ["a TIMES b", "×", "HYhwpEQ"]]) assert.equal(first(s, c), want, `${s} 의 ${c}`)
    assert.match(equationSvg("가", f)!, /font-family="'Haansoft Batang','HCR Batang',/)
  })
  it("글꼴이 HancomEQN 이면 그 글꼴의 폭으로 놓는다", async () => {
    const step = async (font: string): Promise<number> => { const [a, b] = spans(await draw("MM", `baseLine="86" baseUnit="900" font="${font}"`, 1800, 900)); return Math.round((b[1] - a[1]) / 0.75) }
    assert.deepEqual([await step("HancomEQN"), await step("HYhwpEQ"), await step("")], [12, 11, 11])
  })
  it("글자는 폭 순서로 놓이고 이탤릭·로만체·글색을 가린다", async () => {
    const svg = await draw("2x+sin`y", `baseLine="86" baseUnit="1100" textColor="#FF0000"`, 5000, 1125)
    const xs = spans(svg).filter(s => "2x+siny".includes(s[0])).sort((a, b) => a[1] - b[1]).map(s => s[0]).join("")
    assert.equal(xs, "2x+siny")
    const tag = (c: string): string => [...svg.matchAll(/<text ([^>]*)>(.*?)<\/text>/g)].find(m => m[2].includes(`>${c}</tspan>`))![1]
    assert.match(tag("x"), /font-style="italic".*fill="#FF0000"/)
    assert.ok(!tag("s").includes("italic") && !tag("2").includes("italic"))
    assert.match(tag("x"), /font-family="[^"]*serif"/)
  })
  it("큰 괄호·근호·적분은 글자가 아니라 상자 높이만큼 늘인 길이다", async () => {
    const svg = await draw("LEFT ( sqrt {x} over {y} RIGHT ) + int _0 ^1 f", `baseLine="66" baseUnit="1000"`, 9000, 2450)
    assert.ok(!/[()√∫]<\/tspan>/.test(svg))
    assert.ok([...svg.matchAll(/<path d="([^"]*)" fill="#000000"\/>/g)].length >= 1)
  })
  it("hat·check·tilde·arch 는 몸통 폭에 비례해 늘어난다(한컴 PDF 와 명세 그림의 잉크 폭과 가운데)", () => {
    /** 장식 잉크의 [폭, 몸통 가운데에서 오른쪽으로 벗어난 거리](em) */
    const ink = (s: string, u: number): [number, number] => {
      const svg = equationSvg(s, { x: 0, y: 0, w: 0, h: 0, baseLine: 0, size: u, color: "#000000" })!, w = build(s, u).w / u
      const xs = [...(/<path d="([^"]*)"/.exec(svg)![1]).matchAll(/(-?[\d.]+) -?[\d.]+/g)].map(m => Number(m[1]) * 100 / u)
      return [Math.max(...xs) - Math.min(...xs), (Math.max(...xs) + Math.min(...xs) - w) / 2]
    }
    // PDF 두 문서: 15pt 에서 0.32em·0.97em, 12pt 에서 1.1em
    for (const [s, u, width] of [["hat x", 1500, 0.32], ["hat{s _{c.m} ^{2007}}", 1500, 0.97], ["{hat{tau _{MSM}}}", 1200, 1.1]] as Array<[string, number, number]>) {
      const [got, shift] = ink(s, u)
      assert.ok(Math.abs(got - width) < 0.1 && shift > 0.02 && shift < 0.1, `${s} ${got} ${shift}`)
    }
    // 띠 위에서 0.04em 부터 0.17em 까지. i 처럼 좁은 글자 위에서도 0.3em 은 된다
    const roof = points("hat", 0.2, 1).map(p => p[1])
    near(Math.min(...roof), 0.04, "hat 위"); near(Math.max(...roof), 0.17, "hat 아래"); near(ink("hat i", 1000)[0], 0.3, "좁은 글자")
    // 명세 그림: 글자 크기 20px, A 하나가 15px
    for (const [how, px] of [["hat", [8, 14, 21]], ["check", [7, 14, 22]], ["arch", [11, 20, 30]], ["tilde", [10, 20, 30]]] as Array<[string, number[]]>)
      px.forEach((want, k) => {
        const [got, shift] = ink(`${how} {${"A".repeat(k + 1)}}`, 1500)
        assert.ok(Math.abs(got * 20 - want) < 3.1 && shift > -0.03 && shift < 0.08, `${how} ${k + 1}글자 ${got * 20} ≠ ${want}, 가운데에서 ${shift}`)
      })
  })
  it("상자 높이가 저장값과 다르면 저장된 기준선에, 같으면 상자 위에서 잰 자리에 놓는다", () => {
    const y = (h: number, baseLine: number): number => spans(equationSvg("x", { x: 0, y: 1000, w: 0, h, baseLine, size: 1000, color: "#000000" })!)[0][2]
    // 한 줄 식은 13px(9.75pt) 이고 기준선은 그 위에서 8.475pt 아래다
    assert.equal(y(2000, 60), 22)
    assert.equal(y(975, 60), 18.48)
  })
  it("저장된 상자보다 넓으면 폭에 맞춰 누르고, 한글은 자리부터 줄인다", () => {
    const f = { x: 1000, y: 1000, h: 900, baseLine: 86, size: 900, color: "#000000" }
    const narrow = equationSvg("a+b+c+d", { ...f, w: 2000 })!
    assert.match(narrow, /^<g transform="matrix\(0\.\d+ 0 0 1 [\d.]+ 0\)">/)
    // 만든 컴퓨터마다 1px(75) 은 다르게 저장되므로 그만큼은 누르지 않는다
    const own = build("a+b+c+d", 900).w
    assert.deepEqual([70, 80].map(d => equationSvg("a+b+c+d", { ...f, w: own - d })!.includes("transform")), [false, true])
    const hangul = equationSvg("가나다라", { ...f, w: 2700 })!
    assert.ok(!hangul.includes("transform"), "3/4 폭 자리에 넣고 누르지 않는다")
    assert.match(hangul, /font-size="[67]\.\d+"/)
    // 조금 모자라면 모자란 만큼만 줄인다: 네 칸이 상자(와 1px)를 채우고 글자는 여백이 남아 제 크기다
    const little = equationSvg("가나다라", { ...f, w: 3300 })!, at = spans(little).map(s => s[1])
    assert.match(little, /font-size="9"/)
    assert.ok(Math.abs(at[3] - at[0] - 33.75 * 3 / 4) < 0.02, `${at}`)
    assert.ok(!equationSvg("가나다라", { ...f, w: 3600 })!.includes("transform"))
    // 칸은 0.58배까지 줄인다(8pt 의 10px 일곱 칸 5250 → 3045). 상자가 그보다 좁으면 그 크기로 두고 누른다
    assert.deepEqual([3000, 2950].map(w => equationSvg("가나다라마바사", { ...f, size: 800, w })!.includes("transform")), [false, true])
    assert.match(equationSvg("가나다라마바사", { ...f, size: 800, w: 2000 })!, /font-size="4\.99"/)
  })
  it("분모처럼 줄지 않는 쪽이 폭을 정하는 식은 한글을 상자에 드는 가장 큰 크기까지만 줄인다", () => {
    // 끝의 값은 [한글 크기, 누르는가]. 넷째는 상자가 분모보다도 좁아 식을 누르지만, 분모 폭에 드는 한글은 줄이지 않는다
    for (const [s, size, w, want, squeeze] of [
      ["{가나다} over {abcdef}", 900, 2950, 9, false], ["{건축면적} over {A _{1} +A _{2}}", 1000, 4065, 9.9, false], ["{시료채취량} over {W TIMES 1000}", 1000, 4755, 9.46, false], ["{가나다} over {abcdef}", 900, 2500, 9, true],
    ] as Array<[string, number, number, number, boolean]>) {
      const svg = equationSvg(s, { x: 0, y: 0, w, h: 2000, baseLine: 66, size, color: "#000000" })!
      const got = [...svg.matchAll(/font-size="([\d.]+)" font-family="'Haansoft Batang'/g)].map(m => Number(m[1]))
      assert.ok(got.length === 1 && Math.abs(got[0] - want) < 0.03 && svg.includes("transform") === squeeze, `${s} 폭 ${w}: ${got} ≠ ${want}`)
    }
  })
  it("상자가 조금 좁은 한글 식의 글자 자리는 한컴 인쇄와 0.1em 안에서 같다(저장 폭 9705, 제 폭 9873)", () => {
    const svg = equationSvg("참석비율`= {참여횟수} over {개최횟수}  TIMES 100%", { x: 0, y: 0, w: 9705, h: 1890, baseLine: 65, size: 800, color: "#000000" })!
    const x = (c: string): number => spans(svg).find(s => s[0] === c)![1] / 8
    // 한컴 PDF 에서 첫 글자부터 잰 자리(em)
    for (const [c, want] of [["비", 1.87], ["율", 2.82], ["개", 5.29], ["여", 6.23], ["최", 6.23]] as Array<[string, number]>) assert.ok(Math.abs(x(c) - x("석") - (want - 0.94)) < 0.1, `${c} ${x(c) - x("석")}`)
  })
  it("대체 글꼴 기호가 든 식은 기호 칸의 여백부터 줄이고 나머지만 누른다(한글이 저장한 rm triangle ABC 폭 2100)", () => {
    const f = { x: 0, y: 0, w: 2100, h: 1125, baseLine: 78, size: 900, color: "#000000" }
    const size = (svg: string, c: string): number => Number([...svg.matchAll(/<text [^>]*font-size="([\d.]+)"[^>]*>(.*?)<\/text>/g)].find(m => m[2].includes(`>${c}<`))![1])
    const svg = equationSvg("rm triangle ABC", f)!, k = Number(/^<g transform="matrix\(([\d.]+) 0 0 1 /.exec(svg)![1])
    // 칸 0.58em 에 글자 0.73em(잉크 0.59em)이라 옆 글자에 닿지 않는다
    assert.ok(Math.abs(size(svg, "△") - 6.57) < 0.01 && size(svg, "A") === 9, `△ ${size(svg, "△")}`)
    assert.ok(k > 0.85 && k < 1, `배율 ${k}`)
    // 오른쪽이 비어 있으면 한컴 인쇄처럼 제 폭(1em)으로 놓는다. 자리가 모자라면 누른다
    const free = equationSvg("rm triangle ABC", { ...f, room: () => 2800 })!
    assert.ok(!free.includes("transform") && size(free, "△") === 9)
    assert.ok(equationSvg("rm triangle ABC", { ...f, room: () => 2700 })!.includes("transform"))
    // 대체 글꼴 글자가 없는 식도 같다(rhwp issue-505-equations: 저장 폭 9096 인 식 넷을 한컴 PDF 는 11332~15137 로 찍는다)
    assert.deepEqual([9000, 0].map(room => equationSvg("a+b+c+d", { ...f, room: () => room })!.includes("transform")), [false, true])
  })
  it("줄 끝 수식은 단 안에서 제 폭으로, 뒤에 글이 이어지는 수식은 저장된 폭 안에 그린다", async () => {
    const attrs = `baseLine="78" baseUnit="900"`
    for (const [after, want] of [["", false], ["<hp:t> </hp:t>", false], ["<hp:t><hp:lineBreak/>이다.</hp:t>", false], ["<hp:t>에서</hp:t>", true], ["<hp:t><![CDATA[에서]]></hp:t>", true], ["<hp:t> <hp:tab/>㉠</hp:t>", true]] as Array<[string, boolean]>) {
      assert.equal(squeezed(await draw("rm triangle ABC", attrs, 2100, 1125, after)), want, after)
    }
    // 넓은 한글 식은 단 폭(A4 본문)을 넘으면 누른다
    assert.ok(squeezed(await draw("가".repeat(60), attrs, 30000, 1125)))
  })
  it("글자처럼 취급하지 않는 수식은 옆으로 글이 흐르니 뒤에 글이 없어도 저장된 폭 안에 그린다", async () => {
    const float = equationXml("rm triangle ABC", ` textWrap="SQUARE" baseLine="78" baseUnit="900"`, 2100, 1125, `treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"`)
    assert.ok(squeezed(await drawSection("본문입니다.", xml => xml.replace("본문입니다.</hp:t>", `본문입니다.</hp:t>${float}`))))
  })
  it("단마다 첫머리에 놓인 수식은 단 폭까지 쓴다(단 걸음은 소수, 저장된 줄 자리는 정수다)", async () => {
    const columns = (count: number, script: string): Promise<string> => {
      const column = (k: number): string => `<hp:p paraPrIDRef="0" styleIDRef="0" columnBreak="${k ? 1 : 0}"><hp:run charPrIDRef="0">${equationXml(script, ` baseLine="78" baseUnit="900"`, 2100, 1125)}</hp:run></hp:p>`
      return drawSection("본문입니다.", xml => xml.replace("</hs:sec>", `${Array.from({ length: count }, (_, k) => column(k)).join("")}</hs:sec>`).replace(/colCount="\d+"/, `colCount="${count}"`).replace(/sameGap="\d+"/, `sameGap="1134"`))
    }
    for (const count of [2, 3, 4]) {
      const svg = await columns(count, "rm triangle ABC")
      assert.equal(spans(svg).filter(s => s[0] === "△").length, count)
      assert.ok(!squeezed(svg), `${count}단`)
    }
    // 본문 폭보다 좁아도 단(24236)보다 넓으면 누른다
    assert.equal((await columns(2, "가".repeat(30))).split(`<g transform="matrix(`).length - 1, 2)
  })
  it("표 칸 안에서는 줄 처음에 놓인 수식만 줄 폭까지 쓴다", async () => {
    const attrs = `baseLine="78" baseUnit="900"`, cell = "| 가 | 나 |\n|---|---|\n| 본문입니다. | 다 |"
    assert.ok(squeezed(await draw("rm triangle ABC", attrs, 2100, 1125, "", cell)), "앞에 글이 있으면 남은 폭을 모른다")
    assert.ok(!squeezed(await draw("rm triangle ABC", attrs, 2100, 1125, "", cell, "")))
    assert.ok(squeezed(await draw("가".repeat(60), attrs, 30000, 1125, "", cell, "")), "줄보다 넓다")
  })
  it("한컴 사적 영역 글자는 본문 글과 같은 표시 글자로 바꿔 그린다", () => {
    const f = { x: 0, y: 0, w: 9000, h: 1000, baseLine: 86, size: 1000, color: "#000000" }
    assert.deepEqual(spans(equationSvg(`a ${String.fromCodePoint(0xf0040)} b ${String.fromCodePoint(0xe04d)} c`, f)!).sort((a, b) => a[1] - b[1]).map(s => s[0]), ["a", "∽", "b", "|", "c"])
  })
  it("PNG 로 바꾸는 단계(글 폭 맞춤)가 수식 글자의 자리를 바꾸지 않는다", () => {
    const svg = equationSvg("x^2 over {y+1}", { x: 0, y: 0, w: 3000, h: 2220, baseLine: 68, size: 900, color: "#000000" })!
    assert.equal(fitTextLength(svg), svg)
  })
})

describe("수식 조판: 읽지 못하는 입력과 상한", () => {
  it("너무 깊거나 긴 스크립트는 null 이고 쪽에는 한 줄 글로 그린다", async () => {
    assert.equal(parseEquation("{".repeat(200) + "x" + "}".repeat(200)), null)
    assert.equal(parseEquation("x ".repeat(30_000)), null)
    // 이어 쓴 분수와 첨자는 겹치지 않아도 나무가 깊어진다. 한 줄에 나란히 놓은 것은 몇 개여도 깊이가 아니다
    const chains = [(n: number): string => "x over ".repeat(n) + "b", (n: number): string => "x^y" + "^{2}".repeat(n), (n: number): string => "x_y" + "_{1}".repeat(n)]
    for (const chain of chains) assert.deepEqual([8, 300, 2800].map(n => parseEquation(chain(n)) === null), [false, true, true], chain(2))
    for (const flat of ["1 over 2 + ", "x^2 + ", "x^{2} "]) assert.ok(parseEquation(flat.repeat(1500)), flat)
    // 대체 글을 만드는 쪽도 깊은 스크립트에서 던지지 않고, 겹친 윗줄이 글을 두 배씩 늘리지 않는다
    for (const deep of [...chains.map(chain => chain(2800)), `bold{${chains[1](4900)}}`, "sqrt ".repeat(120) + "x", "sqrt ".repeat(3000) + "x", "{".repeat(5000) + "x" + "}".repeat(5000), "matrix{".repeat(1000) + "x" + "}".repeat(1000), "bar ".repeat(60) + "x"]) {
      const text = /<text [^>]*textLength="30"[^>]*>([^<]*x[^<]*)<\/text>/.exec(await draw(deep, ` baseLine="86" baseUnit="1000"`, 3000, 1000))?.[1]
      assert.ok(text && text.length < 10 * deep.length, `${deep.slice(0, 20)} ${text?.length}`)
    }
  })
  it("글자 크기가 0 이하로 적힌 식은 10pt 로 그린다", async () => {
    for (const unit of [0, -900]) assert.match(await draw("x", ` baseLine="86" baseUnit="${unit}"`, 900, 1000), /font-size="10"[^>]*text-anchor="middle"/, `${unit}`)
  })
  it("모자란 칸이 아무리 많은 행렬도 스크립트 길이만큼만 만든다", () => {
    const wide = parseEquation(`matrix{${"&".repeat(3000)}${"#".repeat(3000)}}`)
    assert.ok(wide?.k === "grid" && wide.rows.length === 3001 && wide.rows.flat().length < 10_000)
  })
  it("그리기 몫을 지나치게 쓰는 식은 한 줄 글로 그린다. 그런 식이 여럿이어도 문서가 그려진다", async () => {
    for (const huge of ["longdiv{1}{2}{" + "a#".repeat(9800) + "}", "int ".repeat(4900)]) {
      const svg = await draw(huge, ` baseLine="86" baseUnit="1000"`, 3000, 1000)
      assert.ok(!spans(svg).length && !svg.includes(`fill="#000000"/>`) && /textLength="30"/.test(svg), huge.slice(0, 20))
    }
  })
  it("깨진 스크립트에도 던지지 않고 시간 안에 끝난다. NaN 이나 무한대를 내지 않는다", () => {
    const bad = ["", " ", "{", "}", "}}}{{{", "_", "^", "over", "a over", "over b", "LEFT", "LEFT (", "RIGHT )", "LEFT ( a", "matrix{", "matrix{&&##", "cases", "sqrt", "root of", "sum_", "int^", "lim_", "COLOR{1", "COLOR{999,-1,x}{y}", "NOT", "REL", "LONGDIV", "\"", "\\", "\\frac{1}{2}", "a#b&c", "bold", "bold{", "SCALE 0 x", "SCALE 999999999 x", `SCALE ${"9".repeat(310)} x`, "SCALE 0 {x SCALE 5 y}", "\u0000\ufffe\ud800"]
    const t0 = Date.now(), check = (s: string, svg: string | null): void => assert.ok(!/NaN|Infinity/.test(svg ?? ""), `${s.slice(0, 40)} ${svg?.slice(0, 200)}`)
    for (const kind of [{}, { old: true }, { eqn: true }]) {
      for (const s of bad) for (const size of [1, 1000, 2_000_000_000]) check(s, equationSvg(s, { x: 0, y: 0, w: 1000, h: 1000, baseLine: NaN, size, color: "#000000", ...kind }))
      for (const s of ["matrix{" + "a&".repeat(9000) + "}", "matrix{" + "a#".repeat(9000) + "}", "a over ".repeat(2800), "(".repeat(19_000), "a_b^c ".repeat(3000), "bold{".repeat(40) + "x".repeat(15_000), "sum ".repeat(4900), "{a}^{b}".repeat(2800), "a over b " + "bigg / ".repeat(2800),
        "NOT ".repeat(3000) + "x", "sqrt{".repeat(20) + "x ".repeat(8000) + "}".repeat(20), "sqrt sqrt of(".repeat(20) + "x ".repeat(8000), `matrix{${"&".repeat(69)}${"#".repeat(70)}} `.repeat(130), "{".repeat(23) + "x" + (" over y".repeat(10) + "}").repeat(23)]) {
        check(s, equationSvg(s, { x: 0, y: 0, w: 1000, h: 1000, baseLine: 86, size: 1000, color: "#000000", ...kind }))
      }
    }
    // 배율이 커도 함께 적은 글자가 사라지지 않는다
    assert.ok(!/matrix\(0(?:\.0\d*)? /.test(equationSvg("a + SCALE 999999999 {x over y}", { x: 0, y: 0, w: 3000, h: 2000, baseLine: 66, size: 1000, color: "#000000" })!))
    assert.ok(Date.now() - t0 < budget(12_000), `${Date.now() - t0}ms`)
  })
  it("글과 글색을 이스케이프한다. 스크립트로 태그나 바깥 주소를 넣지 못한다", async () => {
    const svg = await draw(`"<script>&" COLOR{1,2,3}{x}`, `baseLine="86" baseUnit="1000" textColor="url(http://a.example/x)"`, 9000, 1000)
    assert.ok(!svg.includes("<script") && !svg.includes("a.example"))
    assert.ok(svg.includes("&lt;</tspan>") && svg.includes("&amp;</tspan>"))
    assert.match(svg, /fill="#010203"/)
  })
  it("모르는 모양 이름에도 빈 길을 내지 않는다", () => {
    for (const name of ["(", ")", "[", "]", "{", "}", "|", "‖", "/", "⌈", "⌋", "⟨", "⟩", "√", "∫", "∬", "∰", "∑", "∏", "∐", "⋃", "⨄", "⨂", "hat", "tilde", "dot", "ddot", "vec", "dyad", "arch", "box", "not", "longdiv", "→", "⇔"]) {
      const ink = shapeInk({ k: "shape", name, x: 0, y: 0, w: 900, h: 2000, u: 900 })
      assert.ok(ink.length && ink.every(i => /^M/.test(i.d) && !/NaN|undefined/.test(i.d)), name)
    }
  })
})
