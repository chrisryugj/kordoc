/**
 * 65차 리뷰: 자동 번호 목록(DOCX·ODT)은 목록 블록에 깊이가 없어 모두 0단으로 보아, 손으로 친 같은 문서와 달리 청크 경로에서
 * "1. > 가. > 1)" 상위 항목이 빠졌다. 부호(글 안 라벨이나 목록 표지)로 단계를 정하고, 펼친 자식은 부모 항목 바로 아래로 둔다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { blocksToChunks, parse } from "../src/index.js"
import type { IRBlock } from "../src/types.js"
import { P as DP, R, REL, WPART, docx } from "./review63k-ooxml-fixtures.js"

const P = (text: string): IRBlock => ({ type: "paragraph", text })
const L = (text: string, listMarker?: string, children?: IRBlock[]): IRBlock =>
  ({ type: "list", listType: /^\d+\.$/.test(listMarker ?? text.split(" ")[0]) ? "ordered" : "unordered", text, ...(listMarker ? { listMarker } : {}), ...(children ? { children } : {}) })
const paths = (blocks: IRBlock[]) => blocksToChunks(blocks).map(c => [c.breadcrumb.join(" > "), c.text])

test("DOCX 자동 번호 문서의 경로가 손으로 친 문서와 같다", async () => {
  const lvl = (i: number, fmt: string, text: string) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/></w:lvl>`
  const numbering = WPART("numbering", `<w:abstractNum w:abstractNumId="1">${lvl(0, "decimal", "%1.")}${lvl(1, "ganada", "%2.")}${lvl(2, "decimal", "%3)")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>`)
  const n = (t: string, l: number) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${l}"/><w:numId w:val="1"/></w:numPr></w:pPr>${R(t)}</w:p>`
  const auto = await parse(await docx(n("추진 배경", 0) + n("법적 근거", 1) + n("지방자치법", 2) + DP(R("제9조에 따른다")) + n("추진 계획", 0) + DP(R("본문")),
    `<Relationship Id="rId1" Type="${REL}/numbering" Target="numbering.xml"/>`, { "word/numbering.xml": numbering }))
  const typed = await parse(await docx(["1. 추진 배경", "가. 법적 근거", "1) 지방자치법", "제9조에 따른다", "2. 추진 계획", "본문"].map(t => DP(R(t))).join("")))
  assert.ok(auto.success && typed.success)
  const crumbs = (b: IRBlock[]) => blocksToChunks(b).map(c => c.breadcrumb)
  assert.deepEqual(crumbs(auto.blocks), crumbs(typed.blocks))
  assert.deepEqual(crumbs(auto.blocks)[3], ["1. 추진 배경", "가. 법적 근거", "1) 지방자치법"])
})

test("ODT 꼴의 겹친 목록: 자식은 부모 항목 아래, 형제는 같은 자리", () => {
  const blocks = [
    L("추진 배경", "1.", [L("가. 법적 근거", "-", [L("1) 지방자치법", "-")]), L("나. 상위 계획", "-"), P("배경 설명")]),
    P("중간 설명"), L("다. 관련 조례", "-"), P("조례 설명"), L("추진 계획", "2."), P("본문"),
  ]
  assert.deepEqual(paths(blocks), [
    ["", "1. 추진 배경"],
    ["1. 추진 배경", "- 가. 법적 근거"],
    ["1. 추진 배경 > 가. 법적 근거", "- 1\\) 지방자치법"],
    ["1. 추진 배경", "- 나. 상위 계획\n\n배경 설명\n\n중간 설명\n\n- 다. 관련 조례"],
    ["1. 추진 배경 > 다. 관련 조례", "조례 설명"],
    ["", "2. 추진 계획"],
    ["2. 추진 계획", "본문"],
  ])
})

test("부호가 같은 겹친 글머리표, 다단계 번호(1.1.), 자동 번호 라벨(제1장·[1]), 부호 없는 목록", () => {
  const crumbOf = (blocks: IRBlock[]) => blocksToChunks([...blocks, P("설명")], { granularity: "block" }).at(-1)!.breadcrumb
  assert.deepEqual(crumbOf([L("위", "-", [L("앞", "-"), L("안", "-", [L("속", "-")])])]), ["- 위", "- 안", "- 속"])
  assert.deepEqual(crumbOf([L("1. 하나"), L("1.1. 안"), L("1.2. 안 둘"), L("1.2.1. 속")]), ["1. 하나", "1.2. 안 둘", "1.2.1. 속"])
  assert.deepEqual(crumbOf([L("제1장 총칙"), L("1.1 목적"), L("제2장 사업"), L("2.1 배경")]), ["제2장 사업", "2.1 배경"])
  assert.deepEqual(crumbOf([L("1. 하나"), L("1.1. 안"), L("글머리"), L("1.2. 안 둘")]), ["1. 하나", "1.2. 안 둘"])
  assert.deepEqual(crumbOf([P("□ 참고"), L("[1] 앞 문헌"), L("[2] 뒤 문헌")]), ["□ 참고", "[2] 뒤 문헌"])
  assert.deepEqual(crumbOf([L("1. 관련"), L("가. 법령"), L("붙임 1. 공고문 1부."), L("2. 내역서 1부.")]), ["2. 내역서 1부."])
  assert.deepEqual(crumbOf([L("가. 절차"), L("신청"), L("접수")]), ["가. 절차", "접수"])
})

test("목록 자식 제목 뒤에는 앞 항목 자리를 다시 쓰지 않는다", () => {
  const blocks = [L("항목", "1.", [{ type: "heading", level: 2, text: "제목" }, L("첫째", "-"), L("둘째", "-")]), P("설명")]
  assert.deepEqual(paths(blocks).at(-1), ["제목 > - 둘째", "설명"])
})
