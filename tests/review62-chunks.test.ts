// 62차: blocksToChunks breadcrumb 결함. 픽스처는 실제 파서 IR 처럼 listDepth 가 없다
// (파서는 kordoc 이 만든 공문서의 '- '·'1) ' 문단에만 listDepth 를 채운다: 코퍼스 HWP·HWPX 250건 표본 0개)
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { blocksToChunks } from "../src/chunks.js"
import type { IRBlock, IRTable } from "../src/types.js"

const P = (text: string): IRBlock => ({ type: "paragraph", text })
const TABLE: IRTable = {
  rows: 1, cols: 2, hasHeader: false,
  cells: [[{ text: "담당", colSpan: 1, rowSpan: 1 }, { text: "홍길동", colSpan: 1, rowSpan: 1 }]],
}
const crumbOf = (blocks: IRBlock[], needle: string) =>
  blocksToChunks(blocks, { granularity: "block" }).find(c => c.text.includes(needle))!.breadcrumb

describe("개조식 위계: listDepth 없는 실문서 IR", () => {
  it("□ → ○ → - → ㆍ 아래 설명 문단의 breadcrumb 에 상위 항목이 남는다", () => {
    const blocks = [{ type: "heading", level: 2, text: "1. 개요" } as IRBlock, P("□ 추진 배경"), P("○ 세부 배경"), P("- 세부 근거"), P("ㆍ 더 세부"), P("설명 문단")]
    assert.deepEqual(crumbOf(blocks, "설명 문단"), ["1. 개요", "□ 추진 배경", "○ 세부 배경", "- 세부 근거", "ㆍ 더 세부"])
  })

  it("형제·윗단계 부호는 그 자리부터 닫는다", () => {
    const blocks = [P("□ 하나"), P("○ 가"), P("- 나"), P("○ 다"), P("설명 일"), P("□ 둘"), P("설명 이")]
    assert.deepEqual(crumbOf(blocks, "설명 일"), ["□ 하나", "○ 다"])
    assert.deepEqual(crumbOf(blocks, "설명 이"), ["□ 둘"])
  })

  it("1. → 가. → 1) → 가) → (1) → (가) → ① → ㉮ 번호 위계", () => {
    const blocks = ["1. 목적", "가. 세부", "1) 하위", "가) 하위", "(1) 하위", "(가) 하위", "① 하위", "㉮ 하위"].map(P)
    blocks.push(P("설명 문단"), P("나. 다음 세부"), P("설명 둘"))
    assert.deepEqual(crumbOf(blocks, "설명 문단"), ["1. 목적", "가. 세부", "1) 하위", "가) 하위", "(1) 하위", "(가) 하위", "① 하위", "㉮ 하위"])
    assert.deepEqual(crumbOf(blocks, "설명 둘"), ["1. 목적", "나. 다음 세부"])
  })

  it("보고서 장 번호(Ⅰ. Ⅱ.)는 맨 위 항목이다", () => {
    const blocks = [P("Ⅰ. 추진 배경"), P("□ 배경 하나"), P("설명"), P("Ⅱ. 추진 방향"), P("설명 둘")]
    assert.deepEqual(crumbOf(blocks, "설명"), ["Ⅰ. 추진 배경", "□ 배경 하나"])
    assert.deepEqual(crumbOf(blocks, "설명 둘"), ["Ⅱ. 추진 방향"])
  })

  it("listDepth 가 있는 목록 블록은 종전처럼 그 깊이", () => {
    const blocks: IRBlock[] = [
      { type: "list", listType: "unordered", listMarker: "-", text: "가", listDepth: 0 },
      { type: "list", listType: "unordered", listMarker: "-", text: "나", listDepth: 1 },
      { type: "list", listType: "unordered", listMarker: "-", text: "다", listDepth: 1 },
      P("뒤 문단"),
    ]
    assert.deepEqual(crumbOf(blocks, "뒤 문단"), ["- 가", "- 다"])
  })
})

describe("본문 끝 표시", () => {
  it("'- 끝 -' 줄은 항목이 아니라 끝 표시다", () => {
    const blocks = [P("□ 행정사항"), P("○ 협조 바람"), P("- 끝 -"), { type: "table", table: TABLE } as IRBlock, P("붙임 1 일정")]
    const chunks = blocksToChunks(blocks)
    assert.deepEqual(chunks.find(c => c.type === "table")!.breadcrumb, [])
    assert.deepEqual(chunks.find(c => c.text.includes("붙임 1"))!.breadcrumb, [])
  })

  it("항목 부호로 시작하는 헤딩(□ 행정사항)도 '끝.' 에서 닫는다", () => {
    const blocks: IRBlock[] = [
      { type: "heading", level: 1, text: "강사선정 심의회 운영결과" },
      { type: "heading", level: 3, text: "□ 행정사항" },
      P("ㅇ 결과 통보"),
      P("붙임  1. 결과표 1부.  끝."),
      { type: "table", table: TABLE },
    ]
    assert.deepEqual(blocksToChunks(blocks).find(c => c.type === "table")!.breadcrumb, ["강사선정 심의회 운영결과"])
  })
})

