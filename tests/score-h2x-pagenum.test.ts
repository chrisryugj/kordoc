/**
 * 한 문단에 똑같은 쪽 번호 위치 컨트롤이 여럿이면 한글 저장본은 기록 수대로 모두 쓴다.
 * 코퍼스에서 이런 문단이 든 한글 저장 짝은 2건(컨트롤 2개·3개)이고 둘 다 하나도 빼지 않았다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { partsOf, corpusPair } from "./score-h2x-helpers.js"

const PAIRS = [
  "korea-kr-pairs/156782489_(방역정책국-구제역방역과) 인천광역시 강화군 소재 소(牛) 농장 예찰 검사에서 구제역 확진(9.19. 배포 시)",
  "korea-kr-pairs2/156775878_2025년 건설업조사 결과(잠정) (공사실적 부문) 보도자료",
]

describe("score-h2x 쪽 번호 위치 중복", () => {
  for (const rel of PAIRS) {
    it(`코퍼스 짝 ${rel.slice(0, 30)}: 쪽 번호 위치 수가 한글 저장본과 같다`, async t => {
      const pair = corpusPair(rel)
      if (!pair) return t.skip("코퍼스 없음")
      const count = (x: string): number => x.split("<hp:pageNum ").length - 1
      const truth = await (await JSZip.loadAsync(pair.hwpx)).file("Contents/section0.xml")!.async("string")
      const [section] = await partsOf(pair.hwp, "Contents/section0.xml")
      assert.ok(count(truth) >= 2)
      assert.equal(count(section), count(truth))
    })
  }
})
