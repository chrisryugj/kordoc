import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { demoteNonHeadingRoles } from "../src/pdf/heading-demote.js"
import type { IRBlock } from "../src/types.js"
import { budget } from "./time-budget.js"

/** 12pt 제목 줄. y 는 글자 위끝에서 아래로 잰 자리 */
const head = (text: string, top: number, x = 90, size = 12, face = "Title"): IRBlock => ({
  type: "heading", text, level: 3, pageNumber: 1, style: { fontName: face, fontSize: size },
  bbox: { page: 1, x, y: 800 - top - size, width: text.length * size, height: size },
})
const body = (text: string, top: number): IRBlock => ({ ...head(text, top, 90, 10, "Body"), type: "paragraph" })
/** 위에서부터 gap 간격으로 놓은 제목 줄들 */
const lines = (texts: string[], gap = 8) => texts.map((t, i) => head(t, 100 + i * (12 + gap)))
/** 제목으로 남은 글 */
const kept = (blocks: IRBlock[]) => {
  demoteNonHeadingRoles(blocks, new Map([[1, 842]]))
  return blocks.filter(b => b.type === "heading").map(b => b.text)
}

describe("번호가 바로 아랫줄로 이어지는 목록 줄은 제목이 아니다", () => {
  it("부서 이름·조문처럼 셋 넘게 이어진 줄", () => {
    for (const texts of [["1. 총무과", "2. 재무과", "3. 민원과"], ["가. 접수", "나. 검토", "다. 통보"],
      ["제1조 (목적)", "제2조 (정의)", "제3조 (적용 범위)"], ["(1) 접수", "(2) 검토", "(3) 통보"]]) {
      assert.deepEqual(kept(lines(texts)), [], texts[0])
    }
  })
  it("①·㉠·1)·(가) 는 둘만 이어져도 목록이다", () => {
    for (const texts of [["① 접수", "② 검토"], ["㉠ 접수", "㉡ 검토"], ["1) 접수", "2) 검토"], ["(가) 접수", "(나) 검토"]]) {
      assert.deepEqual(kept(lines(texts)), [], texts[0])
    }
  })
  it("한 줄에 둘씩 적은 선지", () => {
    assert.deepEqual(kept(lines(["① 가온 ② 나래", "③ 다솜 ④ 라온", "⑤ 마루"])), [])
  })
  it("번호가 옆 칸이나 다음 단 위에서 이어져도 같은 목록이다", () => {
    assert.deepEqual(kept([head("① 접수", 100), head("② 검토", 100, 320)]), [])
    assert.deepEqual(kept([head("① 접수", 500), head("② 검토", 520), head("③ 통보", 100, 320)]), [])
  })
  it("번호가 1부터가 아니어도 이어지면 목록이다", () => {
    assert.deepEqual(kept(lines(["7. 가온과", "8. 나래과", "9. 다솜과"])), [])
  })

  it("'1.'·'가.' 둘은 절 제목일 수 있어 둔다", () => {
    assert.deepEqual(kept(lines(["1. 추진 배경", "2. 추진 방향"])), ["1. 추진 배경", "2. 추진 방향"])
    assert.deepEqual(kept(lines(["가. 추진 배경", "나. 추진 방향"])), ["가. 추진 배경", "나. 추진 방향"])
  })
  it("아래에 본문이 딸린 제목", () => {
    const titles = ["1. 추진 배경", "2. 추진 방향", "3. 기대 효과"]
    const page = titles.flatMap((t, i) => [head(t, 100 + i * 60), body("가온시는 올해 사업을 이렇게 추진한다", 120 + i * 60)])
    assert.deepEqual(kept(page), titles)
  })
  it("적을 자리를 비워 둔 서식의 항목 제목", () => {
    const titles = ["1. 신청 개요", "2. 신청 사유", "3. 처리 결과"]
    assert.deepEqual(kept(lines(titles, 50)), titles)
    const marks = ["① 신청 개요", "② 신청 사유", "③ 처리 결과"]
    assert.deepEqual(kept(lines(marks, 34)), marks)
  })
  it("벌어진 제목 뒤에서 붙어 이어진 번호도 함께 둔다", () => {
    const titles = ["1. 신청 개요", "2. 신청 사유", "3. 처리 결과", "4. 확인"]
    const page = [head(titles[0], 100), head(titles[1], 170), head(titles[2], 190), head(titles[3], 210)]
    assert.deepEqual(kept(page), titles)
  })
  it("붙어 이어진 번호 뒤에서 벌어진 번호가 이어져도 함께 둔다", () => {
    const titles = ["1. 신청 개요", "2. 신청 사유", "3. 처리 결과", "4. 확인"]
    const page = [head(titles[0], 100), head(titles[1], 120), head(titles[2], 140), head(titles[3], 210)]
    assert.deepEqual(kept(page), titles)
  })
  it("아래로 내려가며 왼끝이 크게 다른 번호는 그림 속 이름표다", () => {
    const labels = [head("① 접수", 100), head("② 검토", 120, 300)]
    assert.equal(kept(labels).length, 2)
  })
  it("번호가 건너뛰거나 꼴이 다르면 잇지 않는다", () => {
    assert.equal(kept(lines(["1. 추진 배경", "3. 추진 방향", "5. 기대 효과"])).length, 3)
    assert.equal(kept(lines(["1. 추진 배경", "가. 추진 방향", "2) 기대 효과"])).length, 3)
  })
  it("사이에 표가 있으면 앞뒤 번호는 따로 본다", () => {
    const table: IRBlock = { type: "table", pageNumber: 1, bbox: { page: 1, x: 90, y: 660, width: 200, height: 8 },
      table: { rows: 1, cols: 1, hasHeader: false, cells: [[{ text: "값", colSpan: 1, rowSpan: 1 }]] } }
    const page = [head("① 접수", 100), table, head("② 검토", 134)]
    assert.equal(kept(page).length, 2)
  })
})

