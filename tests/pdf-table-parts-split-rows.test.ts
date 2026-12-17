/**
 * PDF 표 조립 회귀, 쪽 넘김 2차: 쪼개진 행 증거·합집합 격자 틈 열·쪼개진 틀 칸 잇기·개조식 위계 이어짐 (joinSplitParts).
 * 격자·칸 글줄 도우미는 helpers/pdf-table-parts.ts.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { joinSplitParts } from "../src/pdf/table-parts.js"
import { FILLER_CELLS, recordCellLines } from "../src/pdf/table-meta.js"
import type { IRBlock, IRCell } from "../src/types.js"
import { grid, lines } from "./helpers/pdf-table-parts.js"

describe("쪽 넘김 2차 — 쪼개진 행 증거", () => {
  it("가운데 정렬 칸이라도 앞 조각 글이 문장 중간(목적격 조사·관형형)에서 끊기고 뒤 조각이 이어지는 말로 시작하면 쪼개진 행이다", () => {
    // 규제영향분석서 정성분석: "…폐기 사실을" / 다음 쪽 "입력하므로 제도 도입에 따른 발생 비용은 미미함" (가운데 정렬 — 끝줄이 오른끝 증거 없음)
    const prev = grid(2, 3, [[0, 0, "비용"], [0, 1, "편익"], [0, 2, "순비용"], [1, 0, "정부에서 구축한 농업기계\n신고관리시스템에 농업용\n지게차 제원 및\n폐기 사실을"], [1, 1, "농업용 지게차\n제원 및 폐기\n사실이\n농업기계\n신고관리시스템\n을 통해 이력"], [1, 2, ""]])
    const curr = grid(2, 3, [[0, 0, "입력하므로 제도\n도입에 따른\n발생 비용은\n미미함"], [0, 1, "관리되어\n농업인의 알\n권리를\n보장하고,\n정책에 활용"], [0, 2, ""], [1, 0, "주요내용", 3]])
    lines(prev.cells[1][0], [[20, 80, 60], [30, 70, 45]]) // 가운데 정렬 — 끝줄이 오른끝(95)에 못 미친다
    lines(curr.cells[0][0], [[25, 75, 780]])
    const res = joinSplitParts(prev, [0, 100, 200, 300], curr, [0, 100, 200, 300])
    assert.ok(res?.split)
    assert.equal(res.table.rows, 3)
    assert.match(res.table.cells[1][0].text, /폐기 사실을\n입력하므로/)
    // 앞 조각 글이 문장으로 끝났으면(미미함) 이어짐 증거가 아니다
    const prev2 = grid(2, 3, [[0, 0, "비용"], [0, 1, "편익"], [0, 2, "순비용"], [1, 0, "발생 비용은 미미함"], [1, 1, "보장함"], [1, 2, ""]])
    const curr2 = grid(1, 3, [[0, 0, "입력하므로"], [0, 1, "관리되어"], [0, 2, ""]])
    lines(prev2.cells[1][0], [[20, 80, 60]])
    const res2 = joinSplitParts(prev2, [0, 100, 200, 300], curr2, [0, 100, 200, 300])
    assert.ok(res2 && !res2.split)
  })

  it("앞 쪽 끝 행에서 시작한 칸이 다음 쪽 첫 행에 클립 없이 넘어가고 글 쌍이 하나면 쪼개진 행이다 (칸 안 문단 경계)", () => {
    // 신구조문 대비표: 왼쪽 조문이 "① …" 문단에서 끝나고 다음 쪽 "② …" 로 이어진다. 오른쪽 빈 칸 조각은 다음 쪽에 클립이 없다
    const prev = grid(2, 2, [[0, 0, "제20조"], [0, 1, ""], [1, 0, "제21조 ① 행정기관의 장은 업무를 관리한다."], [1, 1, ""]])
    const curr = grid(2, 2, [[0, 0, "② 중앙행정기관의 장은 구축한다."], [0, 1, ""], [1, 0, "제22조"], [1, 1, "제19조"]])
    FILLER_CELLS.add(curr.cells[0][1])
    lines(prev.cells[1][0], [[105, 295, 60], [105, 200, 45]]) // 끝줄이 짧다 — 글 이어짐 증거 없음
    lines(curr.cells[0][0], [[105, 250, 780]])
    const res = joinSplitParts(prev, [0, 100, 300], curr, [0, 100, 300])
    assert.ok(res?.split)
    assert.equal(res.table.rows, 3)
    assert.equal(res.table.cells[1][0].text, "제21조 ① 행정기관의 장은 업무를 관리한다.\n② 중앙행정기관의 장은 구축한다.")
  })

  it("클립 없는 칸이 뒤 조각 여러 행을 덮으면 세로 병합 칸이지 쪼개진 행의 증거가 아니다", () => {
    const prev = grid(2, 2, [[0, 0, "구분"], [0, 1, "내용"], [1, 0, "기타"], [1, 1, "가"]])
    const curr = grid(2, 2, [[0, 0, ""], [0, 1, "나"], [1, 0, ""], [1, 1, "다"]])
    FILLER_CELLS.add(curr.cells[0][0])
    FILLER_CELLS.add(curr.cells[1][0])
    const res = joinSplitParts(prev, [0, 100, 300], curr, [0, 100, 300])
    assert.ok(res && !res.split)
    assert.equal(res.table.rows, 4)
    assert.equal(res.table.cells[1][0].rowSpan, 3)
  })

  it("칸 글 오른끝에 못 미친 끝줄은 두 조각의 가장 긴 줄이어도 글 이어짐이 아니다", () => {
    // 편람 대비표: "제44조의2 [제44조의2는 제46조의4로 이동]" 두 줄이 다 334pt 에서 끝나고 다음 쪽 "제44조의3 [...]" 도 같다 — 칸 글 오른끝은 371pt
    const xs = [70.9, 376.9, 682.9]
    const prev = grid(2, 2, [[0, 0, "제44조"], [0, 1, "제20조"], [1, 0, "제44조의2 [이동]"], [1, 1, ""]])
    const curr = grid(1, 2, [[0, 0, "제44조의3 [이동]"], [0, 1, ""]])
    const lines11 = (cell: IRCell, spec: Array<[number, number, number]>) => recordCellLines(cell, spec.map(([l, r, y]) => ({ x: l, y, w: r - l, fontSize: 11, h: 11 })))
    lines11(prev.cells[1][0], [[77, 126, 110], [87, 334, 95]])
    lines11(curr.cells[0][0], [[77, 126, 424], [87, 334, 409]])
    const res = joinSplitParts(prev, xs, curr, xs)
    assert.ok(res && !res.split)
    assert.equal(res.table.rows, 3)
  })

  it("이어진 칸 조각의 글 없는 클립은 새 칸 증거가 아니다 (한컴 PDF 판·칸에 따라 깔린다)", () => {
    // 법령 별표: 분류 칸 "5. 자연휴양림 등조성" 과 "3억원이상" 칸이 다음 쪽에 글 없는 클립으로 이어지고 목록 칸 글이 넘어간다
    const prev = grid(2, 3, [[0, 0, "4. 산림토목"], [0, 1, "가. 임도사업"], [0, 2, "3억원"], [1, 0, "5. 자연휴양림"], [1, 1, "가. 자연휴양림조성 바."], [1, 2, "3억원"]])
    const curr = grid(1, 3, [[0, 0, ""], [0, 1, "사. 유아숲체험원 조성"], [0, 2, ""]])
    lines(prev.cells[1][1], [[105, 250, 80], [105, 296, 61]])
    lines(curr.cells[0][1], [[105, 296, 786], [105, 180, 766]])
    const res = joinSplitParts(prev, [0, 100, 300, 360], curr, [0, 100, 300, 360])
    assert.ok(res?.split)
    assert.equal(res.table.rows, 2)
  })

  it("표 전체가 빈 좁은 장식 열의 클립은 새 칸 증거가 아니다", () => {
    const prev = grid(2, 3, [[0, 0, ""], [0, 1, "머리"], [0, 2, ""], [1, 0, ""], [1, 1, "1. (위조) 다음의 경우에는 위조에 해당함"], [1, 2, ""]])
    const curr = grid(1, 3, [[0, 0, ""], [0, 1, "연구 결과를 허위로 제시하는 경우"], [0, 2, ""]])
    lines(prev.cells[1][1], [[110, 280, 60], [110, 295, 45]])
    lines(curr.cells[0][1], [[110, 200, 780]])
    const res = joinSplitParts(prev, [0, 6, 294, 300], curr, [0, 6, 294, 300])
    assert.ok(res?.split)
    assert.equal(res.table.rows, 2)
  })

  it("한 줄로 끝난 이름표 뒤 다른 글이 오면 다른 열 끝줄이 꽉 차도 새 행이다", () => {
    const prev = grid(1, 2, [[0, 0, "8. 글자"], [0, 1, "가. 글자는 줄 또는 칸의 왼쪽부터 쓴다"]])
    const curr = grid(1, 2, [[0, 0, "9. 외국글자"], [0, 1, "가. 단어를 함께 적는 경우"]])
    lines(prev.cells[0][0], [[3, 30, 60]])
    lines(prev.cells[0][1], [[105, 250, 75], [105, 295, 60]])
    lines(curr.cells[0][0], [[3, 50, 780]])
    lines(curr.cells[0][1], [[105, 295, 780], [120, 200, 765]])
    const res = joinSplitParts(prev, [0, 100, 300], curr, [0, 100, 300])
    assert.ok(res && !res.split)
    // 두 조각에 같은 글이 한 줄씩이면 문단마다 붙는 표지라 모순이 아니다 (신구조문 대비표 "<신 설>")
    const prev2 = grid(1, 2, [[0, 0, "<신 설>"], [0, 1, "가. 글자는 줄 또는 칸의 왼쪽부터 쓴다"]])
    const curr2 = grid(1, 2, [[0, 0, "<신 설>"], [0, 1, "나. 단어를 함께 적는 경우"]])
    lines(prev2.cells[0][0], [[20, 60, 60]])
    lines(prev2.cells[0][1], [[105, 250, 75], [105, 295, 60]])
    lines(curr2.cells[0][0], [[20, 60, 780]])
    lines(curr2.cells[0][1], [[105, 295, 780], [120, 200, 765]])
    const res2 = joinSplitParts(prev2, [0, 100, 300], curr2, [0, 100, 300])
    assert.ok(res2?.split)
  })

  it("머리 칸이 바로 다음 항목으로 시작하고 다른 칸이 서로 다른 한 줄 값이면 끝줄이 꽉 차도 새 행이다 (총포화약법 커. / 터.)", () => {
    const prev = grid(1, 2, [[0, 0, "커. 안전방호를 위한\n명령 불이행\n1) 1회 위반\n2) 2회 이상 위반"], [0, 1, "법 제47조"]])
    const curr = grid(1, 2, [[0, 0, "터. 수출하기 위한 목적으로\n국내에 판매한 때"], [0, 1, "법 제45조"]])
    // 좁은 칸이라 앞 조각 끝줄 "2) 2회 이상 위반" 이 오른끝까지 차고(글 이어짐처럼 보임), 값 칸 "법 제47조" 도 칸을 꽉 채운다(끝난 이름표 아님)
    lines(prev.cells[0][0], [[3, 60, 120], [3, 50, 105], [3, 70, 90], [3, 97, 75]])
    lines(prev.cells[0][1], [[103, 157, 120]])
    lines(curr.cells[0][0], [[3, 97, 780], [3, 70, 765]])
    lines(curr.cells[0][1], [[103, 157, 780]])
    const res = joinSplitParts(prev, [0, 100, 160], curr, [0, 100, 160])
    assert.ok(res && !res.split)
    assert.equal(res.table.rows, 2)
  })

  it("칸 조각 이어짐 증거가 있어도 앞 쪽 빈 칸 뒤 같은 열에 글이 오면 새 행이다 (글은 칸 위에서부터 흐른다)", () => {
    // 왼쪽 열은 두 쪽 모두 클립 없음(칸 조각 이어짐), 오른쪽 열은 앞 쪽 끝 행이 빈 칸이고 다음 쪽 첫 행에 새 조문
    const prev = grid(2, 2, [[0, 0, "제4조"], [0, 1, "제4조(보존) 내용"], [1, 0, ""], [1, 1, ""]])
    FILLER_CELLS.add(prev.cells[1][0])
    const curr = grid(1, 2, [[0, 0, ""], [0, 1, "제5조(기록) 새 조문"]])
    FILLER_CELLS.add(curr.cells[0][0])
    const res = joinSplitParts(prev, [0, 100, 300], curr, [0, 100, 300])
    assert.ok(res && !res.split)
    assert.equal(res.table.rows, 3)
  })

  it("양쪽 맞춤이라 모든 줄이 꽉 찬 칸은 내어쓴 자리에서 이어지면 같은 문단이다", () => {
    // 신구조문 대비표 두 칸(73.8~297.6·297.6~521.4), 글자 14pt, 문단 머리 93 → 내어쓴 줄 104
    const xs = [73.8, 297.6, 521.4]
    const prev = grid(1, 2, [[0, 0, "1. 다음 각 목의 어느 하나에 해 당하는 행정처분을 받지 않거"], [0, 1, "1. ----"]])
    const curr = grid(1, 2, [[0, 0, "나, 그 행정처분을 받은 횟수가"], [0, 1, "----"]])
    const lines14 = (cell: IRCell, spec: Array<[number, number, number]>) => recordCellLines(cell, spec.map(([l, r, y]) => ({ x: l, y, w: r - l, fontSize: 14, h: 14 })))
    lines14(prev.cells[0][0], [[93, 292, 122], [104, 292, 96]])
    lines14(curr.cells[0][0], [[104, 292, 739], [104, 291, 714]])
    lines14(prev.cells[0][1], [[317, 516, 122], [328, 516, 96]])
    lines14(curr.cells[0][1], [[328, 516, 739]])
    const res = joinSplitParts(prev, xs, curr, xs)
    assert.ok(res?.split)
    // 새 문단이 문단 머리 자리에서 시작하면 잇지 않는다
    const curr2 = grid(1, 2, [[0, 0, "2. 새 문단"], [0, 1, "2. ----"]])
    lines14(curr2.cells[0][0], [[93, 292, 739], [104, 291, 714]])
    lines14(curr2.cells[0][1], [[317, 516, 739]])
    const res2 = joinSplitParts(prev, xs, curr2, xs)
    assert.ok(res2 && !res2.split)
  })

  it("머리 행 위에 제목 상자 행이 붙은 첫 조각도 반복 머리 행을 찾는다", () => {
    const prev = grid(3, 2, [[0, 0, "[별표 4]", 2], [1, 0, "구분"], [1, 1, "설계기준"], [2, 0, "1. 기본형식"], [2, 1, "가."]])
    const curr = grid(2, 2, [[0, 0, "구분"], [0, 1, "설계기준"], [1, 0, "2. 용지여백"], [1, 1, "상단은"]])
    const res = joinSplitParts(prev, [0, 100, 300], curr, [0, 100, 300])
    assert.ok(res?.header)
    assert.equal(res.table.rows, 4)
    assert.equal(res.table.cells[3][0].text, "2. 용지여백")
  })
})

describe("쪽 넘김 2차 — 합집합 격자 틈 열", () => {
  it("조각 왼끝이 조금 어긋나 생긴 좁은 틈 열의 빈 자리는 칸 조각 이어짐 증거가 아니다", () => {
    // 앞 조각 왼끝 58.0, 뒤 조각 왼끝 56.6 — 합집합 격자에 1.4pt 틈 열이 생기고 두 쪽 모두 비어 있다
    const prev = grid(2, 1, [[0, 0, "(4쪽 중 제2쪽)"], [1, 0, "210mm×297mm(백상지 80g/㎡)"]])
    const curr = grid(2, 2, [[0, 0, ""], [0, 1, "(4쪽 중 제3쪽)"], [1, 0, "가"], [1, 1, "나"]])
    FILLER_CELLS.add(curr.cells[0][0])
    const res = joinSplitParts(prev, [58, 538.2], curr, [56.6, 58, 538.2])
    assert.ok(res && !res.split)
    assert.equal(res.table.rows, 4)
  })
})

describe("쪽 넘김 2차 — 쪼개진 틀 칸 잇기", () => {
  it("블록(칸 안 표)을 가진 칸에 뒤 쪽 글 조각을 이으면 블록으로 이어 렌더에서 빠지지 않는다", () => {
    const inner: IRBlock = { type: "table", table: grid(1, 1, [[0, 0, "HwpCtrl.Run(\"TableCellBlock\");"]]) }
    const prev = grid(1, 1, [[0, 0, "function InsertBgImg() {"]])
    prev.cells[0][0].blocks = [{ type: "paragraph", text: "function InsertBgImg() {" }, inner]
    const curr = grid(1, 1, [[0, 0, "act = HwpCtrl.CreateAction(\"CellBorderFill\");\nset = act.CreateSet();"]])
    lines(prev.cells[0][0], [[10, 290, 60], [10, 150, 45]])
    lines(curr.cells[0][0], [[10, 290, 780], [10, 120, 765]])
    // 글 이어짐 증거 대신 칸 조각 이어짐으로 합치게 — 두 쪽 모두 클립 없는 둘째 열
    const p2 = grid(1, 2, [[0, 0, ""], [0, 1, ""]]), c2 = grid(1, 2, [[0, 0, ""], [0, 1, ""]])
    p2.cells[0][0] = prev.cells[0][0]; FILLER_CELLS.add(p2.cells[0][1])
    c2.cells[0][0] = curr.cells[0][0]; FILLER_CELLS.add(c2.cells[0][1])
    const res = joinSplitParts(p2, [0, 300, 320], c2, [0, 300, 320])
    assert.ok(res?.split)
    const cell = res.table.cells[0][0]
    assert.deepEqual(cell.blocks!.map(b => b.type === "table" ? "table" : b.text), ["function InsertBgImg() {", "table", "act = HwpCtrl.CreateAction(\"CellBorderFill\");", "set = act.CreateSet();"])
  })
})

describe("쪽 넘김 2차 — 개조식 위계 이어짐", () => {
  it("앞 쪽 칸이 □ 제목 줄로 끝나고 뒤 쪽 같은 칸이 아래 단계 부호(ㅇ·-)로 시작하면 쪼개진 행이다", () => {
    // 과제 품목 명세서 "□ 개념 … □ 개발내용" / 다음 쪽 "ㅇ PFC 나노산소운반체의 …" — 제목 아래 내용이 없는 칸은 없다
    const prev = grid(2, 1, [[0, 0, "1. 개념 및 개발내용"], [1, 0, "□ 개념\nㅇ 혈액보다 산소 용해도가 높은 나노 입자\n□ 개발내용"]])
    const curr = grid(2, 1, [[0, 0, "ㅇ PFC 나노산소운반체의 최적 제조공정 개발"], [1, 0, "2. 지원 필요성"]])
    lines(prev.cells[1][0], [[10, 60, 90], [20, 250, 75], [10, 70, 60]])
    lines(curr.cells[0][0], [[20, 240, 780]])
    const res = joinSplitParts(prev, [0, 300], curr, [0, 300])
    assert.ok(res?.split)
    assert.equal(res.table.rows, 3)
    assert.equal(res.table.cells[1][0].text, "□ 개념\nㅇ 혈액보다 산소 용해도가 높은 나노 입자\n□ 개발내용\nㅇ PFC 나노산소운반체의 최적 제조공정 개발")
  })

  it("□ 절 안 목록이 쪽을 넘어 같은 단계 부호로 이어지면 쪼개진 행이다", () => {
    const prev = grid(1, 1, [[0, 0, "□ 개발내용\nㅇ 제형화 기술 개발\n- 주사제형화 기술 개발"]])
    const curr = grid(1, 1, [[0, 0, "ㅇ 최적 제조공정 개발"]])
    lines(prev.cells[0][0], [[10, 70, 90], [20, 150, 75], [30, 200, 60]])
    lines(curr.cells[0][0], [[20, 150, 780]])
    const res = joinSplitParts(prev, [0, 300], curr, [0, 300])
    assert.ok(res?.split)
  })

  it("다른 열에 새 이름표가 오면 개조식 부호로 시작해도 새 행이다", () => {
    const prev = grid(1, 2, [[0, 0, "추진배경"], [0, 1, "□ 현황\nㅇ 내용"]])
    const curr = grid(1, 2, [[0, 0, "추진계획"], [0, 1, "ㅇ 단계별 계획"]])
    lines(prev.cells[0][0], [[5, 50, 90]])
    lines(prev.cells[0][1], [[105, 150, 90], [115, 200, 75]])
    lines(curr.cells[0][0], [[5, 50, 780]])
    lines(curr.cells[0][1], [[115, 200, 780]])
    const res = joinSplitParts(prev, [0, 100, 300], curr, [0, 100, 300])
    assert.ok(res && !res.split)
  })

  it("□ 제목 줄 뒤에 같은 단계 □ 로 시작하면 새 행이다", () => {
    const prev = grid(1, 1, [[0, 0, "□ 개념\nㅇ 내용\n□ 개발내용"]])
    const curr = grid(1, 1, [[0, 0, "□ 추진체계"]])
    lines(prev.cells[0][0], [[10, 60, 90], [20, 150, 75], [10, 70, 60]])
    lines(curr.cells[0][0], [[10, 70, 780]])
    const res = joinSplitParts(prev, [0, 300], curr, [0, 300])
    assert.ok(res && !res.split)
  })
})
