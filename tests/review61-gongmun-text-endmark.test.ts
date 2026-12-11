/**
 * 61차 리뷰: v5 공문서 글 보존·붙임·끝 표시.
 *  다. 붙임 둘째 줄을 들여 쓰지 않으면("붙임  1. …" 다음 줄 "2. …") 아웃라인이 그 줄을 본문 2. 항목으로 다시 읽어
 *      부호가 바뀌었다(기안문 "N.", 보고서 "□"). md-runs 는 붙임 블록 줄을 문단으로 지켰는데 아웃라인은 선행 공백만 봤다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"

/** 최상위 문단 글(탭은 \t, 묶음 빈칸은 공백) */
async function paras(md: string, gongmun: Record<string, unknown> = { preset: "official" }): Promise<string[]> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { gongmun: gongmun as never }))
  const sec = await zip.file("Contents/section0.xml")!.async("string")
  return [...sec.matchAll(/<hp:p\b[^>]*>((?:(?!<hp:p\b)[\s\S])*?)<\/hp:p>/g)].map((m) => m[1]
    .replace(/<hp:secPr[\s\S]*?<\/hp:secPr>/g, "").replace(/<hp:ctrl>[\s\S]*?<\/hp:ctrl>/g, "")
    .replace(/<hp:tab\b[^>]*\/>/g, "\t").replace(/<hp:nbSpace\/>/g, " ").replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"))
}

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
