/**
 * 폭이 다른 글자가 섞인 글의 가로 자리. 한컴의 자간은 글자 폭에 비례하는데 브라우저는 폭 맞춤(textLength)의 남는 폭과 letter-spacing 을 글자마다
 * 똑같이 나눠, 자간을 줄인 글의 숫자가 겹쳤다. 대신 쓰는 글꼴의 숫자 폭이 다르면(신명 태명조 0.71em, HY신명조 0.5em) 그 차이가 한글까지 밀었다.
 * 글자마다 제 칸 가운데를 적으면 그리는 글꼴의 폭과 상관없이 조판한 자리에 놓인다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { DEFAULT_CHAR, hwpFaceToCssStack, type RenderCharStyle } from "../src/render/head-styles.js"
import { NO_SPREAD, partAttrs, textParts, type RunSpread } from "../src/render/text-run.js"
import { fitTextLength } from "../src/render/rasterize.js"
import { rasterizePageSvg } from "../src/index.js"
import sharp from "sharp"

const style = (face: string, more: Partial<RenderCharStyle> = {}): RenderCharStyle => ({ ...DEFAULT_CHAR, face, fontFamily: hwpFaceToCssStack(face), height: 1000, ...more })
/** 토막이 하나인 글의 속성. 글은 x 10pt, y 50pt 에서 시작한다 */
function attrs(text: string, st: RenderCharStyle, sp: RunSpread = NO_SPREAD): string {
  const parts = textParts(text, st, sp)
  assert.deepEqual(parts.map(p => p.text), [text])
  return partAttrs(parts[0], 1000, 5000, st, sp, s => s).attrs.join(" ")
}
/** x 목록을 쪽 좌표로 */
function spots(at: string): number[] {
  const m = /matrix\(([\d.]+) 0 0 1 (-?[\d.]+) -?[\d.]+\)/.exec(at), [k, dx] = m ? [Number(m[1]), Number(m[2])] : [1, 0]
  return /(?:^| )x="([^"]*)"/.exec(at)![1].split(" ").map(v => Number(v) * k + dx)
}
const near = (got: number[], want: number[]): void => { assert.equal(got.length, want.length); got.forEach((g, i) => assert.ok(Math.abs(g - want[i]) < 0.02, `${i}번째 ${g} ≈ ${want[i]}`)) }

describe("render: 폭이 다른 글자가 섞인 글의 자리", () => {
  it("글자마다 제 칸 가운데를 적는다. 자간은 글자 폭에 비례한다", () => {
    // 신명 태명조 숫자 0.711em, 한글 1em, 자간 −20%: 칸은 5.7·8, 글자는 7.1·10 이다
    const at = attrs("12가3", style("신명 태명조", { hft: true, spacing: -20 }))
    near(spots(at), [10 + 3.55, 10 + 5.68 + 3.55, 10 + 11.36 + 5, 10 + 19.36 + 3.55])
    assert.match(at, / text-anchor="middle"/)
    assert.doesNotMatch(at, /textLength|letter-spacing|word-spacing|data-/)
  })
  it("장평은 가로 배율로 걸고 자리는 그 안에서 적는다", () => {
    // 바탕 숫자는 0.596em 이다
    const at = attrs("1가", style("바탕", { ratio: 80, spacing: -10 })), digit = 5.96 * 0.8
    assert.match(at, /^x="[\d.]+ [\d.]+" y="0" transform="matrix\(0\.8 0 0 1 10 50\)" /)
    near(spots(at), [10 + digit / 2, 10 + digit * 0.9 + 4])
  })
  it("줄 맞춤이 더한 몫은 글자 뒤에 있다", () => {
    const digit = 7.12
    near(spots(attrs("1 가", style("신명 태명조", { hft: true }), { spaceAdd: 300, charAdd: 100, skipLead: 0, tail: -1 })), [10 + digit / 2, 10 + digit + 1 + 2.5, 10 + digit + 1 + 8 + 5])
  })
  it("대신 쓰는 글꼴로 그리는 글은 자간이 없어도 적는다: 한컴 안에만 있는 HFT, 폭표가 없는 글꼴", () => {
    for (const st of [style("한양중고딕", { hft: true }), style("HCI Poppy", { hft: true }), style("모르는 글꼴")]) assert.match(attrs("Ai가", st), /^x="[\d.]+ [\d.]+ [\d.]+" /, st.face)
  })
  it("폭 맞춤으로도 자리가 같은 글은 종전대로 x 하나다: 폭이 같은 글자뿐인 글, 제 글꼴로 자간 없이 놓는 글", () => {
    for (const [text, more] of [["가나다 라", { spacing: -10 }], ["2024", { spacing: -10 }], ["1가", {}]] as const) assert.match(attrs(text, style("바탕", more)), /^x="10" y="50" .* textLength="/, text)
  })
  it("브라우저가 함께 놓아야 하는 글자가 있으면 나누지 않는다: 옛한글 자모, 결합 부호, 이어 쓰는 글자, 커닝을 켠 글", () => {
    const more = { spacing: -10 }
    for (const text of ["\u1112\u119e\u11ab1가", "e\u0301a가", "1\u0633\u0644가"]) assert.match(attrs(text, style("함초롬바탕", more)), / textLength="/, text)
    assert.match(attrs("AV가", style("함초롬바탕", { ...more, kern: true })), / textLength="/)
  })
  it("래스터(librsvg)는 x 목록을 읽지 않으므로 글자마다 tspan 으로 옮긴다", () => {
    const at = attrs("1&가", style("바탕", { spacing: -10 })), xs = /x="([^"]*)"/.exec(at)![1].split(" ")
    const out = fitTextLength(`<text ${at}>1&amp;가</text>`)
    assert.deepEqual([...out.matchAll(/<tspan x="([^"]*)">([^<]*)<\/tspan>/g)].map(m => [m[1], m[2]]), [[xs[0], "1"], [xs[1], "&amp;"], [xs[2], "가"]])
    assert.match(out, /^<text y="50" [^>]* text-anchor="middle"/)
    // 글자 수와 자리 수가 다르거나 y 도 목록인 글(세로쓰기)은 그대로 둔다
    for (const odd of [`<text x="1 2 3" y="5">가나</text>`, `<text x="1 1" y="5 15">가나</text>`]) assert.equal(fitTextLength(odd), odd)
  })
  it("쪽 SVG 를 공개 함수로 그리면 글자마다 제자리에 놓인다. sharp 에 바로 넘기면 첫 자리에 글 전체가 몰린다", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 60" width="400pt" height="60pt"><rect width="400" height="60" fill="#fff"/><text x="60 200 340" y="40" font-size="20" text-anchor="middle">ABC</text></svg>`
    const { data, scale } = await rasterizePageSvg(svg, 400, 60)
    const { data: px, info } = await sharp(data).greyscale().raw().toBuffer({ resolveWithObject: true })
    /** 글자마다 앞뒤 30pt 안의 잉크 가운데(pt) */
    const inkAt = (x: number): number => {
      const cols = Array.from({ length: Math.round(60 * scale) }, (_, i) => Math.round((x - 30) * scale) + i).filter(c => { for (let y = 0; y < info.height; y++) if (px[(y * info.width + c) * info.channels] < 128) return true; return false })
      return (cols[0] + cols.at(-1)! + 1) / 2 / scale
    }
    for (const x of [60, 200, 340]) assert.ok(Math.abs(inkAt(x) - x) < 3, `${x}: ${inkAt(x)}`)
  })
})
