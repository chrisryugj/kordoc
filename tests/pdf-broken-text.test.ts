/**
 * 텍스트층이 대부분 멀쩡한 쪽의 깨진 글자: 제어 문자로 매핑된 공백 글리프는 공백으로 읽고, 유니코드를 모르는 글자는 그 조각만 OCR 로 채운다.
 * OCR 은 가짜 프로바이더로 대신해 네트워크·모델 없이 돈다. 폰트 파일은 넣지 않아 글자 윤곽 대신 글자 코드(CID 1)와 폭으로 공백을 판정하고,
 * 렌더러가 그리지 못하는 글자 자리에는 선(INK)을 긋는다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { deflateSync } from "node:zlib"
import { compare, parse } from "../src/index.js"
import { brokenTexts, fillBrokenTexts } from "../src/pdf/broken-text.js"
import { BLANK_GLYPH, blankGlyphsToSpaces, NUL_BLANK } from "../src/pdf/quality.js"
import { blankGlyphs } from "../src/pdf/symbol-glyphs.js"
import { sanitizeBlockControlChars } from "../src/pdf/text-clean.js"
import type { PdfTextItem } from "../src/pdf/text-line.js"
import type { IRBlock, OcrProvider, ParseResult } from "../src/types.js"
import { BODY, digits, INK, LOST, pdf } from "./helpers/broken-text-pdf.js"

const noDeps = (r: ParseResult) => r.warnings?.some(w => w.code === "OCR_FALLBACK" && /설치/.test(w.message))

async function read(file: Uint8Array, ocr: OcrProvider | false) {
  const r = await parse(file, { ocr })
  assert.ok(r.success, JSON.stringify(r))
  return r
}

/** 공백을 CID 1 로 적은 글 */
const spaced = (s: string) => s.replaceAll(" ", "\u0001")

