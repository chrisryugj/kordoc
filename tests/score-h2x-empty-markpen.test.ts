/**
 * 글 기록이 없는 빈 문단의 형광펜 — 영역 태그 [0, 1) 종류 2 를 한글 저장본은 <hp:t><hp:markpenBegin/><hp:markpenEnd/></hp:t> 로 쓴다.
 * 종전에는 시작 표시를 문단 끝 너머(1 자리)에 두어 run 에서 빠지고 끝 표시만 남았다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { rec, paragraph, rangeTag, buildHwp, partsOf, corpusPair } from "./score-h2x-helpers.js"

/** 글 기록 없이 문단 끝만 있는 문단 + 영역 태그 */
function emptyParaWith(range: Buffer): Buffer {
  const header = Buffer.alloc(24)
  header.writeUInt32LE(1, 0)
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(1, 16)
  const seg = Buffer.alloc(36)
  seg.writeInt32LE(1000, 8)
  return Buffer.concat([rec(0x42, 0, header), rec(0x44, 1, Buffer.alloc(8)), rec(0x45, 1, seg), range])
}

describe("score-h2x 빈 문단 형광펜", () => {
  it("빈 문단의 형광펜 구간은 시작·끝 표시를 같은 hp:t 에 남긴다", async () => {
    const body = Buffer.concat([paragraph("앞 글"), emptyParaWith(rangeTag([0, 1, 2, 0xffffff])), paragraph("뒤 글")])
    const [section] = await partsOf(buildHwp(body), "Contents/section0.xml")
    assert.ok(section.includes('<hp:run charPrIDRef="0"><hp:t><hp:markpenBegin color="#FFFFFF"/><hp:markpenEnd/></hp:t></hp:run>'), section.slice(-1500))
  })

  it("코퍼스 짝(정책연구용역사업 보고서): 빈 문단 형광펜 표시 수가 한글 저장본과 같다", async t => {
    const pair = corpusPair("rhwp/정책연구용역사업 중간진도보고서(살아있는 간장 기증자의 의학적 선별기준 연구)")
    if (!pair) return t.skip("코퍼스 없음")
    const truth = await (await JSZip.loadAsync(pair.hwpx)).file("Contents/section0.xml")!.async("string")
    const [section] = await partsOf(pair.hwp, "Contents/section0.xml")
    const count = (x: string): number => x.split("<hp:markpenBegin").length - 1
    assert.equal(count(section), count(truth))
    assert.equal(section.split("<hp:markpenEnd/>").length, truth.split("<hp:markpenEnd/>").length)
  })
})