describe("breadcrumb 글·목록 자식·헤딩 단계", () => {
  it("IR 이스케이프(\\$)는 풀고 첨자는 ^ 표기, 밑줄 표지는 걷는다", () => {
    const blocks: IRBlock[] = [{ type: "heading", level: 2, text: "예산 \\$100 확보<sup>*</sup> <u>중요</u> \\<sup> 글자" }, P("본문")]
    assert.deepEqual(crumbOf(blocks, "본문"), ["예산 $100 확보^* 중요 <sup> 글자"])
  })

  it("글이 빈 목록 블록은 항목이 아니고, 자식(제목·문단·표)은 펴서 청크로", () => {
    const blocks: IRBlock[] = [
      { type: "list", listType: "unordered", listMarker: "-", text: "", children: [{ type: "heading", level: 2, text: "1. 개요" }, P("개요 본문"), { type: "table", table: TABLE }] },
      P("목록 뒤 문단"),
    ]
    const chunks = blocksToChunks(blocks)
    assert.ok(!crumbOf(blocks, "목록 뒤 문단").includes("-"))
    const table = chunks.find(c => c.type === "table")!
    assert.deepEqual(table.breadcrumb, ["1. 개요"])
    assert.deepEqual(table.blockRange, [0, 0])
    assert.deepEqual(chunks.find(c => c.text === "개요 본문")!.breadcrumb, ["1. 개요"])
  })

  it("헤딩 level 이상값(음수·소수·0·7)도 청킹이 죽지 않고 마크다운 단계와 같은 단계로", () => {
    assert.doesNotThrow(() => blocksToChunks([{ type: "heading", level: -1, text: "A" }, P("본문")]))
    const chunks = blocksToChunks([{ type: "heading", level: 1, text: "A" }, { type: "heading", level: 1.5, text: "B" }, P("본문")])
    const b = chunks.find(c => c.text.endsWith(" B"))!
    assert.ok(b.text.startsWith("## ") || b.breadcrumb.length === 0, `${b.text} / ${JSON.stringify(b.breadcrumb)}`)
    const seven = blocksToChunks([{ type: "heading", level: 7, text: "C" }, P("본문")])
    assert.equal(seven[0].text, "###### C")
  })

  it("'[별표 1]' 문단(마크다운 2단계 제목)이 뒤 본문의 breadcrumb 이 된다", () => {
    const blocks = [P("[별표 1]"), P("(제3조 관련)"), P("□ 항목"), P("본문")]
    const chunks = blocksToChunks(blocks, { granularity: "block" })
    assert.equal(chunks[0].type, "heading")
    assert.deepEqual(chunks[0].blockRange, [0, 1])
    assert.deepEqual(chunks.find(c => c.text === "본문")!.breadcrumb, ["[별표 1] (제3조 관련)", "□ 항목"])
  })

  it("includeTableCells: 합친 칸 앵커를 merges 로 함께 낸다", () => {
    const a = { text: "제목", colSpan: 2, rowSpan: 1 }
    const t: IRTable = { rows: 2, cols: 2, hasHeader: true, cells: [[a, a], [{ text: "x", colSpan: 1, rowSpan: 1 }, { text: "y", colSpan: 1, rowSpan: 1 }]] }
    const c = blocksToChunks([{ type: "table", table: t }], { includeTableCells: true })[0]
    assert.deepEqual(c.table!.merges, [{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }])
    assert.ok(!("merges" in blocksToChunks([{ type: "table", table: TABLE }], { includeTableCells: true })[0].table!))
  })

  it("listDepth 가 계속 깊어져도 breadcrumb 칸 합이 블록 수에 선형", () => {
    const n = 3000
    const blocks: IRBlock[] = Array.from({ length: n }, (_, i) => ({ type: "paragraph", text: "- 단계 " + i, listDepth: i }))
    let cells = 0
    for (const c of blocksToChunks(blocks, { granularity: "block" })) cells += c.breadcrumb.length
    assert.ok(cells <= 64 * n, `breadcrumb 칸 합 ${cells}`)
  })
})
