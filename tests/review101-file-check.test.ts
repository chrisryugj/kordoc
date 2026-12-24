/** 101차: 온전함 검사기(tests/helpers/hwpx-check·hwp5-check)가 망가진 파일을 실제로 잡는지. 이 도구가 놓치면 다른 시험의 「문제 없음」 이 뜻이 없다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { checkHwpx, newIssues } from "./helpers/hwpx-check.js"
import { checkHwp } from "./helpers/hwp5-check.js"
import { docOf } from "./fixtures/patch-doc.js"

const MD = "# 제목\n\n본문[^1]과 [링크](https://a.kr)\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |\n\n![그림](a.png)\n\n[^1]: 각주"
const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
const base = async (): Promise<Uint8Array> => new Uint8Array(await markdownToHwpx(MD, { images: { "a.png": png } }))

/** 항목 하나를 고쳐 다시 묶는다 */
async function broken(edits: Record<string, ((x: string) => string) | null>, order?: string[]): Promise<string[]> {
  const zip = await JSZip.loadAsync(await base()), out = new JSZip()
  for (const n of order ?? Object.keys(zip.files)) {
    if (zip.files[n].dir || edits[n] === null) continue
    const data = await zip.file(n)!.async("uint8array")
    out.file(n, edits[n] ? Buffer.from(edits[n]!(Buffer.from(data).toString("utf8")), "utf8") : data, { compression: n === "mimetype" ? "STORE" : "DEFLATE" })
  }
  return [...new Set(checkHwpx(await out.generateAsync({ type: "uint8array" })).map(i => i.code))]
}
const S = "Contents/section0.xml", H = "Contents/header.xml", M = "Contents/content.hpf"

describe("HWPX 검사기", () => {
  it("만든 문서는 문제가 없다", async () => assert.deepEqual(checkHwpx(await base()), []))
  const cases: Array<[string, Record<string, ((x: string) => string) | null>]> = [
    ["zip-", {}],
    ["missing", { "version.xml": null }],
    ["manifest-missing", { "BinData/a.png": null }],
    ["unlisted", { [M]: x => x.replace(/<opf:item id="a"[^>]*>/, "") }],
    ["bin-ref", { [M]: x => x.replace(/<opf:item id="a"[^>]*>/, "") }],
    ["manifest-dup", { [M]: x => x.replace('id="section0"', 'id="header"') }],
    ["sec-count", { [H]: x => x.replace('secCnt="1"', 'secCnt="2"') }],
    ["head-count", { [H]: x => x.replace(/<hh:charProperties itemCnt="\d+"/, '<hh:charProperties itemCnt="3"') }],
    ["head-dup", { [H]: x => x.replace('<hh:paraPr id="3"', '<hh:paraPr id="2"') }],
    ["head-ref", { [H]: x => x.replace(/hangul="1" latin/, 'hangul="99" latin') }],
    ["ref", { [S]: x => x.replace('charPrIDRef="0"', 'charPrIDRef="777"') }],
    ["tbl-rows", { [S]: x => x.replace('rowCnt="2"', 'rowCnt="3"') }],
    ["tbl-hole", { [S]: x => x.replace('colCnt="2"', 'colCnt="3"') }],
    ["tbl-overlap", { [S]: x => x.replace('colAddr="1" rowAddr="0"', 'colAddr="0" rowAddr="0"') }],
    ["tbl-out", { [S]: x => x.replace('<hp:cellSpan colSpan="1" rowSpan="1"/>', '<hp:cellSpan colSpan="9" rowSpan="1"/>') }],
    ["cell-size", { [S]: x => x.replace(/<hp:cellSz width="(\d+)"/, '<hp:cellSz width="$1.5"') }],
    ["field-open", { [S]: x => x.replace(/<hp:ctrl><hp:fieldEnd[^>]*><\/hp:ctrl>/, "") }],
    ["field-end", { [S]: x => x.replace(/<hp:ctrl><hp:fieldBegin[\s\S]*?<\/hp:fieldBegin><\/hp:ctrl>/, "") }],
    ["list-empty", { [S]: x => x.replace(/(<hp:subList\b[^>]*>)<hp:p\b(?:(?!<\/hp:subList>)[\s\S])*(<\/hp:subList>)/, "$1$2") }],
    ["p-norun", { [S]: x => x.replace("</hs:sec>", '<hp:p paraPrIDRef="0" styleIDRef="0"></hp:p></hs:sec>') }],
    ["obj-dup", { [S]: x => x.replace(/(<hp:tbl\b[\s\S]*?<\/hp:tbl>)/, "$1$1") }],
    ["secpr-none", { [S]: x => x.replace(/<hp:secPr\b[\s\S]*?<\/hp:secPr>/, "") }],
    ["xml-close", { [S]: x => x.replace("</hp:run>", "</hp:p>") }],
    ["xml-text", { [S]: x => x.replace("본문", "본문 & 글") }],
    ["xml-char", { [S]: x => x.replace("본문", "본문\u0001") }],
    ["xml-ns", { [S]: x => x.replace(/ xmlns:hc="[^"]*"/g, "") }],
  ]
  for (const [code, edits] of cases.slice(1)) it(code, async () => assert.ok((await broken(edits)).includes(code), `${code} 를 못 잡음: ${await broken(edits)}`))
  it("mimetype 이 첫 항목이 아님", async () => assert.ok((await broken({}, ["version.xml", "mimetype", "META-INF/container.xml", M, "BinData/a.png", H, S, "Preview/PrvText.txt"])).includes("mimetype-first")))
  it("압축 바이트가 상함", async () => {
    const buf = Buffer.from(await base()), at = buf.indexOf("Contents/section0.xml") + 60
    buf[at] ^= 0xff
    assert.ok(checkHwpx(buf).some(i => i.code.startsWith("zip-")))
  })
  it("원본에도 있던 문제는 새 문제로 세지 않는다", () => {
    const a = [{ code: "ref", at: "x" }, { code: "ref", at: "x" }]
    assert.deepEqual(newIssues(a, [...a, { code: "ref", at: "x" }, { code: "ref", at: "y" }]), [{ code: "ref", at: "x" }, { code: "ref", at: "y" }])
  })
})

describe("HWP5 검사기", () => {
  it("만든 문서는 문제가 없고, 상한 바이트를 잡는다", async () => {
    const hwp = Buffer.from(await docOf("hwp", "# 제목\n\n본문 글\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |"))
    assert.deepEqual(checkHwp(hwp), [])
    // FAT 첫 섹터를 상하게 하면 사슬이 끊기거나 겹친다
    const bad = Buffer.from(hwp), fat = 512 + bad.readUInt32LE(76) * 512
    bad.writeUInt32LE(5, fat + 4 * 3)
    assert.ok(checkHwp(bad).length > 0)
  })
})
