/**
 * 문단 세로 정렬(글자 기준·위·가운데·아래)에 따른 줄 안 자리: 글자처럼 취급하는 개체와 글자의 기준선.
 * 값은 이 시험과 같은 합성 문서를 한컴 2024 로 저장하고 인쇄한 PDF 에서 잰 것이다. 줄 높이 8280 의 저장 baseline 은 글자 기준 7038,
 * 위 0, 가운데 4140, 아래 8280 이고, 개체는 바깥 여백과 캡션까지 든 상자가 그 자리에 놓인다.
 * 음영, 탭 채움선, 그림자, 줄 끝 하이픈, 참조 번호, 겹침 글자, 덧말은 글자 기준 줄에서만 잰 것이라, 다른 정렬에서도 본문 글자와의 거리가
 * 그대로인지를 본다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:opf="http://www.idpf.org/2007/opf/"'
const ALIGNS = ["BASELINE", "TOP", "CENTER", "BOTTOM"] as const
type Align = (typeof ALIGNS)[number]
const LINE = 8280
const SAVED: Record<Align, number> = { BASELINE: 7038, TOP: 0, CENTER: 4140, BOTTOM: 8280 }
const FONTS: Array<[face: string, type: string]> = [["함초롬돋움", "TTF"], ["HY헤드라인M", "TTF"], ["맑은 고딕", "TTF"], ["한양신명조", "HFT"], ["돋움", "TTF"], ["가는안상수체", "HFT"], ["휴먼옛체", "TTF"], ["한컴 고딕", "TTF"], ["휴먼엑스포", "TTF"], ["휴먼매직체", "TTF"]]
/** 글자 모양 번호. 0~9 는 FONTS 의 글꼴로 20pt 다 */
const SMALL = 10, LATIN_HY = 11, HANGUL_HY = 12, SHADED = 13, SHADOW = 14
const LANGS = ["HANGUL", "LATIN", "HANJA", "JAPANESE", "OTHER", "SYMBOL", "USER"]

type Margin = [top: number, bottom: number]
const place = (w: number, h: number, [t, b]: Margin): string => `<hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE"/>` +
  `<hp:pos treatAsChar="1" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="${t}" bottom="${b}"/>`
const table = (h: number, m: Margin, caption = ""): string => `<hp:tbl textWrap="TOP_AND_BOTTOM" pageBreak="NONE" rowCnt="1" colCnt="1" cellSpacing="0">${place(3000, h, m)}${caption}<hp:inMargin left="0" right="0" top="0" bottom="0"/>` +
  `<hp:tr><hp:tc><hp:subList vertAlign="TOP"><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/>` +
  `<hp:cellSz width="3000" height="${h}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc></hp:tr></hp:tbl>`
const caption = (side: string): string => `<hp:caption side="${side}" fullSz="0" width="3000" gap="850" lastWidth="3000"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>제목</hp:t></hp:run>` +
  `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="3000"/></hp:linesegarray></hp:p></hp:subList></hp:caption>`
const pic = (h: number, m: Margin): string => `<hp:pic textWrap="TOP_AND_BOTTOM">${place(2400, h, m)}<hc:img binaryItemIDRef="없음"/></hp:pic>`
const rect = (h: number, m: Margin): string => `<hp:rect textWrap="TOP_AND_BOTTOM"><hp:lineShape color="#000000" width="33" style="SOLID"/>${place(2400, h, m)}</hp:rect>`
const equation = (h: number, m: Margin): string => `<hp:equation version="Equation Version 60" baseLine="66" textColor="#0000FF" baseUnit="1000" font="HancomEQN">${place(1100, h, m)}<hp:script>x</hp:script></hp:equation>`

