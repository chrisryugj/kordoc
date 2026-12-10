/**
 * 글자 스타일(영역 태그 종류 1)이 문단 끝(CR) 바로 앞에서 끝나고 CR 이 같은 run 이면 한글 저장본은 CR 자리에 스타일 없는 빈 글
 * 마디를 둔다: <hp:t charStyleIDRef="6">(나)</hp:t><hp:t/>. CR 이 다른 글자 모양이면(따로 빈 run) 그대로다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { paragraph, rangeTag, buildHwp, partsOf, corpusPair } from "./score-h2x-helpers.js"

describe("score-h2x 문단 끝 앞에서 끝나는 글자 스타일", () => {
  it("스타일이 CR 바로 앞까지면 같은 run 끝에 빈 hp:t 를 둔다", async () => {
    const body = Buffer.concat([paragraph("(나)"), rangeTag([0, 3, 1, 6]), paragraph("뒤 글")])
    const [section] = await partsOf(buildHwp(body), "Contents/section0.xml")
    assert.ok(section.includes('<hp:run charPrIDRef="0"><hp:t charStyleIDRef="6">(나)</hp:t><hp:t/></hp:run>'), section.slice(-1200))
  })

  it("스타일이 CR 앞에서 끝나지 않으면 빈 hp:t 를 두지 않는다", async () => {
    const body = Buffer.concat([paragraph("(나) 글"), rangeTag([0, 3, 1, 6])])
    const [section] = await partsOf(buildHwp(body), "Contents/section0.xml")
    assert.ok(section.includes('<hp:t charStyleIDRef="6">(나)</hp:t><hp:t> 글</hp:t></hp:run>'), section.slice(-1200))
  })

  it("코퍼스 짝(온새미로 본교재): 스타일 글 뒤 빈 hp:t 수가 한글 저장본과 같다", async t => {
    const pair = corpusPair("rhwp/[2027] 온새미로 1 본교재")
    if (!pair) return t.skip("코퍼스 없음")
    const truth = await JSZip.loadAsync(pair.hwpx)
    const names = Object.keys(truth.files).filter(n => /^Contents\/section\d+\.xml$/.test(n))
    const mine = await partsOf(pair.hwp, ...names)
    const re = /<hp:t charStyleIDRef="\d+">[^<]*<\/hp:t><hp:t\/><\/hp:run>/g
    let want = 0, got = 0
    for (let i = 0; i < names.length; i++) {
      want += ((await truth.file(names[i])!.async("string")).match(re) ?? []).length
      got += (mine[i].match(re) ?? []).length
    }
    assert.ok(want > 0)
    assert.equal(got, want)
  })
})
