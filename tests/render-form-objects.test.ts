/**
 * 양식 개체(선택 상자·라디오 단추·명령 단추·콤보 상자·입력 상자)의 모양과 글을 쪽 그림에 그린다.
 * 자리·색은 한컴 PDF 값이다: rhwp form-01(한글 2024)·form-002·request·Textmail·calendar_year, 좁은 선택 상자는 issue2470·issue8166
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
/** 글자 모양 0 = 한컴바탕 10pt, 1 = 함초롬돋움 8.5pt 자간 한글 −7%·영문 −20%, 2 = 함초롬바탕 9pt, 3 = 함초롬돋움 10pt, 4 = 한컴돋움 13pt */
const chars: Array<[number, number, number, number]> = [[1000, 0, 0, 0], [850, 1, -7, -20], [900, 2, 0, 0], [1000, 1, 0, 0], [1300, 3, 0, 0]]
const faces = ["한컴바탕", "함초롬돋움", "함초롬바탕", "한컴돋움"].map((f, i) => `<hh:font id="${i}" face="${f}" type="TTF"/>`).join("")
const head = `<hh:head ${ns}><hh:fontfaces>${["HANGUL", "LATIN"].map(l => `<hh:fontface lang="${l}">${faces}</hh:fontface>`).join("")}</hh:fontfaces>` +
  `<hh:charProperties>${chars.map(([h, f, s, l], i) => `<hh:charPr id="${i}" height="${h}"><hh:fontRef hangul="${f}" latin="${f}"/><hh:spacing hangul="${s}" latin="${l}"/></hh:charPr>`).join("")}</hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`

const form = (tag: string, w: number, h: number, attrs: string, pr = 0, inner = ""): string =>
  `<hp:${tag} foreColor="#000000" enabled="1" drawFrame="1" printable="1" ${attrs}><hp:formCharPr charPrIDRef="${pr}" followContext="0" autoSz="0" wordWrap="0"/>${inner}` +
  `<hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:${tag}>`
const mark = (tag: string, caption: string, on: boolean, w: number, h: number, pr = 0, back = "OPAQUE"): string =>
  form(tag, w, h, `caption="${caption}" value="${on ? "CHECKED" : "UNCHECKED"}" backStyle="${back}" backColor="#FFFFFF" borderTypeIDRef="0"`, pr)

