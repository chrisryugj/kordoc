/**
 * 개체 컨트롤 바로 아래 매개변수 묶음(CTRL_DATA, 개체 요소 앞) — 한글 저장본은 개체 요소 끝에 hp:parameterset 으로 쓴다.
 * 묶음 안 묶음은 hp:listParam, 문자열은 hp:stringParam(원문 그대로, \: 도 풀지 않는다). 개체 요소 아래 같은 묶음은 href 만 된다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { partsOf, corpusPair } from "./score-h2x-helpers.js"

const PAIRS = [
  "korea-kr/156765951_",
  "korea-kr-pairs2/156775690_",
  "rhwp/table-vpos-01.",
]
const PS = /<hp:parameterset[\s\S]*?<\/hp:parameterset>/g

describe("score-h2x 개체 매개변수 묶음", () => {
  for (const rel of PAIRS) {
    it(`코퍼스 짝 ${rel.slice(0, 28)}: 개체 매개변수 묶음이 한글 저장본과 같다`, async t => {
      const pair = corpusPair(rel)
      if (!pair) return t.skip("코퍼스 없음")
      const truth = await (await JSZip.loadAsync(pair.hwpx)).file("Contents/section0.xml")!.async("string")
      const [section] = await partsOf(pair.hwp, "Contents/section0.xml")
      assert.deepEqual(section.match(PS) ?? [], truth.match(PS) ?? [])
    })
  }

  it("묶음 꼴: 0x21b 안 0x26f 묶음의 문자열 0x265", async t => {
    const pair = corpusPair(PAIRS[0])
    if (!pair) return t.skip("코퍼스 없음")
    const [section] = await partsOf(pair.hwp, "Contents/section0.xml")
    assert.ok(section.includes('</hp:shapeComment><hp:parameterset cnt="1" name="539"><hp:listParam cnt="1" name="623">'
      + '<hp:stringParam name="613">http\\://www.korea.kr;1;0;0;</hp:stringParam></hp:listParam></hp:parameterset></hp:pic>'))
  })
})
