/** 목록 블록 Markdown — 글이 이미 목록 부호로 시작하면 부호를 또 붙이지 않는다 (src/table/builder.ts) */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { blocksToMarkdown } from "../src/table/builder.js"

describe("list block markdown", () => {
  it("does not double a dash bullet already in the text", () => {
    // PDF 목록 감지는 "- 영업보고" 줄을 부호째 목록 블록으로 둔다 — "- - 영업보고" 가 되던 것 (rhwp issue_157)
    assert.equal(blocksToMarkdown([{ type: "list", listType: "unordered", text: "- 영업보고" }]).trim(), "- 영업보고")
  })

  it("keeps the number of an evenly spaced numbered item (여수 업무계획 목차 \"13. 농 업 기 술 센 터\")", () => {
    // 균등배분 접기가 번호 뒤 공백까지 지워 "13.농업기술센터" → 번호 목록이 아닌 줄로 보고 "1. " 를 또 붙였다
    assert.equal(blocksToMarkdown([{ type: "list", listType: "ordered", text: "13. 농 업 기 술 센 터\t525" }]).trim(), "13. 농업기술센터\t525")
    assert.equal(blocksToMarkdown([{ type: "paragraph", text: "현 장 대 응 단 장" }]).trim(), "현장대응단장")
  })

  it("균등배분은 띄운 줄마다 판정한다: 보통 두 줄 글은 그대로, 줄마다 띄운 이름표는 접는다", () => {
    const text = (t: string) => blocksToMarkdown([{ type: "paragraph", text: t }]).trim()
    // 빈칸만으로 토큰을 나눠 "강제\n다음" 이 한 낱말로 세어져 "줄끝강제\n다음줄" 이 됐다
    assert.equal(text("줄 끝 강제\n다음 줄"), "줄 끝 강제\n다음 줄")
    assert.equal(text("각 과\n및 각 안전센터"), "각 과\n및 각 안전센터")
    // 두 글자 이름표를 줄마다 띄운 칸 (장학생 신청서 "학 생 / 인 적 / 사 항")
    assert.equal(text("학 생\n인 적\n사 항"), "학생\n인적\n사항")
    assert.equal(text("홍 길 동\n주무관"), "홍길동\n주무관")
    // 칸 폭에 꺾인 문장은 한 글자 토큰이 많아도 접지 않는다
    assert.equal(text("무엇이 더 부\n족"), "무엇이 더 부\n족")
    // 줄 하나일 때는 종전과 같다
    assert.equal(text("현 장 대 응 단 장"), "현장대응단장")
    assert.equal(text("무엇이 더 부족"), "무엇이 더 부족")
    assert.equal(text("년 월 일\n시 분"), "년 월 일\n시 분")
  })

  it("괄호 토큰은 균등배분 비율에서 빼고, 번호 빈칸 \"제 호\" 는 접지 않는다", () => {
    const text = (t: string) => blocksToMarkdown([{ type: "paragraph", text: t }]).trim()
    // 입찰 서식 칸(rhwp hwp3-sample16): "(지명)" 이 둘째 줄 비율을 2/3 으로 떨어뜨려 접지 않았다. 접어도 괄호 토큰 옆 공백은 남는다
    assert.equal(text("입 찰 공 고\n(지명) 번 호"), "입찰공고\n(지명) 번호")
    // 출입검사원증 서식(licbyl2 18272261): "제 호" 는 번호를 적는 빈칸이라 "년 월 일" 처럼 둔다
    assert.equal(text("제 호\n출입검사원증\n소속"), "제 호\n출입검사원증\n소속")
    // 괄호 아닌 낱말이 섞인 줄은 종전대로 접지 않는다
    assert.equal(text("각 과\n및 각 안전센터"), "각 과\n및 각 안전센터")
  })

  it("줄 하나인 글은 괄호 토큰도 종전대로 세고, 기입 빈칸 줄은 균등배분 칸 안에서도 띄운 채 둔다", () => {
    const text = (t: string) => blocksToMarkdown([{ type: "paragraph", text: t }]).trim()
    // 괄호 토큰을 줄 하나인 글에서도 빼면 직함과 이름이 붙었다 (연구 보고서 서명란, 공정위 의결서)
    assert.equal(text("연구책임자 차 우 규 (인)"), "연구책임자 차 우 규 (인)")
    assert.equal(text("(1) 개 요"), "(1) 개 요")
    assert.equal(text("수 신 (신청인)"), "수 신 (신청인)")
    // 출입검사원증 서식(licbyl2 18272261 PDF): 이름표 줄은 접고 번호 빈칸 "제 호" 줄은 둔다
    assert.equal(text("제 호\n출입검사원증\n소 속\n직 급\n성 명"), "제 호\n출입검사원증\n소속\n직급\n성명")
    assert.equal(text("년 월 일\n신 청 인"), "년 월 일\n신청인")
    // "일 시" 만인 줄은 기입 빈칸이 아니라 이름표 "일시"
    assert.equal(text("일 시\n장 소"), "일시\n장소")
  })

  it("균등배분을 접어도 괄호 토큰 옆 공백은 남긴다", () => {
    const text = (t: string) => blocksToMarkdown([{ type: "paragraph", text: t }]).trim()
    // 과태료 기준 칸(licbyl-byl2 18337821 PDF): 번호 "(1)" 은 균등배분 글자가 아니다. 다 지우면 "(1)주\n단위" 가 됐다
    assert.equal(text("(1) 주\n단 위\n보고의\n경우"), "(1) 주\n단위\n보고의\n경우")
    assert.equal(text("류(class)\n절 (section)"), "류(class)\n절 (section)")
    assert.equal(text("(1) 개 요 서"), "(1) 개요서")
    // 줄 앞 공백은 괄호 토큰 앞이라도 지운다
    assert.equal(text("신 청 인\n (시행자)"), "신청인\n(시행자)")
  })

  it("still prefixes other bullet symbols and plain items", () => {
    assert.equal(blocksToMarkdown([{ type: "list", listType: "unordered", text: "○ 추진 배경" }]).trim(), "- ○ 추진 배경")
    assert.equal(blocksToMarkdown([{ type: "list", listType: "unordered", text: "항목" }]).trim(), "- 항목")
  })
})