/** 개체 하나를 (10pt, 5pt) 자리에 그린 쪽 SVG. 줄 높이를 개체 높이로 둔다 */
async function page(object: string, h: number): Promise<string> {
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="60000" height="60000"><hp:margin header="0" footer="0" left="1000" right="1000" top="500" bottom="500"/></hp:pagePr></hp:secPr></hp:run>` +
    `<hp:run charPrIDRef="0">${object}<hp:t/></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="${h}" textheight="${h}" baseline="${Math.round(h * 0.85)}" spacing="600" horzpos="0" horzsize="58000"/></hp:linesegarray></hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return String((await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? "")
}
const texts = (svg: string): [number, number, string][] => [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].map(m => [Number(m[1]), Number(m[2]), m[3]])
/** 양식 개체의 칠과 테두리: 흰 쪽 바탕을 뺀 [x, y, 폭, 높이, 색] 과 [선 색, 굵기] */
const rects = (svg: string): string[] => [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" fill="(#\w+)"\/>/g)].map(m => m.slice(1).join(" "))
const strokes = (svg: string): string[] => [...svg.matchAll(/<path d="[^"]*" fill="none" stroke="(#\w+)" stroke-width="([\d.]+)"\/>/g)].map(m => `${m[1]} ${m[2]}`)
const near = (a: number, b: number, tol: number, what: string): void => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} ↔ ${b}`)

describe("render: 양식 개체", () => {
  it("선택 상자: 상자는 글자 크기를 화소로 맞춘 크기로 높이 가운데에, 이름표는 그 옆에", async () => {
    // form-01(2024): 개체 85.03·140.97 에서 폭 99.21 높이 19.84, 표시 10.5pt, 이름표 x + 12.96·기준선 + 13.42
    const svg = await page(mark("checkBtn", "선택 상자", false, 9921, 1984), 1984)
    assert.deepEqual(rects(svg).slice(-2), ["10 5 99.21 19.84 #ffffff".replace("#ffffff", "#FFFFFF"), "10 9.67 10.5 10.5 #ffffff"])
    assert.deepEqual(strokes(svg), ["#a0a0a0 0.7", "#ffffff 0.7", "#696969 0.7", "#e3e3e3 0.7"])
    const [[x, y, t]] = texts(svg)
    assert.equal(t, "선택 상자")
    near(x, 10 + 12.96, 0.3, "이름표 x"); near(y, 5 + 13.42, 0.3, "이름표 기준선")
    assert.doesNotMatch(svg, /fill="#000000"/)
  })
  it("켠 선택 상자에는 체크 표시, 켠 라디오 단추에는 점이 있다", async () => {
    const on = await page(mark("checkBtn", "", true, 9921, 1984), 1984)
    assert.equal([...on.matchAll(/<path d="M[^"]*Z" fill="#000000"\/>/g)].length, 1)
    assert.deepEqual(texts(on), [])
    const radio = await page(mark("radioBtn", "라디오 단추", true, 8504, 1984), 1984)
    assert.deepEqual([...radio.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)" fill="(#\w+)"\/>/g)].map(m => m.slice(1).join(" ")), ["15.25 14.92 4.55 #ffffff", "15.25 14.92 2 #000000"])
    assert.deepEqual(strokes(radio), ["#a0a0a0 0.7", "#696969 0.7", "#e3e3e3 0.7"])
    const off = await page(mark("radioBtn", "라디오 단추", false, 8504, 1984), 1984)
    assert.equal([...off.matchAll(/<circle /g)].length, 1)
  })
  it("표시 크기와 이름표 자리는 글자 크기를 따른다", async () => {
    // request: 8.5pt 표시 8.25, 이름표 x + 10.61·기준선 가운데 + 2.57, 자간 −7% 는 걸리지 않는다. form-002: 9pt 이름표 x + 11.15·기준선 가운데 + 2.63
    const a = await page(mark("radioBtn", "인터넷홈쇼핑", false, 6228, 1812, 1), 1812), [ta] = texts(a)
    near(ta[0], 10 + 10.61, 0.3, "8.5pt 이름표 x"); near(ta[1], 5 + 9.06 + 2.57, 0.3, "8.5pt 기준선")
    // 자간 0 의 제 폭: 한글 0.971em, 영문도 같은 글꼴의 제 폭(글자 모양의 자간은 한글 −7%·영문 −20%)
    const long = (svg: string): number => Number(/textLength="([\d.]+)"/.exec(svg)?.[1])
    near(long(a), 6 * 0.971 * 8.5, 0.1, "한글 이름표 폭")
    near(long(await page(mark("radioBtn", "TV", false, 6228, 1812, 1), 1812)), 9.9, 0.1, "영문 이름표 폭")
    const b = await page(mark("checkBtn", "AI 기반", false, 5669, 1700, 2), 1700), tb = texts(b)
    near(tb[0][0], 10 + 11.15, 0.3, "9pt 이름표 x"); near(tb[0][1], 5 + 8.5 + 2.63, 0.3, "9pt 기준선")
  })
  it("이름표의 && 는 & 하나다", async () => {
    assert.equal(texts(await page(mark("checkBtn", "R&amp;&amp;D 자율", false, 11905, 1700), 1700)).map(t => t[2]).join(""), "R&amp;D 자율")
  })
  it("개체 폭에 이름표 자리가 없으면 표시만, 모자라면 오른쪽 끝에서 잘린다", async () => {
    // issue2470(폭 1,297): 이름표 없음. 글 상자는 개체 끝보다 3화소 안쪽에서 끝나 9pt(표시 9pt + 2.4pt)도 폭 1,295 에는 자리가 없다
    for (const w of [1100, 1297]) assert.deepEqual(texts(await page(mark("checkBtn", "선택 상자", true, w, 1984), 1984)), [])
    assert.deepEqual(texts(await page(mark("checkBtn", "{+cbt}", true, 1295, 1984, 2), 1984)), [])
    // issue8166(폭 3,000): 개체 84.72~114.96, 자르기 98.0~112.8 에서 "선택" 의 둘째 글자가 잘린다
    const clip = (svg: string): string | undefined => {
      const id = /<g clip-path="url\(#(cclip\d+)\)"><text/.exec(svg.replace(/\n/g, ""))?.[1]
      return id && new RegExp(`<clipPath id="${id}"><rect x="([\\d.]+)" y="([\\d.]+)" width="([\\d.]+)" height="([\\d.]+)"/>`).exec(svg)?.slice(1).join(" ")
    }
    const cut = await page(mark("checkBtn", "선택 상자", true, 3000, 1984), 1984)
    assert.deepEqual([texts(cut).map(t => t[2]), clip(cut)], [["선택"], "22.9 7.25 14.85 15.34"])
    assert.equal(clip(await page(mark("checkBtn", "선택 상자", true, 9921, 1984), 1984)), undefined)
    // request "수신동의": 폭 46.78·높이 12.95 의 글 상자는 33.95·8.4 로, 8.5pt 글자보다 낮아 위아래도 자른다
    assert.equal(clip(await page(mark("radioBtn", "수신", true, 4678, 1295, 1), 1295)), "20.65 7.25 33.88 8.45")
    // 단추는 5화소, 입력 상자는 2화소 안쪽, 콤보 상자는 펼침 단추 1화소 앞까지다(form-01·calendar_year 의 자르기 상자)
    const long = "가나다라마바사아자차카타파하"
    assert.equal(clip(await page(form("btn", 7087, 1984, `caption="${long}" backColor="#F0F0F0" borderTypeIDRef="4"`), 1984)), "13.75 8.75 63.37 12.34")
    assert.equal(clip(await page(form("edit", 5647, 1924, 'alignText="LEFT" backColor="#FFFFFF" borderTypeIDRef="5"', 0, `<hp:text>${long}</hp:text>`), 1924)), "11.5 6.5 53.47 16.24")
    assert.equal(clip(await page(form("comboBox", 6058, 1450, `selectedValue="${long}" backColor="#F0F0F0" borderTypeIDRef="5"`), 1450)), "12.25 7.25 43.33 10")
    // 위아래 안쪽 여백보다 낮은 개체에는 글이 없다
    assert.deepEqual(texts(await page(mark("checkBtn", "선택 상자", true, 9921, 450), 450)), [])
    // 글자 크기보다 좁거나 낮은 개체에서는 표시도 그 폭·높이까지다
    assert.deepEqual(rects(await page(mark("checkBtn", "", false, 600, 1984), 1984)).slice(-2), ["10 5 6 19.84 #FFFFFF", "10 11.92 6 6 #ffffff"])
    assert.deepEqual(rects(await page(mark("checkBtn", "", false, 1984, 600), 600)).slice(-2), ["10 5 19.84 6 #FFFFFF", "10 5 6 6 #ffffff"])
  })
  it("바탕을 칠하지 않는 개체(TRANSPARENT)와 인쇄하지 않는 개체(printable 0)", async () => {
    const clear = await page(mark("checkBtn", "가", false, 9921, 1984, 0, "TRANSPARENT"), 1984)
    assert.ok(!rects(clear).some(r => r.startsWith("10 5 99.21")))
    assert.deepEqual([texts(clear).map(t => t[2]), strokes(clear).length], [["가"], 4])
    const hidden = await page(mark("checkBtn", "가", true, 9921, 1984).replace('printable="1"', 'printable="0"'), 1984)
    assert.deepEqual([texts(hidden), strokes(hidden)], [[], []])
  })
  it("명령 단추: 솟은 테두리 두 줄, 이름표는 가운데", async () => {
    // form-01(2024) #F0F0F0: 바깥 .98·.25, 안쪽 .96·.62. 이름표 98.83 ~ 142.0, 기준선 개체 위 + 13.43
    const svg = await page(form("btn", 7087, 1984, 'caption="명령 단추" value="UNCHECKED" backStyle="TRANSPARENT" backColor="#F0F0F0" borderTypeIDRef="4"'), 1984)
    assert.ok(rects(svg).includes("10 5 70.87 19.84 #F0F0F0"))
    assert.deepEqual(strokes(svg), ["#fbfbfb 0.75", "#404040 0.75", "#f7f7f7 0.75", "#a0a0a0 0.75"])
    const [[x, y]] = texts(svg)
    near(x, 10 + 13.8, 0.3, "단추 글 x"); near(y, 5 + 13.43, 0.3, "단추 글 기준선")
    // Textmail #ECE9D8: 어두운 안쪽은 색상을 둔 채 명도만 낮다(.7255 .6824 .4431). 함초롬돋움은 기준선이 가운데 + 5pt
    const tan = await page(form("btn", 7087, 1984, 'caption="편지보내기" value="UNCHECKED" backStyle="TRANSPARENT" backColor="#ECE9D8" borderTypeIDRef="4"', 3), 1984)
    const dark = /stroke="#(\w\w)(\w\w)(\w\w)"[^>]*\/>(?:<rect|<text|\s*<text)/.exec(tan)!.slice(1).map(v => parseInt(v, 16) / 255)
    ;[0.7255, 0.6824, 0.4431].forEach((v, i) => near(dark[i], v, 0.012, `어두운 색 ${i}`))
    near(texts(tan)[0][1], 5 + 9.92 + 5, 0.3, "함초롬돋움 단추 글 기준선")
  })
  it("입력 상자: 들어간 테두리와 왼쪽에 붙인 글. 맞춤(alignText)을 따른다", async () => {
    // calendar_year: 개체 232.79·28.77 폭 56.49 높이 19.3, 글 x + 1.57·기준선 + 14.31
    const edit = (align: string): string => form("edit", 5647, 1924, `alignText="${align}" multiLine="0" backColor="#FFFFFF" borderTypeIDRef="5"`, 4, "<hp:text>2010</hp:text>")
    const svg = await page(edit("LEFT"), 1924), [[x, y, t]] = texts(svg)
    assert.deepEqual(strokes(svg), ["#aaaaaa 0.75", "#ffffff 0.75", "#404040 0.75", "#ffffff 0.75"])
    assert.equal(t, "2010"); near(x, 11.57, 0.3, "입력 글 x"); near(y, 5 + 14.31, 0.3, "입력 글 기준선")
    const right = texts(await page(edit("RIGHT"), 1924))[0][0], center = texts(await page(edit("CENTER"), 1924))[0][0]
    near(center - x, (right - x) / 2, 0.02, "가운데"); assert.ok(right > x + 20)
    // 암호 칸은 글자마다 암호 문자
    assert.deepEqual(texts(await page(edit("LEFT").replace("<hp:edit ", '<hp:edit passwordChar="*" '), 1924)).map(t => t[2]), ["****"])
    // Textmail: 바깥은 솟고 안은 들어간 테두리(종류 2)
    const two = await page(form("edit", 32378, 1984, 'alignText="LEFT" backColor="#FFFFFF" borderTypeIDRef="2"', 3, "<hp:text/>"), 1984)
    assert.deepEqual([strokes(two), texts(two)], [["#ffffff 0.75", "#404040 0.75", "#404040 0.75", "#ffffff 0.75"], []])
  })
  it("콤보 상자: 고른 글과 오른쪽 끝 펼침 단추", async () => {
    // form-01(2024): 개체 85.03 폭 60.57, 글 x + 2.33·기준선 + 11, 단추 x + 46.3 ~ 59.01, 세모 x + 51.1 ~ 54.21
    const svg = await page(form("comboBox", 6058, 1450, 'selectedValue="" backColor="#F0F0F0" borderTypeIDRef="5"', 0, '<hp:listItem displayText="" value="계절 선택"/>'), 1450)
    const [[x, y, t]] = texts(svg)
    assert.equal(t, "계절 선택"); near(x, 12.33, 0.3, "콤보 글 x"); near(y, 5 + 11, 0.3, "콤보 글 기준선")
    assert.ok(rects(svg).includes("56.33 6.5 12.75 11.5 #F0F0F0"), rects(svg).join(" / "))
    assert.equal(strokes(svg).length, 8)
    const tri = /<path d="M([\d.]+) ([\d.]+)H([\d.]+)L[\d.]+ ([\d.]+)Z" fill="#000000"\/>/.exec(svg)!.slice(1).map(Number)
    near(tri[0], 61.1, 0.2, "세모 왼쪽"); near(tri[2], 64.21, 0.2, "세모 오른쪽"); near(tri[1], 5 + 5.63, 0.2, "세모 위"); near(tri[3], 5 + 7.19, 0.2, "세모 아래")
    // 보이는 글: 고른 값, 없으면 첫 항목의 보이는 글, 그것도 없으면 항목 값
    const shown = async (selected: string, display: string): Promise<string[]> =>
      texts(await page(form("comboBox", 6058, 1450, `selectedValue="${selected}" backColor="#F0F0F0" borderTypeIDRef="5"`, 0, `<hp:listItem displayText="${display}" value="다"/><hp:listItem displayText="라" value="마"/>`), 1450)).map(t => t[2])
    assert.deepEqual([await shown("가", "나"), await shown("", "나"), await shown("", "")], [["가"], ["나"], ["다"]])
  })
  it("글자색은 개체의 foreColor, 검정이면 색을 적지 않는다", async () => {
    const colored = (c: string): string => mark("checkBtn", "가", false, 9921, 1984).replace('foreColor="#000000"', `foreColor="${c}"`)
    assert.match(await page(colored("#FF0000"), 1984), /<text [^>]*fill="#FF0000"[^>]*>가</)
    assert.doesNotMatch(await page(colored("#000000"), 1984), /<text [^>]*fill=/)
  })
  it("모르는 테두리 종류와 테두리를 끈 개체(drawFrame 0)는 칠과 글만, 목록 상자는 자리만", async () => {
    for (const type of ["constructor", "1"]) {
      const svg = await page(form("btn", 7087, 1984, `caption="가" backColor="#F0F0F0" borderTypeIDRef="${type}"`), 1984)
      assert.deepEqual([strokes(svg), texts(svg).map(t => t[2])], [[], ["가"]])
    }
    assert.deepEqual(strokes(await page(form("btn", 7087, 1984, 'caption="가" backColor="#F0F0F0" borderTypeIDRef="4"').replace('drawFrame="1"', 'drawFrame="0"'), 1984)), [])
    assert.deepEqual(rects(await page(form("listBox", 7087, 1984, 'backColor="#F0F0F0" borderTypeIDRef="5"'), 1984)).filter(r => r.startsWith("10 5")), [])
  })
  it("색 값이 #RRGGBB 가 아니면 쓰지 않는다", async () => {
    const svg = await page(form("btn", 7087, 1984, 'caption="가" backColor="url(http://x/)" borderTypeIDRef="4"').replace('foreColor="#000000"', 'foreColor="url(http://x/)"'), 1984)
    assert.doesNotMatch(svg, /http:\/\/x/)
    assert.ok(rects(svg).includes("10 5 70.87 19.84 #ffffff"))
  })
})