/** 줄 하나짜리 쪽. 줄 위는 10pt 다. line 이 0 이면 저장 줄 없이 다시 짠다 */
async function page(align: Align, runs: string, { line = LINE, baseline = SAVED[align], heading = "", textheight = `textheight="${line}"` } = {}) {
  const langs = (v: number): string => ["hangul", "latin", "hanja", "japanese", "other", "symbol", "user"].map(l => `${l}="${v}"`).join(" ")
  const charPr = (id: number, height: number, hangul: number, latin = hangul, more = ""): string => `<hh:charPr id="${id}" height="${height}"><hh:fontRef ${langs(hangul).replace(/latin="\d+"/, `latin="${latin}"`)}/><hh:ratio ${langs(100)}/><hh:spacing ${langs(0)}/><hh:relSz ${langs(100)}/><hh:offset ${langs(0)}/>${more}</hh:charPr>`
  const head = `<hh:head ${ns}><hh:fontfaces>${LANGS.map(l => `<hh:fontface lang="${l}">${FONTS.map(([f, t], i) => `<hh:font id="${i}" face="${f}" type="${t}"/>`).join("")}</hh:fontface>`).join("")}</hh:fontfaces>` +
    `<hh:charProperties>${FONTS.map((_, i) => charPr(i, 2000, i)).join("")}${charPr(SMALL, 1000, 0)}${charPr(LATIN_HY, 2000, 0, 1)}${charPr(HANGUL_HY, 2000, 1, 0, `<hh:underline type="BOTTOM" shape="SOLID" color="#000000"/>`)}${charPr(SHADED, 2000, 0).replace(">", ` shadeColor="#FFFF00">`)}` +
    `${charPr(SHADOW, 2000, 0, 0, `<hh:shadow type="DROP" color="#B2B2B2" offsetX="10" offsetY="10"/>`)}</hh:charProperties>` +
    `<hh:bullets><hh:bullet id="1" char="A" useImage="0"><hh:paraHead level="0" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0"/></hh:bullet></hh:bullets>` +
    `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT" vertical="${align}"/>${heading}</hh:paraPr></hh:paraProperties></hh:head>`
  const seg = line === 0 ? "" : `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="${line}" ${textheight} baseline="${baseline}" spacing="600" horzpos="0" horzsize="38000"/></hp:linesegarray>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="20000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr></hp:run>${runs}${seg}</hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/content.hpf", `<opf:package ${ns}><opf:manifest></opf:manifest></opf:package>`); z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  const r = await renderHwpxPages(await z.generateAsync({ type: "uint8array" }), { reflow: line === 0, highlights: ["칠"] }), svg = r.pageSvgs.get(1)!
  /** 줄 위에서 개체 위까지(HWPUNIT) */
  const top = (type: string, nth = 0): number => Math.round((r.scene.regions.filter(o => o.type === type)[nth].regions[0].y - 10) * 100)
  /** 줄 위에서 글자 기준선까지(HWPUNIT) */
  const base = (text: string): number => { const m = [...svg.matchAll(/<text x="[-\d.]+" y="([-\d.]+)"[^>]*>([^<]+)</g)].find(t => t[2] === text); assert.ok(m, `글 "${text}" 이 있다`); return Math.round((Number(m[1]) - 10) * 100) }
  return { svg, top, base }
}
const run = (body: string, id = 0): string => `<hp:run charPrIDRef="${id}">${body}</hp:run>`
const near = (got: number, want: number, what: string, tol = 1): void => assert.ok(Math.abs(got - want) <= tol, `${what}: ${got} (기대 ${want})`)

describe("render: 문단 세로 정렬과 글자처럼 취급하는 개체", () => {
  /** 줄 위에서 개체 위까지. 정렬은 글자 기준·위·가운데·아래 차례 */
  const PLACES: Array<[name: string, type: string, xml: string, want: number[]]> = [
    ["표 2000, 바깥 여백 283·140", "table", table(2000, [283, 140]), [5261, 283, 3212, 6140]],
    ["그림 2400, 바깥 여백 100·300", "image", pic(2400, [100, 300]), [4758, 100, 2840, 5580]],
    ["도형 1800, 바깥 여백 100·300", "shape", rect(1800, [100, 300]), [5268, 100, 3140, 6180]],
    ["도형 2000, 바깥 여백 1000·3000", "shape", rect(2000, [1000, 3000]), [2938, 1000, 2140, 3280]],
  ]
  for (const [name, type, xml, want] of PLACES) it(`${name}: 줄보다 낮은 개체를 정렬이 가리키는 자리에 놓는다`, async () => {
    for (const [i, align] of ALIGNS.entries()) near((await page(align, run(xml))).top(type), want[i], `${name} ${align}`)
  })

  it("줄을 채우는 개체는 정렬과 상관없이 줄 위에서 시작한다. 아래 정렬이면 표와 그림이 높이의 15% 만큼 내려가 아랫줄과 겹쳤다", async () => {
    for (const align of ALIGNS) for (const [type, xml] of [["table", table(2000, [283, 140])], ["image", pic(2000, [283, 140])], ["shape", rect(2000, [283, 140])]]) {
      const saved = { BASELINE: 2060, TOP: 0, CENTER: 1211, BOTTOM: 2423 }[align]
      near((await page(align, run(xml), { line: 2423, baseline: saved })).top(type), 283, `${type} ${align}`)
    }
  })

  it("저장된 줄보다 높아진 개체는 줄 위에서 시작한다", async () => {
    for (const align of ALIGNS) for (const [type, xml] of [["table", table(3000, [0, 0])], ["image", pic(3000, [0, 0])], ["shape", rect(3000, [0, 0])]])
      near((await page(align, run(xml), { line: 2000, baseline: { BASELINE: 1700, TOP: 0, CENTER: 1000, BOTTOM: 2000 }[align] })).top(type), 0, `${type} ${align}`)
  })

  it("캡션이 있는 표는 캡션까지 든 상자로 놓는다", async () => {
    // 상자 = 여백 100 + 캡션 1000 + 간격 850 + 표 2000 + 여백 300. 위 캡션이면 표는 캡션과 간격만큼 더 내려간다
    const want: Record<Align, number> = { BASELINE: 7038 - 3613 + 100, TOP: 100, CENTER: 2115, BOTTOM: 4130 }
    for (const align of ALIGNS) {
      near((await page(align, run(table(2000, [100, 300], caption("BOTTOM"))))).top("table"), want[align], `아래 캡션 ${align}`)
      near((await page(align, run(table(2000, [100, 300], caption("TOP"))))).top("table"), want[align] + 1850, `위 캡션 ${align}`)
    }
  })

  it("글이 틀보다 긴 글상자는 자란 높이로 놓는다. 다시 짠 줄은 자란 높이인데 틀 높이로 놓아 줄 가운데에서 시작했다", async () => {
    const lines = `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="${SMALL}"><hp:t>글</hp:t></hp:run></hp:p>`.repeat(6)
    const box = rect(2000, [0, 0]).replace("</hp:rect>", `<hp:drawText lastWidth="2400"><hp:subList vertAlign="TOP">${lines}</hp:subList><hp:textMargin left="283" right="283" top="283" bottom="283"/></hp:drawText></hp:rect>`)
    for (const align of ALIGNS) near((await page(align, run(box), { line: 0 })).top("shape"), 0, align)
  })

  it("세로쓰기와 90도 돌린 글상자는 틀 높이로 놓는다. 쌓인 줄의 길이를 높이로 보면 위로 밀린다", async () => {
    const lines = [0, 1, 2, 3, 4].map(i => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="${SMALL}"><hp:t>글</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${i * 1600}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="2000"/></hp:linesegarray></hp:p>`).join("")
    const box = (dir: string, turn = ""): string => rect(2400, [0, 0]).replace("</hp:rect>", `${turn}<hp:drawText lastWidth="2400"><hp:subList textDirection="${dir}" vertAlign="TOP">${lines}</hp:subList></hp:drawText></hp:rect>`)
    for (const [name, xml] of [["세로쓰기", box("VERTICAL")], ["돌린 틀", box("HORIZONTAL", `<hp:rotationInfo angle="90" centerX="1200" centerY="1200" rotateimage="1"/>`)]])
      for (const [i, align] of ALIGNS.entries()) near((await page(align, run(table(LINE, [0, 0]) + xml))).top("shape"), [4998, 0, 2940, 5880][i], `${name} ${align}`)
  })

  it("수식은 제 기준선 비율로 놓는다", async () => {
    const y = async (align: Align): Promise<number> => { const { svg } = await page(align, run(equation(2000, [0, 400]))); return Number(/<text [^>]*y="([-\d.]+)"/.exec(svg)![1]) * 100 }
    const top = await y("TOP")
    // 상자 2400 의 66% 가 글자 기준선 위다(한컴 저장본: 이 수식만 든 줄의 baseline 1584)
    near(await y("BASELINE") - top, 7038 - 1584, "글자 기준"); near(await y("CENTER") - top, (LINE - 2400) / 2, "가운데"); near(await y("BOTTOM") - top, LINE - 2400, "아래")
  })
})

