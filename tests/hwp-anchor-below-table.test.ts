/**
 * HWP5 앵커 줄이 표 끝 아래(표가 끝나는 쪽)에 저장된 자리차지 표: 표는 앞 쪽 끝에서 시작해 넘어왔다.
 *
 * 한컴은 쪽을 넘은 표의 저장 높이(sz)에 첫 쪽 몫을 적는다. 그 몫이 앞 문단 끝에서 본문 바닥까지 차고, 앵커 줄이 표 끝 쪽에 있으면(앵커 줄이
 * 앞 문단보다 위로 되돌아가 새 쪽처럼 보인다) 표는 앵커 줄 쪽보다 앞 쪽에서 시작한다. 기대값은 한컴 인쇄 PDF(rhwp 저장소 pdf/)에서 잰 쪽이다.
 * 코퍼스(bench/corpus, gitignore) 문서가 없으면 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"

const corpus = (rel: string): string => fileURLToPath(new URL(`../bench/corpus/${rel}`, import.meta.url))

async function load(rel: string) {
  const r = await parse(readFileSync(corpus(rel)))
  assert.ok(r.success, rel)
  if (!r.success) throw new Error(rel)
  return r
}
type Doc = Awaited<ReturnType<typeof load>>
const pageOf = (r: Doc, text: string) => r.blocks.find(b => b.text === text)?.pageNumber

describe("앵커 줄이 표 끝 아래에 저장된 표는 앞 쪽 끝에서 시작한다", () => {
  // rhwp pr-1674 경력경쟁채용 공고(한컴 2020 PDF pr-1674-hwp-2020, 35쪽): 우대요건 고려사항 틀(3행, 저장 높이 41390)은 5쪽 빈 문단 끝 27633 에서
  // 시작해 7쪽까지. 앵커 줄 23949 는 7쪽 표 끝 아래라 앞 빈 문단 27153 보다 위로 되돌아갔다(같은 문서 HWPX 는 앵커 줄을 27633 에 둔다)
  const PR1674 = "rhwp/pr-1674.hwp"
  it("pr-1674: 우대요건 고려사항 틀 5~7쪽, 뒤 '경력' 요건 참고사항 틀 7쪽", { skip: !existsSync(corpus(PR1674)) }, async () => {
    const r = await load(PR1674)
    assert.equal(pageOf(r, "[우대요건 등 고려사항]"), 5)
    assert.equal(pageOf(r, "※ 동일 기간에 경력이 중복될 경우 유리한 경력 1개만 인정함"), 6)
    assert.equal(pageOf(r, "- (2016. 1. 1.이후) 직무분야와 관련된 표창(상훈)(건별 차등 우대)"), 7)
    assert.equal(pageOf(r, "[‘경력’요건 응시자 참고사항]"), 7)
  })

  // rhwp issue6718 양육수당 소급지원 검토(한컴 2020 PDF, 12쪽): 가정양육수당 틀 표(저장 높이 12113)는 6쪽 "3) 보건복지부" 문단 끝 54060 에서
  // 시작해 7쪽으로. 앵커 줄 37430 은 7쪽 표 끝 아래다(행 높이로 흘린 표 끝 34830 과 2600 차이라 표 끝 바로 아래 판정에 안 걸렸다)
  const I6718 = "rhwp/issue6718/27469-child-allowance-retroactive-support.hwp"
  it("issue6718: 가정양육수당 틀 6쪽, 안의 참고 상자 7쪽, 뒤 4) 아동수당법 7쪽", { skip: !existsSync(corpus(I6718)) }, async () => {
    const r = await load(I6718)
    const frame = r.blocks.find(b => b.table?.cells.some(row => row.some(c => c?.text.includes("출생아 소급지원"))))
    assert.equal(frame?.pageNumber, 6)
    const inner = frame?.table?.cells.flat().flatMap(c => c?.blocks ?? []) ?? []
    const box = inner.find(b => b.table?.cells[0]?.[0]?.text === "참고")
    assert.equal(box?.pageNumber, 7)
    // 표로 남는 틀도 칸 안 문단은 놓인 쪽: 6쪽 바닥 "ㅇ 대상" 문단까지 6쪽, "* 60일 기간산정의 예외" 부터 7쪽
    assert.equal(inner.find(b => (b.text ?? "").includes("대상：아동 출생 후 60일"))?.pageNumber, 6)
    assert.equal(inner.find(b => (b.text ?? "").includes("60일 기간산정의 예외"))?.pageNumber, 7)
    assert.equal(pageOf(r, "4) ｢아동수당법｣"), 7)
  })
})
