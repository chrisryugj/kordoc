/**
 * DOCX 글머리표 하위 수준에 단 메모(w:comment): 항목이 앞 항목의 children 으로 들어가도 메모는 그 항목을 품은 최상위 블록에 붙는다.
 * 종전엔 locateMemoBlocks 가 최상위 블록 글만 봐서 하위 항목 메모의 blockIndex 가 비었다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { locateMemoBlocks } from "../src/memo-notes.js"
import type { IRBlock } from "../src/types.js"
import { P as DP, R, REL, WPART, docx } from "./review63k-ooxml-fixtures.js"

const lvl = (i: number) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>`
const numbering = WPART("numbering", `<w:abstractNum w:abstractNumId="1">${lvl(0)}${lvl(1)}${lvl(2)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>`)
/** 글 하나에 메모 id 를 건 실행들 */
const noted = (text: string, id: number) => `<w:commentRangeStart w:id="${id}"/>${R(text)}<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`
const item = (level: number, inner: string) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr></w:pPr>${inner}</w:p>`
const comment = (id: number, text: string) => `<w:comment w:id="${id}" w:author="검토자" w:date="2026-01-02T03:04:05Z"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:comment>`
const convert = async (body: string, comments: string) => {
  const res = await parse(await docx(body, `<Relationship Id="rId1" Type="${REL}/numbering" Target="numbering.xml"/>`, {
    "word/numbering.xml": numbering,
    "word/comments.xml": WPART("comments", comments),
  }))
  assert.ok(res.success)
  return res
}

test("하위 글머리표에 단 메모는 그 항목을 품은 최상위 블록 순번에 붙는다", async () => {
  const res = await convert(
    DP(R("서문")) + item(0, R("과일")) + item(1, noted("사과", 0)) + item(1, R("배")) + item(0, R("채소")),
    comment(0, "출처 확인"),
  )
  assert.deepEqual(res.blocks.map(b => b.text), ["서문", "과일", "채소"])
  assert.deepEqual(res.blocks[1].children?.map(c => c.text), ["사과", "배"])
  assert.equal(res.memos?.length, 1)
  assert.equal(res.memos?.[0].text, "출처 확인")
  assert.equal(res.memos?.[0].anchor, "사과")
  assert.equal(res.memos?.[0].blockIndex, 1)
})

test("부모 항목·깊은 하위 항목·뒤 문단의 메모도 각자 제 블록에 붙는다", async () => {
  const res = await convert(
    item(0, noted("가", 0)) + item(1, R("나")) + item(2, noted("다", 1)) + DP(noted("라", 2)),
    comment(0, "m0") + comment(1, "m1") + comment(2, "m2"),
  )
  assert.deepEqual(res.blocks.map(b => b.text), ["가", "라"])
  assert.deepEqual(res.memos?.map(m => [m.text, m.blockIndex]), [["m0", 0], ["m1", 0], ["m2", 1]])
})

test("locateMemoBlocks: 빈 자리(undefined)는 건너뛰고 하위 항목 글로 찾는다", () => {
  const blocks = [
    undefined,
    { type: "list", text: "과일", listType: "unordered", children: [undefined, { type: "list", text: "사과", listMarker: "-" }] },
  ] as unknown as IRBlock[]
  const out = locateMemoBlocks(blocks, [{ text: "m", anchor: "사과", paragraph: "사과", offset: 0 }])
  assert.equal(out.length, 1)
  assert.equal(out[0].blockIndex, 1)
})
