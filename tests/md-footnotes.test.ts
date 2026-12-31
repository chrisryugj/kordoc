/** 원고의 각주 "[^1]" (src/shared/md-footnotes.ts): HWPX 는 각주 개체, HTML·PDF 는 문서 끝의 주석 목록 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, renderHtml } from "../src/index.js"
import { extractFootnoteDefs } from "../src/shared/md-footnotes.js"

const body = (md: string): string => /<body>([\s\S]*)<\/body>/.exec(renderHtml(md))![1].trim()
const defs = (md: string): Record<string, string> => Object.fromEntries(extractFootnoteDefs(md, false).defs)

test("정의에 들여 쓴 다음 줄까지 한 각주로 모은다", () => {
  assert.deepEqual(defs("[^1]: 첫 줄\n  이어지는 줄\n\n    둘째 문단\n\n본문"), { 1: "첫 줄 이어지는 줄 둘째 문단" })
  assert.deepEqual(extractFootnoteDefs("가[^1]\n[^1]: 글\n나", false).md, "가[^1]\n나")
  assert.deepEqual(defs("[^가]: 하나\n[^나]: 둘"), { 가: "하나", 나: "둘" })
  // 코드 안의 줄은 정의가 아니고, 같은 이름의 둘째 정의는 본문에 남는다
  assert.deepEqual(defs("```\n[^1]: 코드\n```"), {})
  assert.equal(extractFootnoteDefs("[^1]: 가\n[^1]: 나", false).md, "[^1]: 나")
})

test("HTML: 번호 순서로 문서 끝에 모으고 서로 오간다", () => {
  assert.equal(body("늘었다[^b]. 다시[^b] 쓴다[^a].\n\n[^a]: **굵게** <script>x</script>\n[^b]: https://a.kr"),
    '<p>늘었다<sup id="ref1"><a class="note" href="#note1">1)</a></sup>. 다시<sup><a class="note" href="#note1">1)</a></sup> 쓴다<sup id="ref2"><a class="note" href="#note2">2)</a></sup>.</p>\n' +
    '<section class="notes">\n<p id="note1"><a class="note" href="#ref1">1)</a> <a href="https://a.kr">https://a.kr</a></p>\n' +
    '<p id="note2"><a class="note" href="#ref2">2)</a> <strong>굵게</strong> &lt;script&gt;x&lt;/script&gt;</p>\n</section>')
})

test("HTML: 코드·이스케이프·정의 없는 표시는 글자이고, HTML 표 칸의 표시도 읽는다", () => {
  const html = body("`[^1]` \\[^1] [^없음]\n\n<table><tr><td>칸[^1]</td></tr></table>\n\n[^1]: 주석")
  assert.match(html, /^<p><code>\[\^1\]<\/code> \[\^1\] \[\^없음\]<\/p>/)
  assert.match(html, /<td>칸<sup id="ref1"><a class="note" href="#note1">1\)<\/a><\/sup><\/td>/)
})

test("HTML: 표시가 없는 정의도 목록에 적고, 제목 태그에는 번호를 넣지 않으며, 각주가 없으면 출력이 그대로다", () => {
  assert.match(body("본문\n\n[^1]: 떠 있는 주석"), /<p id="note1">1\) 떠 있는 주석<\/p>/)
  assert.match(renderHtml("# 계획[^1]\n\n[^1]: 주석"), /<title>계획<\/title>/)
  assert.ok(!renderHtml("본문").includes("note"))
})

test("HWPX: 여러 줄 정의가 각주 하나로 들어가고, 표시가 없는 각주는 알린다", async () => {
  const warnings: string[] = []
  const xml = await (await JSZip.loadAsync(await markdownToHwpx("가[^1] 나[^1]\n\n[^1]: 첫 줄\n  둘째 줄\n[^2]: 남는 주석", { warnings }))).file("Contents/section0.xml")!.async("string")
  assert.equal(xml.match(/<hp:footNote /g)?.length, 2)
  assert.match(xml, /첫 줄 둘째 줄/)
  assert.deepEqual(warnings, ["각주 1개는 본문에 표시가 없어 넣지 않았습니다: [^2]"])
  for (const preset of ["official", "gaejosik"] as const) {
    const w: string[] = []
    await markdownToHwpx("# 제목\n\n본문[^1]\n\n[^1]: 주석 **굵게** \\* `코드`", { gongmun: { preset }, warnings: w })
    assert.ok(!w.some(x => x.startsWith("각주")), w.join())
  }
})