describe("list block footnote", () => {
  it("renders footnoteText of a list item like a paragraph", () => {
    // PDF 각주를 목록 항목에 붙이면 빌더가 목록 경로에서 footnoteText 를 버려 각주 글이 사라졌다 (DOCX 목록 항목 각주도 같음)
    assert.equal(blocksToMarkdown([{ type: "list", listType: "unordered", text: "- 추가경정예산을 편성한다2)", footnoteText: "2) 지방자치법 제145조" }]).trim(),
      "- 추가경정예산을 편성한다2) (주: 2) 지방자치법 제145조)")
  })
})

describe("list item head markers", () => {
  const md = (text: string, listType: "ordered" | "unordered" = "unordered") => blocksToMarkdown([{ type: "list", listType, text }]).trim()

  it("escapes a list or quote marker that starts the item text", () => {
    // 항목 표지 뒤에 다시 표지가 오면 마크다운이 항목 안에 중첩 목록·인용을 열었다("- 1. …" 이 번호 목록 안 항목)
    assert.equal(md("1. 번호로 시작하는 항목"), "- 1\\. 번호로 시작하는 항목")
    assert.equal(md("+ 더하기"), "- \\+ 더하기")
    assert.equal(md("> 꺾쇠"), "- \\> 꺾쇠")
    assert.equal(md("- 줄표 항목", "ordered"), "1. \\- 줄표 항목")
  })

  it("escapes the head after the item's own marker", () => {
    assert.equal(md("- - 겹친 줄표"), "- \\- 겹친 줄표")
    assert.equal(md("3. 1) 세부", "ordered"), "3. 1\\) 세부")
  })

  it("leaves markers that are not followed by a space", () => {
    assert.equal(md("1.5배 증가"), "- 1.5배 증가")
    assert.equal(md("-5% 감소"), "- -5% 감소")
  })
})

describe("NUL in text", () => {
  it("drops U+0000 from paragraph text", () => {
    assert.equal(blocksToMarkdown([{ type: "paragraph", text: "글\u0000자" }]).trim(), "글자")
  })
})
