/** 마크다운 → HWPX: 표 구분 줄의 열 정렬(":-:"·"--:")이 칸 문단 정렬로 들어간다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"

async function build(md: string, options?: Parameters<typeof markdownToHwpx>[1]) {
  const hwpx = await markdownToHwpx(md, options)
  const zip = await JSZip.loadAsync(hwpx)
  const header = await zip.file("Contents/header.xml")!.async("string")
  const section = await zip.file("Contents/section0.xml")!.async("string")
  const aligns = new Map([...header.matchAll(/<hh:paraPr id="(\d+)"[\s\S]*?<hh:align horizontal="([A-Z]+)"/g)].map(m => [m[1], m[2]]))
  const cells = [...section.matchAll(/<hp:tc [\s\S]*?<\/hp:tc>/g)].map(m => [...m[0].matchAll(/<hp:p paraPrIDRef="(\d+)"/g)].map(p => aligns.get(p[1])).join("+"))
  return { hwpx, header, section, cells }
}

const TABLE = (sep: string) => `| 이름 | 구분 | 금액 |\n${sep}\n| 가 | 나 | 1,000 |`

describe("표 열 정렬", () => {
  it("머리 행과 본문 행 모두 열의 정렬을 따른다", async () => {
    const row = ["JUSTIFY", "CENTER", "RIGHT"]
    assert.deepEqual((await build(TABLE("| --- | :-: | --: |"))).cells, [...row, ...row])
    assert.deepEqual((await build(TABLE("|:---|:---:|---:|"))).cells, [...row, ...row])
  })

  it("칸 안 줄바꿈마다, 모자란 칸도 같은 정렬이다", async () => {
    assert.deepEqual((await build("| 가 | 나 |\n|---|--:|\n| 1 | 2<br>3 |\n| 4 |")).cells, ["JUSTIFY", "RIGHT", "JUSTIFY", "RIGHT+RIGHT", "JUSTIFY", "RIGHT"])
  })

  it("정렬을 적지 않은 문서는 문단 모양이 늘지 않는다", async () => {
    for (const sep of ["|---|---|---|", "|:--|:--|:--|"]) {
      const r = await build(TABLE(sep))
      assert.match(r.header, /<hh:paraProperties itemCnt="8">/)
      assert.deepEqual(new Set(r.cells), new Set(["JUSTIFY"]))
    }
    assert.match((await build(TABLE("|---|---|--:|"))).header, /<hh:paraProperties itemCnt="10">/)
  })

  it("공문서 모드는 종전처럼 열 내용이 정렬을 정한다", async () => {
    for (const preset of ["report", "gaejosik", "press"] as const) {
      const gongmun = { preset, date: "2026. 12. 29." }
      const a = await build(TABLE("|---|---|---|"), { gongmun }), b = await build(TABLE("|--:|:-:|--:|"), { gongmun })
      assert.equal(b.section, a.section)
      assert.equal(b.header, a.header)
    }
  })

  it("다시 읽은 표의 글은 정렬과 상관없이 같다", async () => {
    const [a, b] = [await parse((await build(TABLE("|---|---|---|"))).hwpx), await parse((await build(TABLE("|:-:|:-:|--:|"))).hwpx)]
    assert.ok(a.success && b.success)
    assert.equal(b.markdown, a.markdown)
  })
})
