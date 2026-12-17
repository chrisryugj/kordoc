/**
 * PDF 표 조립 회귀, 쪽 넘김 2차: 잇기 판정(mergeCrossPageTables)·쪽 경계에 걸친 세로 병합 칸(joinSplitParts).
 * 격자·클립 블록 도우미는 helpers/pdf-table-parts.ts.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { joinSplitParts, mergeCrossPageTables } from "../src/pdf/table-parts.js"
import { WrapLexicon } from "../src/pdf/line-wrap.js"
import { FILLER_CELLS, TABLE_COLXS } from "../src/pdf/table-meta.js"
import type { IRBlock, IRTable } from "../src/types.js"
import { grid, clipBlock, lines } from "./helpers/pdf-table-parts.js"

describe("쪽 넘김 2차 — 잇기 판정", () => {
  const H = new Map([[1, 842], [2, 842]])
  it("짝·홀 쪽 대칭 여백으로 옮겨진 클립 조각은 쪼개진 행이나 반복 머리 행이 있을 때만 잇는다", () => {
    const head = (): IRTable => grid(2, 2, [[0, 0, "구분"], [0, 1, "내용"], [1, 0, "1"], [1, 1, "가"]])
    // 반복 머리 행 — 잇는다
    const a: IRBlock[] = [clipBlock(head(), [60, 160, 460], 1, 70, 300), clipBlock(grid(2, 2, [[0, 0, "구분"], [0, 1, "내용"], [1, 0, "2"], [1, 1, "나"]]), [71.4, 171.4, 471.4], 2, 700, 72)]
    mergeCrossPageTables(a, H)
    assert.equal(a.length, 1)
    assert.equal(a[0].table!.rows, 3)
    // 증거 없음(연달아 놓인 같은 틀 상자) — 잇지 않는다
    const b: IRBlock[] = [clipBlock(head(), [60, 160, 460], 1, 70, 300), clipBlock(grid(2, 2, [[0, 0, "문"], [0, 1, "질의"], [1, 0, "답"], [1, 1, "답변"]]), [71.4, 171.4, 471.4], 2, 700, 72)]
    mergeCrossPageTables(b, H)
    assert.equal(b.length, 2)
    // 한 칸짜리 제목 행이 되풀이된 것은 머리 행 증거가 아니다 — 같은 제목 상자가 쪽마다 새로 놓인 것 (기안문 "작성방법" 상자 둘)
    const box = (item: string): IRTable => grid(2, 1, [[0, 0, "작성방법"], [1, 0, item]])
    const c: IRBlock[] = [clipBlock(box("1. 행정기관명 : 기안한 부서가 속한 행정기관명"), [87.5, 480.8], 1, 88, 554), clipBlock(box("9. 누리집 주소 : 행정기관의 누리집 주소"), [75, 468.3], 2, 88, 554)]
    mergeCrossPageTables(c, new Map([[1, 754], [2, 754]]))
    assert.equal(c.length, 2)
    // 칸 둘 이상인 머리 행이면 같은 자리 상자도 잇는다 (위 a 와 같은 판정, 쪽 높이만 다름)
    const d: IRBlock[] = [clipBlock(grid(2, 2, [[0, 0, "작성"], [0, 1, "방법"], [1, 0, "1."], [1, 1, "행정기관명"]]), [87.5, 180, 480.8], 1, 88, 554), clipBlock(grid(2, 2, [[0, 0, "작성"], [0, 1, "방법"], [1, 0, "9."], [1, 1, "누리집 주소"]]), [75, 167.5, 468.3], 2, 88, 554)]
    mergeCrossPageTables(d, new Map([[1, 754], [2, 754]]))
    assert.equal(d.length, 1)
  })

  it("선 표는 모든 경계가 같은 거리만큼 옮겨진 조각을 잇는다 (짝·홀 쪽 대칭 여백)", () => {
    const line = (t: IRTable, xs: number[], page: number, y: number, h: number): IRBlock => {
      TABLE_COLXS.set(t, xs)
      return { type: "table", table: t, pageNumber: page, bbox: { page, x: xs[0], y, width: xs[xs.length - 1] - xs[0], height: h } }
    }
    const blocks: IRBlock[] = [
      line(grid(2, 2, [[0, 0, "기관"], [0, 1, "정보"], [1, 0, "교육부"], [1, 1, "증명서"]]), [87, 178.6, 480.1], 1, 90, 500),
      line(grid(2, 2, [[0, 0, "기관"], [0, 1, "정보"], [1, 0, "병무청"], [1, 1, "병적증명서"]]), [75.6, 167.2, 468.7], 2, 90, 660),
    ]
    mergeCrossPageTables(blocks, H)
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].table!.rows, 3)
  })

  it("다음 쪽 선 표 첫 행이 앞 표 첫 행과 같은 세로 병합 머리 모양인데 글이 다르면 새 상자다 (\"일 러 두 기\" 상자 다음 쪽 \"목 차\" 상자)", () => {
    const line = (t: IRTable, xs: number[], page: number, y: number, h: number): IRBlock => {
      TABLE_COLXS.set(t, xs)
      return { type: "table", table: t, pageNumber: page, bbox: { page, x: xs[0], y, width: xs[xs.length - 1] - xs[0], height: h } }
    }
    const box = (title: string, body: string): IRTable => grid(3, 3, [[0, 0, ""], [0, 1, title, 1, 2], [0, 2, ""], [1, 0, ""], [1, 2, ""], [2, 0, body, 3]])
    const blocks: IRBlock[] = [line(box("일 러 두 기", "□ 본 보도자료는 …"), [60, 200, 400, 540], 1, 70, 700), line(box("목 차", "□ 결과(요약) … 1"), [60, 200, 400, 540], 2, 400, 370)]
    mergeCrossPageTables(blocks, H)
    assert.equal(blocks.length, 2)
  })

  it("앞 표 테두리 안의 예시 상자가 쪽 마지막 표여도 앞 표를 다음 쪽 조각과 잇는다", () => {
    const blocks: IRBlock[] = [
      clipBlock(grid(2, 2, [[0, 0, "구분"], [0, 1, "기준"], [1, 0, "3. 쪽번호"], [1, 1, "우측 상단에"]]), [60, 160, 460], 1, 70, 300),
      clipBlock(grid(1, 1, [[0, 0, "예시: (3쪽 중 제1쪽)"]]), [170, 450], 1, 80, 60),
      clipBlock(grid(2, 2, [[0, 0, "구분"], [0, 1, "기준"], [1, 0, "4. 항목란"], [1, 1, "가."]]), [60, 160, 460], 2, 700, 72),
    ]
    mergeCrossPageTables(blocks, H)
    assert.equal(blocks.length, 2)
    assert.equal(blocks[0].table!.rows, 3)
  })

  it("다음 쪽 첫머리가 앞 표 첫 행의 이름표를 되풀이하며 값만 다르면 새 표다 (서식 되풀이)", () => {
    const form = (no: string): IRTable => grid(2, 4, [[0, 0, "품목번호"], [0, 1, no], [0, 2, "분류"], [0, 3, "중분류"], [1, 0, "□ 개념", 4]])
    const blocks: IRBlock[] = [
      clipBlock(form("A-01"), [60, 150, 300, 360, 530], 1, 70, 700),
      // 앞 서식 끝 조각 — 본문 바닥 근처(쪽 아래 16% 띠 안)에서 끝나 쪽 넘김 기하로는 이어짐과 같다
      clipBlock(grid(2, 1, [[0, 0, "ㅇ 개발내용"], [1, 0, "지원기간"]]), [60, 530], 2, 88, 680),
      clipBlock(form("A-02"), [60, 150, 300, 360, 530], 3, 70, 700),
    ]
    mergeCrossPageTables(blocks, new Map([[1, 842], [2, 842], [3, 842]]))
    assert.equal(blocks.length, 2)
    assert.equal(blocks[1].table!.cells[0][1].text, "A-02")
  })

  it("보도자료 연락처 표의 다음 부처 묶음(담당 부서·책임자 되풀이)은 새 표가 아니다", () => {
    // 정부합동 보도자료 — HWPX 는 부처마다 "담당 부서 | 부처 | 책임자 | 직위 | 이름 | 연락처" 묶음을 한 표에 잇는다(연락처 표 522개 중
    // 여러 묶음 72개, 묶음마다 따로 둔 표 0개)
    const group = (dept: string, name: string, tel: string): IRTable => grid(2, 6, [[0, 0, "담당 부서"], [0, 1, dept], [0, 2, "책임자"], [0, 3, "과장"], [0, 4, name], [0, 5, tel],
      [1, 0, ""], [1, 1, "과"], [1, 2, "담당자"], [1, 3, "사무관"], [1, 4, "김철수"], [1, 5, "(044-000-0001)"]])
    const xs = [59, 122, 273, 334, 390, 446, 536]
    const blocks: IRBlock[] = [
      clipBlock(group("재정경제부", "홍길동", "(044-215-0000)"), xs, 1, 82, 200),
      clipBlock(group("산업통상부", "강규형", "(044-203-4260)"), xs, 2, 642, 125),
    ]
    mergeCrossPageTables(blocks, H)
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].table!.rows, 4)
  })

  it("값이 되풀이되는 데이터 행은 표 첫 행과 견주므로 새 표로 자르지 않는다", () => {
    const blocks: IRBlock[] = [
      clipBlock(grid(2, 4, [[0, 0, "순번"], [0, 1, "평가항목"], [0, 2, "구분"], [0, 3, "평가방법"], [1, 0, "1"], [1, 1, "정확도"], [1, 2, "1차년도"], [1, 3, "내부평가"]]), [58, 95, 171, 271, 534], 1, 70, 400),
      clipBlock(grid(1, 4, [[0, 0, "3"], [0, 1, "BOM"], [0, 2, "1차년도"], [0, 3, "내부평가"]]), [58, 95, 171, 271, 534], 2, 70, 700),
      clipBlock(grid(1, 4, [[0, 0, "4"], [0, 1, "검색"], [0, 2, "1차년도"], [0, 3, "내부평가"]]), [58, 95, 171, 271, 534], 3, 600, 200),
    ]
    mergeCrossPageTables(blocks, new Map([[1, 842], [2, 842], [3, 842]]))
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].table!.rows, 4)
  })

  it("2단 지면 — 같은 쪽 왼쪽 단 바닥 조각과 오른쪽 단 첫머리 조각을 순서와 무관하게 잇고, 오른쪽 단 끝을 다음 쪽 왼쪽 단과 잇는다", () => {
    const W = new Map([[1, 595], [2, 595]])
    const t = (rows: Array<[string, string]>): IRTable => grid(rows.length + 1, 2, [[0, 0, "입찰일"], [0, 1, "공사명"], ...rows.flatMap(([a, b], k): Array<[number, number, string]> => [[k + 1, 0, a], [k + 1, 1, b]])])
    const blocks: IRBlock[] = [
      clipBlock(t([["9.21", "갑 공사"]]), [462, 520, 801], 1, 50, 480), // 쪽 1 오른쪽 단 (표 시작)
      clipBlock(t([["9.22", "을 공사"]]), [462, 520, 801], 2, 50, 490), // 쪽 2 오른쪽 단 — 블록 순서가 왼쪽 단보다 앞
      clipBlock(t([["9.21", "병 공사"]]), [41, 99, 380], 2, 50, 490), // 쪽 2 왼쪽 단
    ]
    mergeCrossPageTables(blocks, W)
    assert.equal(blocks.length, 1)
    assert.deepEqual(blocks[0].table!.cells.map(r => r[1].text), ["공사명", "갑 공사", "병 공사", "을 공사"])
  })

  it("2단 지면 오른쪽 단 표를 다음 쪽과 이으면 건너뛴 왼쪽 단 표 뒤에 둔다 (블록은 윗변 순이라 오른쪽 단 표가 먼저 나온다)", () => {
    const W = new Map([[1, 595], [2, 595]])
    const blocks: IRBlock[] = [
      clipBlock(grid(2, 2, [[0, 0, "입찰일"], [0, 1, "공사명"], [1, 0, "9.21"], [1, 1, "갑 공사"]]), [462, 520, 801], 1, 50, 480), // 오른쪽 단, 윗변 530
      clipBlock(grid(2, 2, [[0, 0, "구분"], [0, 1, "금주"], [1, 0, "서울"], [1, 1, "3"]]), [41, 100, 380], 1, 380, 140), // 왼쪽 단, 윗변 520
      clipBlock(grid(2, 2, [[0, 0, "입찰일"], [0, 1, "공사명"], [1, 0, "9.22"], [1, 1, "을 공사"]]), [41, 99, 380], 2, 50, 490), // 다음 쪽 왼쪽 단
    ]
    mergeCrossPageTables(blocks, W)
    assert.equal(blocks.length, 2)
    assert.equal(blocks[0].table!.cells[0][0].text, "구분")
    assert.deepEqual(blocks[1].table!.cells.map(r => r[1].text), ["공사명", "갑 공사", "을 공사"])
  })
})

describe("쪽 넘김 2차 — 쪽 경계에 걸친 세로 병합 칸", () => {
  it("모든 칸이 경계에서 끝나도 두 조각 글이 문서 어휘로 어절 중간 이음이면 세로 병합 칸으로 잇는다 (\"시멘트안정처리 / 기층\", \"급속함수량측 / 정기 사용불가\")", () => {
    // 문서 어휘에 "…측정기" 만 있고 "시멘트안정처리기층" 은 없다 — 한 열의 어절 중간 이음이 같은 경계의 다른 이름표 칸도 잇게 한다
    const lex = new WrapLexicon()
    lex.addLine("노상 및 기층 공사 급속함수량측정기 사용불가 조건")
    const prev = grid(2, 3, [[0, 0, "종별"], [0, 1, "시험종목"], [0, 2, "비고"], [1, 0, "시멘트안정처리"], [1, 1, "밀도"], [1, 2, "급속함수량측"]])
    const curr = grid(2, 3, [[0, 0, "기층", 1, 2], [0, 1, "함수비"], [1, 1, "다짐"], [0, 2, "정기 사용불가", 1, 2]])
    lines(prev.cells[1][0], [[5, 95, 40]]) // 글이 바닥(30)에서 한 줄 위 — 바닥 근접 검사로는 새 칸
    lines(prev.cells[1][2], [[305, 395, 40]])
    const res = joinSplitParts(prev, [0, 100, 300, 400], curr, [0, 100, 300, 400], 0, 30, lex)
    assert.ok(res && !res.split)
    assert.equal(res.table.cells[1][0].text, "시멘트안정처리\n기층")
    assert.equal(res.table.cells[1][0].rowSpan, 3)
    assert.equal(res.table.cells[1][2].rowSpan, 3)
    // 어휘 증거가 띄움이면(새 칸 이름) 종전대로 새 칸
    const lex2 = new WrapLexicon()
    lex2.addLine("시멘트안정처리 기층 공사 급속함수량측 정기 사용불가")
    const prev2 = grid(2, 3, [[0, 0, "종별"], [0, 1, "시험종목"], [0, 2, "비고"], [1, 0, "시멘트안정처리"], [1, 1, "밀도"], [1, 2, "급속함수량측"]])
    const curr2 = grid(2, 3, [[0, 0, "기층", 1, 2], [0, 1, "함수비"], [1, 1, "다짐"], [0, 2, "정기 사용불가", 1, 2]])
    lines(prev2.cells[1][0], [[5, 95, 33]])
    lines(prev2.cells[1][2], [[305, 395, 33]])
    const res2 = joinSplitParts(prev2, [0, 100, 300, 400], curr2, [0, 100, 300, 400], 0, 30, lex2)
    assert.ok(res2)
    assert.equal(res2.table.cells[1][0].rowSpan, 1)
  })

  it("세로 병합 이름표를 이은 뒤 그 행이 쪼개진 행이면 다시 잇는다 (규제영향분석서 \"일몰설정/예외기준\" + \"…되어야 / 하는 규제\")", () => {
    // 앞 쪽 끝: 일몰설정 | 1. 국제조약 … 되어야 | 미해당, 다음 쪽: 예외기준(2행) | 하는 규제 | (클립 없음) / 2. 국가의 … | 미해당
    const prev = grid(2, 3, [[0, 0, "대분류"], [0, 1, "소분류"], [0, 2, ""], [1, 0, "일몰설정"], [1, 1, "1. 국제조약 등에 따라 동일하게 적용 되어야"], [1, 2, "미해당"]])
    const curr = grid(2, 3, [[0, 0, "예외기준", 1, 2], [0, 1, "하는 규제"], [1, 1, "2. 국가의 질서 유지"], [1, 2, "미해당"]])
    FILLER_CELLS.add(curr.cells[0][2])
    lines(prev.cells[1][0], [[10, 60, 33]]) // 앞 조각 밑변 30 — 이름표 글이 쪽 경계에 걸침
    lines(prev.cells[1][1], [[75, 290, 33]])
    const res = joinSplitParts(prev, [0, 70, 300, 360], curr, [0, 70, 300, 360], 0, 30)
    assert.ok(res?.split)
    assert.equal(res.table.rows, 3)
    assert.equal(res.table.cells[1][0].text, "일몰설정\n예외기준")
    assert.equal(res.table.cells[1][0].rowSpan, 2)
    assert.equal(res.table.cells[1][1].text, "1. 국제조약 등에 따라 동일하게 적용 되어야\n하는 규제")
    assert.equal(res.table.cells[2][1].text, "2. 국가의 질서 유지")
    // 글 이어짐 증거 없이 이어 늘린 빈 칸 조각만 있으면 다시 보지 않는다 (시험기준표 "KS M ISO 2507-1," / "KS M ISO 2507-2" 두 행)
    const prev2 = grid(2, 3, [[0, 0, "구분"], [0, 1, "시험방법"], [0, 2, "비고"], [1, 0, "IDDV"], [1, 1, "KS M ISO 2507-1,"], [1, 2, ""]])
    const curr2 = grid(2, 3, [[0, 0, "(ISO 3633)", 1, 2], [0, 1, "KS M ISO 2507-2"], [1, 1, "KS M 3401"], [1, 2, ""]])
    FILLER_CELLS.add(curr2.cells[0][2])
    lines(prev2.cells[1][0], [[10, 40, 33]])
    lines(prev2.cells[1][1], [[75, 160, 33]])
    const r2 = joinSplitParts(prev2, [0, 70, 300, 360], curr2, [0, 70, 300, 360], 0, 30)
    assert.ok(r2 && !r2.split)
    assert.equal(r2.table.cells[2][1].text, "KS M ISO 2507-2")
  })

  it("두 행 이상 덮은 이름표 칸 아래 뒤 조각 첫 칸이 비어 있으면 모든 칸이 경계에서 끝나도 세로로 잇는다 (aift \"자본잠식현황\"·\"자본총계\")", () => {
    // 앞 쪽: 자본잠식현황(2행) | 자본총계(2행) | 20××년 …, 다음 쪽: 빈 칸(4행) | 빈 칸(1행) | 20××년 … + 자본금(3행)
    const prev = grid(3, 3, [[0, 0, "구분"], [0, 1, "항목"], [0, 2, "연도"], [1, 0, "자본잠식현황", 1, 2], [1, 1, "자본총계", 1, 2], [1, 2, "20××년"], [2, 2, "20××년"]])
    const curr = grid(4, 3, [[0, 0, "", 1, 4], [0, 1, ""], [0, 2, "20××년"], [1, 1, "자본금", 1, 3], [1, 2, "20××년"], [2, 2, "20××년"], [3, 2, "20××년"]])
    const res = joinSplitParts(prev, [0, 100, 200, 400], curr, [0, 100, 200, 400], 0, 30)
    assert.ok(res && !res.split)
    assert.equal(res.table.rows, 7)
    assert.equal(res.table.cells[1][0].rowSpan, 6)
    assert.equal(res.table.cells[1][1].rowSpan, 3)
    assert.equal(res.table.cells[4][1].text, "자본금")
    // 이름표 칸이 한 행이면(행마다 새 칸) 빈 칸이어도 잇지 않는다
    const prev2 = grid(2, 2, [[0, 0, "구분"], [0, 1, "값"], [1, 0, "가"], [1, 1, "1"]])
    const curr2 = grid(1, 2, [[0, 0, ""], [0, 1, "2"]])
    const res2 = joinSplitParts(prev2, [0, 100, 200], curr2, [0, 100, 200], 0, 30)
    assert.ok(res2)
    assert.equal(res2.table.cells[1][0].rowSpan, 1)
    // 왼쪽 이름표 열에 새 묶음 이름이 있으면 오른쪽 빈 비고 칸은 새 칸이다 (시험기준표 "드레인보드")
    const prev3 = grid(3, 3, [[0, 0, "구분"], [0, 1, "시험종목"], [0, 2, "비고"], [1, 0, "토목용 부직포", 1, 2], [1, 1, "겉모양"], [2, 1, "두께"], [1, 2, "시험방법은 개정 검토중", 1, 2]])
    const curr3 = grid(2, 3, [[0, 0, "드레인보드", 1, 2], [0, 1, "인장강도"], [1, 1, "투수계수"], [0, 2, "", 1, 2]])
    const res3 = joinSplitParts(prev3, [0, 100, 200, 400], curr3, [0, 100, 200, 400], 0, 30)
    assert.ok(res3)
    assert.equal(res3.table.cells[1][2].rowSpan, 2)
    assert.equal(res3.table.cells[3][0].text, "드레인보드")
  })

  it("앞 쪽에서 두 행을 덮은 칸의 짧은 글이 앞 조각 바닥에 붙어 있으면 다음 쪽 첫 행 칸과 세로로 잇는다 (행은 새로)", () => {
    // 분류 칸 "건축구조용 표면처리"(앞 쪽 2행) + 다음 쪽 "경량형강(KS D 3854)"(3행), 시험종목 열은 행마다 새 칸,
    // 시험빈도 열 칸은 다음 쪽에 글이 없어 클립 없이 넘어간다 (쪽 경계가 행 묶음 안을 지남)
    const prev = grid(3, 3, [[0, 0, "구분"], [0, 1, "시험종목"], [0, 2, "시험빈도"], [1, 0, "건축구조용 표면처리", 1, 2], [1, 1, "화학성분"], [2, 1, "항복점"], [1, 2, "·제조회사별", 1, 2]])
    const curr = grid(3, 3, [[0, 0, "경량형강(KS D 3854)", 1, 3], [0, 1, "인장강도"], [1, 1, "연신율"], [2, 1, "굽힘성"]])
    for (let r = 0; r < 3; r++) FILLER_CELLS.add(curr.cells[r][2])
    lines(prev.cells[1][0], [[5, 95, 49], [5, 95, 34]]) // 앞 조각 밑변 30 — 끝줄 기준선 34
    lines(prev.cells[2][1], [[105, 150, 34]])
    lines(curr.cells[0][1], [[105, 150, 780]])
    const res = joinSplitParts(prev, [0, 100, 300, 400], curr, [0, 100, 300, 400], 0, 30)
    assert.ok(res && !res.split)
    assert.equal(res.table.rows, 6)
    assert.equal(res.table.cells[1][0].text, "건축구조용 표면처리\n경량형강(KS D 3854)")
    assert.equal(res.table.cells[1][0].rowSpan, 5)
    assert.equal(res.table.cells[1][2].rowSpan, 5)
    // 글이 칸 가운데(바닥에서 떨어짐)면 새 분류 칸
    const prev2 = grid(3, 3, [[0, 0, "구분"], [0, 1, "시험종목"], [0, 2, "시험빈도"], [1, 0, "석고보드", 1, 2], [1, 1, "휨파괴하중"], [2, 1, "함수율"], [1, 2, "·제조회사별", 1, 2]])
    lines(prev2.cells[1][0], [[5, 95, 60]])
    const curr2 = grid(1, 3, [[0, 0, "섬유강화 시멘트판"], [0, 1, "겉모양"]])
    FILLER_CELLS.add(curr2.cells[0][2])
    const res2 = joinSplitParts(prev2, [0, 100, 300, 400], curr2, [0, 100, 300, 400], 0, 30)
    assert.ok(res2)
    assert.equal(res2.table.cells[1][0].rowSpan, 2)
    assert.equal(res2.table.cells[3][0].text, "섬유강화 시멘트판")
  })

  it("앞 조각에 한 행만 보인 칸도 글이 쪽 경계에 걸치고(바닥 반 줄 안) 뒤 조각 칸이 여러 행을 덮으면 잇는다 (TRL 표 \"제품화 / 단계\")", () => {
    const make = (baseline: number) => {
      const prev = grid(2, 3, [[0, 0, "구분"], [0, 1, "단계"], [0, 2, "정의"], [1, 0, "제품화"], [1, 1, "7"], [1, 2, "신뢰성 평가 및"]])
      const curr = grid(3, 3, [[0, 0, "단계", 1, 3], [0, 2, "수요기업 평가", 1, 2], [2, 1, "8"], [2, 2, "시제품 인증"]])
      for (let r = 0; r < 2; r++) FILLER_CELLS.add(curr.cells[r][1]) // "7" 칸이 쪽 경계를 넘어 이어진다
      lines(prev.cells[1][0], [[5, 95, baseline]]) // 앞 조각 밑변 30
      lines(prev.cells[1][2], [[105, 290, baseline]])
      return joinSplitParts(prev, [0, 100, 300, 400], curr, [0, 100, 300, 400], 0, 30)
    }
    const res = make(34)
    assert.ok(res && !res.split)
    assert.equal(res.table.cells[1][0].text, "제품화\n단계")
    assert.equal(res.table.cells[1][0].rowSpan, 4)
    assert.equal(res.table.cells[1][2].text, "신뢰성 평가 및\n수요기업 평가")
    // 글이 한 행 칸 가운데(바닥에서 9pt)면 새 칸 (규제영향분석서 "대분류" 다음 쪽 "일몰설정 예외기준")
    const res2 = make(39)
    assert.ok(res2)
    assert.equal(res2.table.cells[1][0].text, "제품화")
    assert.equal(res2.table.cells[2][0].text, "단계")
  })

  it("줄이 많은 칸은 위에서부터 차 바닥에 닿은 것이라 쪽 경계에 걸친 글로 보지 않는다 (\"라. …\" 뒤 새 칸 \"마. …\")", () => {
    const prev = grid(3, 3, [[0, 0, "구분"], [0, 1, "내용"], [0, 2, "비고"], [1, 0, "라. 항공경찰관 점퍼 제식", 1, 2], [1, 1, "색상"], [2, 1, "재질"], [1, 2, "공통", 1, 2]])
    const curr = grid(2, 3, [[0, 0, "마. 항공경찰관 모자", 1, 2], [0, 1, "색상"], [1, 1, "재질"]])
    for (let r = 0; r < 2; r++) FILLER_CELLS.add(curr.cells[r][2])
    lines(prev.cells[1][0], [[5, 95, 79], [5, 95, 64], [5, 95, 49], [5, 95, 34]])
    const res = joinSplitParts(prev, [0, 100, 300, 400], curr, [0, 100, 300, 400], 0, 30)
    assert.ok(res && !res.split)
    assert.equal(res.table.cells[1][0].rowSpan, 2)
    assert.equal(res.table.cells[3][0].text, "마. 항공경찰관 모자")
  })

  it("모든 칸이 쪽 경계에서 끝나면 바닥 가까운 두 행 칸 글도 다음 쪽 첫 행 새 칸과 잇지 않는다 (되풀이된 \"<공동>\", 새 과제 \"4-30\")", () => {
    const prev = grid(3, 2, [[0, 0, "담당부서"], [0, 1, "부서"], [1, 0, "<공동>", 1, 2], [1, 1, "관세청"], [2, 1, "마약과"]])
    const curr = grid(2, 2, [[0, 0, "<공동>", 1, 2], [0, 1, "대검찰청"], [1, 1, "마약과"]])
    lines(prev.cells[1][0], [[20, 60, 40]])
    const res = joinSplitParts(prev, [0, 100, 300], curr, [0, 100, 300], 0, 30)
    assert.ok(res)
    assert.equal(res.table.cells[1][0].rowSpan, 2)
    assert.equal(res.table.cells[3][0].text, "<공동>")
    const prev2 = grid(3, 2, [[0, 0, "번호"], [0, 1, "지표"], [1, 0, "4-29", 1, 2], [1, 1, "트램 구축거리"], [2, 1, "tCO2/km"]])
    const curr2 = grid(3, 2, [[0, 0, "4-30", 1, 3], [0, 1, "설치 도로면적"], [1, 1, "0.0408"], [2, 1, "tCO2eq/㎡"]])
    lines(prev2.cells[1][0], [[40, 60, 39]]) // 앞 조각 밑변 30 — 한 줄 기준선 39 (글자 크기 10 의 1.2 배 안)
    const res2 = joinSplitParts(prev2, [0, 100, 300], curr2, [0, 100, 300], 0, 30)
    assert.ok(res2 && !res2.split)
    assert.equal(res2.table.cells[1][0].text, "4-29")
    assert.equal(res2.table.cells[1][0].rowSpan, 2)
    assert.equal(res2.table.cells[3][0].text, "4-30")
  })
})