describe("차례 줄은 제목이 아니다", () => {
  it("탭이나 점선 뒤 쪽 번호로 끝나는 서로 다른 줄 셋", () => {
    assert.deepEqual(kept(lines(["추진 배경\t3", "추진 방향\t5", "기대 효과\t12"], 60)), [])
    assert.deepEqual(kept(lines(["추진 배경 ····· 3", "추진 방향 ····· 5", "기대 효과 ····· 12"], 60)), [])
  })
  it("점만 길게 이어지고 쪽 번호가 없는 줄도 바로 끝난다", () => {
    // 점마다 다시 끝까지 가서 점 수의 제곱만큼 걸렸다
    const dots = head("·".repeat(60000) + "끝", 100)
    const t = performance.now()
    const rest = kept([dots, ...lines(["추진 배경\t3", "추진 방향\t5", "기대 효과\t12"], 60).map(b => ({ ...b, bbox: { ...b.bbox!, y: b.bbox!.y - 200 } }))])
    assert.deepEqual(rest.filter(t => /\d$/.test(t ?? "")), [])
    assert.ok(performance.now() - t < budget(500), `${(performance.now() - t).toFixed(0)}ms`)
  })
  it("같은 이름이 반복된 줄과 둘뿐인 줄은 둔다", () => {
    assert.equal(kept(lines(["Parameters\t1", "Parameters\t2", "Parameters\t1"], 60)).length, 3)
    assert.equal(kept(lines(["추진 배경\t3", "추진 방향\t5"], 60)).length, 2)
  })
})

describe("본문 글씨로 적은 문장은 제목이 아니다", () => {
  const prose = body("가온시는 주민이 편하게 이용할 수 있도록 창구를 넓히고 안내를 새로 정비하였으며 이용 시간도 늘렸다. ".repeat(6), 100)
  const line = (text: string, size = 10, face = "Body") => head(text, 400, 90, size, face)
  it("본문과 서체·크기가 같고 문장으로 끝난 줄", () => {
    for (const text of ["세부 내용은 다음과 같다.", "참석해 주셔서 감사합니다.", "신청서는 총무과로 내세요.", "지정된 장소에서만 가능함."]) {
      assert.deepEqual(kept([prose, line(text)]), [], text)
    }
  })
  it("문장이 아니거나, 절 번호로 시작하거나, 훨씬 크면 둔다", () => {
    for (const b of [line("추진 배경"), line("전기요. 담요. 베개."), line("2.3 쉬운 말로 쓴다.", 10, "Title"), line("쉬운 말로 쓴다.", 14)]) {
      assert.deepEqual(kept([prose, b]), [b.text])
    }
  })
  it("짧은 문장은 서체가 다르거나 조금 커도 본문이다", () => {
    // 한글 원본이 있는 PDF 에서 이런 30자 이하의 문장 가운데 원본이 제목인 줄은 없었다
    for (const b of [line("쉬운 말로 쓴다.", 10, "Title"), line("쉬운 말로 쓴다.", 11)]) assert.deepEqual(kept([prose, b]), [])
  })
  it("60자가 넘는 문장은 조금 큰 글자나 다른 서체여도 본문이고, 훨씬 크면 제목이다", () => {
    const long = "이번 설명회에서는 가온시와 나래시가 함께 준비한 지원 제도의 신청 방법과 처리 절차, 문의할 곳을 차례대로 자세히 안내할 예정이다."
    assert.deepEqual(kept([prose, line(long, 12, "Title")]), [])
    assert.deepEqual(kept([prose, line(long, 14, "Title")]), [long])
  })
  it("60자가 넘어도 문장으로 끝나지 않은 다른 서체의 줄은 제목으로 둔다", () => {
    const title = "가온시와 나래시가 함께 준비한 주민 지원 제도의 신청 방법과 처리 절차, 문의할 곳과 제출 서류, 접수 기간과 심사 기준 안내"
    assert.ok(title.length > 60)
    assert.deepEqual(kept([prose, line(title, 12, "Title")]), [title])
  })
  it("본문이 300자가 안 되는 쪽에서는 문장으로 끝난 줄만 본문이다", () => {
    const few = body("가온시는 창구를 넓혔다.", 100)
    assert.deepEqual(kept([few, line("세부 내용은 다음과 같다.")]), [])
    const long = "가온시와 나래시가 함께 준비한 주민 지원 제도의 신청 방법과 처리 절차, 문의할 곳과 제출 서류, 접수 기간과 심사 기준 안내"
    assert.deepEqual(kept([few, line(long)]), [long])
  })
})

