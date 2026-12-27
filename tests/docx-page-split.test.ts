/**
 * DOCX 쪽별 마크다운(pages): 쪽을 넘는 문단·표·하위 목록을 Word 조판 표지(w:lastRenderedPageBreak) 자리에서 가른다.
 * 종전에는 시작 쪽에 통째로 실려 다음 쪽 항목이 비었다. 문서 마크다운은 가르지 않는다
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import sharp from "sharp"
import { cellText } from "../src/docx/page-compare.js"
import { parse, parseDocx, type ParseOptions, type ParseResult } from "../src/index.js"
import { MAX_DOC_TEXT } from "../src/text-budget.js"
import { toArrayBuffer } from "../src/utils.js"
import { IMAGE_REL, W_NS, blipPara, makeDocx } from "./review46-ooxml.js"

const r = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`
const p = (...runs: string[]) => `<w:p>${runs.join("")}</w:p>`
const BREAK = "<w:r><w:lastRenderedPageBreak/></w:r>"
const SUP = `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>주석</w:t></w:r>`
const tc = (...paras: string[]) => `<w:tc>${paras.join("")}</w:tc>`
const tr = (...cells: string[]) => `<w:tr>${cells.join("")}</w:tr>`
const tbl = (...rows: string[]) => `<w:tbl>${rows.join("")}</w:tbl>`
const item = (level: number, numId: number, ...runs: string[]) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>${runs.join("")}</w:p>`
const bullet = (level: number, ...runs: string[]) => item(level, 1, ...runs)

const levels = (fmt: string, text: string) => [0, 1, 2].map(l => `<w:lvl w:ilvl="${l}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/></w:lvl>`).join("")
const NUMBERING = `<w:numbering ${W_NS}><w:abstractNum w:abstractNumId="0">${levels("bullet", "•")}</w:abstractNum><w:abstractNum w:abstractNumId="1">${levels("decimal", "(%1)")}</w:abstractNum><w:abstractNum w:abstractNumId="2">${levels("decimal", "%1.")}</w:abstractNum>`
  + `<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="2"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`
const FOOTNOTES = `<w:footnotes ${W_NS}><w:footnote w:id="1">${p(r("각주 글"))}</w:footnote></w:footnotes>`

async function convert(body: string, pageCount: number, options?: ParseOptions) {
  // 빈 그림(한 색)이라 dropBlankImages 가 뺀다
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "white" } }).png().toBuffer()
  const res = await parse(await makeDocx(body, {
    relationships: `<Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/><Relationship Id="rId9" Type="${IMAGE_REL}" Target="media/a.png"/>`,
    footnotes: FOOTNOTES,
    files: {
      "word/numbering.xml": NUMBERING, "word/media/a.png": png,
      "docProps/app.xml": `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>${pageCount}</Pages></Properties>`,
    },
  }), options)
  assert.ok(res.success)
  return {
    markdown: res.markdown,
    pages: res.pages?.map(page => page.markdown.split("\n").filter(Boolean)),
    approximate: res.warnings?.filter(w => w.code === "PAGE_BOUNDARY_APPROXIMATE").map(w => w.page) ?? [],
  }
}

test("쪽을 넘는 문단: pages 는 표지 자리에서 가르고 문서 마크다운은 한 줄", async () => {
  const res = await convert(p(r("앞쪽 문장이 여기까지 있고 "), BREAK, r("뒤쪽 문장이 이어진다")), 2)
  assert.deepEqual(res.pages, [["앞쪽 문장이 여기까지 있고"], ["뒤쪽 문장이 이어진다"]])
  assert.equal(res.markdown.trim(), "앞쪽 문장이 여기까지 있고 뒤쪽 문장이 이어진다")
  assert.deepEqual(res.approximate, [])
})

test("쪽을 넘는 표: 행이 놓인 쪽에 싣고 머리 행 반복 행은 이어진 쪽에도 싣는다", async () => {
  const row = (a: string, b: string, before = "") => tr(tc(p(before, r(a))), tc(p(r(b))))
  const head = row("이름", "값").replace("<w:tr>", "<w:tr><w:trPr><w:tblHeader/></w:trPr>")
  const res = await convert(tbl(head, row("가", "1"), row("나", "2", BREAK)), 2)
  assert.deepEqual(res.pages, [["| 이름 | 값 |", "| --- | --- |", "| 가 | 1 |"], ["| 이름 | 값 |", "| --- | --- |", "| 나 | 2 |"]])
  assert.equal(res.markdown.match(/이름/g)?.length, 1)
})

test("한 칸 표: 칸 문단 첫 글자 앞 표지는 글머리표·번호·각주가 끼어도 그 문단부터 뒤 쪽", async () => {
  const note = `<w:r><w:footnoteReference w:id="1"/></w:r>`
  const res = await convert(tbl(tr(tc(
    bullet(0, r("앞 쪽에 있는 첫 항목"), note), bullet(0, BREAK, r("둘째 쪽에 있는 항목")), item(0, 2, r("번호가 붙은 첫 항목")), item(0, 2, BREAK, r("셋째 쪽에 있는 항목")),
  ))), 3)
  assert.deepEqual(res.pages, [["- 앞 쪽에 있는 첫 항목 (주: 각주 글)"], ["- 둘째 쪽에 있는 항목", "(1) 번호가 붙은 첫 항목"], ["(2) 셋째 쪽에 있는 항목"]])
  assert.deepEqual(res.approximate, [])
})

test("칸 문단 첫 글자 앞 표지: 같은 글이 되풀이돼도, 줄 자리로 가른다", async () => {
  const same = await convert(tbl(tr(tc(bullet(0, r("같은 항목")), bullet(0, BREAK, r("같은 항목")), bullet(0, r("같은 항목"))))), 2)
  assert.deepEqual(same.pages, [["- 같은 항목"], ["- 같은 항목", "- 같은 항목"]])
})

test("같은 글이 되풀이돼도 표지 자리에서 가른다: 글을 찾지 않는다", async () => {
  const same = "이상이어야 하고 이 값은 시행일부터 적용한다. "
  const runs = [r(`대지면적은 200m2${same}첫 쪽 고유 문장. 대지면적은 200m`), SUP, BREAK, r(`${same}둘째 쪽 고유 문장`)]
  const split = [[`대지면적은 200m2${same}첫 쪽 고유 문장. 대지면적은 200m<sup>주석</sup>`], [`${same}둘째 쪽 고유 문장`]]
  assert.deepEqual((await convert(p(...runs), 2)).pages, split)
  assert.deepEqual((await convert(tbl(tr(tc(p(...runs)))), 2)).pages, split)
  const text = "가나다라마바사아자차카타파하".repeat(4)
  assert.deepEqual((await convert(p(r(text), BREAK, r(text)), 2)).pages, [[text], [text]])
})

test("링크·필드·위첨자·수식 안의 표지: 표기를 가르지 않고 경고를 남긴다", async () => {
  const field = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`
  const sup = (inner: string) => `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr>${inner}</w:r>`
  const mark = "<w:lastRenderedPageBreak/>"
  for (const inner of [
    `<w:hyperlink w:anchor="a">${r("아주 길게 적은 링크 이름의 앞부분")}${BREAK}${r("아주 길게 이어지는 링크 이름의 뒷부분")}</w:hyperlink>`,
    `${field("begin")}<w:r><w:instrText> HYPERLINK "https://example.com/a" </w:instrText></w:r>${field("separate")}${r("아주 길게 적은 링크 이름의 앞부분")}${BREAK}${r("아주 길게 이어지는 링크 이름의 뒷부분")}${field("end")}`,
    sup("<w:t>아주 길게 적은 위첨자의 앞부분</w:t>") + sup(`${mark}<w:t>아주 길게 이어지는 위첨자의 뒷부분</w:t>`),
    `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>abcdefghijklmnop</m:t></m:r><m:r>${mark}<m:t>qrstuvwxyzabcdef</m:t></m:r></m:oMath>`,
  ]) {
    const para = p(r("앞 글은 "), inner, r(" 뒤 글"))
    for (const body of [para, tbl(tr(tc(para)))]) {
      const res = await convert(body, 2)
      assert.equal(res.pages?.length, 1)
      assert.equal(res.pages[0].join("\n"), res.markdown.trim())
      assert.deepEqual(res.approximate, [1])
    }
  }
})

const NOTE = `<w:r><w:footnoteReference w:id="1"/></w:r>`

test("각주는 참조가 있는 쪽에 싣는다. 칸에서 각주 단 글 가운데는 가르지 않는다", async () => {
  const para = [r("앞쪽 문장이 여기까지 있고 "), BREAK, r("뒤쪽 문장에 각주가 달렸다"), NOTE]
  const after = [["앞쪽 문장이 여기까지 있고"], ["뒤쪽 문장에 각주가 달렸다 (주: 각주 글)"]]
  assert.deepEqual((await convert(p(...para), 2)).pages, after)
  assert.deepEqual((await convert(tbl(tr(tc(p(...para)))), 2)).pages, after)
  const before = [r("앞쪽 문장에 각주가 달렸고"), NOTE, BREAK, r("뒤쪽 문장이 이어진다")]
  assert.deepEqual((await convert(p(...before), 2)).pages, [["앞쪽 문장에 각주가 달렸고 (주: 각주 글)"], ["뒤쪽 문장이 이어진다"]])
  const cell = await convert(tbl(tr(tc(p(...before)))), 2)
  assert.deepEqual(cell.pages, [["앞쪽 문장에 각주가 달렸고뒤쪽 문장이 이어진다 (주: 각주 글)"]])
  assert.deepEqual(cell.approximate, [1])
})

/** 가르지 않는 모양: 모든 글이 시작 쪽에 문서 마크다운 그대로 있고 경고가 남는다 */
async function assertWhole(name: string, body: string, pageCount: number, approximate = [1], options?: ParseOptions) {
  const res = await convert(body, pageCount, options)
  const lines = res.markdown.split("\n").filter(Boolean)
  assert.deepEqual(res.pages?.filter(page => page.length), [lines], name)
  assert.deepEqual(res.approximate, approximate, name)
}
const front = "앞쪽 문장이 여기까지 있고 ", back = "뒤쪽 문장이 길게 이어진다"
const symbol = `<w:r><w:sym w:font="Wingdings" w:char="F0FE"/></w:r>`
const picture = blipPara("rId9").replace(/^<w:p>|<\/w:p>$/g, "")
const textbox = `<w:r><w:pict><w:txbxContent>${p(r("상자 글"))}</w:txbxContent></w:pict></w:r>`
const merged = (val: string, ...paras: string[]) => tc(`<w:tcPr><w:vMerge w:val="${val}"/></w:tcPr>`, ...(paras.length ? paras : [p()]))

