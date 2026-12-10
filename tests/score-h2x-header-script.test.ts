/**
 * 본문 스크립트가 빈 문서의 머리 스크립트 — 한글 2014(9.x) 이하가 저장한 HWP 는 머리 스크립트만 HWPX 에 옮긴다
 * (Scripts/headerScripts.js, 매니페스트 headersc 하나). 한글 2022·2024 가 저장한 같은 꼴 문서 13건은 둘 다 옮기지 않는다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { hwpToHwpx } from "../src/index.js"
import { corpusPair } from "./score-h2x-helpers.js"

const scriptsOf = async (data: Uint8Array | Buffer): Promise<string[]> => {
  const z = await JSZip.loadAsync(data)
  return Object.keys(z.files).filter(n => n.startsWith("Scripts/") && !z.files[n].dir).sort()
}

describe("score-h2x 머리 스크립트", () => {
  it("코퍼스 짝(한글 2014 저장, 본문 스크립트 빔): 머리 스크립트만 옮긴다", async t => {
    const pair = corpusPair("rhwp/issue2020/(250813)")
    if (!pair) return t.skip("코퍼스 없음")
    const out = await hwpToHwpx(pair.hwp)
    assert.deepEqual(await scriptsOf(out), await scriptsOf(pair.hwpx))
    assert.deepEqual(await scriptsOf(out), ["Scripts/headerScripts.js"])
    const zip = await JSZip.loadAsync(out)
    const truth = await JSZip.loadAsync(pair.hwpx)
    assert.equal(Buffer.from(await zip.file("Scripts/headerScripts.js")!.async("uint8array")).toString("hex"),
      Buffer.from(await truth.file("Scripts/headerScripts.js")!.async("uint8array")).toString("hex"))
    const hpf = await zip.file("Contents/content.hpf")!.async("string")
    assert.ok(hpf.includes('<opf:item id="headersc" href="Scripts/headerScripts.js"'))
    assert.ok(!hpf.includes("sourcesc"))
  })

  it("코퍼스 짝(한글 2022 저장, 본문 스크립트 빔): 스크립트를 옮기지 않는다", async t => {
    const pair = corpusPair("korea-kr-pairs/156782750_")
    if (!pair) return t.skip("코퍼스 없음")
    assert.deepEqual(await scriptsOf(await hwpToHwpx(pair.hwp)), [])
    assert.deepEqual(await scriptsOf(pair.hwpx), [])
  })
})
