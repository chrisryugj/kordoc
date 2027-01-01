/**
 * 61차 리뷰: v5 공문서 글 보존·붙임·끝 표시.
 *  다. 붙임 둘째 줄을 들여 쓰지 않으면("붙임  1. …" 다음 줄 "2. …") 아웃라인이 그 줄을 본문 2. 항목으로 다시 읽어
 *      부호가 바뀌었다(기안문 "N.", 보고서 "□"). md-runs 는 붙임 블록 줄을 문단으로 지켰는데 아웃라인은 선행 공백만 봤다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { stripLawCodes } from "../src/hwpx/outline.js"

/** 최상위 문단 글(탭은 \t, 묶음 빈칸은 공백) */
async function paras(md: string, gongmun: Record<string, unknown> = { preset: "official" }): Promise<string[]> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { gongmun: gongmun as never }))
  const sec = await zip.file("Contents/section0.xml")!.async("string")
  return [...sec.matchAll(/<hp:p\b[^>]*>((?:(?!<hp:p\b)[\s\S])*?)<\/hp:p>/g)].map((m) => m[1]
    .replace(/<hp:secPr[\s\S]*?<\/hp:secPr>/g, "").replace(/<hp:ctrl>[\s\S]*?<\/hp:ctrl>/g, "")
    .replace(/<hp:tab\b[^>]*\/>/g, "\t").replace(/<hp:nbSpace\/>/g, " ").replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"))
}

test("가. 원고의 본문 끝 2타 끝. 이 그대로, 끝 표시를 더 붙이지 않는다", async () => {
  const out = await paras("# 제목\n\n- 첫 항목\n\n위와 같이 보고합니다.  끝.\n")
  assert.ok(out.some((p) => p.endsWith("보고합니다.  끝.")), out.filter((p) => p.includes("끝")).join(" / "))
  assert.equal(out.filter((p) => p.includes("끝.")).length, 1)
})

test("가. 끝 표시가 켜진 문서는 원고의 한 칸·세 칸 끝. 도 2타로", async () => {
  for (const md of ["# 제목\n\n- 첫 항목\n\n위와 같이 보고합니다. 끝.\n", "# 제목\n\n- 첫 항목\n\n위와 같이 보고합니다.   끝.\n", "# 제목\n\n- 첫 항목\n- 마지막 항목입니다.끝.\n"]) {
    const out = await paras(md)
    assert.equal(out.filter((p) => p.includes("끝.")).length, 1, out.join(" / "))
    assert.ok(out.some((p) => /\.  끝\.$/.test(p)), out.filter((p) => p.includes("끝")).join(" / "))
  }
  // 끝 표시를 켜지 않은 보고서는 원고 그대로(두 칸은 두 칸)
  const rep = await paras("# 제목\n\n> 보고하고자 함\n\n- 항목\n\n마칩니다.  끝.\n", { preset: "report" })
  assert.ok(rep.some((p) => p.endsWith("마칩니다.  끝.")), rep.filter((p) => p.includes("끝")).join(" / "))
})

test("나. 내부 식별자 지우기가 본문 글(마침표 앞 띄어쓰기·괄호 숫자)을 지우지 않는다", async () => {
  const out = (await paras("# 제목\n\n- 파일 확장자 .hwpx 와 도메인 .go.kr 사용\n- 참여 방법(12345) 안내, 업종(코드 56211) 표기\n- 불법(20260) 행위와 시행 규정(123456) 확인\n")).join("\n")
  assert.ok(out.includes("확장자 .hwpx 와 도메인 .go.kr"), "마침표 앞 공백 삭제")
  assert.ok(out.includes("방법(12345)"), "법 으로 끝나는 낱말 뒤 괄호 숫자 삭제")
  assert.ok(out.includes("업종(코드 56211)"), "(코드 …) 삭제")
  assert.ok(out.includes("불법(20260)") && out.includes("규정(123456)"), "두 글자 낱말 뒤 괄호 숫자 삭제")
})

test("나. 법령 코드·행정 코드·문장부호 앞 공백 정리는 그대로", () => {
  assert.equal(stripLawCodes("인공지능기본법(282791) 제2조, 같은 법 시행령 (288781) 제1조의2"), "인공지능기본법 제2조, 같은 법 시행령 제1조의2")
  assert.equal(stripLawCodes("「고독사 예방 및 관리에 관한 법률」(254853) 제13조 · 관한 법률(254853) · 민법(123456)"), "「고독사 예방 및 관리에 관한 법률」 제13조 · 관한 법률 · 민법")
  assert.equal(stripLawCodes("화양동(법정동코드 11215-10700) 표제부 , 집계 ."), "화양동 표제부, 집계.")
  assert.equal(stripLawCodes("값은 0 .5 이다"), "값은 0 .5 이다")
})

test("나. 문장에 쓴 이름·날짜는 내부 식별자로 지우지 않는다", () => {
  for (const s of [
    "모델 DT_ABC 를 함께 발주함", "장비 DT_1234 를 함께 발주함", "장비 DT_1234, DT_5678 을 발주함", "통계표 DT_1YL21161을 내려받아 정리", "DT_12 는 시제품",
    "개인정보 보호법(20260315) 개정", "주요 기능은 문서 검색, MCP 호출, 보고서 작성", "통계표 `DT_1YL21161`, 법 이름 `○○법(282791)`",
  ]) {
    const removed: string[] = []
    assert.equal(stripLawCodes(s, removed), s)
    assert.deepEqual(removed, [], s)
  }
})

