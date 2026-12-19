/**
 * 렌더 표 쪽 계획: 저장 높이의 두 배 넘게 키운 행이 본문 바닥에 걸리면 표가 아래 여백 안에서 끝나도 가른다(parse 흐름 flowTableRows splitGrown 과
 * 같은 판정, 두 배 조건은 렌더·parse 공통 근거로 좁힌다).
 *
 * rhwp issue1891 86712 규제영향분석서 HWPX(한컴 PDF 64쪽): 바깥 7행 칸 나눔 표 마지막 행(칸 저장 높이 446, 칸 안 중첩 표로 42428)이 본문 바닥에
 * 걸려도 표 바닥(80291)이 아래 여백 안이라 가르지 않아, 25쪽 표 아래선이 본문 바닥 785.2pt 밑 802.9pt 에 그려졌다. PDF 는 "- 주민대표단은
 * 구성 승인 시점부터…" 를 26쪽에 찍었다. 다시 짠(저장 줄 없는) 칸 글로 자란 행만 본다. 조금(1.11배) 자란 행은 한컴도 아래 여백에 둔다(rhwp
 * issue6854 70833 HWP, PDF 18쪽).
 *
 * 코퍼스(bench/corpus, gitignore) 문서가 없으면 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { layoutDocument } from "../src/index.js"

const corpus = (p: string) => fileURLToPath(new URL(`../bench/corpus/${p}`, import.meta.url))
const decode = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&")
const pageOf = async (doc: string, head: string): Promise<[number, number]> => {
  const laid = await layoutDocument(readFileSync(doc))
  const k = laid.scene.pages.findIndex(p => [...(laid.pageSvg(p.page) ?? "").matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map(m => decode(m[1])).join("").replace(/\s+/g, "").includes(head.replace(/\s+/g, "")))
  return [laid.scene.pages.length, k + 1]
}

describe("렌더: 두 배 넘게 키운 행이 본문 바닥에 걸리면 아래 여백 안이라도 가른다", () => {
  const x86712 = corpus("rhwp/issue1891/86712_regulatory_analysis.hwpx")
  it("86712 HWPX: \"- 주민대표단은 구성 승인 시점부터\" 는 26쪽", { skip: !existsSync(x86712) }, async () => {
    assert.deepEqual(await pageOf(x86712, "주민대표단은 구성 승인 시점부터"), [64, 26])
  })
  const h70833 = corpus("rhwp/issue6854/70833-electrical-safety-rule-regulatory-analysis.hwp")
  it("70833 HWP(조금 자란 행): 18쪽 그대로", { skip: !existsSync(h70833) }, async () => {
    assert.equal((await pageOf(h70833, "규제영향분석서"))[0], 18)
  })
})
