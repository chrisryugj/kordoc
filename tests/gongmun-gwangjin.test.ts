/**
 * 광진구 보고서 프리셋(gwangjin): 머리 표(제목·날짜·담당), 바탕 없는 요지 상자, Ⅰ 장 제목 밑줄, ⇒ 결론 상자, ※ 참고 상자,
 * 표 머리 #F0F0F0·"우리 구" 줄 강조, 두 글자 □ 제목 띄움, ○ 아래 - 단계. 원고는 합성.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { buildOutline } from "../src/hwpx/outline.js"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"

const MD = `# ○○ 업무 자동화 시스템 구축 계획

2026\\. 10. 28.(수)

○○과장: ○○○☎000-0000 담당: ○○○☎0000

> 반복 집계 업무를 자동화하여 처리 시간을 줄이고자 함

## 추진 개요

□ 현황
○ 월별 집계 업무에 월 20시간 소요
- 최근 6개월 재작업 14건

⇒ 집계 업무 자동화로 처리 시간 단축 필요

> ※ 참고 사례 ○○구 도입 후 처리 시간 60% 단축

| 구 분 | 자체 개발 | 외부 구매 |
| --- | --- | --- |
| 비 용 | 비예산 | 3억원 |
| 우리 구 적합성 | 높음 | 보통 |
`

const files = async (buf: ArrayBuffer | Uint8Array) => {
  const zip = await JSZip.loadAsync(buf)
  return { sec: await zip.file("Contents/section0.xml")!.async("string"), header: await zip.file("Contents/header.xml")!.async("string") }
}

describe("광진구 보고서 프리셋 (gwangjin)", () => {
  it("머리 표·요지 상자·장 제목·결론·참고 상자·표 강조", async () => {
    const buf = await markdownToHwpx(MD, { gongmun: { preset: "광진구" } })
    const { sec, header } = await files(buf)
    for (const name of ["__kordoc_h1", "__kordoc_summary", "__kordoc_h2", "__kordoc_conclusion", "__kordoc_refbox"]) assert.ok(sec.includes(`name="${name}"`), name)
    // 날짜·담당은 머리 표 둘째 줄(본문 문단이 아님)
    // 날짜 안 빈칸은 붙는 빈칸(nbSpace)으로 나간다
    const dateAt = sec.search(/2026\.(?:<hp:nbSpace\/>| )10\.(?:<hp:nbSpace\/>| )28\.\(수\)/)
    assert.ok(dateAt > 0 && dateAt < sec.indexOf('name="__kordoc_summary"'))
    // 두 글자 □ 제목 띄움, 참고 상자는 ※ 로 시작
    assert.match(sec, /현 {4}황/)
    assert.match(sec, /<hp:t>※ 참고 사례/)
    // 표 머리 #F0F0F0, 우리 구 줄 #FFFAEB, 결론 상자 #FFFAEB, 참고 상자 #F2F2F2, 점선
    for (const c of ["#F0F0F0", "#FFFAEB", "#F2F2F2"]) assert.ok(header.includes(`faceColor="${c}"`), c)
    assert.match(header, /type="DOT" width="0.2 mm"/)
    // 여백 좌우 18mm(5102)·위아래 15mm(4252)
    assert.match(sec, /<hp:margin [^>]*left="5102"[^>]*right="5102"[^>]*top="4252"[^>]*bottom="4252"/)
    // 다시 읽기: - 는 ○ 아래 단계, 결론·참고 글이 남는다
    const r = await parse(buf as ArrayBuffer)
    assert.ok(r.success)
    assert.match(r.markdown, /⇒ 집계 업무 자동화로 처리 시간 단축 필요/)
    assert.match(r.markdown, /- 최근 6개월 재작업 14건/)
  })

  it("요지 상자는 바탕 없이 0.12mm 테두리, summary_fill 로 다른 프리셋도 바탕을 고른다", async () => {
    const summaryBf = async (opts: Record<string, unknown>) => {
      const { sec, header } = await files(await markdownToHwpx("# 제목\n\n> ○○를 추진하고자 함\n\n□ 개요\nㅇ 항목\n", { gongmun: opts as never }))
      const id = /<hp:tc name="__kordoc_summary"[^>]*borderFillIDRef="(\d+)"/.exec(sec.replace(/name="__kordoc_summary" header="0" hasMargin="0" protect="0" editable="1" dirty="0" /, 'name="__kordoc_summary" '))?.[1]
      return new RegExp(`<hh:borderFill id="${id}"[\\s\\S]*?</hh:borderFill>`).exec(header)![0]
    }
    const gj = await summaryBf({ preset: "광진구" })
    assert.ok(!/faceColor/.test(gj), gj)
    assert.match(gj, /width="0.12 mm"/)
    assert.match(await summaryBf({ preset: "보고서" }), /faceColor="#DFE6F7"/)
    assert.ok(!/faceColor/.test(await summaryBf({ preset: "보고서", summaryFill: "none" })))
    assert.match(await summaryBf({ preset: "보고서", summaryFill: "#fff7cc" }), /faceColor="#FFF7CC"/)
  })

  it("머리 표 둘째 줄: 날짜 칸은 표 폭의 약 18%, 담당은 장평 90(기호 포함 전 글자)·배분 정렬로 한 줄", async () => {
    const md = "# ○○ 시스템 구축 계획\n\n2026\\. 12. 4.(금)\n\n○○과장: ○○○☎000-0000 ○○팀장: ○○○☎0001 담당: ○○○☎0002\n\n> ○○를 추진하고자 함\n\n□ 개요\n○ 항목\n"
    const { sec, header } = await files(await markdownToHwpx(md, { gongmun: { preset: "광진구" } }))
    const h1 = sec.indexOf('name="__kordoc_h1"')
    const tbl = sec.slice(sec.lastIndexOf("<hp:tbl", h1), sec.indexOf("</hp:tbl>", h1))
    const widths = [...tbl.matchAll(/<hp:cellSz width="(\d+)" height="(\d+)"/g)].map((m) => [Number(m[1]), Number(m[2])])
    const [title, date, contact] = widths
    assert.ok(date[0] / title[0] > 0.16 && date[0] / title[0] < 0.2, `날짜 칸 ${date[0]} / ${title[0]}`)
    assert.equal(date[1], 1984)
    assert.equal(date[0] + contact[0], title[0])
    // 담당 칸 글자: 기호(○·☎) 슬롯까지 장평 90
    const cid = /<hp:run charPrIDRef="(\d+)"><hp:t>○○과장/.exec(tbl)![1]
    const cpr = new RegExp(`<hh:charPr id="${cid}"[\\s\\S]*?</hh:charPr>`).exec(header)![0]
    assert.match(cpr, /<hh:ratio hangul="90" latin="90" hanja="90" japanese="90" other="90" symbol="90" user="90"\/>/)
    const pid = /paraPrIDRef="(\d+)"[^>]*>(?:(?!<hp:p ).)*?○○과장/s.exec(tbl)![1]
    assert.match(new RegExp(`<hh:paraPr id="${pid}"[\\s\\S]*?</hh:paraPr>`).exec(header)![0], /horizontal="DISTRIBUTE"/)
  })

  it("두 글자 항목은 네 글자 폭: 「□ 현 황」「○ 기간:」「○ 대    상:」 → 현    황 · 기    간: · 대    상:", async () => {
    const md = "# 제목\n\n> ○○를 추진하고자 함\n\n□ 현 황\n○ 항목\n\n□ 추진개요\n○ 기간: 2027. 1.~6.\n○ 대    상: 전 부서\n○ 소요예산: 비예산\n"
    const { sec } = await files(await markdownToHwpx(md, { gongmun: { preset: "광진구" } }))
    assert.match(sec, /현 {4}황/)
    assert.match(sec, /기 {4}간: 2027/)
    assert.match(sec, /대 {4}상: 전 부서/)
    assert.match(sec, /소요예산: 비예산/)
    // 다른 프리셋은 그대로(한 칸으로 접힌 원고 글)
    const other = (await files(await markdownToHwpx(md, { gongmun: { preset: "보고서" } }))).sec
    assert.ok(!/기 {4}간/.test(other))
  })

  it("장 제목 상자 실측 치수: 번호칸 2940·사이 1131·높이 3297, 제목칸은 제목 길이에 맞춤", async () => {
    const md = "# 제목\n\n> ○○를 추진하고자 함\n\n## 검토 개요\n\n□ 추진배경\n○ 항목\n\n## 연차별 로드맵 및 추진체계\n\n□ 일정\n○ 항목\n"
    const { sec } = await files(await markdownToHwpx(md, { gongmun: { preset: "광진구" } }))
    const boxes = [...sec.matchAll(/<hp:tbl\b[^>]*rowCnt="1"[^>]*colCnt="3"[\s\S]*?<\/hp:tbl>/g)].map((m) => [...m[0].matchAll(/<hp:cellSz width="(\d+)" height="(\d+)"/g)].map((c) => [Number(c[1]), Number(c[2])]))
    assert.equal(boxes.length, 2)
    for (const b of boxes) assert.deepEqual([b[0][0], b[1][0], b[0][1]], [2940, 1131, 3297])
    assert.ok(boxes[1][2][0] > boxes[0][2][0], "긴 제목이 더 넓다")
    assert.ok(boxes[0][2][0] >= 12000 && boxes[0][2][0] < 18000, `짧은 제목칸 ${boxes[0][2][0]}`)
  })

  it("※ 줄의 띄어 쓴 「 – 」는 광진구에서 AI 줄표가 아니다(긴 줄표 —는 그대로 잡는다)", async () => {
    const { lintGongmunText } = await import("../src/hwpx/gongmun-lint.js")
    const { runLintSuite } = await import("../src/hwpx/lint-suite.js")
    const { builtinWriting } = await import("../src/hwpx/writing-builtin.js")
    const text = "□ 현황\n○ 항목\n> ※ 참고 사례 – 타 자치구 2곳 운영\n○ 결론 — 추진\n"
    const dash = (fs: { rule: string; match: string }[]) => fs.filter((f) => f.rule === "AI_EM_DASH").map((f) => f.match)
    assert.deepEqual(dash(lintGongmunText(text)), ["–", "—"])
    assert.deepEqual(dash(lintGongmunText(text, { refEnDash: true })), ["—"])
    assert.deepEqual(dash(runLintSuite(text, { preset: "gwangjin" }).findings), ["—"])
    assert.deepEqual(dash(runLintSuite(text, { writing: builtinWriting("광진구")!.profile }).findings), ["—"])
    assert.deepEqual(dash(runLintSuite(text, { preset: "report" }).findings), ["–", "—"])
    // ※ 줄이 아니거나 붙여 쓴 – 는 그대로 잡는다
    assert.deepEqual(dash(lintGongmunText("○ 가–나 비교\n※ 가–나\n", { refEnDash: true })), ["–", "–"])
  })

  it("시기 열이 있는 「추진계획(안)」 표는 「어떻게」 장이다(LOGIC_NO_HOW 아님)", async () => {
    const { lintLogicText } = await import("../src/hwpx/logic-lint.js")
    const base = "□ 현황\n○ 월 20시간 소요\n\n□ 추진개요\n○ 내용: 자동 집계\n\n□ 추진계획(안)\n"
    const withTable = base + "| 구 분 | 시 기 | 내 용 |\n| --- | --- | --- |\n| 시범 | 2027. 3. | 3개 부서 |\n\n□ 기대효과\n○ 집계 시간 86% 절감\n"
    const noTable = base + "○ 단계별 확대\n\n□ 기대효과\n○ 집계 시간 86% 절감\n"
    assert.ok(!lintLogicText(withTable).some((f) => f.rule === "LOGIC_NO_HOW"))
    assert.ok(lintLogicText(noTable).some((f) => f.rule === "LOGIC_NO_HOW"))
    // 머리 줄이 아니라 자료 줄에만 든 「기간제」는 일정 열이 아니다
    const dataOnly = base + "| 구 분 | 인 원 |\n| --- | --- |\n| 기간제 | 3명 |\n\n□ 기대효과\n○ 집계 시간 86% 절감\n"
    assert.ok(lintLogicText(dataOnly).some((f) => f.rule === "LOGIC_NO_HOW"))
  })

  it("내장 광진구 「검토」는 향후계획으로 맺어도 된다", async () => {
    const { lintWithProfile } = await import("../src/hwpx/writing-profile.js")
    const { builtinWriting } = await import("../src/hwpx/writing-builtin.js")
    const md = "# ○○ 도입 방향\n\n□ 추진배경\n○ 사용량 92%\n\n□ 방식 비교\n○ 1안·2안 비교\n\n□ 소요예산\n○ 24,000천원\n\n□ 향후계획\n○ 예산 반영 2026. 12월 중\n"
    const fs = lintWithProfile(md, builtinWriting("광진구")!.profile, { docType: "검토" })
    assert.ok(!fs.some((f) => f.rule === "WP_SECTION_LAST"), JSON.stringify(fs))
  })

  it("결론·참고 상자는 광진구 프리셋에서만: 다른 프리셋의 ⇒ 줄과 본문 인용은 그대로", () => {
    const blocks = parseMarkdownToBlocks("# 제목\n\n□ 개요\nㅇ 항목\n\n⇒ 결론 한 줄\n\n> ※ 참고 문구\n")
    const off = buildOutline(blocks, { gaejosik: true, consumeTitle: true, summaryFromQuote: true })
    assert.ok(!off.nodes.some((n) => n.kind === "callout"))
    const on = buildOutline(blocks, { gaejosik: true, consumeTitle: true, summaryFromQuote: true, callouts: true })
    assert.deepEqual(on.nodes.filter((n) => n.kind === "callout").map((n) => (n as { box: string }).box), ["conclusion", "ref"])
  })
})
