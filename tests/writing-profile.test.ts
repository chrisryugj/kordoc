/**
 * 글쓰기 프로필: 견본에서 구성·분량·끝맺음·머리 꼴·표기를 재고, 원고를 견본과 견준다. 견본은 합성 원고뿐(실제 기관 문서는 저장소에 두지 않는다).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx } from "../src/index.js"
import { buildWritingProfile, measureDocument, lintWithProfile, sectionRole, docType, endingKind, guessTitle, writingGuide, isScheduleItem } from "../src/hwpx/writing-profile.js"
import { buildAgencyPack, loadAgencyPack, packWriting, packSummary, scrubLoneDates } from "../src/hwpx/agency-pack.js"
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
    const p = buildWritingProfile([1, 2, 3, 4, 5].map((n) => ({ markdown: HUMAN(n) })))
    const draft = `# 새 업무 추진계획

> 새 업무를 추진하고자 함

□ 향후계획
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
    assert.deepEqual(lintWithProfile(HUMAN(6), p), [])
    // 검수 묶음: writing 목록으로, 게이트·ok 에는 넣지 않는다
    const suite = runLintSuite(draft, { writing: p })
    assert.ok(suite.writing!.length >= 7)
    assert.equal(suite.summary.ok, true)
  })

  it("□ 역할: 항목: 값은 항목으로, 규칙 순서·낱말(검증 피드백)", () => {
    const cases: [string, string][] = [
      ["서비스 목록: 3종 (향후 2종 추가)", "기타"], ["추진기간: 2026. 8. 12. ~ 8. 28.", "개요"], ["추진대상: 전 부서", "개요"],
      ["필요성 및 산출근거", "배경"], ["비용 산출 근거 및 추진 일정", "예산"], ["관련 법령", "근거"], ["주요 현안사항", "문제"],
      ["타 지자체 주요사례", "현황"], ["자체 구축이 더 비싼 사례", "비교"], ["결론: 단계적 도입", "결론"], ["○○ 공모(안)", "세부계획"],
      ["행사 진행 순서", "세부계획"], ["구청장님 하실 일", "행정사항"], ["AI 인프라 구분: 행정용과 대민용", "개요"], ["이번주 중점 관리사항", "향후계획"],
    ]
    for (const [t, r] of cases) assert.equal(sectionRole(t), r, t)
    for (const t of ["업무 전직원 공유 2026.10월중", "협의체 구성 및 위촉 2026.11월중", "계획 수립 2027.상반기", "예산 절감 과제 2027년도 예산편성 반영 ○○과", "추천 ……… 2026. 8. 12.(수) 까지"]) assert.ok(isScheduleItem(t), t)
    for (const t of ["기대효과", "추진 결과", "향후계획", "사업 개요"]) assert.ok(!isScheduleItem(t), t)
    assert.equal(docType("2027년 예산편성(안) 보고"), "계획")
    assert.equal(docType("○○ 운영", undefined, 3), "원페이퍼")
    assert.equal(docType("○○ 운영계획", undefined, 6), "계획")
  })

  it("일정 표 줄 □ 는 향후계획 하나로, '끝.' 뒤는 재지 않고, 사업별 쪽 모음은 묶음으로", () => {
    const sched = measureDocument("□ 추진배경\nㅇ 항목\n□ 업무 공유 2026.10월중\n□ 협의체 구성 2026.11월중\n□ 계획 수립 2027.상반기\n")
    assert.deepEqual(sched.sections, ["배경", "향후계획"])
    assert.deepEqual(sched.l1PerL0, [1, 2])
    const end = measureDocument("□ 추진배경\nㅇ 항목 추진\n붙임 서식 1부. 끝.\n□ 지원분야\nㅇ 이 줄은 셈하지 않는다.\n")
    assert.deepEqual(end.sections, ["배경"])
    assert.equal(end.endings.L1.da, 0)
    const unit = (n: number) => `□ 추진근거\nㅇ 「○○법」\n□ 사업개요\nㅇ 기 간: 2027년\n□ 추진계획\nㅇ 사업${n} 추진\n□ 소요예산\nㅇ ${n}백만원(구비)\n`
    const units = measureDocument(`# 2027년 업무계획\n\n${[1, 2, 3, 4].map(unit).join("")}`)
    assert.equal(units.type, "사업별쪽")
    assert.equal(units.units!.length, 4)
    assert.deepEqual(units.units![0], ["근거", "개요", "세부계획", "예산"])
    const p = buildWritingProfile([1, 2].map(() => ({ markdown: `# 2027년 업무계획\n\n${[1, 2, 3].map(unit).join("")}` })))
    assert.equal(p.byType["사업별쪽"]!.docs, 6)
    // 전체 구성은 사업별 쪽 묶음을 빼고 문서 단위(여기선 모두 사업별 쪽이라 묶음으로)
    const mixed = buildWritingProfile([{ markdown: `# 2027년 업무계획\n\n${[1, 2, 3].map(unit).join("")}` }, { markdown: HUMAN(1) }, { markdown: HUMAN(2) }])
    assert.equal(mixed.structure.docs, 2)
    assert.deepEqual([p.counts.L0.min, p.counts.L0.max], [4, 4])
    assert.deepEqual(lintWithProfile(`# 2028년 업무계획\n\n${[5, 6, 7].map(unit).join("")}`, p), [])
  })

  it("사업별 쪽: 전략 연계 □ 는 순서 밖, 근거 없이 개요로 시작하는 사업도 새 묶음, 끝의 근거 □ 는 붙임", () => {
    const u = (n: number, withBasis: boolean) => `${withBasis ? "□ 추진근거\nㅇ 「○○법」\n" : ""}□ AI 혁신방향\nㅇ ① 빅데이터 기반 행정체계 마련\n□ 사업개요\nㅇ 기 간: 2027년\n□ 추진계획\nㅇ 사업${n} 추진\n□ 소요예산\nㅇ ${n}백만원(구비)\n`
    const m = measureDocument(`# 2027년 추진방안\n\n${u(1, true)}${u(2, true)}${u(3, false)}${u(4, true)}`)
    assert.equal(m.units!.length, 4)
    assert.deepEqual(m.units![2], ["연계", "개요", "세부계획", "예산"])
    const g = builtinWriting("광진구")!.profile
    assert.ok(!lintWithProfile(`# 2028년 추진방안\n\n${u(5, true)}${u(6, false)}${u(7, true)}`, g).some((f) => f.rule === "WP_SECTION_ORDER"))
    const tail = measureDocument("□ 추진배경\nㅇ 항목\n□ 소요예산\nㅇ 항목\n□ 관련 법령\nㅇ 「○○법」\n")
    assert.deepEqual(tail.sections, ["배경", "예산", "붙임"])
    // 견본 HWPX 를 읽은 글 머리의 인용 요지는 kordoc 생성 문서 신호. (소제목) 과다와 함께면 견본에서 뺀다
    const gen = measureDocument(`# ○○ 정리\n\n> ○○ 보고회에서 나온 지시사항을 정리\n\n□ 회의 개요\n${Array.from({ length: 6 }, (_, i) => `ㅇ (항목${i}) 내용`).join("\n")}\n`)
    assert.ok(gen.aiSignals.includes("인용 요지(>)") && gen.aiSignals.includes("(소제목) 머리 과다"), gen.aiSignals.join(","))
  })

  it("(소제목) 남발은 문서별 비율 90% 값과 견주고, AI 신호에 - 줄과 통계 용어를 넣는다", () => {
    const reason = (k: number) => `# ○○ 운영\n\n□ 추진배경\n${Array.from({ length: 6 }, (_, i) => `ㅇ ${i < k ? "(사유) " : ""}항목 ${i} 추진`).join("\n")}\n`
    const p = buildWritingProfile([reason(2), reason(2), reason(1), reason(0), reason(2)].map((markdown) => ({ markdown })))
    assert.ok(p.heads.parenP90! >= 0.3, JSON.stringify(p.heads))
    assert.ok(!lintWithProfile(reason(2), p).some((f) => f.rule === "WP_PAREN_HEAD"))
    assert.ok(lintWithProfile(reason(6), p).some((f) => f.rule === "WP_PAREN_HEAD"))
    const draft = `□ 분석\nㅇ 항목\n${Array.from({ length: 6 }, () => "- (소제목) 내용").join("\n")}\nㅇ 모형 β +0.306, F1 90.1%\n`
    const sig = measureDocument(draft).aiSignals
    assert.ok(sig.includes("(소제목) 머리 과다") && sig.includes("통계·평가 용어"), sig.join(","))
  })

  it("검수에 문서 종류를 줄 수 있고, 빠진 절 경고는 그 종류 견본 5건 이상일 때만", () => {
    const p = buildWritingProfile([1, 2, 3].map((n) => ({ markdown: HUMAN(n) })))
    assert.ok(!lintWithProfile("# 새 계획\n\n□ 추진배경\nㅇ 항목\n", p).some((f) => f.rule === "WP_SECTION_MISSING"))
    const g = builtinWriting("광진구")!.profile
    const onepager = "# ○○ 운영\n\n> ○○를 운영하고자 함\n\n□ 현황\nㅇ 항목 추진\n□ 추진계획(안)\nㅇ 항목 추진\n□ 기대효과\nㅇ 처리 시간 단축\n"
    assert.deepEqual(lintWithProfile(onepager, g).map((f) => f.rule), [])
    assert.deepEqual(lintWithProfile(onepager, g, { docType: "계획" }).map((f) => f.rule), [])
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
    // 머리 표 날짜 칸은 비우고 본문 속 날짜는 둔다
    assert.equal(scrubLoneDates("<hp:t>2026. 10. 12.(월)</hp:t><hp:t>시행 2026. 3. 1.</hp:t>"), "<hp:t>0000. 0. 0.(○)</hp:t><hp:t>시행 2026. 3. 1.</hp:t>")
  })

  it("내장 프로필(광진구)과 그 요령", () => {
    const b = builtinWriting("광진구")!
    assert.equal(b.name, "서울 광진구")
    assert.equal(builtinWriting("없는곳"), null)
    const g = builtinWritingGuide("광진구", "원페이퍼")!
    assert.match(g, /글쓰기 규칙: 서울 광진구/)
    assert.match(g, /전개 규칙/)
    const rules = lintWithProfile("# ○○ 결과보고\n\n□ 결과\nㅇ 검토 결과 문제가 없다.\nㅇ 리스크는 낮다.\n", b.profile).map((f) => f.rule)
    assert.ok(rules.includes("WP_AI_WORD") && rules.includes("WP_SECTION_FIRST"), rules.join(","))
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
