/**
 * 레이아웃 보존 렌더 (src/render/) — 단위 + 실파일 e2e.
 * 실파일 검증은 bench/corpus (gitignore) 존재 시에만.
 *
 * 이 파일은 솔버·조판 캐시·글 그리기(들여쓰기·수식·정렬·첨자·음영·쪽 번호). 쪽 나눔·다단·주석은 render-pages,
 * 표·개체 배치는 render-objects.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { toInt32, solveBoundaries, solveRowHeights } from "../src/render/layout.js"
import { renderHwpxToSvg } from "../src/render/index.js"
import { latexToPlain } from "../src/render/equation-text.js"
import { layoutFractions } from "../src/render/equation-layout.js"
import { hwpEquationToLatex } from "../src/hwp5/equation.js"
import { buildPara, escapeXml } from "../src/render/svg-render.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import JSZip from "jszip"

const CORPUS = join(dirname(fileURLToPath(import.meta.url)), "..", "bench", "corpus")

describe("render: toInt32 (uint32 음수)", () => {
  it("4294967103 → -193 (사진대지 vertOffset 실측)", () => {
    assert.equal(toInt32("4294967103"), -193)
  })
  it("일반 양수·음수 문자열·결측", () => {
    assert.equal(toInt32("17645"), 17645)
    assert.equal(toInt32("-850"), -850)
    assert.equal(toInt32(undefined, 7), 7)
    assert.equal(toInt32("abc", 3), 3)
  })
})

describe("render: 열 경계 전파 솔버", () => {
  it("span-1 셀 없는 그리드도 제약 전파로 풀림 (트레일러 축소판)", () => {
    // 3경계 그리드: |0..2|=30, |2..3|=10, 전체=40 → x=[0,?,30,40], 첫 제약으로 x2=30
    const x = solveBoundaries([
      { a: 0, b: 2, size: 30 },
      { a: 2, b: 3, size: 10 },
    ], 3, 40)
    assert.equal(x[0], 0)
    assert.equal(x[2], 30)
    assert.equal(x[3], 40)
  })
  it("역방향 전파 — 오른쪽 끝에서 왼쪽으로", () => {
    // x4=100 확정, |3..4|=20 → x3=80, |1..3|=50 → x1=30
    const x = solveBoundaries([
      { a: 3, b: 4, size: 20 },
      { a: 1, b: 3, size: 50 },
    ], 4, 100)
    assert.equal(x[3], 80)
    assert.equal(x[1], 30)
  })
  it("미해결 경계는 균등 보간", () => {
    const x = solveBoundaries([], 4, 100)
    assert.deepEqual(x, [0, 25, 50, 75, 100])
  })
})

describe("render: 행 높이 솔버", () => {
  it("엇갈려 병합한 행은 미확정 행 하나짜리 칸부터 풀어 정해진다 — 앞선 여러 행 칸이 균등 분배로 못 박지 않는다", () => {
    // 행 1: 3879 · 행 1~2: 5578 · 행 1~4 칸(먼저 나와도) 11046 · 행 2~3: 5011 · 행 3~4: 5468
    const h = solveRowHeights([
      { rowAddr: 1, rowSpan: 1, height: 3879 },
      { rowAddr: 1, rowSpan: 4, height: 11046 },
      { rowAddr: 1, rowSpan: 2, height: 5578 },
      { rowAddr: 2, rowSpan: 2, height: 5011 },
      { rowAddr: 3, rowSpan: 2, height: 5468 },
    ], 5)
    assert.deepEqual(h.slice(1), [3879, 1699, 3312, 2156])
  })
  it("h=1 더미(헤어라인 장식 셀)가 섞여도 rs=1 max가 이김", () => {
    const h = solveRowHeights([
      { rowAddr: 0, rowSpan: 1, height: 2700 },
      { rowAddr: 0, rowSpan: 1, height: 1 },
    ], 1)
    assert.equal(h[0], 2700)
  })
  it("rowSpan 잔여 균등분배 + 콘텐츠 초과 성장 (사진대지 실측 모델)", () => {
    const h = solveRowHeights([
      { rowAddr: 0, rowSpan: 1, height: 16441, contentH: 22209 }, // 사진이 설계보다 큼
      { rowAddr: 1, rowSpan: 1, height: 3042 },
    ], 2)
    assert.equal(h[0], 22209)
    assert.equal(h[1], 3042)
    assert.equal(h[0] + h[1], 25251) // 표 sz 실측 일치
  })
  it("내용으로 자란 행은 여러 행 칸의 잔여 분배보다 먼저 — 병합 칸 마지막 행이 자란 만큼 준다", () => {
    // 4행 병합 칸 17749(행 2~5) · 행 3 사진 칸 10419 → 내용 10703 · 행 5~6 병합 칸 882 · 행 6 칸 782
    const h = solveRowHeights([
      { rowAddr: 0, rowSpan: 4, height: 17749 },
      { rowAddr: 0, rowSpan: 1, height: 2182 },
      { rowAddr: 1, rowSpan: 1, height: 10419, contentH: 10703 },
      { rowAddr: 2, rowSpan: 1, height: 4764 },
      { rowAddr: 3, rowSpan: 2, height: 882 },
      { rowAddr: 4, rowSpan: 1, height: 782 },
    ], 5)
    assert.deepEqual(h, [2182, 10703, 4764, 100, 782]) // 한컴 PDF 행 5~6 합 8.8pt — 먼저 나누면 384 + 782
  })
})

describe("render: 조판 캐시 없는 파일 거부", () => {
  it("markdownToHwpx 산출물(lineseg 없음) → KordocError", async () => {
    const hwpx = await markdownToHwpx("# 제목\n\n본문 문단입니다.")
    await assert.rejects(
      renderHwpxToSvg(hwpx),
      (err: Error) => err.message.includes("조판 캐시"),
    )
  })

  it('본문 텍스트에 "linesegarray" 단어가 있어도 캐시로 오판하지 않는다 (리뷰 #11)', async () => {
    const hwpx = await markdownToHwpx("본문에 linesegarray 라는 단어가 나오는 문서입니다.")
    // 캐시 없음으로 정확히 거부돼야 한다 (오판 시 무음 백지 렌더)
    await assert.rejects(
      renderHwpxToSvg(hwpx),
      (err: Error) => err.message.includes("조판 캐시"),
    )
    // reflow 옵션으로는 텍스트가 실제로 렌더된다
    const r = await renderHwpxToSvg(hwpx, { reflow: true })
    assert.ok(r.svg.includes("linesegarray"), "본문 텍스트가 백지로 생략됨")
  })
})

describe("render: 문단별 줄나눔 wrapMode (breakSetting 이름 역전 매핑)", () => {
  it("parseRenderStyles — BREAK_WORD→keep(어절) / KEEP_WORD→charAll(글자) / 없음→undefined", async () => {
    const { parseRenderStyles } = await import("../src/render/head-styles.js")
    const head = `<hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core">
      <hh:paraPr id="0"><hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="BREAK_WORD"/></hh:paraPr>
      <hh:paraPr id="1"><hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD"/></hh:paraPr>
      <hh:paraPr id="2"><hh:align horizontal="LEFT"/></hh:paraPr>
    </hh:head>`
    const styles = parseRenderStyles(head)
    assert.equal(styles.paraGeom.get("0")?.wrapMode, "keep")
    assert.equal(styles.paraGeom.get("1")?.wrapMode, "charAll")
    assert.equal(styles.paraGeom.get("2")?.wrapMode, undefined)
  })

  it("reflow — 문단 breakSetting 선언이 reflowMode 옵션보다 우선", async () => {
    // 생성 문서는 전 문단 BREAK_WORD(어절) 선언 → charAll 옵션을 줘도 선언이 이겨
    // 두 렌더가 동일해야 한다 (선언 파싱이 깨지면 줄바꿈점이 달라져 SVG가 달라짐)
    const md = "대한민국 헌법에 따라 보장되는 기본권과 자유민주적 기본질서를 확인하는 문장을 반복한다. ".repeat(6)
    const hwpx = await markdownToHwpx(md)
    const keep = await renderHwpxToSvg(hwpx, { reflow: true, reflowMode: "keep" })
    const charAll = await renderHwpxToSvg(hwpx, { reflow: true, reflowMode: "charAll" })
    assert.equal(charAll.svg, keep.svg)
  })
})

describe("render: 탭 슬롯 (리뷰 #16)", () => {
  it("hp:tab은 inline 컨트롤 8슬롯 — 1슬롯로 세면 lineseg textpos가 밀린다", () => {
    const xml = `<hp:p xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" paraPrIDRef="0">` +
      `<hp:run charPrIDRef="0"><hp:t>a<hp:tab/>b</hp:t></hp:run></hp:p>`
    const doc = createXmlParser().parseFromString(xml, "text/xml")
    const m = buildPara(doc.documentElement as unknown as Element)
    assert.equal(m.chars.length, 10) // a(1) + tab(8) + b(1)
    assert.equal(m.chars[0].ch, "a")
    assert.equal(m.chars[9].ch, "b")
    assert.ok(m.chars.slice(1, 9).every(c => c.ch === ""), "탭 필러 슬롯은 폭 0")
  })
})

describe("render: 이미지 dataURI 1회 참조 (리뷰 #10)", () => {
  it("같은 바이너리 2회 그려도 dataURI는 defs에 1번만, 본문은 <use> 2개", async () => {
    const base = await markdownToHwpx("이미지 중복 참조 테스트")
    const zip = await JSZip.loadAsync(base)
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    const pic = (id: number) =>
      `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">` +
      `<hp:pic id="${id}" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None">` +
      `<hp:sz width="5000" widthRelTo="ABSOLUTE" height="5000" heightRelTo="ABSOLUTE" protect="0"/>` +
      `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
      `<hp:img binaryItemIDRef="dupimg"/></hp:pic></hp:run></hp:p>`
    sec = sec.replace(/<\/hs:sec>|<\/hp:sec>/, m => `${pic(9001)}${pic(9002)}${m}`)
    zip.file(secName, sec)
    // PNG 매직바이트만 있는 최소 바이너리 — 파일명 휴리스틱(BinData/*dupimg*)으로 매칭
    zip.file("BinData/dupimg.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    const buf = await zip.generateAsync({ type: "nodebuffer" })
    const r = await renderHwpxToSvg(new Uint8Array(buf), { reflow: true })
    const dataUris = (r.svg.match(/data:image/g) ?? []).length
    const uses = (r.svg.match(/<use href="#bin0"/g) ?? []).length
    assert.equal(dataUris, 1, `dataURI가 ${dataUris}회 중복 emit됨`)
    assert.equal(uses, 2, `<use> 참조가 ${uses}개 (기대 2)`)
  })
})

describe("render: 첫 줄 들여쓰기·글머리표 (한컴 lineseg horzpos 는 둘 다 빼지 않는다)", () => {
  it("양수 들여쓰기 문단의 첫 줄은 그만큼 들어가 그리고, 글머리표 문단은 글머리표 글자를 앞에 그린다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("기본문단입니다.\n\n들여쓰기문단입니다.\n\n글머리문단입니다."))
    let head = await zip.file("Contents/header.xml")!.async("string")
    const pp0 = head.match(/<hh:paraPr id="0"[\s\S]*?<\/hh:paraPr>/)![0]
    const indented = pp0.replace('id="0"', 'id="900"').replace('<hc:intent value="0"', '<hc:intent value="2000"')
    const bulleted = pp0.replace('id="0"', 'id="901"').replace('<hh:heading type="NONE" idRef="0" level="0"/>', '<hh:heading type="BULLET" idRef="900" level="0"/>')
    head = head.replace("</hh:paraProperties>", indented + bulleted + "</hh:paraProperties>")
      .replace(/<hh:bullets itemCnt="\d+"\s*\/>/, '<hh:bullets itemCnt="1"><hh:bullet id="900" char="◦" useImage="0"><hh:paraHead level="0" autoIndent="1" textOffsetType="PERCENT" textOffset="50" charPrIDRef="4294967295"/></hh:bullet></hh:bullets>')
    zip.file("Contents/header.xml", head)
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace(/(<hp:p [^>]*?)paraPrIDRef="\d+"([^>]*>(?:(?!<\/hp:p>)[\s\S])*?들여쓰기문단)/, '$1paraPrIDRef="900"$2')
      .replace(/(<hp:p [^>]*?)paraPrIDRef="\d+"([^>]*>(?:(?!<\/hp:p>)[\s\S])*?글머리문단)/, '$1paraPrIDRef="901"$2')
    zip.file(secName, sec)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    const xOf = (needle: string) => parseFloat([...r.svg.matchAll(/<text x="([\d.-]+)"[^>]*>([^<]*)<\/text>/g)].find(m => m[2].includes(needle))![1])
    assert.ok(Math.abs(xOf("들여쓰기") - xOf("기본문단") - 20) < 0.5, `들여쓰기 2000 HWPUNIT = 20pt: ${xOf("들여쓰기") - xOf("기본문단")}`)
    assert.ok(Math.abs(xOf("◦") - xOf("기본문단")) < 0.5, "글머리표는 줄 첫머리")
    assert.ok(xOf("글머리") > xOf("◦") + 5, "글은 글머리표 + 간격 뒤에서 시작")
  })
  it("내어쓰기 문단은 둘째 줄부터 그만큼 들어가 그린다 (lineseg horzpos 는 왼쪽 여백 그대로)", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("가" + "나".repeat(60) + "끝줄"))
    let head = await zip.file("Contents/header.xml")!.async("string")
    const pp0 = head.match(/<hh:paraPr id="0"[\s\S]*?<\/hh:paraPr>/)![0]
    head = head.replace("</hh:paraProperties>", pp0.replace('id="0"', 'id="902"').replace('<hc:intent value="0"', '<hc:intent value="-3000"') + "</hh:paraProperties>")
    zip.file("Contents/header.xml", head)
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace(/(<hp:p [^>]*?)paraPrIDRef="\d+"([^>]*>(?:(?!<\/hp:p>)[\s\S])*?끝줄)/, '$1paraPrIDRef="902"$2')
    zip.file(secName, sec)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    const xs = [...r.svg.matchAll(/<text x="([\d.-]+)"[^>]*>([^<]*)<\/text>/g)].filter(m => /[가나끝]/.test(m[2])).map(m => parseFloat(m[1]))
    assert.ok(xs.length >= 2, String(xs.length))
    assert.ok(Math.abs(xs[1] - xs[0] - 30) < 0.5, `둘째 줄은 30pt 들어간다: ${xs[1] - xs[0]}`)
  })
})

describe("render: 수식 대체 글", () => {
  it("수식 스크립트를 한 줄 유니코드 글로 — 분수 a/b, 제곱근 √, 숫자 첨자, 그리스 문자", () => {
    const t = (sc: string) => latexToPlain(hwpEquationToLatex(sc))
    assert.equal(t("x ^{3} -3x ^{2} +k"), "x³-3x²+k")
    assert.equal(t("LEFT [ - {pi } over {6} ,~b RIGHT ]"), "[-π/6, b]")
    assert.equal(t("a_{n}"), "a_n") // 문자 아래 첨자는 글꼴에 없어 _ 로
    assert.equal(t("sqrt {x ^{2} -2}"), "√(x²-2)")
    // 경우·행렬 환경 — 환경 이름·칸 기호가 새지 않는다(종전 "begincases-2x+a&(x≤a)\\ax-6&(x>a)endcases")
    assert.equal(t("f LEFT ( x RIGHT ) = cases {-2x+a & (x LEQ a) # ax-6 & (x>a)}"), "f(x)={-2x+a (x≤a); ax-6 (x>a)")
    assert.equal(t("matrix {a & b # c & d}"), "a b; c d")
    // 겹친 장식은 글자마다 종류별로 한 번씩 붙는다
    assert.deepEqual([t("bar {A dot {x}}"), t("bar bar x")], ["A\u0305x\u0307\u0305", "x\u0305"])
  })
  it("조판할 수 없는 수식(너무 깊은 묶음)은 상자 폭에 맞춘 글로 그린다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문입니다."))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace("본문입니다.</hp:t>", `본문입니다.</hp:t><hp:equation baseLine="86" baseUnit="1000" textColor="#000000"><hp:sz width="3000" height="1100"/><hp:pos treatAsChar="1"/><hp:outMargin left="56" right="56" top="0" bottom="0"/><hp:script>${"{".repeat(60)}x ^{2} +1${"}".repeat(60)}</hp:script></hp:equation>`)
    zip.file(secName, sec)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    assert.ok(/<text [^>]*textLength="30"[^>]*>x²\+1<\/text>/.test(r.svg), "수식 글 x²+1 이 상자 폭 30pt 로")
  })
  it("분수가 든 수식은 분자·가로선·분모로 쌓아 그린다 — 한 줄 \"9/2\" 로 눌러 그리지 않는다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문입니다."))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace("본문입니다.</hp:t>", `본문입니다.</hp:t><hp:equation baseLine="66" baseUnit="1000" textColor="#000000"><hp:sz width="1000" height="2300"/><hp:pos treatAsChar="1"/><hp:outMargin left="56" right="56" top="0" bottom="0"/><hp:script>{9} over {2}</hp:script></hp:equation>`)
    zip.file(secName, sec)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    const num = /<text y="([\d.]+)"[^>]*><tspan [^>]*>9<\/tspan>/.exec(r.svg), den = /<text y="([\d.]+)"[^>]*><tspan [^>]*>2<\/tspan>/.exec(r.svg)
    assert.ok(num && den && Number(num[1]) < Number(den[1]), "분자 9 가 분모 2 위에")
    assert.ok(/<path d="M[\d. ]+L[\d. ]+" fill="none" stroke="#000000"/.test(r.svg), "가로선")
    assert.ok(!r.svg.includes(">9/2<"), "한 줄 9/2 아님")
  })
  it("분수 배치 — 맨 바깥 \\frac 만 쌓고 앞뒤 글은 한 줄, 행이 든 수식은 null", () => {
    const l = layoutFractions(hwpEquationToLatex("f(x)= {x} over {2} +1"))!
    assert.deepEqual(l.ops.filter(o => o.text).map(o => o.text), ["f(x)=", "x", "2", "+1"])
    assert.equal(l.ops.filter(o => o.rule).length, 1)
    assert.equal(layoutFractions(hwpEquationToLatex("x ^{2} +1")), null)
    assert.equal(layoutFractions(hwpEquationToLatex("cases {a # b over 2}")), null)
  })
})

describe("render: 한컴 기호 PUA 표시", () => {
  it("Wingdings 계열 PUA(U+F0E8 화살표)는 글꼴 없이 벡터 기호로 그린다", async () => {
    const r = await renderHwpxToSvg(new Uint8Array(await markdownToHwpx("가\uf0e8나")), { reflow: true })
    assert.ok(/<path transform="matrix\([^>]*d="M\.324-\.761/.test(r.svg) && !r.svg.includes("\uf0e8"), "화살표로 그림")
  })
})

describe("render: 문단 세로 정렬 기준선", () => {
  it("세로 가운데 정렬 문단 글자는 저장 baseline(줄 가운데)보다 글자 크기 0.35 만큼 아래에 찍힌다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("가나다라"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    const headName = Object.keys(zip.files).find(n => /header\.xml$/.test(n))!
    let head = await zip.file(headName)!.async("string")
    head = head.replace(/(<hh:align [^>]*vertical=")BASELINE(")/g, "$1CENTER$2")
    zip.file(headName, head)
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "")
      .replace(/(<hp:t>가나다라<\/hp:t><\/hp:run>)/, `$1<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="500" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>`)
    zip.file(secName, sec)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
    const m = r.svg.match(/<text x="[-\d.]+" y="([-\d.]+)"[^>]*>가나다라</)
    assert.ok(m, "글 조각")
    const base = Number(m![1])
    // 같은 문서를 BASELINE 으로 그리면 0.35·10pt = 3.5pt 위
    const zip2 = await JSZip.loadAsync(await zip.generateAsync({ type: "nodebuffer" }))
    zip2.file(headName, head.replace(/(<hh:align [^>]*vertical=")CENTER(")/g, "$1BASELINE$2"))
    const r2 = await renderHwpxToSvg(new Uint8Array(await zip2.generateAsync({ type: "nodebuffer" })))
    const base2 = Number(r2.svg.match(/<text x="[-\d.]+" y="([-\d.]+)"[^>]*>가나다라</)![1])
    assert.ok(Math.abs(base - base2 - 3.5) < 0.05, `가운데 ${base} 기준 ${base2}`)
  })
})

describe("render: 강제 줄바꿈 줄 정렬", () => {
  it("양쪽 정렬 문단에서 강제 줄바꿈으로 끝난 줄은 늘이지 않는다(마지막 줄처럼)", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("첫 문단\n\n가나 다라"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace("<hp:t>가나 다라</hp:t></hp:run>", `<hp:t>가나 </hp:t></hp:run><hp:run charPrIDRef="2"><hp:t>다라<hp:lineBreak/>마바</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/><hp:lineseg textpos="6" vertpos="1600" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>`)
    zip.file(secName, sec)
    const svg = (await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })).svg
    const xs = [...svg.matchAll(/<text x="([-\d.]+)"[^>]*>([^<]+)</g)].map(m => [m[2], Number(m[1])] as const)
    const da = xs.find(([t]) => t === "다라")!, ga = xs.find(([t]) => t.startsWith("가나"))!
    // 늘이지 않으면 "다라" 는 "가나 "(10pt 2자 + 공백 5pt) 바로 뒤 — 늘이면 줄 끝(425pt 폭) 쪽으로 밀린다
    assert.ok(da[1] - ga[1] < 30, `다라 ${da[1]} 가나 ${ga[1]}`)
  })
})

describe("render: 왼쪽·가운데 정렬 중간 줄", () => {
  it("가운데 정렬 문단은 중간 줄도 늘이지 않고 줄마다 가운데에, 왼쪽 정렬은 왼쪽에 둔다", async () => {
    const render = async (align: string) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("첫 문단\n\n가나 다라"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      const headName = Object.keys(zip.files).find(n => /header\.xml$/.test(n))!
      zip.file(headName, (await zip.file(headName)!.async("string")).replace(/(<hh:align horizontal=")\w+(")/g, `$1${align}$2`))
      let sec = await zip.file(secName)!.async("string")
      sec = sec.replace("<hp:t>가나 다라</hp:t></hp:run>", `<hp:t>가나 </hp:t></hp:run><hp:run charPrIDRef="2"><hp:t>다라마바</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/><hp:lineseg textpos="5" vertpos="1600" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>`)
      zip.file(secName, sec)
      const svg = (await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })).svg
      const xs = [...svg.matchAll(/<text x="([-\d.]+)"[^>]*>([^<]+)</g)].map(m => [m[2], Number(m[1])] as const)
      return { ga: xs.find(([t]) => t.startsWith("가나"))![1], da: xs.find(([t]) => t === "다라")![1] }
    }
    // 첫 줄 "가나 다라"(25pt) — 가운데면 425pt 줄의 가운데 근처에서 시작하고 늘이지 않는다, 왼쪽이면 줄 왼쪽에서 늘이지 않고
    const c = await render("CENTER"), l = await render("LEFT")
    assert.ok(c.ga > l.ga + 150, `가운데 ${c.ga} 왼쪽 ${l.ga}`)
    assert.ok(c.da - c.ga < 30 && l.da - l.ga < 30, `가운데 ${c.da - c.ga} 왼쪽 ${l.da - l.ga}`)
  })
})

describe("render: 양쪽 정렬 늘임", () => {
  it("양쪽 정렬 중간 줄은 남는 폭을 빈칸에만 준다 — 글자는 늘이지 않는다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("첫 문단\n\n가나 다라"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    const headName = Object.keys(zip.files).find(n => /header\.xml$/.test(n))!
    zip.file(headName, (await zip.file(headName)!.async("string")).replace(/(<hh:align horizontal=")\w+(")/g, "$1JUSTIFY$2"))
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace("<hp:t>가나 다라</hp:t></hp:run>", `<hp:t>가나 </hp:t></hp:run><hp:run charPrIDRef="2"><hp:t>다라마바</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/><hp:lineseg textpos="5" vertpos="1600" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>`)
    zip.file(secName, sec)
    const svg = (await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })).svg
    const xs = [...svg.matchAll(/<text x="([-\d.]+)"[^>]*>([^<]+)</g)].map(m => [m[2], Number(m[1])] as const)
    const ga = xs.find(([t]) => t.startsWith("가나"))![1], da = xs.find(([t]) => t === "다라")![1]
    // 425pt 줄: "가나" 는 제 폭, 빈칸 하나가 남는 폭을 다 받아 "다라" 가 줄 오른쪽 끝(425 − 20)에 붙는다
    assert.ok(Math.abs(da - ga - (425.2 - 20)) < 1, `가나 ${ga} 다라 ${da}`)
  })
})

describe("render: 고정폭 빈칸 폭", () => {
  it("measureTextWidth 는 고정폭 빈칸(U+2005)을 글꼴과 무관하게 1/4em 으로 잰다", async () => {
    const { measureTextWidth, faceClassOf } = await import("../src/hwpx/text-metrics.js")
    for (const fc of ["hcr", "fixedPitch", "gothic", "cjk", faceClassOf("HY헤드라인M"), faceClassOf("한컴 윤고딕 230")] as const)
      assert.equal(measureTextWidth("\u2005", 1000, 100, { faceClass: fc }), 250, String(fc))
  })
})

describe("render: 위첨자", () => {
  it("위첨자 글자 모양은 크기 16/25 로 그리고 기준선을 0.44·크기 올리며, 뒤 글은 줄인 폭만큼만 밀린다", async () => {
    const build = async (sup: boolean) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("가나다라"))
      const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
      const headName = Object.keys(zip.files).find(n => /header\.xml$/.test(n))!
      let head = await zip.file(headName)!.async("string")
      if (sup) head = head.replace(/(<hh:charPr id="2"[^>]*>)/, "$1<hh:supscript/>")
      zip.file(headName, head)
      zip.file(secName, (await zip.file(secName)!.async("string")).replace("<hp:t>가나다라</hp:t></hp:run>", `<hp:t>가나</hp:t></hp:run><hp:run charPrIDRef="2"><hp:t>AB</hp:t></hp:run><hp:run charPrIDRef="0"><hp:t>다라</hp:t></hp:run>`))
      const svg = (await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })).svg
      const at = (t: string) => svg.match(new RegExp(`<text x="([-\\d.]+)" y="([-\\d.]+)" font-size="([-\\d.]+)"[^>]*>${t}<`))!.slice(1).map(Number)
      return { ga: at("가나"), ab: at("AB"), da: at("다라") }
    }
    const plain = await build(false), sup = await build(true)
    assert.equal(sup.ab[2], 6.4, "크기 10pt × 16/25")
    assert.ok(Math.abs(sup.ga[1] - sup.ab[1] - 4.4) < 0.02, `올림 ${sup.ga[1] - sup.ab[1]}`)
    // "AB" 폭이 16/25 로 줄어 뒤 글이 그만큼 앞으로
    const wPlain = plain.da[0] - plain.ab[0], wSup = sup.da[0] - sup.ab[0]
    assert.ok(Math.abs(wSup - wPlain * 16 / 25) < 0.2, `첨자 폭 ${wSup} vs ${wPlain}`)
  })
})

describe("render: 글자 음영", () => {
  it("charPr shadeColor 는 글자 상자(기준선 위 0.85·크기, 높이 = 크기)에 칠하고, 흰색은 칠하지 않는다", async () => {
    const build = async (shade: string) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx("가나다라"))
      const headName = Object.keys(zip.files).find(n => /header\.xml$/.test(n))!
      zip.file(headName, (await zip.file(headName)!.async("string")).replace(/shadeColor="[^"]*"/g, `shadeColor="${shade}"`))
      return (await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })).svg
    }
    const svg = await build("#3E7AA6")
    const rect = svg.match(/<rect x="([-\d.]+)" y="([-\d.]+)" width="[-\d.]+" height="([-\d.]+)" fill="#3E7AA6"\/>/)
    const text = svg.match(/<text x="([-\d.]+)" y="([-\d.]+)" font-size="([-\d.]+)"[^>]*>가나다라</)
    assert.ok(rect && text, "음영 상자와 글")
    assert.equal(rect![1], text![1])
    assert.ok(Math.abs(Number(text![2]) - 0.85 * Number(text![3]) - Number(rect![2])) < 0.02, `상자 위 ${rect![2]} 기준선 ${text![2]}`)
    assert.equal(rect![3], text![3])
    assert.ok(!/fill="#FFFFFF"\/>/i.test(await build("#FFFFFF")), "흰 음영 없음")
  })
})

describe("render: 쪽 번호", () => {
  it("pageNum 컨트롤은 쪽 아래 가운데에 '기호 N 기호' 를 10pt 로 그린다", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문입니다."))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace("본문입니다.</hp:t>", `본문입니다.</hp:t><hp:ctrl><hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT" sideChar="-"/></hp:ctrl>`)
    zip.file(secName, sec)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    const m = r.svg.match(/<text x="([\d.]+)" y="([\d.]+)" font-size="10"[^>]*>- 1 -<\/text>/)
    assert.ok(m, "쪽 번호 - 1 - 이 10pt 로 그려짐")
    assert.ok(Math.abs(parseFloat(m![1]) - (595.28 / 2 - 14)) < 10, `가운데 x ${m![1]}`)
  })
  it("쪽 번호 글꼴은 '쪽 번호' 스타일의 글자 모양을 따른다(컨트롤이 든 글자 모양과 무관)", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문입니다."))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    const headName = Object.keys(zip.files).find(n => /header\.xml$/.test(n))!
    zip.file(secName, (await zip.file(secName)!.async("string")).replace("본문입니다.</hp:t>", `본문입니다.</hp:t><hp:ctrl><hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT" sideChar="-"/></hp:ctrl>`))
    let head = await zip.file(headName)!.async("string")
    // 글자 모양 2 를 함초롬돋움으로 바꾸고 '쪽 번호' 스타일이 그것을 가리키게 한다
    head = head.replace(/(<hh:charPr id="2"[\s\S]*?<hh:fontRef )hangul="0" latin="0"/, '$1hangul="1" latin="1"')
      .replace(/(<hh:style id="0"[^>]*\/>)/, `$1<hh:style id="9" type="PARA" name="쪽 번호" engName="Page Number" paraPrIDRef="0" charPrIDRef="2" nextStyleIDRef="9" langID="1042" lockForm="0"/>`)
    zip.file(headName, head)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    const m = r.svg.match(/<text [^>]*font-family="([^"]*)"[^>]*>- 1 -<\/text>/)
    assert.ok(m && m[1].includes("HCR Dotum"), `쪽 번호 글꼴 ${m?.[1]}`)
  })
})

describe("render: 가로(landscape) 문서 페이지 방향", () => {
  it('landscape="NARROWLY"면 페이지 W/H를 회전 — 무시하면 가로 문서 오른쪽이 잘린다', async () => {
    const hwpx = await markdownToHwpx("가로 문서 본문입니다.")
    const zip = await JSZip.loadAsync(hwpx)
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace(/landscape="WIDELY"/, 'landscape="NARROWLY"')
    zip.file(secName, sec)
    const buf = await zip.generateAsync({ type: "nodebuffer" })
    const r = await renderHwpxToSvg(new Uint8Array(buf), { reflow: true })
    // A4 세로 595.28×841.88 → 가로 841.88×…
    assert.equal(r.width, 841.88, `가로 문서 페이지 폭이 회전되지 않음: ${r.width}`)
  })

  it('landscape="NARROWLY" 는 저장 폭이 높이보다 커도 폭·높이를 바꾼다', async () => {
    // rhwp issues/2809 주보(한컴 저장본): NARROWLY 59528 × 42236, 한컴 2020 PDF 는 422 × 595pt 세로 쪽, 저장 줄 폭 34300 = 42236 − 좌우 여백 3968×2.
    // 폭이 높이보다 크다고 바꾸지 않아 가로 쪽(본문 폭 51592)에 그려 7쪽이었다(PDF 6쪽)
    const zip = await JSZip.loadAsync(await markdownToHwpx("주보 본문"))
    const secName = Object.keys(zip.files).find(n => /section0\.xml$/.test(n))!
    let sec = await zip.file(secName)!.async("string")
    sec = sec.replace(/<hp:pagePr [^>]*>/, '<hp:pagePr landscape="NARROWLY" width="59528" height="42236" gutterType="LEFT_ONLY">')
    zip.file(secName, sec)
    const r = await renderHwpxToSvg(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    assert.deepEqual([r.width, r.height], [422.36, 595.28])
  })
})

describe("render: 실파일 e2e (corpus 존재 시)", { skip: !existsSync(CORPUS) }, () => {
  const read = (rel: string): Uint8Array => new Uint8Array(readFileSync(join(CORPUS, rel)))
  // base64 데이터 URI엔 "NaN"이 유효 부분열로 우연히 등장한다 — 좌표 검사에서 제외
  const geometry = (svg: string): string => svg.replace(/href="[^"]*"/g, "")

  it("결재문서(36427937) — 텍스트·이미지·표, NaN 없음", async () => {
    const file = "review/36427937_결재문서본문.hwpx"
    if (!existsSync(join(CORPUS, file))) return
    const r = await renderHwpxToSvg(read(file))
    assert.ok(r.svg.startsWith("<svg"))
    assert.equal(r.width, 595.28)
    assert.ok(r.svg.includes("시행"))
    assert.ok(r.svg.includes("문화예술과"))
    assert.equal(r.stats.images, 2) // 로고 PNG 2
    assert.ok(r.stats.tables >= 3)
    assert.ok(!geometry(r.svg).includes("NaN"))
  })

  it("사진대지(10772982) — uint32 음수 오프셋 사진 2장 모두, 셀 좌/우 배치", async () => {
    const file = "hwp5/10772982_4. 도시시설물 관리개선 사진.hwpx"
    if (!existsSync(join(CORPUS, file))) return
    const r = await renderHwpxToSvg(read(file))
    assert.equal(r.stats.images, 2)
    const xs = [...r.svg.matchAll(/<use href="#bin\d+" x="([\d.]+)"/g)].map(m => parseFloat(m[1]))
    assert.equal(xs.length, 2)
    // 두 사진은 서로 다른 열 셀 — x 간격이 셀 폭(238pt)급으로 벌어져야 함
    assert.ok(Math.abs(xs[0] - xs[1]) > 150, `사진 x 좌표가 같은 셀에 몰림: ${xs}`)
    assert.ok(!geometry(r.svg).includes("NaN"))
  })
})

describe("render: XML 1.0 비허용 제어문자 방어 (rhwp #3382 동종)", () => {
  it("C0 제어문자를 제거해 산출 SVG가 well-formed XML을 유지한다", () => {
    // 제어문자를 그대로 흘리면 "PCDATA invalid Char value 3"으로 뷰어가 렌더를 중단한다.
    assert.equal(escapeXml("a\x03b"), "ab")
    for (const c of ["\x00", "\x08", "\x0B", "\x0C", "\x0E", "\x1F"]) {
      assert.equal(escapeXml(`x${c}y`), "xy", `제어문자 U+${c.charCodeAt(0).toString(16)}`)
    }
  })
  it("탭·개행·복귀는 XML 1.0 허용 문자라 유지한다", () => {
    assert.equal(escapeXml("a\tb\nc\rd"), "a\tb\nc\rd")
  })
  it("기존 마크업 이스케이프·한글·이모지는 무회귀", () => {
    assert.equal(escapeXml('<a & b>"'), "&lt;a &amp; b&gt;&quot;")
    assert.equal(escapeXml("한글 A😀"), "한글 A😀")
  })
  it("제어문자가 섞인 텍스트도 산출 SVG가 XML 파서를 통과한다", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><text>${escapeXml("사업\x03개요")}</text></svg>`
    const doc = createXmlParser().parseFromString(svg, "text/xml")
    assert.equal(doc.getElementsByTagName("text")[0]?.textContent, "사업개요")
  })
})