test("가르는 모양이 아니면 표·문단을 통째로 시작 쪽에 두고 경고를 남긴다", async () => {
  const cross = p(r(front), BREAK, r(back))
  for (const [name, body, pageCount, approximate] of [
    ["중첩 표", tbl(tr(tc(p(r("바깥 글")), tbl(tr(tc(p(r("안쪽 하나"))), tc(p(BREAK, r("안쪽 둘")))))))), 2],
    ["중첩 표의 두 칸", tbl(tr(tc(p(r("바깥 글")), tbl(tr(tc(cross), tc(cross)))))), 3],
    ["그림이 든 칸", tbl(tr(tc(p(picture), p(r(front)), p(BREAK, r(back))))), 2],
    ["글상자만 든 문단 뒤", tbl(tr(tc(p(r("첫 행")))), tr(tc(p(textbox), p(BREAK, r(back))))), 2],
    ["본문 문단 표지 뒤 글상자", p(r(front), BREAK, r(back), textbox), 2],
    ["각주 참조로 시작하는 칸", tbl(tr(tc(p(r("첫 행")))), tr(tc(p(NOTE, BREAK, r(back))))), 2],
    ["그림 칸 옆의 표지로 시작하는 칸", tbl(tr(tc(p(r("첫 행"))), tc(p(r("값")))), tr(tc(p(picture)), tc(p(BREAK, r(back))))), 2],
    ["기호 칸 옆의 표지로 시작하는 칸", tbl(tr(tc(p(r("첫 행"))), tc(p(r("값")))), tr(tc(p(symbol)), tc(p(BREAK, r(back))))), 2],
    ["글 칸 옆의 표지로 시작하는 칸", tbl(tr(tc(p(r(front))), tc(p(BREAK, r(back))))), 2],
    ["세로 병합 칸이 표지 하나를 넘는다", tbl(tr(merged("restart", cross), tc(p(r("1행")))), tr(merged("continue"), tc(p(r("2행"))))), 2],
    ["세로 병합 칸이 표지 둘을 넘는다", tbl(tr(merged("restart", cross, p(BREAK, r(back))), tc(p(r("1행")))), tr(merged("continue"), tc(p(r("2행"))))), 3],
    ["글상자만 든 첫 행 뒤 행의 표지", tbl(tr(tc(p(textbox))), tr(tc(p(BREAK, r(front), BREAK, r(back))))), 3, [2]],
    ["그림만 든 첫 행 뒤 행의 표지", tbl(tr(tc(p(picture))), tr(tc(p(BREAK, r(front), BREAK, r(back))))), 3, [2]],
    ["각주 참조로 시작하는 표", tbl(tr(tc(p(NOTE, BREAK, r(front), BREAK, r(back))))), 3, [2]],
    ["줄바꿈 없는 하이픈으로 시작하는 표", tbl(tr(tc(p("<w:r><w:noBreakHyphen/></w:r>"), p(BREAK, r(front), BREAK, r(back))))), 3, [2]],
    ["이어진 표지", tbl(tr(tc(p(r(front), BREAK), p(BREAK, r(back))))), 3],
  ] as Array<[string, string, number, number[]?]>) await assertWhole(name, body, pageCount, approximate)
})

