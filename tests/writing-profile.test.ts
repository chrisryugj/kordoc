/**
 * 글쓰기 프로필: 견본에서 구성·분량·끝맺음·머리 꼴·표기를 재고, 원고를 견본과 견준다. 견본은 합성 원고뿐(실제 기관 문서는 저장소에 두지 않는다).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx } from "../src/index.js"
import { buildWritingProfile, measureDocument, lintWithProfile, sectionRole, docType, endingKind, guessTitle, writingGuide } from "../src/hwpx/writing-profile.js"
import { buildAgencyPack, loadAgencyPack, packWriting, packSummary } from "../src/hwpx/agency-pack.js"
import { builtinWriting, builtinWritingGuide } from "../src/hwpx/writing-builtin.js"
import { runLintSuite } from "../src/hwpx/lint-suite.js"
import { lintSlopText } from "../src/hwpx/slop-lint.js"
import { lintMuncheText } from "../src/hwpx/munche-lint.js"

const HUMAN = (n: number) => `# 견본${n} 업무 자동화 추진계획

○○과장: ○○○☎000-0000 담당: ○○○☎0000

> 견본${n} 집계 업무를 자동화하여 처리 시간을 줄이고자 함

□ 추진근거
ㅇ 「○○법」 제${n}조
□ 추진배경
ㅇ 월별 집계 업무에 담당자 1인당 월 20시간 소요
ㅇ 수기 입력 오류로 재작업 반복 우려
□ 추진개요
ㅇ 기 간: 2026. 11월 ~ ’27. 2월
ㅇ 대 상: 집계 업무 ${n + 2}종
ㅇ 예 산: 2억원(구비)
- 개발비 1억원
□ 향후계획
ㅇ 시범 운영 및 보완 2026. 12월
ㅇ 전 부서 확대 추진
`

const AI_DRAFT = `# 업무 자동화 도입 방향

> 자동화를 도입하고자 함

□ 현황 진단
ㅇ (As-Is) 수작업 중심의 판정 구조
ㅇ (To-Be) 근거 그래프 기반 자동화
ㅇ (리스크) 환각 차단 장치 필요
ㅇ (예산) 3억 원 소요 ∼ 5억 원
ㅇ (기간) 1월 ∼ 3월
ㅇ (효과) 처리 시간 단축 ∼ 50%
`

describe("글쓰기 프로필 (writing profile)", () => {
  it("□ 제목 역할·문서 종류·끝맺음·제목을 가른다", () => {
    assert.equal(sectionRole("추진근거"), "근거")
    assert.equal(sectionRole("현    황"), "현황")
    assert.equal(sectionRole("소요예산"), "예산")
    assert.equal(sectionRole("향후 추진계획"), "향후계획")
    assert.equal(sectionRole("행정사항"), "행정사항")
    assert.equal(docType("○○ 운영 결과보고"), "결과")
    assert.equal(docType("○○ 도입 방향"), "검토")
    assert.equal(docType("○○ 추진계획(안)"), "계획")
    assert.equal(docType("○○ 운영", 1), "원페이퍼")
    assert.equal(endingKind("ㅇ 전 부서 확대 추진"), "noun")
    assert.equal(endingKind("ㅇ 시범 운영 2026. 12월"), "num")
    assert.equal(endingKind("- 345명(’25. 12월) → 695명(’26. 7월)"), "num")
    assert.equal(endingKind("ㅇ 개선이 필요하다."), "da")
    assert.equal(endingKind("ㅇ 협조를 요청함"), "ham")
    assert.equal(guessTitle("<table><tr><td>○○ 업무 자동화 추진계획</td></tr></table>\n과장: ○○○☎0000\n\n□ 추진근거"), "○○ 업무 자동화 추진계획")
  })

  it("견본을 재고, AI 초안 신호가 둘 이상인 견본은 글쓰기 학습에서 뺀다", () => {
    const p = buildWritingProfile([HUMAN(1), HUMAN(2), HUMAN(3), AI_DRAFT].map((markdown) => ({ markdown })))
    assert.equal(p.samples, 3)
    assert.deepEqual(p.excluded.map((x) => x.index), [3])
    assert.ok(p.excluded[0].signals.includes("물결표 ∼") && p.excluded[0].signals.includes("억 원 띄움"), JSON.stringify(p.excluded))
    assert.deepEqual(p.structure.order, ["근거", "배경", "개요", "향후계획"])
    assert.equal(p.structure.first["근거"], 1)
    assert.equal(p.structure.last["향후계획"], 1)
    assert.deepEqual([p.counts.L0.min, p.counts.L0.max], [4, 4])
    assert.equal(p.endings.L1.da, 0)
    assert.equal(p.lead["하고자 함"], 1)
    assert.ok(p.heads.labelValue > 0.3 && p.heads.spacedLabel > 0.3, JSON.stringify(p.heads))
    assert.equal(p.notation.eok["억원"], 6)
    assert.ok(p.phrases.includes("재작업 반복"), p.phrases.join(","))
    assert.ok(p.aiWordsAbsent.includes("리스크") && p.aiWordsAbsent.includes("판정"))
    // 원문 문장은 담지 않는다
    assert.ok(!JSON.stringify(p).includes("월별 집계 업무에 담당자"))
    assert.match(writingGuide(p), /□ 순서: 근거 → 배경 → 개요 → 향후계획/)
  })

  it("원고를 견본과 견줘 빠진 절·순서·~다·(소제목)·표기·AI 투 낱말을 알린다", () => {
    const p = buildWritingProfile([1, 2, 3, 4].map((n) => ({ markdown: HUMAN(n) })))
    const draft = `# 새 업무 추진계획

> 새 업무를 추진하고자 함

□ 추진개요
ㅇ (목적) 업무 효율화가 필요하다.
ㅇ (대상) 전 부서가 참여한다.
ㅇ (예산) 3억 원이 든다.
ㅇ (기간) 1월 ∼ 3월이다.
ㅇ (위험) 리스크가 있다.
ㅇ (기타) 협조가 필요하다.
□ 추진배경
ㅇ 수기 입력 오류
`
    const rules = lintWithProfile(draft, p).map((f) => f.rule)
    for (const r of ["WP_SECTION_MISSING", "WP_SECTION_ORDER", "WP_ENDING_DA", "WP_PAREN_HEAD", "WP_NOTATION_RANGE", "WP_NOTATION_EOK", "WP_AI_WORD"]) assert.ok(rules.includes(r), `${r} / ${rules.join(",")}`)
    // 견본과 같은 꼴의 원고는 조용하다
    assert.deepEqual(lintWithProfile(HUMAN(5), p), [])
    // 검수 묶음: writing 목록으로, 게이트·ok 에는 넣지 않는다
    const suite = runLintSuite(draft, { writing: p })
    assert.ok(suite.writing!.length >= 7)
    assert.equal(suite.summary.ok, true)
  })

  it("measureDocument: ○ 아래 - 개수와 □ 아래 ○ 개수", () => {
    const m = measureDocument(HUMAN(1))
    assert.deepEqual(m.l1PerL0, [1, 2, 3, 2])
    assert.deepEqual(m.l2PerL1, [0, 0, 0, 0, 0, 1, 0, 0])
  })

  it("기관팩이 종류마다 글쓰기 프로필을 담고 요령·요약에 싣는다", async () => {
    const samples = []
    for (const n of [1, 2, 3]) samples.push({ data: new Uint8Array(await markdownToHwpx(HUMAN(n), { gongmun: { preset: "서울방침" } })), kind: "report" })
    const { pack, manifest, guide } = await buildAgencyPack("합성기관", samples)
    const w = manifest.kinds.report.writing!
    assert.equal(w.samples, 3)
    assert.ok(w.structure.order.includes("개요"), w.structure.order.join(","))
    assert.match(guide, /### 글쓰기 규칙 \(견본 3건 실측\)/)
    assert.match(packSummary(manifest), /글쓰기 프로필: 견본 3건/)
    const loaded = await loadAgencyPack(pack)
    assert.equal(packWriting(loaded).samples, 3)
  })

  it("내장 프로필(광진구)과 그 요령", () => {
    const b = builtinWriting("광진구")!
    assert.equal(b.name, "서울 광진구")
    assert.equal(builtinWriting("없는곳"), null)
    const g = builtinWritingGuide("광진구", "원페이퍼")!
    assert.match(g, /글쓰기 규칙: 서울 광진구/)
    assert.match(g, /전개 규칙/)
    const rules = lintWithProfile("# ○○ 결과보고\n\n□ 결과\nㅇ 검토 결과 문제가 없다.\nㅇ 리스크는 낮다.\n", b.profile).map((f) => f.rule)
    assert.ok(rules.includes("WP_AI_WORD") && rules.includes("WP_SECTION_MISSING"), rules.join(","))
  })

  it("윤문·문체: AI 초안 말·연도 약칭 따옴표 섞임, 요지 끝 '~보고드림'", () => {
    const slop = lintSlopText("□ 현황\nㅇ As-Is 분석 소결\nㅇ ’26. 3월 착수, '27. 1월 완료\nㅇ ’25년 실적").map((f) => f.rule)
    assert.deepEqual(slop.filter((r) => r === "SLOP_AI_JARGON").length, 2)
    assert.ok(slop.includes("SLOP_YEAR_QUOTE_MIX"))
    assert.ok(!lintSlopText("ㅇ 소결정 구조 분석").some((f) => f.rule === "SLOP_AI_JARGON"))
    const lead = (s: string) => lintMuncheText(`> ${s}\n\n□ 개요\nㅇ 항목`).some((f) => f.rule === "LEAD_ENDING")
    assert.equal(lead("2026년 하반기 ○○ 사업 추진 결과를 아래와 같이 보고드림"), false)
    assert.equal(lead("2026년 하반기 ○○ 사업 착수 내용을 아래와 같이 보고함"), false)
    assert.equal(lead("2026년 하반기 ○○ 사업 추진 결과를 아래와 같이 알려 드립니다"), true)
  })
})
