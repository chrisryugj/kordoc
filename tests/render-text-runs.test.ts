/**
 * 쪽 그림의 글 조각: 언어 칸마다 제 글꼴·장평·글자 위치로 찍기, 한컴 기호(사용자 영역 글자)·따옴표·가운뎃점, 글머리·자동 번호, 밑줄,
 * 글자 겹치기. 값은 한컴 PDF 와 견준 것이다(각 시험에 근거 문서)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { hwpFaceToCssStack } from "../src/render/head-styles.js"
import { fontAdvanceEm1000 } from "../src/hwpx/font-metrics.js"
import { faceClassForRaster, faceClassForReflow } from "../src/hwpx/text-metrics.js"
import { fitTextLength } from "../src/render/rasterize.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const FACES = ["바탕", "휴먼명조", "돋움", "HY견고딕", "맑은 고딕", "한양중고딕", "한양신명조"]
const LANGS = ["HANGUL", "LATIN", "HANJA", "JAPANESE", "OTHER", "SYMBOL", "USER"]
const langs = (v: number | Record<string, number>): string => ["hangul", "latin", "hanja", "japanese", "other", "symbol", "user"].map(l => `${l}="${typeof v === "number" ? v : v[l] ?? v.hangul}"`).join(" ")
interface Char { height?: number; font?: number | Record<string, number>; ratio?: number | Record<string, number>; spacing?: number; offset?: number; attr?: string; extra?: string }
const charPr = (id: number, c: Char): string => `<hh:charPr id="${id}" height="${c.height ?? 1000}"${c.attr ?? ""}><hh:fontRef ${langs(c.font ?? 0)}/><hh:ratio ${langs(c.ratio ?? 100)}/>` +
  `<hh:spacing ${langs(c.spacing ?? 0)}/><hh:relSz ${langs(100)}/><hh:offset ${langs(c.offset ?? 0)}/>${c.extra ?? ""}</hh:charPr>`

/** run 들로 된 한 문단짜리 쪽의 SVG. chars[0] 이 run 기본 글자 모양 */
async function page(runs: string, chars: Char[], opts: { para?: string; more?: string; textposEnd?: number } = {}): Promise<string> {
  const head = `<hh:head ${ns}><hh:fontfaces>${LANGS.map(l => `<hh:fontface lang="${l}">${FACES.map((f, i) => `<hh:font id="${i}" face="${f}" type="TTF"/>`).join("")}</hh:fontface>`).join("")}</hh:fontfaces>` +
    `<hh:charProperties>${chars.map((c, i) => charPr(i, c)).join("")}</hh:charProperties>${opts.more ?? ""}` +
    `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/>${opts.para ?? ""}</hh:paraPr></hh:paraProperties></hh:head>`
  const seg = `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="38000"/></hp:linesegarray>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr></hp:run>${runs}${seg}</hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? ""
}
const run = (text: string, id = 0): string => `<hp:run charPrIDRef="${id}"><hp:t>${text}</hp:t></hp:run>`
interface T { text: string; x: number; y: number; attrs: string }
/** 글마다 자리. 장평을 행렬로 건 글은 옮김 값이 자리다. 글자마다 자리를 적은 글(x 목록)은 첫 글자의 가운데다 */
const texts = (svg: string): T[] => [...svg.matchAll(/<text ([^>]*)>([^<]*)<\/text>/g)].map(m => {
  const t = /matrix\([-\d.]+ 0 0 1 ([-\d.]+) ([-\d.]+)\)/.exec(m[1])
  return { text: m[2], x: Number(t ? t[1] : /(?:^| )x="([-\d.]+)/.exec(m[1])![1]), y: Number(t ? t[2] : /(?:^| )y="([-\d.]+)"/.exec(m[1])![1]), attrs: m[1] }
})
const find = (svg: string, text: string): T => { const t = texts(svg).find(o => o.text === text); assert.ok(t, `글 "${text}" 이 있다: ${texts(svg).map(o => o.text).join("|")}`); return t }
const near = (a: number, b: number, tol = 0.02): void => assert.ok(Math.abs(a - b) <= tol, `${a} ≈ ${b}`)

describe("render: 언어 칸마다 다른 글꼴·장평", () => {
  it("영문은 영문 칸 글꼴·장평으로, 한글은 한글 칸 글꼴로 따로 찍는다", async () => {
    const svg = await page(run("가나AB다"), [{ font: { hangul: 0, latin: 2 }, ratio: { hangul: 100, latin: 80 } }])
    assert.match(find(svg, "가나").attrs, /font-family="'Batang'/)
    const ab = find(svg, "AB")
    assert.match(ab.attrs, /font-family="'Dotum'/)
    assert.match(ab.attrs, /lengthAdjust="spacingAndGlyphs"/)
    assert.match(find(svg, "다").attrs, /font-family="'Batang'/)
    near(ab.x, 30)
  })
  it("장평 67% 글은 글자 모양까지 좁힌다. 자간으로만 줄이면 좁은 칸 글이 겹쳤다(156775902 4쪽)", async () => {
    const svg = await page(run("유기무기화합물"), [{ ratio: 67 }]), t = find(svg, "유기무기화합물")
    assert.match(t.attrs, /lengthAdjust="spacingAndGlyphs"/)
    assert.match(t.attrs, /textLength="46.76"/)
    // 래스터도 글자마다 가로 배율을 건다(librsvg 는 textLength 를 무시한다)
    assert.match(fitTextLength(svg), /matrix\(0\.6[67]\d* 0 0 1/)
  })
  it("프라임(′)은 글꼴마다 폭이 다르다. 폭표에 없어 전각으로 잡힌 글꼴은 한컴 PDF 의 폭으로(rhwp Worldcup_FIFA2010_32 제목이 ′ 뒤로 밀렸다)", () => {
    const w = (face: string, text = "′"): number[] => [...text].map(c => fontAdvanceEm1000(face, c.codePointAt(0)!)!)
    assert.deepEqual([...w("돋움"), ...w("Dotum"), ...w("한컴 고딕"), ...w("궁서", "′″")], [335, 335, 486, 333, 525])
    assert.deepEqual(w("한컴 소망 B", "′2010[남"), [280, 663, 796, 450, 796, 430, 1000])
    assert.deepEqual(w("한컴 소망 M", "3,:("), [687, 400, 400, 413])
    // HY·한양 글꼴은 전각 그대로다(rhwp 36483048_approval_body, licbyl 18194945)
    assert.deepEqual([...w("HY헤드라인M"), ...w("한양신명조")], [1000, 1000])
  })
  it("한글이 1em 보다 좁은 글꼴도 PDF 폭으로 잰다(rhwp BookReview 1쪽 '월급쟁이,' 글자 사이가 1.5배로 벌어졌다)", () => {
    const w = (face: string, text: string): number[] => [...text].map(c => fontAdvanceEm1000(face, c.codePointAt(0)!)!)
    assert.deepEqual(w("한컴 쿨재즈 B", "월,"), [650, 230])
    assert.deepEqual(w("휴먼모음T", "가1:Ⅱ"), [820, 550, 265, 1000])
    assert.deepEqual(w("가는각진제목체", "가1℃"), [800, 580, 800])
    assert.deepEqual([...w("나눔고딕 ExtraBold", "가1"), ...w("나눔고딕 Light", "가")], [940, 606, 940])
    assert.deepEqual([...w("한컴 윤고딕 720", "가"), ...w("한컴 윤체 B", "가K"), ...w("Noto Serif KR", "가A")], [880, 850, 591, 966, 707])
  })
  it("글자 위치 −7% 는 기준선을 크기의 7% 올린다(156782485 3쪽)", async () => {
    const svg = await page(run("가") + run("나", 1), [{ height: 1600 }, { height: 1600, offset: -7 }])
    near(find(svg, "가").y - find(svg, "나").y, 1.12)
  })
  it("쪽 SVG 는 커닝을 끄고 커닝을 켠 글자 모양의 글에서만 다시 켠다. 한컴은 켠 글에만 커닝을 건다(156782480 1쪽: 맑은 고딕 P 다음 A 가 0.565em)", async () => {
    const svg = await page(run("AVA") + run("TOY", 1), [{}, { attr: ' useKerning="1"' }])
    assert.match(svg.slice(0, svg.indexOf(">")), / style="font-kerning:none"/)
    assert.deepEqual(texts(svg).map(t => [t.text, / style="font-kerning:auto"/.test(t.attrs)]), [["AVA", false], ["TOY", true]])
  })
})

describe("render: 한컴 기호 글자", () => {
  it("네모 안 숫자(U+F02B1)는 네모와 숫자로 그린다. ③ 으로 바꾸면 네모가 사라졌다(156775902 6쪽)", async () => {
    const svg = await page(run("\u{f02b1}가"), [{ font: 1 }])
    assert.ok(!svg.includes("①"))
    assert.equal([...svg.matchAll(/<path transform="matrix\(10 0 0 10 [^>]*evenodd"/g)].length, 1)
    // 한컴 PDF 는 휴먼명조·HY 글꼴 자리도 이 숫자를 한컴바탕으로 찍는다(75문서)
    assert.match(find(svg, "1").attrs, /font-family="'Haansoft Batang'/)
  })
  it("가운뎃점 U+2027 은 한컴바탕의 가운뎃점으로 찍는다. 대체 글꼴이 '-'·'.' 로 찍었다(rhwp issue6469 wmf_fill_shapes 2쪽)", async () => {
    assert.match(find(await page(run("‧"), [{ font: 1 }]), "·").attrs, /font-family="'Haansoft Batang'/)
  })
  it("문단 머리 글머리표의 사용자 영역 글자(U+F06C)도 기호로 그린다(rhwp issue8891 facility 140쪽)", async () => {
    const more = `<hh:bullets><hh:bullet id="1" char="\uf06c" useImage="0"><hh:paraHead level="0" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0"/></hh:bullet></hh:bullets>`
    const svg = await page(run("가나"), [{}], { more, para: `<hh:heading type="BULLET" idRef="1" level="0"/>` })
    assert.ok(!svg.includes("\uf06c"), "사용자 영역 글자가 남지 않는다")
    assert.match(svg, /<path transform="matrix\([^>]*A0?\.289 /)
  })
  it("휴먼명조·HY 글꼴의 좁은 따옴표는 한컴바탕·한컴돋움으로 제 칸 한쪽에 놓는다. 전각 따옴표가 옆 글자를 덮었다(chungbuk 1쪽)", async () => {
    const svg = await page(run("가“나”"), [{ font: 1 }]), open = find(svg, "“"), close = find(svg, "”")
    assert.match(open.attrs, /text-anchor="end"/)
    assert.match(open.attrs, /'Haansoft Batang'/)
    near(open.x, find(svg, "나").x)
    assert.ok(!/text-anchor/.test(close.attrs))
  })
  it("소프트 하이픈(U+00AD)은 제 폭의 짧은 붙임표로 찍는다. 보이지 않는 글자라 음수 부호가 사라졌다(코리아 보도자료 156775701 5쪽 '−7,445')", async () => {
    const svg = await page(run("가\u00ad나") + run("다\u00ad라", 1), [{}, { font: 3 }])
    assert.ok(!svg.includes("\u00ad"))
    const [narrow, wide] = texts(svg).filter(t => t.text === "-")
    // 바탕: "-"(0.624em)를 소프트 하이픈 폭 0.376em 으로 좁힌다
    near(narrow.x, find(svg, "가").x + 10)
    assert.match(narrow.attrs, /textLength="3\.76" lengthAdjust="spacingAndGlyphs"/)
    near(find(svg, "나").x, narrow.x + 3.76)
    // HY견고딕: 소프트 하이픈이 전각이라 칸 가운데에 둔다
    near(wide.x, find(svg, "다").x + 15)
    assert.match(wide.attrs, /text-anchor="middle"/)
    near(find(svg, "라").x, find(svg, "다").x + 20)
  })
  it("소프트 하이픈의 폭은 글꼴마다 다르다. 폭표에 없는 글꼴이 전각으로 잡혀 뒤 글이 밀렸다(rhwp soft-hyphen-2024·hcar-001, 1790387_policy_progress 55쪽)", () => {
    const w = (face: string): number => Math.round(fontAdvanceEm1000(face, 0xad)!)
    assert.deepEqual(["한컴바탕", "한양신명조", "HCI Poppy"].map(w), [375, 375, 375])
    assert.deepEqual(["굴림", "한컴돋움", "한양중고딕", "HCI Hollyhock", "돋움"].map(w), [500, 500, 500, 500, 500])
    assert.deepEqual(["맑은 고딕", "Arial"].map(w), [410, 333])
    assert.equal(w("HY견고딕"), 1000)
  })
})