test("뒤 조각이 목록·제목·날짜로 다시 읽히면 가르지 않고 경고를 남긴다", async () => {
  for (const tail of ["[별표 1", "- 하나의 값이다", "+ 하나의 값이다", "1. 하나의 값이다", "1) 하나의 값이다", "# 하나의 값이다", "[^1]: 하나의 값이다", "2026. 12. 27."]) {
    const para = p(r(front), BREAK, r(tail))
    await assertWhole(`문단 ${tail}`, para, 2)
    // 칸 글의 "[별표" 는 제목이 되지 않는다
    if (tail !== "[별표 1") await assertWhole(`칸 ${tail}`, tbl(tr(tc(para))), 2)
  }
})

test("표지 뒤에 글이 없고 그림이나 기호뿐인 칸은 가르지 않는다", async () => {
  for (const last of [symbol, picture]) await assertWhole(last, tbl(tr(tc(p(r(front), BREAK, last)), tc(p(r("옆칸"))))), 2)
})

test("쪽을 넘는 머리 행: 표를 가르지 않고 경고를 남긴다", async () => {
  const head = tr(tc(p(r("머리 앞부분 글"), BREAK, r("머리 뒷부분 글")))).replace("<w:tr>", "<w:tr><w:trPr><w:tblHeader/></w:trPr>")
  await assertWhole("머리 행", tbl(head, tr(tc(p(r("가")))), tr(tc(p(BREAK, r("나"))))), 3)
})