test("나. 출처에 적은 통계표 번호를 지울 때 괄호 짝과 함께 든 글은 남기고, 지운 글을 알려 준다", () => {
  for (const [md, want, gone] of [
    ["출처: KOSIS 1인가구비율 DT_1YL21161", "출처: KOSIS 1인가구비율", ["DT_1YL21161"]],
    ["통계청(인구총조사, DT_1IN1502)", "통계청(인구총조사)", ["DT_1IN1502"]],
    ["인구총조사(DT_1IN1502, 2024년)", "인구총조사(2024년)", ["DT_1IN1502"]],
    ["주민등록인구(DT_1B04005) 기준", "주민등록인구 기준", ["(DT_1B04005)"]],
    ["인구 통계(DT_1B04005, DT_BA102) 기준", "인구 통계 기준", ["(DT_1B04005, DT_BA102)"]],
    ["출처: 통계청 DT_106N_03_0200045 (2025년), 통계 MCP 조회", "출처: 통계청 (2025년)", ["DT_106N_03_0200045", "통계 MCP 조회"]],
    ["민법(123456)과 화양동(법정동코드 11215-10700)", "민법과 화양동", ["(123456)", "(법정동코드 11215-10700)"]],
  ] as [string, string, string[]][]) {
    const removed: string[] = []
    assert.equal(stripLawCodes(md, removed), want)
    assert.deepEqual(removed, gone, md)
  }
})

test("나. 지운 식별자는 생성 경고 한 줄로 알린다. 붙임 줄은 지우지 않으므로 세지 않는다", async () => {
  const warningsOf = async (md: string, options: Parameters<typeof markdownToHwpx>[1]) => {
    const warnings: string[] = []
    await markdownToHwpx(md, { ...options, warnings })
    return warnings.filter((w) => w.includes("내부 식별자"))
  }
  const md = "# 제목\n\n- 도로교통법(282791) 개정\n- 출처: KOSIS DT_1YL21161\n\n붙임  민법(123456) 개정안 1부.\n"
  const template = new Uint8Array(await markdownToHwpx("# 견본\n\n□ 견본 항목\n\nㅇ 견본 세부\n", { gongmun: { preset: "서울방침" } }))
  for (const options of [{ gongmun: { preset: "report" } }, { gongmun: { preset: "official" } }, { template }] as Parameters<typeof markdownToHwpx>[1][]) {
    const found = await warningsOf(md, options)
    assert.equal(found.length, 1, JSON.stringify(found))
    assert.match(found[0], /2곳을 뺐습니다: "\(282791\)", "DT_1YL21161"\./)
    assert.deepEqual(await warningsOf("# 제목\n\n- 모델 DT_ABC 를 함께 발주함\n", options), [])
  }
})

test("라. 마지막 줄의 굵은 끝 표시(**끝.**)도 끝 표시로 보고 더 붙이지 않는다", async () => {
  for (const md of ["# 제목\n\n- 항목 하나\n- 마지막 항목입니다.  **끝.**\n", "# 제목\n\n- 항목 하나\n- **마지막 항목입니다. 끝.**\n", "# 제목\n\n- 항목 하나\n- 마지막 항목입니다. __끝.__\n"]) {
    const out = await paras(md)
    assert.equal(out.filter((p) => p.includes("끝.")).length, 1, out.join(" / "))
    assert.ok(out.some((p) => /\.  끝\.$/.test(p)), out.filter((p) => p.includes("끝")).join(" / "))
  }
})

test("마. 붙임 한 건이면 번호 없이(스펙 (d)), 전각 쌍점 붙임도 붙임 블록", async () => {
  const one = await paras("# 제목\n\n- 항목\n\n붙임: 1. 계획서 1부.\n")
  assert.ok(one.some((p) => p === "붙임  계획서 1부."), one.filter((p) => p.includes("계획서")).join(" / "))
  const fw = await paras("# 제목\n\n- 항목\n\n붙임：계획서 1부.\n")
  assert.ok(fw.some((p) => p === "붙임  계획서 1부."), fw.filter((p) => p.includes("계획서")).join(" / "))
  // 두 건이면 번호 그대로
  const two = await paras("# 제목\n\n- 항목\n\n붙임  1. 계획서 1부.\n      2. 예산서 1부.  끝.\n")
  assert.ok(two.includes("붙임  1. 계획서 1부.") && two.includes("      2. 예산서 1부.  끝."), two.join(" / "))
})

test("다. 들여 쓰지 않은 붙임 둘째 줄은 붙임 번호 그대로, 붙임 번호 자리에 맞춰 들인다", async () => {
  const md = "# 제목\n\n- 첫 항목\n- 둘째 항목\n- 셋째 항목\n\n붙임  1. 계획서 1부.\n2. 예산서 1부.\n"
  for (const preset of ["official", "report"]) {
    const out = await paras(md, { preset })
    const line = out.find((p) => p.includes("예산서 1부."))
    assert.equal(line, "      2. 예산서 1부.", `${preset}: ${JSON.stringify(line)}`)
    assert.ok(out.includes("붙임  1. 계획서 1부."), `${preset}: 붙임 머리`)
  }
})

test("다. 들여 쓴 붙임 둘째 줄은 원고 공백 그대로, 빈 줄 뒤 번호 목록은 본문", async () => {
  const out = await paras("# 제목\n\n- 항목\n- 항목 둘\n\n붙임  1. 계획서 1부.\n        2. 예산서 1부.\n\n1. 본문 첫째\n2. 본문 둘째\n")
  assert.ok(out.includes("        2. 예산서 1부."), out.filter((p) => p.includes("예산서")).join(" / "))
  assert.ok(out.some((p) => /^\d\.\t본문 첫째$/.test(p)), out.filter((p) => p.includes("본문")).join(" / "))
})
