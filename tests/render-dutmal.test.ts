/**
 * 덧말(hp:dutmal): 본말은 제자리에, 덧말은 그 위나 아래에 절반 크기로 찍는다. 자리·크기·줄 높이는 rhwp 표본 dutmal/hancom-mac-dutmal 의
 * 한컴 PDF 와 저장된 줄을 잰 값이다(함초롬바탕 10pt 다섯 줄). 13pt 줄 높이는 opengov 36389301 의 저장된 줄이다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const LANGS = ["hangul", "latin", "hanja", "japanese", "other", "symbol", "user"]
const all = (v: number): string => LANGS.map(l => `${l}="${v}"`).join(" ")
const FACES = ["함초롬바탕", "함초롬돋움", "명조"]
const charPr = (id: number, c: { height?: number; font?: number; latin?: number; spacing?: number; color?: string; extra?: string }): string => `<hh:charPr id="${id}" height="${c.height ?? 1000}" textColor="${c.color ?? "#000000"}">` +
  `<hh:fontRef ${LANGS.map(l => `${l}="${l === "latin" ? c.latin ?? c.font ?? 0 : c.font ?? 0}"`).join(" ")}/><hh:ratio ${all(100)}/><hh:spacing ${all(c.spacing ?? 0)}/><hh:relSz ${all(100)}/><hh:offset ${all(0)}/>${c.extra ?? ""}</hh:charPr>`
/** 글자 모양: 1 은 스타일 17 의 것, 2 는 13pt, 3 은 자간 −20, 4 는 영문 칸만 함초롬돋움, 5 는 밑줄, 6 은 진하게 하면 넓어지는 글꼴 */
const CHARS = [charPr(0, {}), charPr(1, { height: 1600, font: 1, color: "#2E74B5" }), charPr(2, { height: 1300 }), charPr(3, { spacing: -20 }), charPr(4, { latin: 1 }),
  charPr(5, { extra: '<hh:underline type="BOTTOM" shape="SOLID" color="#000000"/>' }), charPr(6, { font: 2, extra: "<hh:bold/>" })]
const paraPr = (id: number, spacing: number, align = "LEFT"): string => `<hh:paraPr id="${id}"><hh:align horizontal="${align}"/><hh:lineSpacing type="PERCENT" value="${spacing}"/></hh:paraPr>`
const HEAD = `<hh:head ${ns}><hh:fontfaces>${LANGS.map(l => `<hh:fontface lang="${l.toUpperCase()}">${FACES.map((f, i) => `<hh:font id="${i}" face="${f}" type="TTF"/>`).join("")}</hh:fontface>`).join("")}</hh:fontfaces>` +
  `<hh:charProperties>${CHARS.join("")}</hh:charProperties><hh:paraProperties>${paraPr(0, 160)}${paraPr(1, 180)}${paraPr(2, 160, "RIGHT")}</hh:paraProperties>` +
  `<hh:styles><hh:style id="0" type="PARA" name="바탕글" paraPrIDRef="0" charPrIDRef="0"/><hh:style id="17" type="PARA" name="차례 제목" paraPrIDRef="0" charPrIDRef="1"/></hh:styles></hh:head>`