describe("render: 문단 세로 정렬과 글자 기준선", () => {
  const text = (id: number, t = "글"): string => run(table(LINE, [0, 0])) + run(`<hp:t>${t}</hp:t>`, id)
  it("위 정렬은 글꼴의 위 높이만큼 줄 위에서, 아래 정렬은 아래 높이만큼 줄 바닥에서 떨어진다", async () => {
    // 20pt 글자의 [위 높이, 아래 높이]. 한컴 PDF 에서 잰 글꼴은 모두 글꼴 파일의 값과 같아서, 재지 않은 휴먼옛체·엑스포·매직체도 글꼴 파일의 값을 쓴다
    const BOX: Array<[id: number, up: number, down: number]> = [[0, 2140, 460], [1, 1717, 283], [2, 2178, 484], [3, 1600, 400], [4, 1717, 283], [5, 1600, 400], [6, 1718, 390], [7, 2000, 600], [8, 1718, 512], [9, 1718, 290]]
    for (const [id, up, down] of BOX) {
      near((await page("TOP", text(id))).base("글"), up, `위 ${FONTS[id][0]}`, 10)
      near((await page("BOTTOM", text(id))).base("글"), LINE - down, `아래 ${FONTS[id][0]}`, 10)
    }
  })
  it("글자 기준과 가운데 정렬은 글꼴과 상관없다: 가운데는 줄 가운데에서 크기의 35% 아래", async () => {
    for (const id of FONTS.keys()) {
      near((await page("BASELINE", text(id))).base("글"), 7038, `글자 기준 ${FONTS[id][0]}`)
      near((await page("CENTER", text(id))).base("글"), 4140 + 700, `가운데 ${FONTS[id][0]}`)
    }
    near((await page("CENTER", text(SMALL))).base("글"), 4140 + 350, "가운데 10pt")
  })
  it("영문 글자는 영문 칸 글꼴의 높이로 놓는다", async () => {
    const top = await page("TOP", text(LATIN_HY, "가H")), bottom = await page("BOTTOM", text(LATIN_HY, "가H"))
    near(top.base("가"), 2140, "위 한글", 10); near(top.base("H"), 1717, "위 영문", 10)
    near(bottom.base("가"), LINE - 460, "아래 한글", 10); near(bottom.base("H"), LINE - 283, "아래 영문", 10)
  })
  it("문단 머리도 그 글자의 언어 칸 글꼴로 놓는다", async () => {
    for (const [align, base] of [["TOP", 2140], ["BOTTOM", LINE - 460]] as const) {
      const r = await page(align, text(HANGUL_HY, "H"), { heading: `<hh:heading type="BULLET" idRef="1" level="0"/>` })
      for (const [what, t] of [["글", "H"], ["머리", "A"]]) near(r.base(t), base, `${align} ${what}`, 10)
    }
  })
  it("밑줄은 글꼴과 상관없이 글자 크기의 상자로 놓는다. 아래 정렬이면 줄 바닥이고, 한글과 영문이 섞이거나 탭이 있어도 한 줄이다", async () => {
    // 한컴 PDF 의 아래 정렬 줄: 신명 태명조 12·13pt 와 한컴돋움 12·13pt 의 밑줄 가운데가 모두 줄 바닥 0.2pt 안
    for (const [align, want] of [["BASELINE", 7038 + 340], ["TOP", 1700 + 340], ["CENTER", 4140 + 700 + 340], ["BOTTOM", LINE - 300 + 340]] as const) {
      const { svg } = await page(align, text(HANGUL_HY, `가H<hp:tab width="4000" leader="0" type="1"/>나 `)), ys = [...svg.matchAll(/<line [^>]*y1="([-\d.]+)"/g)].map(m => Math.round((Number(m[1]) - 10) * 100))
      assert.ok(ys.length >= 4, `${align}: 글 둘과 탭, 줄 끝 빈칸에 밑줄이 있다(${ys.length}개)`)
      for (const y of ys) near(y, want, `${align} 밑줄`)
    }
  })
  it("형광펜이 글 맨 앞에서 시작해도 음영 상자의 자리가 모두 숫자다", async () => {
    // 음영 상자는 밑줄처럼 글자 크기의 상자다
    for (const [i, align] of ALIGNS.entries()) {
      const boxes = [...(await page(align, text(SHADED, "칠한 글"))).svg.matchAll(/<rect x="([^"]*)" y="([^"]*)"[^>]*fill="#FFFF00"/g)]
      assert.ok(boxes.length >= 2)
      for (const [, x, y] of boxes) { assert.ok(Number.isFinite(Number(x)), x); near((Number(y) - 10) * 100, [5338, 0, 3140, 6280][i], `${align} 음영`) }
    }
  })
  it("탭 채움선도 글자 크기의 상자로 놓는다", async () => {
    for (const [i, align] of ALIGNS.entries()) {
      const { svg } = await page(align, text(0, `가<hp:tab width="6000" leader="3" type="1"/>나`)), y = /<line [^>]*y1="([-\d.]+)"[^>]*stroke-dasharray/.exec(svg)?.[1]
      near((Number(y) - 10) * 100, [7038, 1700, 4840, 7980][i] - 700, align)
    }
  })
  it("글자 그림자는 글자와 함께 옮겨진다", async () => {
    for (const align of ALIGNS) {
      const ys = [...(await page(align, text(SHADOW))).svg.matchAll(/<text x="[-\d.]+" y="([-\d.]+)"[^>]*>글</g)].map(m => Number(m[1]) * 100)
      assert.equal(ys.length, 2, `${align}: 그림자와 글`); near(ys[0] - ys[1], 320, align)
      const head = [...(await page(align, run("<hp:t>글</hp:t>", SHADOW), { heading: `<hh:heading type="BULLET" idRef="1" level="0"/>` })).svg.matchAll(/<text x="[-\d.]+" y="([-\d.]+)"[^>]*>A</g)].map(m => Number(m[1]) * 100)
      assert.equal(head.length, 2, `${align}: 문단 머리`); near(head[0] - head[1], 320, `${align} 문단 머리`)
    }
  })
  it("낱말 안에서 나뉜 줄 끝의 하이픈은 앞 글자와 기준선이 같다", async () => {
    const half = "M".repeat(12)
    for (const align of ALIGNS) for (const id of [0, 1]) {
      const r = await page(align, run(`<hp:t>${half}<hp:hypen/>${half}</hp:t>`, id), { line: 0 })
      near(r.base("-"), r.base(half), `${align} ${FONTS[id][0]}`)
    }
  })
  it("자동 번호는 본문 글자와 기준선이 같다", async () => {
    const auto = `<hp:ctrl><hp:autoNum num="3" numType="TABLE"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="" supscript="0"/></hp:autoNum></hp:ctrl>`
    for (const align of ALIGNS) { const r = await page(align, text(0) + run(auto)); near(r.base("3"), r.base("글"), align) }
  })
  it("각주 참조 번호는 어느 정렬이든 본문 글자보다 크기의 21% 위다", async () => {
    const note = `<hp:ctrl><hp:footNote number="1"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="${SMALL}"><hp:t>주석</hp:t></hp:run></hp:p></hp:subList></hp:footNote></hp:ctrl>`
    // 글자 모양 0 은 한글과 영문이 같은 글꼴이다
    for (const align of ALIGNS) { const r = await page(align, text(0) + run(note)); near(r.base("글") - r.base("1)"), 420, align, 2) }
  })
  it("도형을 두른 겹침 글자는 도형과 안 글자가 함께 옮겨진다. 저마다 제 글꼴 높이로 옮겨 안 글자가 도형 밖으로 치우쳤다", async () => {
    const compose = `<hp:compose circleType="SHAPE_CIRCLE" charSz="-3" composeType="SPREAD" charPrCnt="0" composeText="12"/>`
    for (const id of [0, LATIN_HY, HANGUL_HY]) for (const align of ALIGNS) {
      const r = await page(align, text(id) + run(compose, id))
      near(r.base("◯"), r.base("글"), `${align} 도형, 글자 모양 ${id}`); near(r.base("◯") - r.base("1"), 240, `${align} 안 글자, 글자 모양 ${id}`)
    }
  })
  it("덧말은 본말과 함께 옮겨지고, 위·아래 정렬에서 줄 밖으로 나가지 않는다. 저마다 제 글꼴 높이로 옮겨 덧말이 윗줄과 겹쳤다", async () => {
    const ruby = (pos: string): string => `<hp:dutmal posType="${pos}" szRatio="0" option="0" styleIDRef="0" align="CENTER"><hp:mainText>M글</hp:mainText><hp:subText>x</hp:subText></hp:dutmal><hp:t>H옆</hp:t>`
    // 본말 20pt 에 덧말 10pt. 덧말까지 든 상자는 위 덧말이면 높이 3000·기준선 2700, 아래 덧말이면 2816·1700 이다
    for (const id of [0, 1, HANGUL_HY]) for (const [pos, height, base, gap] of [["TOP", 3000, 2700, 1884], ["BOTTOM", 2816, 1700, -1116]] as const) for (const align of ALIGNS) {
      const what = `${align} 줄의 ${pos} 덧말, 글자 모양 ${id}`, r = await page(align, run(ruby(pos), id), { line: height, baseline: { BASELINE: base, TOP: 0, CENTER: height / 2, BOTTOM: height }[align] })
      // 한글과 영문의 글꼴이 다르면 조각이 갈린다
      const [main, beside] = id === HANGUL_HY ? ["M", "H"] : ["M글", "H옆"]
      near(r.base(main) - r.base("x"), gap, `${what}: 본말과의 거리`)
      if (id === HANGUL_HY) near(r.base("글") - r.base("M"), r.base("옆") - r.base("H"), `${what}: 본말의 한글과 영문`)
      if (align === pos) assert.ok(r.base("x") - 850 >= -50 && r.base("x") <= height + 50, `${what}: 줄 안에 있다(${r.base("x")})`)
      else near(r.base(main), r.base(beside), `${what}: 본말과 옆 글자`)
    }
  })
  it("줄 높이(textheight)가 빠진 줄은 줄 크기(vertsize)를 높이로 본다", async () => {
    near((await page("BOTTOM", text(1), { textheight: "" })).base("글"), LINE - 283, "아래 글", 10)
    for (const [i, align] of ALIGNS.entries()) near((await page(align, run(table(LINE, [0, 0]) + table(2000, [0, 0])), { textheight: "" })).top("table", 1), [5338, 0, 3140, 6280][i], `${align} 표`)
  })
})