test("한 행에서 칸 둘이 쪽을 넘으면 표를 가르지 않고 경고를 남긴다", async () => {
  const cell = (name: string) => tc(p(r(`${name} 앞쪽 글입니다 `), BREAK, r(`${name} 뒤쪽 글입니다`)))
  const res = await convert(tbl(tr(cell("왼칸"), cell("오른칸"))), 3)
  assert.deepEqual(res.pages, [["| 왼칸 앞쪽 글입니다 왼칸 뒤쪽 글입니다 | 오른칸 앞쪽 글입니다 오른칸 뒤쪽 글입니다 |", "| --- | --- |"]])
  assert.deepEqual(res.approximate, [1])
})

test("짧은 뒤 조각만 균등배분으로 접힐 자리면 가르지 않는다: 띄어쓰기가 사라진다", async () => {
  const para = p(r("신청인이 서류를 다시 내면 접수를 "), BREAK, r("할 수 있는 것"))
  for (const body of [para, tbl(tr(tc(para)))]) {
    const res = await convert(body, 2)
    assert.deepEqual(res.pages, [["신청인이 서류를 다시 내면 접수를 할 수 있는 것"]])
    assert.deepEqual(res.approximate, [1])
  }
})

test("행마다 쪽을 넘는 표 5,000행도 변환한다: 상한을 넘으면 가르지 않는다", async () => {
  const res = await convertHuge(tbl(many(5_000, i => tr(tc(p(r(`행 ${i} 앞쪽 글`), BREAK, r(`행 ${i} 뒤쪽 글`))), tc(p(r("옆")))))), 5_000)
  assert.equal(res.pages?.length, 1)
})

test("쪽별 마크다운을 내지 않는 parseDocx 는 쪽을 넘는 표의 경고를 남긴다", async () => {
  const buf = await makeDocx(tbl(tr(tc(p(r("앞쪽 문장입니다")), p(BREAK, r("뒤쪽 문장입니다"))))), {
    files: { "docProps/app.xml": `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>2</Pages></Properties>` },
  })
  const codes = async (res: Promise<ParseResult>) => (await res).warnings?.map(w => w.code) ?? []
  assert.deepEqual(await codes(parseDocx(toArrayBuffer(buf))), ["PAGE_BOUNDARY_APPROXIMATE"])
  assert.deepEqual(await codes(parse(buf)), [])
})

test("바닥글은 옮기지 않는다: 첫 쪽 전용 바닥글이 마지막 쪽으로 가지 않는다", async () => {
  const res = await parse(await makeDocx(
    p(r(front), BREAK, r(back)) + `<w:sectPr><w:footerReference w:type="first" r:id="rId7"/><w:titlePg/></w:sectPr>`, {
      relationships: `<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>`,
      files: {
        "word/footer1.xml": `<w:ftr ${W_NS}>${p(r("바닥글"))}</w:ftr>`,
        "docProps/app.xml": `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>2</Pages></Properties>`,
      },
    }))
  assert.ok(res.success)
  assert.deepEqual(res.pages?.map(x => x.markdown.split("\n").filter(Boolean)), [[front.trim(), "바닥글"], [back]])
})

test("하위 글머리표 항목: 쪽을 넘는 항목은 가르고 다음 쪽 항목은 그 쪽에 싣는다", async () => {
  const crossing = await convert(bullet(0, r("부모")) + bullet(1, r("하위 항목의 앞쪽 문장 "), BREAK, r("하위 항목의 뒤쪽 문장")) + bullet(1, r("다음 하위")), 2)
  assert.deepEqual(crossing.pages, [["- 부모", "  - 하위 항목의 앞쪽 문장"], ["하위 항목의 뒤쪽 문장", "- 다음 하위"]])
  const deep = await convert(bullet(0, r("부모")) + bullet(1, r("자식")) + bullet(2, BREAK, r("손자")) + p(r("끝")), 2)
  assert.deepEqual(deep.pages, [["- 부모", "  - 자식"], ["- 손자", "끝"]])
  assert.deepEqual(deep.markdown.split("\n").filter(Boolean), ["- 부모", "  - 자식", "    - 손자", "끝"])
})

