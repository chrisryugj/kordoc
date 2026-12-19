/**
 * 렌더 표 쪽 계획: 칸 안 표의 칸 끝 줄 하나만 캐시가 다음 쪽에 저장했고(끝 줄만 되돌림) 표가 이 쪽에 다 들어도 남는 자리가 그 줄 몫보다 작으면
 * 그 줄만 다음 쪽으로 가른다. 바깥 표는 아래 여백 안에서 끝나도 그 행 칸 틀을 다음 쪽까지 잇는다.
 *
 * rhwp issue6111 56345 규제영향분석서 HWP(한컴 2020 PDF 21쪽): "근거설명" 칸 안 1행 표 칸 글 네 줄 가운데 끝 줄 "수는 없음" 만 21쪽, 앞 세 줄은
 * 20쪽. 가르지 않으면 20쪽 바닥 밖까지 그려 20쪽이었다.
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

describe("렌더: 칸 안 표의 끝 줄만 캐시가 다음 쪽에 저장했으면 그 줄만 옮긴다", () => {
  const doc = corpus("rhwp/issue6111/56345_regulatory_impact_analysis.hwp")
  it("56345 HWP: 21쪽, \"수는 없음\" 만 21쪽", { skip: !existsSync(doc) }, async () => {
    const laid = await layoutDocument(readFileSync(doc))
    const texts = laid.scene.pages.map(p => [...(laid.pageSvg(p.page) ?? "").matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map(m => decode(m[1])).join("").replace(/\s+/g, ""))
    const pageOf = (s: string) => texts.findIndex(t => t.includes(s)) + 1
    assert.deepEqual([texts.length, pageOf("기업집단의주주등이"), pageOf("전체의효율성과"), pageOf("수는없음")], [21, 20, 20, 21])
  })
  // 칸 안 표가 그냥 쪽을 넘는 것(끝 줄만 되돌린 칸 없음)으로는 바깥 표를 가르지 않는다
  const doc2 = corpus("rhwp/76076_regulatory_analysis.hwp")
  it("76076 HWP(한컴 2020 PDF 82쪽): 3행 비교 표를 품은 칸 표는 가르지 않고 82쪽", { skip: !existsSync(doc2) }, async () => {
    const laid = await layoutDocument(readFileSync(doc2))
    assert.equal(laid.scene.pages.length, 82)
  })
})
