/**
 * HWPX 패치 무결성 검사 (checkPatchIntegrity) — 재파싱 검증이 놓치는 손상을 바이트·구조로 잡는다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { checkPatchIntegrity } from "../src/roundtrip/integrity.js"
import { patchZipEntries } from "../src/roundtrip/zip-patch.js"

const SECTION = "Contents/section0.xml"
const XML = `<hs:sec xmlns:hs="a" xmlns:hp="b"><hp:p id="1"><hp:run charPrIDRef="0"><hp:t>원래 글</hp:t></hp:run><hp:linesegarray><hp:lineseg vertpos="0"/></hp:linesegarray></hp:p></hs:sec>`

async function original(): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip", { compression: "STORE" })
  zip.file(SECTION, XML, { compression: "DEFLATE" })
  zip.file("BinData/image1.png", new Uint8Array([1, 2, 3, 4]), { compression: "STORE" })
  return zip.generateAsync({ type: "uint8array" })
}

const enc = (s: string) => new TextEncoder().encode(s)
const at = XML.indexOf("원래 글")
const textSplice = { start: at, end: at + 4, replacement: "고친 글" }
const sections = [{ name: SECTION, xml: XML, splices: [textSplice] }]

describe("checkPatchIntegrity", () => {
  it("글만 고치고 줄 레이아웃 캐시를 비운 정상 패치는 문제 없음", async () => {
    const orig = await original()
    const fixed = XML.replace("원래 글", "고친 글").replace(/<hp:linesegarray>.*?<\/hp:linesegarray>/, "")
    const replacements = new Map([[SECTION, enc(fixed)]])
    assert.deepEqual(checkPatchIntegrity(orig, patchZipEntries(orig, replacements), replacements, sections), [])
  })

  it("교체하지 않은 엔트리의 바이트가 바뀌면 잡는다", async () => {
    const orig = await original()
    const replacements = new Map([[SECTION, enc(XML.replace("원래 글", "고친 글"))]])
    const patched = patchZipEntries(orig, new Map([...replacements, ["BinData/image1.png", new Uint8Array([9, 9, 9, 9])]]))
    assert.match(checkPatchIntegrity(orig, patched, replacements, sections).join(), /교체하지 않은 엔트리의 바이트가 바뀜: BinData\/image1\.png/)
  })

  it("교체한 XML 이 깨졌으면 잡는다 (관대한 재파싱이 복구해 버리는 꼴)", async () => {
    const orig = await original()
    const replacements = new Map([[SECTION, enc(XML.replace("</hp:t>", ""))]])
    assert.match(checkPatchIntegrity(orig, patchZipEntries(orig, replacements), replacements, []).join(), /교체한 XML 이 올바르지 않음/)
  })

  // 글만 고친 섹션은 태그가 그대로이고 고친 글이 올바른 글자 데이터면 엄격 파싱(DOM)을 건너뛴다. 고친 글이 의심스러우면
  // 엄격 파싱으로 넘겨 예전과 같은 판정을 낸다 (섹션 정보 없이 늘 엄격 파싱하는 판정과 견준다)
  for (const [what, bad, flagged] of [
    ["맨 &", "고친 & 글", false], ["모르는 엔티티", "고친 &nbsp; 글", true], ["쓸 수 없는 글자", "고친 \u0001 글", false],
    ["쓸 수 없는 문자 참조", "고친 &#0; 글", true], ["CDATA 끝 표지", "고친 ]]> 글", false], ["올바른 엔티티", "고친 &amp; 글", false],
  ] as const) {
    it(`글만 고친 섹션의 고친 글 판정이 엄격 파싱과 같다: ${what}`, async () => {
      const orig = await original()
      const splice = { start: at, end: at + 4, replacement: bad }
      const fixed = XML.replace("원래 글", bad)
      const replacements = new Map([[SECTION, enc(fixed)]])
      const patched = patchZipEntries(orig, replacements)
      const fast = checkPatchIntegrity(orig, patched, replacements, [{ name: SECTION, xml: XML, splices: [splice] }])
      assert.deepEqual(fast, checkPatchIntegrity(orig, patched, replacements, []))
      assert.equal(/교체한 XML 이 올바르지 않음/.test(fast.join()), flagged)
    })
  }

  it("글만 고친 섹션의 엔티티·문자 참조·여러 곳 고침은 올바른 글로 본다", async () => {
    const orig = await original()
    const xml = XML.replace("원래 글", "원래 글 둘")
    const a = xml.indexOf("원래"), b = xml.indexOf("둘")
    const splices = [{ start: b, end: b + 1, replacement: "&amp;&#x41;&lt;" }, { start: a, end: a + 2, replacement: "고친" }]
    const fixed = xml.slice(0, a) + "고친" + xml.slice(a + 2, b) + "&amp;&#x41;&lt;" + xml.slice(b + 1)
    const z = new JSZip()
    z.file("mimetype", "application/hwp+zip", { compression: "STORE" })
    z.file(SECTION, xml, { compression: "DEFLATE" })
    const o = await z.generateAsync({ type: "uint8array" })
    const replacements = new Map([[SECTION, enc(fixed)]])
    assert.deepEqual(checkPatchIntegrity(o, patchZipEntries(o, replacements), replacements, [{ name: SECTION, xml, splices }]), [])
  })

  it("글만 고친 섹션에서 태그·속성이 바뀌면 잡는다", async () => {
    const orig = await original()
    const replacements = new Map([[SECTION, enc(XML.replace("원래 글", "고친 글").replace('charPrIDRef="0"', 'charPrIDRef="7"'))]])
    assert.match(checkPatchIntegrity(orig, patchZipEntries(orig, replacements), replacements, sections).join(), /글만 고친 섹션의 태그·속성이 바뀜/)
  })
})