const seg = (th: number, bl: number): string => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="${th}" textheight="${th}" baseline="${bl}" spacing="600" horzpos="0" horzsize="38000"/></hp:linesegarray>`
const TOP = seg(1500, 1350)
interface Ruby { pos?: string; ratio?: number; option?: number; align?: string }
const ruby = (main: string, sub: string, o: Ruby = {}): string => `<hp:dutmal posType="${o.pos ?? "TOP"}" szRatio="${o.ratio ?? 0}" option="${o.option ?? 0}" styleIDRef="17" align="${o.align ?? "CENTER"}"><hp:mainText>${main}</hp:mainText><hp:subText>${sub}</hp:subText></hp:dutmal>`
const t = (s: string): string => `<hp:t>${s}</hp:t>`
const para = (inner: string, segs = "", run = 0, pr = 0): string => `<hp:p paraPrIDRef="${pr}"><hp:run charPrIDRef="${run}">${inner}</hp:run>${segs}</hp:p>`

async function render(paras: string, opts?: { reflow: boolean }): Promise<string> {
  const page = `<hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="60000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr></hp:run>`
  const z = new JSZip()
  z.file("Contents/header.xml", HEAD); z.file("Contents/section0.xml", `<hs:sec ${ns}>${paras.replace(/<hp:p [^>]*>/, "$&" + page)}</hs:sec>`)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }), opts)).pageSvgs.get(1) ?? ""
}
interface T { text: string; x: number; y: number; size: number; w: number; attrs: string }
const texts = (svg: string): T[] => [...svg.matchAll(/<text ([^>]*)>([^<]*)<\/text>/g)].map(m => {
  const mx = /matrix\([-\d.]+ 0 0 1 ([-\d.]+) ([-\d.]+)\)/.exec(m[1]), at = (n: string): number => Number(new RegExp(`(?:^| )${n}="([-\\d.]+)"`).exec(m[1])?.[1])
  return { text: m[2], x: mx ? Number(mx[1]) : at("x"), y: mx ? Number(mx[2]) : at("y"), size: at("font-size"), w: at("textLength"), attrs: m[1] }
})
const find = (svg: string, text: string): T => { const o = texts(svg).find(k => k.text === text); assert.ok(o, `글 "${text}" 이 있다: ${texts(svg).map(k => k.text).join("|")}`); return o }
const near = (a: number, b: number, tol = 0.02): void => assert.ok(Math.abs(a - b) <= tol, `${a} ≈ ${b}`)
/** 쪽 왼쪽·위 여백(pt). 아래 자리는 줄 시작에서 잰 값이다 */
const L = 10

describe("render: 덧말(hp:dutmal)", () => {
  it("본말은 제자리에, 위 덧말은 절반 크기로 본말 가운데 위에 찍는다(hancom-mac-dutmal 1줄)", async () => {
    const svg = await render(para(t("가") + ruby("漢字", "한자") + t("나"), TOP))
    const main = find(svg, "漢字"), sub = find(svg, "한자")
    near(main.x - L, 9.72); near(main.y, L + 13.5)
    near(sub.x - L, 14.88); assert.equal(sub.size, 5)
    near(main.y - sub.y, 9.42) // PDF 9.36~9.48
    near(find(svg, "나").x - L, 29.72)
  })
  it("본말보다 긴 덧말은 장평을 절반까지 줄이고, 그래도 넘치면 본말 왼쪽에서 시작한다. 줄에서는 본말 폭만 차지한다(2줄)", async () => {
    const svg = await render(para(t("가") + ruby("한", "한국어사전") + t("나"), TOP))
    const sub = find(svg, "한국어사전")
    near(sub.x - L, 9.72); near(sub.w, 12)
    near(find(svg, "나").x - L, 19.44)
    // 절반까지 안 줄여도 되면 본말 폭에 맞춘다
    const fit = find(await render(para(ruby("한국", "한국어사전"), TOP)), "한국어사전")
    near(fit.x - L, 0, 0.1); near(fit.w, 19.44, 0.2)
    // 영문 칸 글꼴이 다른 글자도 함께 좁아진다
    const latin = async (main: string): Promise<number> => find(await render(para(ruby(main, "ABCDEFGH"), TOP, 4)), "ABCDEFGH").w
    near(await latin("한"), await latin("한국어사전") / 2, 0.2)
  })
  it("아래 덧말은 본말 아래에 찍는다(3줄)", async () => {
    const svg = await render(para(t("가") + ruby("대한민국만세", "대한", { pos: "BOTTOM" }) + t("나"), seg(1408, 850)))
    const main = find(svg, "대한민국만세"), sub = find(svg, "대한")
    near(sub.y - main.y, 5.58) // PDF 5.52~5.64
    near(sub.x - L, 34.04)
    // 왼쪽·오른쪽 맞춤은 본말의 변에 댄다
    near(find(await render(para(ruby("대한민국만세", "대한", { align: "LEFT" }), TOP)), "대한").x - L, 0)
    near(find(await render(para(ruby("대한민국만세", "대한", { align: "RIGHT" }), TOP)), "대한").x - L, 58.32 - 9.68)
  })
  it("스타일을 고른 덧말(option 4)은 그 스타일의 글자 모양이되 크기는 본말의 절반이다(5줄)", async () => {
    const on = find(await render(para(ruby("스타일", "차례제목", { option: 4 }), TOP)), "차례제목")
    assert.match(on.attrs, /함초롬돋움/); assert.match(on.attrs, /fill="#2E74B5"/); assert.equal(on.size, 5)
    const off = find(await render(para(ruby("스타일", "차례제목"), TOP)), "차례제목")
    assert.match(off.attrs, /함초롬바탕/); assert.ok(!off.attrs.includes("#2E74B5"))
  })
  it("szRatio 는 본말에 대한 덧말 크기(%)다. 0 은 절반이고, 크기는 4 단위로 버린다", async () => {
    const at = async (ratio: number, run = 0): Promise<number> => find(await render(para(ruby("漢字", "한자", { ratio }), seg(1948, 1753), run)), "한자").size
    assert.equal(await at(70), 7)
    assert.equal(await at(0, 2), 6.48) // 1300 의 절반 650 → 648
    assert.equal(await at(2_000_000_000), 25) // 망가진 값은 상대 크기 상한(250%)까지, 음수는 절반
    assert.equal(await at(-70), 5)
  })
  it("본말은 그 자리 글자 모양의 자간을 받고, 밑줄은 본말에만 긋는다. 지운 덧말은 그리지 않는다", async () => {
    near(find(await render(para(ruby("漢字", "한") + t("나"), TOP, 3)), "나").x - L, 16)
    near(find(await render(para(ruby("漢字", "한"), TOP, 3, 2)), "漢字").x - L, 380 - 16) // 오른쪽 정렬
    assert.equal((await render(para(ruby("漢字", "한자"), TOP, 5))).match(/<line /g)?.length, 1)
    const gone = await render(para(t("가") + "<hp:ctrl><hp:deleteBegin/></hp:ctrl>" + ruby("漢字", "한자") + "<hp:ctrl><hp:deleteEnd/></hp:ctrl>" + t("나"), TOP))
    assert.deepEqual(texts(gone).map(o => o.text), ["가", "나"])
  })
})