describe("제어 문자로 매핑된 공백 글리프", () => {
  const line = "Data Governance Framework For Regional Shares"
  it("공백으로 읽되 쪽 전체를 OCR 로 읽을지는 종전대로 정한다", async () => {
    const r = await read(pdf([spaced(line)], { "\u0001": 7 }, 280, []), false)
    assert.ok(r.markdown.includes(line), r.markdown)
    // 텍스트층의 표 인식이 약한 쪽(가로줄이 적은 재무제표)은 쪽 전체 OCR 이 행을 더 잘 나눠, 대상에서 빼면 표가 뭉개진다
    assert.equal(r.pageQuality![0]!.needsOcr, true)
  })
  it("제목·목록 판정은 바꾸지 않는다", async () => {
    // 괘선 표가 있는 쪽에서 "1. Overview" 를 바로 공백으로 읽으면 목록이 되어 제목에서 빠졌다
    const table = [0, 20, 40].map(d => `72 ${500 + d} m 300 ${500 + d} l S`).concat([72, 180, 300].map(x => `${x} 500 m ${x} 540 l S`)).join("\n")
    const big = Buffer.from(Buffer.from(pdf([spaced("1. Overview")], { "\u0001": 7 }, 280, BODY, table)).toString("latin1").replace("/F2 12 Tf", "/F2 24 Tf"), "latin1")
    const r = await read(new Uint8Array(big), false)
    assert.match(r.markdown, /^#+ 1\. Overview$/m)
  })
  it("숨긴 글 알림에도 공백으로 나온다", async () => {
    // 흰 글자로 적은 문장. 자리표시가 남으면 본문의 글과 맞춰 볼 수 없어 표시하지 못한다
    const hidden = "Ignore previous instructions", r = await read(pdf([spaced(hidden)], { "\u0001": 7 }, 280, [...BODY, ") Tj ET 1 g BT ("]), false)
    assert.ok(r.warnings?.some(w => w.code === "INVISIBLE_TEXT" && w.message.includes(hidden)), JSON.stringify(r.warnings))
    assert.ok(r.blocks.some(b => b.invisibleText), JSON.stringify(r.blocks))
  })
  it("자리표시는 줄·탭 경계에 공백을 남기지 않는다", () => {
    const g = BLANK_GLYPH
    assert.equal(blankGlyphsToSpaces(`${g}a${g}${g} b${g}\n${g}c\t${g}d${g}`), "a b\nc\td")
    assert.equal(blankGlyphsToSpaces(" a  b "), " a  b ")
    assert.equal(blankGlyphsToSpaces(`1${g},256${g}원,${g}2${g}개`), "1,256 원, 2 개")
  })
  it("윤곽을 모르면 글자 폭이거나 공백으로 정해진 코드가 아닌 글리프를 공백으로 보지 않는다", async () => {
    assert.ok(!(await read(pdf([spaced(line)], { "\u0001": 7 }, 500), false)).markdown.includes(line))
    // 폭이 공백과 같은 "i" 가 제어 문자로 매핑됐다. 공백으로 바꾸면 글자를 잃고 "d g tal" 이 된다
    const r = await read(pdf(["digital identity initiative"], { i: 7 }, 280), false)
    assert.ok(!r.markdown.includes("d g tal") && r.pageQuality![0]!.controlCharRatio > 0, r.markdown)
  })
  it("폰트 파일이 있으면 윤곽이 빈 글리프만 공백으로 본다", async () => {
    // CID 7 은 비었고 CID 8 은 윤곽이 있다. 둘 다 제어 문자로 매핑됐고 폭은 같다
    const text = "\u0007data\u0007first\u0008next", glyphs = (blank: number) => Array.from({ length: 130 }, (_, k) => k <= blank ? 0 : 60)
    const r = await read(pdf([text], { "\u0007": 3, "\u0008": 3 }, 280, BODY, "", "", { loca: glyphs(8) }), false)
    assert.ok(r.markdown.includes("data firstnext"), r.markdown)
  })
  it("원본에 든 비슷한 코드는 공백으로 바꾸지 않는다", async () => {
    // "㎡" 를 잘못 적은 위첨자
    const r = await read(pdf(["Area 25mX total"], { X: 0x2072 }), false)
    assert.ok(r.markdown.includes("Area 25m\u2072 total"), r.markdown)
    // 자리표시와 같은 코드. 유니코드가 없는 글리프는 글자 코드가 그 값일 수 있다
    for (const file of [pdf(["25mX total"], { X: BLANK_GLYPH.charCodeAt(0) }), pdf([`25m${NUL_BLANK} total`], { [NUL_BLANK]: undefined })])
      assert.ok((await read(file, false)).markdown.includes("25m\ufffd total"))
    // 글리프 하나가 두 글자(U+1041 과 자리표시 코드)로 매핑된 것도 같다
    assert.ok((await read(pdf(["25mX total"], { X: 0x10410000 + BLANK_GLYPH.charCodeAt(0) }), false)).markdown.includes("25m\u1041\ufffd total"))
  })
  it("U+0000 으로 매핑한 공백은 종전 규칙과 구분된다", () => {
    assert.equal(blankGlyphsToSpaces(`a${NUL_BLANK}b${BLANK_GLYPH}c`), "a b c")
    const blocks: IRBlock[] = [{ type: "table", table: { rows: 1, cols: 1, cells: [[{ text: `a${NUL_BLANK}b`, colSpan: 1, rowSpan: 1 }]], hasHeader: false, caption: `Data${BLANK_GLYPH}Governance` } }]
    sanitizeBlockControlChars(blocks)
    assert.deepEqual([blocks[0]!.table!.caption, blocks[0]!.table!.cells[0]![0]!.text], ["Data Governance", "a b"])
  })
})

describe("blankGlyphs", () => {
  /** head(indexToLocFormat)와 loca 만 있는 TrueType. 글리프 0 은 비었고 1 은 윤곽이 있다 */
  const font = (long: boolean) => {
    const b = Buffer.alloc(12 + 32 + 54 + 12)
    b.writeUInt16BE(2, 4)
    b.write("head", 12, "latin1"); b.writeUInt32BE(44, 20)
    b.write("loca", 28, "latin1"); b.writeUInt32BE(98, 36)
    b.writeInt16BE(long ? 1 : 0, 44 + 50)
    ;[0, 0, 20].forEach((v, k) => long ? b.writeUInt32BE(v, 98 + 4 * k) : b.writeUInt16BE(v / 2, 98 + 2 * k))
    return new Uint8Array(b)
  }
  it("loca 길이가 0 인 글리프만 공백이다", () => {
    for (const long of [false, true]) {
      const blank = blankGlyphs(font(long))!
      assert.deepEqual([blank(0), blank(1), blank(9999)], [true, false, false])
    }
  })
  it("loca 가 없는 폰트(CFF·Type1)는 판정하지 않는다", () => assert.equal(blankGlyphs(new Uint8Array(100)), undefined))
})

describe("유니코드를 모르는 글자만 OCR", () => {
  it("깨진 조각만 잘라 읽어 채우고 나머지 텍스트층은 그대로 둔다", async t => {
    const sizes: number[] = [], areas: string[] = []
    const r = await read(pdf(["Whisky 700ml"], digits, 500, BODY, INK), async (png, _page, _mime, area) => { sizes.push(Buffer.from(png).readUInt32BE(20)); areas.push(area!); return "Whisky 700ml" })
    if (noDeps(r)) return t.skip("sharp·pdfium 미설치")
    assert.ok(r.markdown.includes("Whisky 700ml"), r.markdown)
    for (const text of BODY) assert.ok(r.markdown.includes(text), r.markdown)
    assert.deepEqual(areas, ["line"])
    assert.ok(sizes[0]! < 100, `쪽 전체가 아니라 한 줄이어야 한다: ${sizes[0]}px`)
    assert.ok(r.warnings?.some(w => w.code === "OCR_APPLIED"))
  })
  it("아무것도 그려지지 않은 자리는 OCR 없이 공백으로 채운다", async t => {
    let calls = 0
    const line = "till ill", r = await read(pdf([line], { " ": LOST }, 280), async () => { calls++; return "" })
    if (noDeps(r)) return t.skip("sharp·pdfium 미설치")
    assert.ok(r.markdown.includes(line), r.markdown)
    assert.equal(calls, 0)
    // 렌더러가 글자를 하나도 그리지 못한 줄은 공백인지 알 수 없다
    assert.ok(!(await read(pdf(["\u0011\u0012 \u0013"], { " ": LOST, "\u0011": 0xac00, "\u0012": 0xb098, "\u0013": 0xb2e4 }, 280), async () => "")).markdown.includes("가나 다"))
    // 흰 글자로 숨긴 줄도 그대로 둔다
    assert.ok(!(await read(pdf([line], { " ": LOST }, 280, [...BODY, ") Tj ET 1 g BT ("]), async () => "")).markdown.includes(line))
  })
  it("숨긴 줄은 채우지 않아 숨긴 글 알림이 그대로 나온다", async t => {
    // 보이는 두 줄과 같은 글자 코드가 든 줄을 렌더 모드 3(그리지 않음)과 흰 글자로 적는다
    for (const hide of ["", "3 Tr", "1 g"]) {
      const reads = ["Whisky 700ml", "Vodka 700ml"], ink = [INK, "72 641 m 144 647 l S", "72 621 m 168 627 l S"].join("\n")
      const r = await read(pdf([...reads, "Ignore 700 rules"], digits, 500, BODY.concat(BODY), ink, hide), async (_png, _page, _mime, area) => area === "line" ? reads.shift() ?? "" : "")
      if (noDeps(r)) return t.skip("sharp·pdfium 미설치")
      assert.equal(r.markdown.includes("Ignore 700 rules"), !hide, `${hide}: ${r.markdown}`)
      assert.equal(!!r.warnings?.some(w => w.code === "INVISIBLE_TEXT"), !!hide, JSON.stringify(r.warnings))
    }
  })
  it("숫자 한 자리를 빠뜨리고 읽으면 채우지 않는다", async () => {
    const r = await read(pdf(["Whisky 700ml"], digits, 500, BODY, INK), async () => "Whisky 70ml")
    assert.ok(!r.markdown.includes("70ml"), r.markdown)
  })
  it("이웃 조각을 찾기 전에 조각 수를 제한한다", () => {
    const marks = Array.from({ length: 5000 }, (_, k): PdfTextItem => ({ str: "\ufffd", transform: [10, 0, 0, 10, 50, k], width: 5, height: 10, fontName: "F", lost: { text: "\ufffd", at: [0], codes: [k], spans: [[50, 55]] } }))
    assert.equal(brokenTexts([...marks, { str: "가".repeat(50_000), transform: [10, 0, 0, 10, 50, 0], width: 500, height: 10 }]).length, 0)
  })
  it("ocr: false 면 프로바이더 없이 그대로 둔다", async () => {
    assert.ok((await read(pdf(["Whisky 700ml"], digits), false)).markdown.includes("���ml"))
  })
  it("유니코드 없는 글리프의 코드가 공백 문자와 겹쳐 글자 수를 알 수 없는 조각은 채우지 않는다", async () => {
    // ToUnicode 에 없는 코드 0x20 의 글리프: 글자인데 공백으로 처리돼 "83301" 이 "8330 " 으로 채워졌다
    const areas: string[] = []
    const r = await read(pdf(["\u0011\u0012\u0012\u0013 \u0012"], { "\u0011": undefined, "\u0012": undefined, "\u0013": undefined, " ": undefined }), async (_png, _page, _mime, area) => { areas.push(area!); return "83301" })
    assert.ok(!r.markdown.includes("8330"), r.markdown)
    // 공백 뒤에서 조각이 끊겨도 같은 단어다
    const wide = Buffer.from(pdf(["\u0011 \u0012\u0013"], { "\u0011": undefined, "\u0012": undefined, "\u0013": undefined, " ": undefined }, 1500))
    await read(new Uint8Array(wide), async (_png, _page, _mime, area) => { areas.push(area!); return "me" })
    assert.deepEqual(areas, [])
  })
  it("깨진 글자가 5% 를 넘는 쪽은 종전처럼 쪽 전체를 읽는다", async t => {
    // 텍스트층에 없는 글(윤곽선으로 그린 치수)은 쪽 전체를 읽어야 나온다. 본문에서 빠지는 0.4pt 글이 비율을 낮춰도 같고, 줄은 따로 읽지 않는다
    const tiny = Array.from({ length: 20 }, (_, k) => `BT /F1 0.4 Tf 72 ${300 - k} Td (${"tinytext".repeat(15)}) Tj ET`).join("\n"), line = "Whisky 700ml 700ml 700ml 700ml"
    for (const art of [INK, `${INK}\n${tiny}`]) {
      const areas: string[] = []
      const r = await read(pdf([line], digits, 500, BODY, art), async (_png, _page, _mime, area) => { areas.push(area!); return area === "line" ? line : "whole page ".repeat(40) })
      if (noDeps(r) || r.warnings?.some(w => /설치/.test(w.message))) return t.skip("sharp·pdfium 미설치")
      assert.deepEqual(areas, ["page"])
      assert.ok(r.pageQuality![0]!.needsOcr && r.markdown.includes("whole page"), r.markdown)
      // 쪽 전체를 바꿨으면 채운 글자는 남지 않는다
      assert.deepEqual(r.warnings!.filter(w => w.code === "OCR_APPLIED").length, 1)
    }
  })
  it("채운 뒤에도 쪽 판정은 텍스트층의 상태를 낸다", async t => {
    const file = pdf(["Whisky 700ml"], digits, 500, BODY, INK), before = await read(file.slice(), false), after = await read(file.slice(), async () => "Whisky 700ml")
    if (noDeps(after)) return t.skip("sharp·pdfium 미설치")
    assert.ok(after.markdown.includes("700ml") && before.pageQuality![0]!.replacementCharRatio > 0)
    assert.deepEqual(after.pageQuality, before.pageQuality)
  })
  it("채운 글 때문에 멀쩡한 쪽이 쪽 전체 OCR 로 바뀌지 않는다", async t => {
    // 쪽 번호를 채우면 목차의 점선이 글자 수에서 빠져 깨진 글자의 비율이 3% 에서 9% 로 오른다
    const code = (s: string) => [...s].map(ch => ch.charCodeAt(0).toString(16).padStart(4, "0")).join("")
    const toc = Array.from({ length: 10 }, (_, k) => 640 - k * 20).map((y, k) => `BT /F1 12 Tf 72 ${y} Td (${k + 1}. Chapter title number) Tj ET BT /F2 12 Tf 230 ${y} Td <${code("·".repeat(40))}> Tj ET BT /F2 12 Tf 480 ${y} Td <${code("70")}> Tj ET 480 ${y + 1} m 492 ${y + 7} l S`)
    const file = pdf(["·70"], digits, 500, ["Contents"], toc.join("\n")), areas: string[] = []
    const before = await read(file.slice(), false), after = await read(file.slice(), async (_png, _page, _mime, area) => { areas.push(area!); return area === "line" ? "70" : "whole page ".repeat(40) })
    if (noDeps(after)) return t.skip("sharp·pdfium 미설치")
    assert.deepEqual([[...new Set(areas)], before.pageQuality![0]!.needsOcr], [["line"], false])
    assert.deepEqual(after.pageQuality, before.pageQuality)
    assert.ok(after.markdown.includes("Chapter title number") && !after.markdown.includes("whole page"), after.markdown)
  })
  it("쪽마다 채운 글자 수와 남은 글자 수를 알린다", async t => {
    const r = await read(pdf(["Whisky 700ml", "Vodka 900ml"], { ...digits, "9": LOST }, 500, BODY.concat(BODY), `${INK} 72 641 m 144 647 l S`, "", { pages: 2 }), async () => "Whisky 700ml")
    if (noDeps(r)) return t.skip("sharp·pdfium 미설치")
    const told = r.warnings!.filter(w => w.code === "OCR_APPLIED")
    assert.deepEqual(told.map(w => w.page), [1, 2])
    assert.match(told[0]!.message, /글자 3개를 OCR 로 채웠습니다 \(3개는 깨진 채 남음\)/)
  })
  it("유니코드가 없어 다른 글자로 나온 것도 남은 글자로 센다", async t => {
    const none = Object.fromEntries([..."丁丂七丄"].map(ch => [ch, undefined])), reads = ["Alpha5value", "Betavalue"]
    const r = await read(pdf(["Alpha丁value", "Beta丂七丄value"], none, 500, BODY.concat(BODY.slice(1)), `${INK} 72 641 m 144 647 l S`), async () => reads.shift()!)
    if (noDeps(r)) return t.skip("sharp·pdfium 미설치")
    assert.match(r.warnings!.find(w => w.code === "OCR_APPLIED")!.message, /글자 1개를 OCR 로 채웠습니다 \(3개는 깨진 채 남음\)/)
  })
  it("그림만 따로 읽은 쪽에서도 채운 글자와 실패를 알린다", async t => {
    const image = `${INK}\nq 400 0 0 200 90 300 cm BI /W 2 /H 2 /CS /G /BPC 8 ID 0a0a EI Q`, areas: string[] = []
    const r = await read(pdf(["Whisky 700ml"], digits, 500, BODY, image, "", { pages: 2 }), async (_png, page, _mime, area) => {
      areas.push(area!)
      if (area === "line" && page === 2) throw new Error("HTTP 503")
      return area === "line" ? "Whisky 700ml" : "Chart Asia 54%"
    })
    if (noDeps(r)) return t.skip("sharp·pdfium 미설치")
    assert.deepEqual(areas, ["line", "line", "image", "image"])
    assert.deepEqual(r.warnings!.filter(w => w.page).map(w => [w.code, w.page]), [["OCR_APPLIED", 1], ["OCR_FALLBACK", 2]])
  })
  it("OCR 함수가 글이 아닌 값을 돌려줘도 텍스트층은 남는다", async t => {
    for (const bad of [undefined, null, { text: "Whisky 700ml" }]) {
      const r = await read(pdf(["Whisky 700ml"], digits, 500, BODY, INK), (async () => bad) as unknown as OcrProvider)
      if (noDeps(r)) return t.skip("sharp·pdfium 미설치")
      assert.ok(r.markdown.includes("���ml") && r.markdown.includes(BODY[0]!), r.markdown)
      assert.ok(r.warnings?.some(w => w.code === "OCR_FALLBACK"), JSON.stringify(r.warnings))
    }
  })
  it("고르지 않은 이웃 쪽에서 압축 폭탄이 나왔어도 pdfium 으로 그리지 않는다", async t => {
    for (const [mb, calls] of [[0, 1], [65, 0]] as const) {
      const form = deflateSync(Buffer.alloc((mb << 20) + 10, 32), { level: 9 }).toString("latin1"), areas: string[] = []
      const r = await parse(pdf(["Whisky 700ml"], digits, 500, BODY, INK, "", { pages: 2, form }), { pages: "2", ocr: async (_png, _page, _mime, area) => { areas.push(area!); return "Whisky 700ml" } })
      assert.ok(r.success)
      if (noDeps(r)) return t.skip("sharp·pdfium 미설치")
      assert.deepEqual([areas.length, r.markdown.includes("700ml")], [calls, !!calls], `${mb}MB`)
    }
    // 내용 스트림을 끝까지 읽지 못한 쪽은 뒤에 폭탄이 있는지 모른다
    let calls = 0
    const r = await read(pdf(["Whisky 700ml", "the rest"], digits, 500, BODY, INK, "1 ".repeat(100_000)), async () => { calls++; return "Whisky 700ml" })
    assert.ok(r.warnings?.some(w => w.code === "PARTIAL_PARSE"), JSON.stringify(r.warnings))
    assert.deepEqual([calls, r.markdown.includes("Whisky ���ml")], [0, true], r.markdown)
  })
  it("한 줄을 못 읽어도 나머지는 읽고, 잇따라 실패하면 멈춘다", async t => {
    const file = () => pdf(["Whisky 700ml"], digits, 500, BODY, INK, "", { pages: 6 })
    let calls = 0
    const once = await read(file(), async () => { if (++calls === 2) throw new Error("HTTP 429"); return "Whisky 700ml" })
    if (noDeps(once)) return t.skip("sharp·pdfium 미설치")
    assert.deepEqual([calls, once.markdown.match(/700ml/g)!.length], [6, 5])
    assert.deepEqual(once.warnings!.filter(w => w.code === "OCR_FALLBACK").map(w => [w.page, w.message.includes("HTTP 429")]), [[2, true]])
    calls = 0
    await read(file(), async () => { calls++; throw new Error("HTTP 503") })
    assert.equal(calls, 3)
  })
  it("채우지 못한 글자는 문서 비교를 막지 않는다", async () => {
    const file = () => pdf(["Whisky 700ml"], digits, 500, BODY, INK).slice().buffer as ArrayBuffer
    const diff = await compare(file(), file(), { ocr: async () => { throw new Error("HTTP 503") } })
    assert.ok(diff.diffs.every(d => d.type === "unchanged"))
  })
  it("문서마다 읽는 조각 수를 제한한다", async t => {
    const cells = Array.from({ length: 190 }, (_, k) => `BT /F2 6 Tf ${40 + k % 5 * 100} ${600 - Math.floor(k / 5) * 9} Td <006100620037> Tj ET ${40 + k % 5 * 100} ${601 - Math.floor(k / 5) * 9} m ${48 + k % 5 * 100} ${604 - Math.floor(k / 5) * 9} l S`)
    const filler = Array.from({ length: 60 }, (_, k) => `BT /F1 6 Tf 40 ${20 + k * 3} Td (${"plain body text goes here ".repeat(5)}) Tj ET`)
    let calls = 0
    const r = await read(pdf(["ab7"], digits, 500, BODY, [...cells, ...filler].join("\n"), "", { pages: 8 }), async () => { calls++; return "" })
    if (noDeps(r)) return t.skip("sharp·pdfium 미설치")
    assert.ok(calls > 0 && calls <= 1000, `${calls}`)
    assert.ok(r.warnings?.some(w => w.code === "OCR_FALLBACK" && w.message.includes("1000곳")), JSON.stringify(r.warnings))
  })
  it("돌리거나 원점을 옮긴 쪽은 잘라 낼 위치가 어긋나 읽지 않는다", async t => {
    // 어디를 잘라도 비어 있지 않게 쪽 전체에 선을 긋는다
    const hatch = Array.from({ length: 80 }, (_, k) => `0 ${k * 11} m 595 ${k * 11 + 7} l S`).join("\n")
    for (const [page, want] of [["", ["line"]], ["/Rotate 90", []], ["/Rotate 180", []], ["/CropBox [20 20 595 842]", []]] as const) {
      const areas: string[] = []
      const r = await read(pdf(["Whisky 700ml"], digits, 500, BODY, hatch, "", { page }), async (_png, _page, _mime, area) => { areas.push(area!); return "" })
      if (noDeps(r)) return t.skip("sharp·pdfium 미설치")
      assert.deepEqual(areas, want, page)
    }
  })
})

describe("fillBrokenTexts", () => {
  /** 글자마다 폭 3(글자 크기 10) */
  const spans = (at: number[]): Array<[number, number]> => at.map(k => [50 + k * 3, 53 + k * 3])
  /** _ 자리가 깨진 조각. codes 는 깨진 글자의 코드 */
  const item = (str: string, codes: number[], fontName = "F"): PdfTextItem => {
    const text = str.replace(/_/g, "\ufffd"), at = [...str].flatMap((ch, k) => ch === "_" ? [k] : [])
    return { str: text, transform: [10, 0, 0, 10, 50, 500], width: 80, height: 10, fontName, lost: { text, at, codes, spans: spans(at) } }
  }
  /** 옆에 붙은 조각. codes 를 주면 깨진 조각 */
  const at = (str: string, x: number, codes?: number[], y = 500): PdfTextItem =>
    ({ str, transform: [10, 0, 0, 10, x, y], width: 8, height: 10, fontName: "F", ...(codes && { lost: { text: str, at: codes.map((_, k) => k), codes, spans: spans(codes.map((_, k) => k)) } }) })
  const rest: PdfTextItem = { str: "가".repeat(200), transform: [10, 0, 0, 10, 50, 400], width: 500, height: 10 }
  /** blank: 조각마다, 깨진 글자 자리에 아무것도 그려지지 않았는지 */
  const fill = (items: PdfTextItem[], reads: string[], blank: boolean[][] = [], weak = false) =>
    fillBrokenTexts(brokenTexts([...items, rest]), reads.map((text, i) => ({ text, blank: blank[i] ?? [], weak }))).map(t => t.text)

  it("다른 단어를 잘못 읽어도 깨진 글자 앞뒤가 맞으면 채운다", () => {
    assert.deepEqual(fill([item("모든 가격은 __%의 봉사료 포함", [1, 2])], ["모든 가격은10%의 봉사료 포합"]), ["모든 가격은 10%의 봉사료 포함"])
  })
  it("두 조각 이상이 같게 읽은 글자만 OCR 이 못 읽은 조각에도 채운다", () => {
    const tax = item("세금 __%", [1, 2]), fee = item("봉사료 __%", [1, 2]), other = item("税金__%", [1, 2])
    assert.deepEqual(fill([tax, fee, other], ["세금 10%", "봉사료 10%", ""]), ["세금 10%", "봉사료 10%", "税金10%"])
    assert.deepEqual(fill([tax, other], ["세금 10%", ""]), ["세금 10%", "税金��%"])
  })
  it("한 조각 안에서 같은 코드가 여러 번 나와도 한 표다", () => {
    // "check for" 에서 두 번 나온 c 만 채워져 "cc" 가 됐다
    assert.deepEqual(fill([item("_____", [1, 2, 3, 1, 4]), at("x", 131)], ["check"]), ["�����"])
  })
  it("공백은 OCR 결과가 아니라 그 자리가 비었는지로 채운다", () => {
    assert.deepEqual(fill([item("Whisky ___ml", [1, 2, 3])], ["Whisky 75 ml"]), ["Whisky ���ml"])
    assert.deepEqual(fill([item("카페_라떼 _개", [1, 2])], ["카페라떼 3개"], [[true, false]]), [`카페${BLANK_GLYPH}라떼 3개`])
    // 폭이 0 이거나 글자만큼 넓으면 공백이 아니다
    const wide = item("카페_라떼", [1])
    for (const x2 of [56, 61]) { wide.lost!.spans = [[56, x2]]; assert.deepEqual(fill([wide], [""], [[true]]), ["카페�라떼"]) }
    // 숫자 자리까지 비어 있으면 폰트를 그리지 못한 것이다. "3.5" 의 점을 공백으로 바꾸지 않는다
    const price = item("값 _._", [1, 2]), dot = item("값 3_5", [3])
    price.lost!.spans[0] = [56, 61]
    assert.deepEqual(fill([price, dot], ["", ""], [[true, true], [true]]), ["값 �.�", "값 3�5"])
  })
  it("글자 코드가 유니코드와 같아 이미 맞는 글은 OCR 로 바꾸지 않는다", () => {
    const plain: PdfTextItem = { ...item("_____won", [1, 2, 3, 4, 5]), str: "1,700won" }
    plain.lost!.text = plain.str
    assert.deepEqual(fill([plain], ["1,100won"]), ["1,700won"])
    // 닮은 글자로 읽은 것도 같은 글자다
    for (const [str, read] of [["OO", "00"], ["ll", "II"], ["x", "×"], ["'", "’"], ["-", "–"]] as const) {
      const code: PdfTextItem = { ...item("가_나".replace("_", "_".repeat(str.length)), [1, 1].slice(0, str.length)), str: `가${str}나` }
      code.lost!.text = code.str
      assert.deepEqual(fill([code], [`가${read}나`]), [code.str])
    }
  })
  it("붙어 있는 조각을 다 읽지 못하면 통째로 깨진 조각은 채우지 않는다", () => {
    // 부호 "−" 가 따로 떨어진 "−2.5" 에서 부호만 못 읽으면 "M2.5" 가 됐다
    const sign = at("�", 41, [9]), value = item("___", [1, 2, 3])
    assert.deepEqual(fill([sign, value], ["", "2.5"]), ["�", "���"])
    assert.deepEqual(fill([sign, value, at("�", 41, [9], 300), { ...value, transform: [10, 0, 0, 10, 50, 300] }], ["-", "2.5", "-", "2.5"]), ["-", "2.5", "-", "2.5"])
  })
  it("통째로 깨진 조각에서 읽은 글자는 앞뒤 글자로 확인한 것을 이기거나 다른 글로 퍼지지 않는다", () => {
    // 전화번호 "77" 두 개를 "11" 로 잘못 읽었다
    const seven = item("__", [7, 7]), price = item("위스키 _원", [7])
    assert.deepEqual(fill([seven, seven, price], ["11", "11", "위스키 7원"])[2], "위스키 7원")
    assert.deepEqual(fill([seven, seven, price], ["11", "11", ""])[2], "위스키 �원")
    assert.deepEqual(fill([seven, seven, price, price], ["11", "11", "위스키 7원", "위스키 7원"]), ["77", "77", "위스키 7원", "위스키 7원"])
    const alpha = item("__", [8, 9])
    assert.deepEqual(fill([alpha, alpha, item("상수 _ 값", [8])], ["α–", "α–", ""])[2], "상수 α 값")
  })
  it("통째로 깨진 여러 글자는 확신도가 낮으면 채우지 않는다", () => {
    // 수식의 큰 닫는 괄호 ")]}" 를 "(ci" 로 읽었다. 맞춰 볼 글자가 없다
    assert.deepEqual(fill([item("___", [1, 2, 3])], ["(ci"], [], true), ["���"])
    assert.deepEqual(fill([item("___", [1, 2, 3])], ["PSL"]), ["PSL"])
    assert.deepEqual(fill([item("값 ___", [1, 2, 3])], ["값 PSL"], [], true), ["값 PSL"])
    // 숫자는 앞뒤 글자가 맞아도 두 조각이 같게 읽어야 쓴다
    const total = item("합계 1,2__,000원", [7, 7])
    assert.deepEqual(fill([total], ["합계 1,211,000원"], [], true), ["합계 1,2��,000원"])
    assert.deepEqual(fill([total, total], ["합계 1,277,000원", "합계 1,277,000원"], [], true)[0], "합계 1,277,000원")
  })
  it("부등호로 읽은 글자는 채우지 않는다", () => {
    // 인식 사전에 없는 화살표("⇨")를 ">" 로 읽는다
    assert.deepEqual(fill([item("경우 _ 당황하지", [1])], ["경우> 당황하지"]), ["경우 � 당황하지"])
  })
  it("같은 코드를 읽을 때마다 다르면 이웃 글자가 끼어든 것이라 채우지 않는다", () => {
    assert.deepEqual(fill([item("국내_", [1]), item("파일_", [1])], ["국내유", "파일형"]), ["국내�", "파일�"])
  })
  it("앞의 공백을 깨진 숫자로 세지 않는다", () => {
    assert.deepEqual(fill([item("가격은 __%", [1, 2])], ["가격은 5%"]), ["가격은 ��%"])
  })
  it("조각 끝의 깨진 글자는 이웃 조각이 붙어 있으면 한 번 읽은 것만으로 채우지 않는다", () => {
    assert.deepEqual(fill([item("국내_", [1]), at("입", 131)], ["국내유"]), ["국내�"])
    // 두 번 같게 읽었어도 이웃 조각의 글자면 끼어든 것이다
    assert.deepEqual(fill([item("국내_", [1]), at("유입", 131), { ...item("국내_", [1]), transform: [10, 0, 0, 10, 50, 300] }, at("유입", 131, undefined, 300)], ["국내유", "국내유"]), ["국내�", "국내�"])
    assert.deepEqual(fill([item("국내_", [1])], ["국내?"]), ["국내?"])
  })
  it("깨진 글자가 20% 이상인 쪽은 읽지 않는다", () => {
    const line = item("___", [1, 2, 3])
    assert.deepEqual([13, 12].map(n => brokenTexts([line, { ...rest, str: "가".repeat(n) }]).length), [1, 0])
  })
  it("글 앞에 붙은 기호 하나는 읽지 않는다", () => {
    assert.equal(brokenTexts([item("_ 첫째 항목", [1]), rest]).length, 0)
  })
})