describe("render: 컨트롤이 그리는 글·밑줄", () => {
  const auto = (id: number): string => `<hp:run charPrIDRef="${id}"><hp:ctrl><hp:autoNum num="79" numType="TABLE"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="" supscript="0"/></hp:autoNum></hp:ctrl></hp:run>`
  it("자동 번호는 그 자리 글자 모양(진하게·장평)으로 찍고 뒤 글은 그 폭 뒤에 놓인다(rhwp issue8891 facility 140쪽 표 79)", async () => {
    const svg = await page(run("가") + auto(0) + run("나"), [{ ratio: 90, extra: "<hh:bold/>" }]), n = find(svg, "79")
    assert.match(n.attrs, /font-weight="bold"/)
    const w = Number(/textLength="([\d.]+)"/.exec(n.attrs)![1])
    near(find(svg, "나").x, n.x + w)
  })
  it("밑줄은 선으로 긋고 문단 끝 빈칸까지 이어진다(rhwp basic/request 1쪽)", async () => {
    const svg = await page(run("가나    "), [{ extra: `<hh:underline type="BOTTOM" shape="SOLID" color="#000000"/>` }])
    assert.ok(!svg.includes("text-decoration"))
    const lines = [...svg.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)"/g)].map(m => m.slice(1).map(Number))
    assert.equal(lines.length, 2)
    near(lines[0][2], lines[1][0]); near(lines[1][2] - lines[1][0], 20)
  })
})