describe("reflow: 덧말이 든 줄", () => {
  const top = ruby("漢字", "한자"), bottom = ruby("漢字", "한자", { pos: "BOTTOM" })
  const reflow = (...paras: string[]): Promise<string> => render(paras.join(""), { reflow: true })
  it("줄 높이는 덧말까지, 줄 간격은 그 높이의 비율이다", async () => {
    const svg = await reflow(para(t("줄가") + top), para(t("줄나") + bottom), para(t("줄다")))
    // 위 덧말: 높이 1500·기준선 1350·간격 900, 아래 덧말: 1408·850·844
    near(find(svg, "줄가").y - L, 13.5); near(find(svg, "줄나").y - L, 24 + 8.5); near(find(svg, "줄다").y - L, 24 + 22.52 + 8.5)
    // 13pt 180%(36389301): 높이 1948·기준선 1753·간격 1560
    const big = await reflow(para(t("줄가") + top, "", 2, 1), para(t("줄나"), "", 2, 1))
    near(find(big, "줄가").y - L, 17.53); near(find(big, "줄나").y - L, 35.08 + 11.05)
  })
  it("덧말이 없는 줄은 제 높이 그대로다", async () => {
    const y = (svg: string): number[] => texts(svg).filter(o => o.text.startsWith("가")).map(o => o.y - L)
    // 39자(379.08pt)가 한 줄이다. 덧말이 둘째 줄에 있으면 첫 줄은 1000, 첫 줄에 있으면 둘째 줄이 1000
    const second = y(await reflow(para(t("가".repeat(60)) + top + t("끝"))))
    near(second[0], 8.5); near(second[1], 16 + 13.5)
    const first = y(await reflow(para(top + t("가".repeat(60)))))
    near(first[0], 13.5); near(first[1], 24 + 8.5)
  })
  it("덧말은 줄에서 본말 폭의 한 덩어리다. 본말은 진하게·자간까지 그 자리 글자 모양으로 잰다", async () => {
    // 줄 폭 380pt: 글 37자(359.64pt) 뒤에 본말 두 자(20pt)가 들어가고, 세 자(30pt)는 통째로 다음 줄로 간다
    const y = async (count: number, main: string, run = 0): Promise<number> => find(await reflow(`<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${t("가".repeat(count))}</hp:run><hp:run charPrIDRef="${run}">${ruby(main, "덧")}</hp:run></hp:p>`), main).y - L
    near(await y(37, "漢字"), 13.5)
    near(await y(37, "漢字漢"), 16 + 13.5)
    near(await y(35, "漢字漢字", 3), 13.5); near(await y(35, "漢字漢字"), 16 + 13.5) // 340.2pt 뒤의 네 자: 자간 −20 이면 32pt, 0 이면 40pt
    near(await y(37, "漢字", 6), 16 + 13.5) // 진하게 두 자 21pt
  })
})