test("다음 쪽 하위 항목 바로 뒤에 더 얕은 항목이 이어지면 앞 쪽에 두고 경고를 남긴다: 꺼내면 수준이 같아 보인다", async () => {
  const res = await convert(bullet(0, r("부모")) + bullet(1, r("자식")) + bullet(1, BREAK, r("자식 둘")) + bullet(0, r("부모 둘")), 2)
  assert.deepEqual(res.pages, [["- 부모", "  - 자식", "  - 자식 둘"], ["- 부모 둘"]])
  assert.deepEqual(res.approximate, [1])
  // 앞 쪽에 둔 항목보다 앞선 글도 가르지 않는다(차례가 바뀐다). 다른 쪽으로 간 항목은 그대로 옮긴다
  const mixed = await convert(bullet(0, r("부모")) + bullet(1, BREAK, r("자식"))
    + bullet(1, r("자식 둘의 앞쪽 문장 "), BREAK, r("자식 둘의 뒤쪽 문장")) + bullet(1, r("자식 셋")) + bullet(0, r("부모 둘")), 3)
  assert.deepEqual(mixed.pages, [["- 부모"], ["- 자식", "- 자식 둘의 앞쪽 문장 자식 둘의 뒤쪽 문장", "- 자식 셋"], ["- 부모 둘"]])
  assert.deepEqual(mixed.approximate, [2])
})

test("파서 뒤에 글이 바뀌어도(첨자 끔) 같은 자리에서 가른다", async () => {
  const runs = [r("면적"), SUP, r("앞쪽 문장입니다 여기까지가 첫 쪽 "), BREAK, r("뒤쪽 문장이 여기서 이어집니다"), SUP]
  const cell = tbl(tr(tc(p(...runs))))
  const tagged = ["면적<sup>주석</sup>앞쪽 문장입니다 여기까지가 첫 쪽", "뒤쪽 문장이 여기서 이어집니다<sup>주석</sup>"]
  const plain = tagged.map(t => t.replace(/<\/?sup>/g, ""))
  assert.deepEqual((await convert(p(...runs), 2, { scriptTags: false })).pages, plain.map(t => [t]))
  assert.deepEqual((await convert(cell, 2, { scriptTags: false })).pages, plain.map(t => [t]))
  assert.deepEqual((await convert(cell, 2)).pages, tagged.map(t => [t]))
})

test("그림 설명이 든 칸은 가르지 않고 경고를 남긴다", async () => {
  const pic = blipPara("rId9").replace('name="p"', 'name="p" descr="세포막의 인지질 이중층"')
  const res = await convert(tbl(tr(tc(pic, p(r("앞쪽 문장입니다")), p(BREAK, r("뒤쪽 문장입니다"))))), 2, { imageAlt: true })
  assert.match(res.pages?.[0].join("\n") ?? "", /세포막의 인지질 이중층.*[\s\S]*뒤쪽 문장입니다/)
  assert.deepEqual(res.approximate, [1])
})

/** 표지가 아주 많은 문서: 상한을 넘으면 가르지 않고 끝나야 한다. 정상이면 1초 안쪽이라 10초로 넉넉히 잰다 */
async function convertHuge(body: string, breaks: number) {
  const from = performance.now()
  const res = await convert(body, breaks + 1)
  assert.ok(performance.now() - from < 10_000)
  assert.deepEqual(res.approximate, [1])
  return res
}
const many = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join("")

test("표지 수만 개가 든 칸·표: 표지마다 재귀하지 않고 경고를 남긴다", async () => {
  const cell = await convertHuge(tbl(tr(tc(p(r("시작"), many(20_000, i => BREAK + r(`조각 ${i} 글입니다 `)))))), 20_000)
  assert.equal(cell.pages?.length, 1)
  // 칸마다 표지는 하나지만 표 전체로 많다: 표를 가르지 않는다
  const rows = await convertHuge(tbl(many(3_000, i => tr(tc(p(r(`행 ${i} 앞쪽 글`), BREAK, r(`행 ${i} 뒤쪽 글`))), tc(p(r("옆")))))), 3_000)
  assert.equal(rows.pages?.length, 1)
})

test("긴 글에 표지 수만 개가 든 문단·칸: 표지마다 글 전체를 훑지 않고 경고를 남긴다", async () => {
  const text = "가나다라마바사아자차".repeat(10)
  await convertHuge(p(r("시작"), many(20_000, i => BREAK + r(`${i} ${text}`))), 20_000)
  await convertHuge(tbl(tr(tc(p(r("시작")), many(20_000, i => p(BREAK, r(`${i} ${text}`)))))), 20_000)
})

test("큰 머리 행이 수천 쪽에 되풀이되는 표: 예산을 넘으면 되풀이하지 않고 경고를 남긴다", async () => {
  const head = tr(tc(p(r("머리".repeat(10_000))))).replace("<w:tr>", "<w:tr><w:trPr><w:tblHeader/></w:trPr>")
  const res = await convertHuge(tbl(head, many(3_000, i => tr(tc(p(BREAK, r(`행 ${i}`)))))), 3_000)
    assert.ok((res.pages ?? []).flat().join("").length < 2 * res.markdown.length)
})