describe("render: 글자 겹치기(hp:compose)", () => {
  const compose = (attrs: string, ids = "0"): string => `<hp:run charPrIDRef="0"><hp:compose charSz="-3" composeType="SPREAD" charPrCnt="1" ${attrs}><hp:charPr prIDRef="${ids}"/></hp:compose></hp:run>`
  it("두 자리 번호 조각은 한 기호로, 폭은 한 글자 칸이다(licbyl 17703131 1쪽 ⑯)", async () => {
    const svg = await page(compose(`circleType="CHAR" composeText="\u{f0289}\u{f0298}"`) + run("견"), [{ font: 2 }])
    near(find(svg, "⑯").x, 15)
    near(find(svg, "견").x, 20)
    // 네모 두 조각은 네모 하나에 폭을 좁힌 두 자리 숫자(mel-001 16쪽)
    assert.match(find(await page(compose(`circleType="CHAR" composeText="\u{f02ba}\u{f02c3}"`), [{ font: 1 }]), "10").attrs, /matrix\(0\.66 0 0 1/)
  })
  it("도형 안 글은 도형 글자 하나와 70% 크기 숫자다. 검은 도형 안은 흰 글이다(rhwp hancom-mac-shapes)", async () => {
    const svg = await page(compose(`circleType="SHAPE_CIRCLE" composeText="12"`) + compose(`circleType="SHAPE_REVERSAL_RECTANGLE" composeText="■3"`), [{}])
    find(svg, "◯")
    for (const d of ["1", "2"]) assert.match(find(svg, d).attrs, /font-size="7"/)
    assert.equal(texts(svg).filter(t => t.text === "■").length, 1)
    assert.match(find(svg, "3").attrs, /fill="#FFFFFF"/)
  })
  it("겹치기의 글자 모양 번호가 있으면 그 모양으로, 0 이면 그 자리 글자 모양으로 찍는다(issue9228 18쪽)", async () => {
    const chars: Char[] = [{ height: 1000 }, { height: 1500, extra: "" }]
    assert.match(find(await page(compose(`circleType="SHAPE_CIRCLE" composeText="7"`, "1"), chars), "◯").attrs, /font-size="15"/)
    assert.match(find(await page(compose(`circleType="SHAPE_CIRCLE" composeText="7"`, "0").replace(/run charPrIDRef="0"/, `run charPrIDRef="1"`), chars), "◯").attrs, /font-size="15"/)
  })
})

describe("render: 글꼴 이름", () => {
  it("바탕·돋움 뒤에는 한컴바탕·한컴돋움을 둔다(그림 차이 바탕 8문서 한컴바탕 4.2·함초롬바탕 8.5)", () => {
    assert.match(hwpFaceToCssStack("바탕"), /^'Batang','바탕','Haansoft Batang'/)
    assert.match(hwpFaceToCssStack("돋움"), /^'Dotum','돋움','Haansoft Dotum'/)
    assert.match(hwpFaceToCssStack("한양견고딕"), /^'한양견고딕','HY견고딕'/)
    assert.match(hwpFaceToCssStack("HYHeadLine-Medium"), /^HYHeadLine-Medium,'HY헤드라인M'/)
  })
  it("이름 끝에 굵기가 든 HY 글꼴은 그 말을 뺀 이름도 대체 글꼴보다 앞에 둔다. 윈도우 크롬이 HY헤드라인M 을 찾지 못해 제목이 얇은 한컴돋움으로 나왔다", () => {
    for (const [face, family] of [["HY헤드라인M", "HYHeadLine"], ["HYHeadLine-Medium", "HYHeadLine"], ["HYHeadLine M", "HYHeadLine"], ["HY중고딕", "HYGothic"], ["HYGothic-Medium", "HYGothic"],
      ["HY신명조", "HYSinMyeongJo"], ["HYSinMyeongJo-Medium", "HYSinMyeongJo"], ["신명 태명조", "HYSinMyeongJo"], ["HY그래픽M", "HYGraphic"], ["한양그래픽", "HYGraphic"], ["HY궁서B", "HYGungSo"], ["한양궁서", "HYGungSo"], ["HY엽서M", "HYPost"], ["HY엽서L", "HYPost Light"]]) {
      const names = hwpFaceToCssStack(face).replace(/'/g, "").split(","), at = names.indexOf(family)
      assert.equal(names[0], face); assert.ok(at > 0 && at < names.findIndex(n => n.startsWith("Haansoft")), names.join())
    }
  })
  it("한컴 전용 글꼴은 한컴 PDF 글자와 모양이 가까운 차례로 대신한다. 한양신명조는 휴먼명조로 나와 굵었다", () => {
    assert.match(hwpFaceToCssStack("한양신명조"), /^'한양신명조','Haansoft Batang','HY신명조',HYSinMyeongJo,'휴먼명조',/)
    assert.match(hwpFaceToCssStack("한양중고딕"), /^'한양중고딕','Haansoft Dotum','HY중고딕',HYGothic,/)
  })
  it("굵은 한양중고딕·한양신명조는 HY 글꼴로 그린다. 한컴돋움·한컴바탕의 굵은 글꼴은 얇아 제목이 굵어 보이지 않았다", async () => {
    const font = { hangul: 5, latin: 6 }, svg = await page(run("제목AB", 1) + run("본문CD"), [{ font }, { font, extra: "<hh:bold/>" }])
    assert.match(find(svg, "제목").attrs, /font-family="'한양중고딕','HY중고딕',HYGothic,'Haansoft Dotum',/)
    assert.match(find(svg, "AB").attrs, /font-family="'한양신명조','HY신명조',HYSinMyeongJo,'휴먼명조','Haansoft Batang',/)
    assert.match(find(svg, "본문").attrs, /font-family="'한양중고딕','Haansoft Dotum',/)
    assert.match(find(svg, "CD").attrs, /font-family="'한양신명조','Haansoft Batang',/)
  })
  it("영문 HFT 는 글자 폭과 모양이 같은 글꼴로 그린다. HCI Poppy 는 Palatino, HCI Tulip 은 Times New Roman 이다(한컴 PDF 글자 87종·58종)", () => {
    assert.match(hwpFaceToCssStack("HCI Poppy"), /^'HCI Poppy','Palatino Linotype',Palatino,'Times New Roman','Haansoft Batang',.*,serif$/)
    assert.match(hwpFaceToCssStack("HCI Tulip"), /^'HCI Tulip','Times New Roman','Haansoft Batang',.*,serif$/)
    assert.match(hwpFaceToCssStack("HCI Hollyhock"), /^'HCI Hollyhock',Arial,'Haansoft Dotum',.*,sans-serif$/)
  })
  it("래스터 글자 자리는 조판과 같은 폭표로 잡는다. 영문 이름 Batang 은 다른 표라 숫자가 벌어졌다(156782376 1쪽)", () => {
    for (const [en, ko] of [["Batang", "바탕"], ["Dotum", "돋움"], ["Malgun Gothic", "맑은 고딕"], ["Gulim", "굴림"]]) assert.deepEqual(faceClassForRaster(en), faceClassForReflow(ko))
  })
})