describe("하위 항목 부호로 시작하는 줄은 제목이 아니다", () => {
  const prose = body("가온시는 주민이 편하게 이용할 수 있도록 창구를 넓히고 안내를 새로 정비하였으며 이용 시간도 늘렸다. ".repeat(6), 100)
  const line = (text: string, size = 12, face = "Title") => head(text, 400, 90, size, face)
  it("ㅇ·-·*·※·☞ 로 시작하면 굵거나 조금 커도 본문이다", () => {
    for (const text of ["ㅇ 사업비 : 300백만원", "- 주민 의견을 구정에 반영", "* 전년 대비 3% 증가", "※ 문의: 총무과", "☞ 현장에서 바로 처리", "◦ 품종 개발과 보급", "\u{f080f} 도로 현황을 집계"]) {
      assert.deepEqual(kept([prose, line(text)]), [], text)
    }
  })
  it("본문보다 훨씬 큰 줄과 부호가 아닌 줄은 둔다", () => {
    // 사전의 표제어는 10pt 본문에 13pt 다. 이름을 가린 ○○시, 앞뒤에 줄표를 둔 "- 목 차 -", □ 로 시작하는 큰 항목은 하위 항목이 아니다
    for (const b of [line("• 家給人足(가급인족)", 13), line("○○시 주민참여예산"), line("- 목 차 -"), line("□ 추진 방향"), line("추진 방향")]) {
      assert.deepEqual(kept([prose, b]), [b.text])
    }
  })
  it("표지처럼 큰 글자 몇 줄뿐인 쪽은 문서의 본문 크기와 비교한다", () => {
    const cover: IRBlock[] = [head("세 입", 300, 90, 28), head("․ 세 출", 340, 90, 28), head("예 산", 380, 90, 28)]
    const next = { ...prose, pageNumber: 2, bbox: { ...prose.bbox!, page: 2 } }
    assert.deepEqual(kept([...cover, next]), ["세 입", "․ 세 출", "예 산"])
  })
})

describe("꺾쇠로 적은 제목은 표지가 아니라 글이다", () => {
  const prose = body("가온시는 주민이 편하게 이용할 수 있도록 창구를 넓히고 안내를 새로 정비하였으며 이용 시간도 늘렸다. ".repeat(6), 100)
  it("밑줄·첨자 표지만 빼고 판정한다", () => {
    // 전에는 꺾쇠 안의 글까지 표지로 지워, 글자 없는 줄로 보고 본문으로 되돌렸다
    for (const text of ["<조문 대비표>", "< 규제 개요 >", "<u>추진 방향</u>"]) {
      assert.deepEqual(kept([prose, head(text, 400, 90, 13)]), [text], text)
    }
    assert.deepEqual(kept([prose, head("<u>━━━━━</u>", 400, 90, 13)]), [])
  })
  it("여는 꺾쇠가 길게 이어진 줄도 바로 끝난다", () => {
    const t = performance.now()
    kept([head("<".repeat(60000), 100), prose])
    assert.ok(performance.now() - t < budget(500), `${(performance.now() - t).toFixed(0)}ms`)
  })
})