test("그림 설명(imageAlt)도 머리 행 되풀이 예산에 센다", async () => {
  const pic = blipPara("rId9").replace('name="p"', `name="p" descr="${"세포막의 인지질 이중층 ".repeat(1_500)}"`)
  const head = tr(tc(pic, p(r("머리")))).replace("<w:tr>", "<w:tr><w:trPr><w:tblHeader/></w:trPr>")
  const res = await convert(tbl(head, many(3_000, i => tr(tc(p(BREAK, r(`행 ${i}`)))))), 3_001, { imageAlt: true })
  assert.ok((res.pages ?? []).flat().join("").length < 2 * res.markdown.length)
  assert.deepEqual(res.approximate, [1])
})

test("그림 설명은 합계가 본문 글자 상한을 넘어도 모두 내보내고 경고하지 않는다", async () => {
  const pics = many(1_000, i => `<Relationship Id="i${i}" Type="${IMAGE_REL}" Target="media/a.png"/>`)
  const alt = "세포막의 인지질 이중층 ".repeat(1_500).trim()
  const inline = (inner: string) => `<w:drawing><wp:inline><wp:docPr id="1" name="p" descr="${alt}"/>${inner}</wp:inline></w:drawing>`
  const each = many(1_000, () => `<w:p><w:r>${inline(`<a:blip r:embed="i0"/>`)}</w:r></w:p>`)
  const vml = `<w:p><w:r>${inline(many(1_000, () => `<v:imagedata xmlns:v="urn:schemas-microsoft-com:vml" r:id="i0"/>`))}</w:r></w:p>`
  const trailing = `<w:p><w:r><mc:AlternateContent><mc:Fallback>${inline(many(1_000, i => `<a:blip r:embed="i${i}"/>`))}</mc:Fallback></mc:AlternateContent></w:r></w:p>`
  for (const body of [each, vml, trailing]) {
    const res = await parse(await makeDocx(body, { relationships: pics, files: { "word/media/a.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]) } }), { imageAlt: true })
    assert.ok(res.success)
    const shown = res.blocks.filter(b => b.type === "image")
    assert.ok(shown.length && shown.every(b => b.alt === alt))
    if (body !== trailing) assert.ok(res.markdown.length > MAX_DOC_TEXT)
    assert.equal(res.warnings, undefined)
  }
})

test("긴 각주를 단 문단에 표지 수천 개: 첨자를 끌 때 표지마다 각주 글을 다시 훑지 않는다", async () => {
  // 표지마다 훑으면 첨자를 켰을 때의 열 배가 넘고, 한 번만 훑으면 거의 같다
  const buf = await makeDocx(p(r("앞쪽 글"), NOTE, many(3_500, () => BREAK + r("나"))), {
    footnotes: `<w:footnotes ${W_NS}><w:footnote w:id="1">${p(r("가".repeat(14_000_000)), SUP, r("끝"))}</w:footnote></w:footnotes>`,
    files: { "docProps/app.xml": `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>3501</Pages></Properties>` },
  })
  const time = async (options?: ParseOptions) => {
    const from = performance.now()
    const res = await parse(buf, options)
    assert.equal(res.pages?.length, 3_501)
    return performance.now() - from
  }
  await time()
  const on = await time(), off = await time({ scriptTags: false })
  assert.ok(off < 4 * on, `${off} / ${on}`)
})

test("닫지 않은 표 태그 글자가 길게 되풀이되는 문단·칸: 가른 글을 견줄 때 자리마다 끝까지 훑지 않는다", async () => {
  // 종전에는 4만 번에 6초 남짓이고 두 배마다 네 배로 늘었다
  const para = p(r(front + "&lt;td ".repeat(80_000)), BREAK, r(back))
  for (const body of [para, tbl(tr(tc(para)))]) {
    const from = performance.now()
    const res = await convert(body, 2)
    assert.ok(performance.now() - from < 5_000)
    assert.deepEqual(res.pages?.[1], [back])
    assert.deepEqual(res.approximate, [])
  }
})

test("긴 그림 설명 하나를 그림 수천 개가 가리킨다: 설명은 한 번만 정리한다", async () => {
  // 그림마다 정리하면 2천 개에 10초를 훌쩍 넘는다. 빈칸은 정리하면 줄어 출력이 짧다
  const body = `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="p" descr="세포막의${" ".repeat(1_000_000)}인지질"/>`
    + many(2_000, () => `<v:imagedata xmlns:v="urn:schemas-microsoft-com:vml" r:id="i0"/>`) + `</wp:inline></w:drawing></w:r></w:p>`
  const buf = await makeDocx(body, {
    relationships: `<Relationship Id="i0" Type="${IMAGE_REL}" Target="media/a.png"/>`, files: { "word/media/a.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
  })
  const from = performance.now()
  const res = await parse(buf, { imageAlt: true })
  assert.ok(performance.now() - from < 2_000)
  assert.ok(res.success)
  assert.equal(res.markdown.match(/\*그림: 세포막의 인지질\*/g)?.length, 2_000)
})

// 렌더러가 옆 블록을 보는 규칙마다 하나씩
const annex = p(r("[별표 1]"))
test("[별표 N] 문단은 관련) 으로 끝나는 다음 문단과 합쳐진다: 갈라서 새로 합쳐지거나 못 합쳐지면 가르지 않는다", async () => {
  for (const [name, body, pages] of [
    ["앞 조각이 새로 합쳐진다", annex + p(r("이 표는 시행령 제3조와 관련"), BREAK, r("된 과징금 산정 기준을 정한다.")),
      [["## [별표 1]", "이 표는 시행령 제3조와 관련된 과징금 산정 기준을 정한다."]]],
    ["합쳐지던 문단이 갈린다", annex + p(r("과징금의 산정 기준("), BREAK, r("제3조 관련)")), [["## [별표 1] 과징금의 산정 기준(제3조 관련)"]]],
    ["별표 문단이 갈려 다음 문단과 떨어진다", p(r("[별표 1] 과징금의 산정에 필요한 "), BREAK, r("세부 기준을 정한 표")) + p(r("시행령 제3조 관련)")),
      [["## [별표 1] 과징금의 산정에 필요한 세부 기준을 정한 표"], ["시행령 제3조 관련)"]]],
  ] as Array<[string, string, string[][]]>) {
    const res = await convert(body, 2)
    assert.deepEqual(res.pages, pages, name)
    assert.deepEqual(res.approximate, [1], name)
  }
  const plain = await convert(annex + p(r(front), BREAK, r(back)), 2)
  assert.deepEqual(plain.pages, [["## [별표 1]", front.trim()], [back]])
  assert.deepEqual(plain.approximate, [])
})

test("쪽 번호 없는 블록(본문에서 잇지 못해 문서 끝에 붙는 그림)은 앞 블록의 쪽을 따른다: 앞 블록을 갈라도 제 쪽에 둔다", async () => {
  const res = await parse(await makeDocx(p(`<w:r><mc:AlternateContent><mc:Fallback>${picture}</mc:Fallback></mc:AlternateContent></w:r>`, r("첫 문단")) + p(r(front), BREAK, r(back)), {
    relationships: `<Relationship Id="rId9" Type="${IMAGE_REL}" Target="media/a.png"/>`,
    files: {
      "word/media/a.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      "docProps/app.xml": `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>2</Pages></Properties>`,
    },
  }))
  assert.ok(res.success)
  assert.deepEqual(res.pages?.map(x => x.markdown.split("\n").filter(Boolean)), [["첫 문단", front.trim(), "![image](image_001.png)"], [back]])
})

test("목록 뒤 문단·표 앞의 빈 줄, 1 이 아닌 번호 앞의 빈 줄은 가른 조각에서도 같다", async () => {
  const res = await convert(bullet(0, r("항목")) + p(r(front), BREAK, r(back)) + bullet(0, r("다음 항목"))
    + tbl(tr(tc(p(r("표 앞쪽 글"))), tc(p(r("값")))), tr(tc(p(BREAK, r("표 뒤쪽 글"))), tc(p(r("값"))))), 3)
  assert.deepEqual(res.pages, [["- 항목", front.trim()], [back, "- 다음 항목", "| 표 앞쪽 글 | 값 |", "| --- | --- |"], ["| 표 뒤쪽 글 | 값 |", "| --- | --- |"]])
  assert.deepEqual(res.approximate, [])
  const kids = await convert(bullet(0, r("부모")) + bullet(1, r(front), BREAK, r(back)) + item(1, 2, r("번호 항목")), 2)
  assert.deepEqual(kids.pages?.[0], ["- 부모", `  - ${front.trim()}`])
  assert.equal(kids.pages?.[1][0], back)
})

// 여기부터는 옵션을 다 건 끝 마크다운에서만 보이는 차이
const rowOf = (...cells: string[]) => tr(...cells.map(c => tc(c)))
const headRow = (...cells: string[]) => rowOf(...cells).replace("<w:tr>", "<w:tr><w:trPr><w:tblHeader/></w:trPr>")
const crossing = (a: string, b: string) => p(r(a), BREAK, r(b))

test("1열 표의 행은 한 줄씩 이어진다: 가르면 다음 행이 목록에서 문단으로 바뀌는 표는 가르지 않는다", async () => {
  await assertWhole("글머리표가 넘고 다음 행이 2.", item(0, 3, r("신청서를 접수한다"))
    + tbl(rowOf(bullet(0, r("신청서는 담당 부서에 "), BREAK, r("제출하여야 한다"))), rowOf(item(0, 3, r("담당자는 7일 안에 처리한다"))), rowOf(item(0, 3, r("결과를 알린다")))), 2)
  await assertWhole("되풀이한 머리 행 뒤가 2.", tbl(headRow(p(r("처리 절차"))), rowOf(item(0, 3, r("신청서를 접수한다"))), rowOf(item(0, 3, r("담당자가 처리한다"))), rowOf(item(0, 3, BREAK, r("결과를 알린다")))), 2)
  await assertWhole("앞 표의 끝 줄이 목록이고 첫 조각만 들여쓴다", tbl(rowOf(p(r("첫 행 글"))), rowOf(bullet(0, r("둘째 행 글"))))
    + tbl(rowOf(crossing("가. 세부", "담당자가 확인을")), rowOf(p(r("1. 항목 할 것")))), 2)
  // 문단 뒤 줄은 갈라도 문단이다
  const plain = await convert(tbl(rowOf(crossing(front, back)), rowOf(p(r("다음 행 글")))), 2)
  assert.deepEqual(plain.pages, [[front.trim()], [back, "다음 행 글"]])
})

test("갈린 칸 뒤의 칸 글이 앞 쪽에 있으면 가르지 않는다: 쪽을 이은 글의 차례가 바뀐다", async () => {
  await assertWhole("뒤 칸이 있다", tbl(rowOf(crossing(front, back), p(r("둘째 칸 글")))), 2)
  assert.deepEqual((await convert(tbl(rowOf(p(r("첫째 칸 글")), crossing(front, back))), 2)).approximate, [])
  await assertWhole("칸 끝에 온 역슬래시는 조각에서만 둘로 나간다", tbl(rowOf(p(r("첫째 칸 글")), crossing("앞쪽 글 \\ ", back))), 2)
})

test("가른 조각이 구분선이 되거나 제목이 둘로 갈리면 가르지 않는다", async () => {
  await assertWhole("2) ---", crossing("2) --- ", back), 2)
  const res = await parse(await makeDocx(`<w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr>${r("제2장 접수와 처리 ")}${BREAK}${r("절차에 관한 사항")}</w:p>`, {
    files: { "docProps/app.xml": `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>2</Pages></Properties>` },
  }))
  assert.ok(res.success)
  assert.equal(res.blocks[0].type, "heading")
  assert.deepEqual(res.pages?.map(x => x.markdown), ["# 제2장 접수와 처리 절차에 관한 사항"])
  assert.deepEqual(res.warnings?.map(w => w.code), ["PAGE_BOUNDARY_APPROXIMATE"])
})

test("joinSpacedLabels: 조각에서만 붙거나 조각에서는 안 붙는 띄어쓰기가 있으면 가르지 않는다", async () => {
  const cell = (a: string, b: string) => tbl(rowOf(p(r("항목")), p(r("내용"))), rowOf(p(r("가")), crossing(a, b)))
  for (const [a, b] of [["담당자가 확인을 ", "할 때"], ["이 때 ", "담당자가 확인한다"], ["모두 ", "할 것"]]) {
    await assertWhole(`칸 ${a}|${b}`, cell(a, b), 2, [1], { joinSpacedLabels: true })
    assert.deepEqual((await convert(cell(a, b), 2)).approximate, [], "옵션이 없으면 가른다")
  }
  await assertWhole("문단 할 수 :", crossing("다음과 같이 처리 ", "할 수 : 있는 경우"), 2, [1], { joinSpacedLabels: true })
  await assertWhole("문단 목 차 :", crossing("목 차", ": 접수와 처리"), 2, [1], { joinSpacedLabels: true })
})

test("표 형식 옵션을 켜도 여러 열 표는 칸 글을 가른다", async () => {
  const body = tbl(headRow(p(r("항목")), p(r("내용"))), rowOf(p(r("가")), crossing("앞쪽 1~2호 글이 있고 ", "뒤쪽 <3>호 글이다")), rowOf(p(r("나")), p(r("다음 행"))))
  for (const options of [{}, { htmlTables: true }, { tableFormat: "gfm" }, { plain: true }, { htmlCellLinks: true }, { joinSpacedLabels: true }] as ParseOptions[]) {
    const res = await convert(body, 2, options)
    assert.equal(res.pages?.length, 2, JSON.stringify(options))
    assert.match(res.pages[0].join("\n"), /항목[\s\S]*앞쪽/)
    assert.match(res.pages[1].join("\n"), /항목[\s\S]*뒤쪽[\s\S]*다음 행/)
    assert.deepEqual(res.approximate, [])
  }
})

test("칸 글의 긴 빈칸 묶음: 결과는 그대로이고 시간은 길이에 비례한다", async () => {
  const slow = (text: string) => text.replace(/\s*\n\s*/g, " ").trim()
  for (const text of ["", " ", "\n", " \n ", "가", " 가 ", "가\n나", "가 \n 나", "가  나", "가\n\n나", "가 \n \n  나 \n", "\n\n 가\u3000\n\u3000나\u3000 다", "\t가\r\n나\r\n", "가\u00a0\u00a0나 \n"]) {
    assert.equal(cellText(text), slow(text), JSON.stringify(text))
  }
  const row = (gap: string) => tbl(rowOf(p(r("항목")), crossing(`앞쪽 글${gap}가운데 글 `, "뒤쪽 글")))
  for (const options of [{}, { htmlTables: true }]) {
    const from = performance.now()
    const res = await convert(row("\u3000".repeat(100_000)), 2, options)
    assert.ok(performance.now() - from < 2_000)
    assert.equal(res.pages?.length, 2)
  }
})
