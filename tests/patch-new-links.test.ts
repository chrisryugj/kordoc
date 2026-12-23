/** 패치 편집본에 새로 적은 링크: HWPX 는 하이퍼링크 필드로, 만들지 못하면(HWP 5.x·글 일부에 강조가 든 링크) 글자로 남기고 알린다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { patchHwp, patchHwpx } from "../src/index.js"
import { LINK_AS_TEXT } from "../src/roundtrip/link-fields.js"
import { docOf, markdownOf } from "./fixtures/patch-doc.js"

const URL = "https://a.kr/x_y?p=1&q=2", LINK = `[누리집](${URL})`, HTML_LINK = LINK.replace("&", "&amp;")
const TEXT = "앞 문단\n\n가을 행사\n\n끝 문단"
const GFM = "| 구분 | 내용 |\n| --- | --- |\n| 일정 표 | 가을 행사 |"
const MERGED = '<table><tr><td colspan="2">구분 칸</td></tr><tr><td>일정 표</td><td>가을 행사</td></tr></table>'

async function patched(md: string, edit: (m: string) => string) {
  const src = await docOf("hwpx", md), r = await patchHwpx(src, edit(await markdownOf(src)))
  assert.ok(r.success && r.data, r.error)
  const xml = await (await JSZip.loadAsync(r.data)).file("Contents/section0.xml")!.async("string")
  const paths = [...xml.matchAll(/type="HYPERLINK"[\s\S]*?name="Path">([^<]*)</g)].map(m => m[1])
  assert.deepEqual([...xml.matchAll(/<hp:fieldBegin id="(\d+)"/g)].map(m => m[1]), [...xml.matchAll(/<hp:fieldEnd beginIDRef="(\d+)"/g)].map(m => m[1]))
  return { data: r.data, paths, markdown: await markdownOf(r.data), reasons: r.skipped.map(s => s.reason), applied: r.applied }
}

describe("patch: 새로 적은 링크", () => {
  const cases: [string, string, (m: string) => string][] = [
    ["문단 고치기", TEXT, m => m.replace("가을 행사", `가을 ${LINK} 행사`)],
    ["새 문단", TEXT, m => m.replace("가을 행사", `가을 행사\n\n새 문단 ${LINK}`)],
    ["GFM 칸", GFM, m => m.replace("가을 행사", `가을 행사 ${LINK}`)],
    ["GFM 새 행", GFM, m => `${m}\n| 새 행 | ${LINK} |`],
    ["병합 표 칸", MERGED, m => m.replace("가을 행사", `가을 행사 ${HTML_LINK}`)],
    ["병합 표 새 행", MERGED, m => m.replace("</table>", `<tr><td>새 행</td><td>${HTML_LINK}</td></tr>\n</table>`)],
  ]
  for (const [name, md, edit] of cases) it(`${name}: 하이퍼링크 필드로 넣고 편집본과 같게 읽힌다`, async () => {
    const got = await patched(md, edit)
    assert.deepEqual([got.paths, got.reasons], [["https://a.kr/x_y?p=1&amp;q=2"], []])
    assert.equal(got.markdown, edit(await markdownOf(await docOf("hwpx", md))).trim())
  })
  it("<a href> 로 적은 칸 링크도 필드로 넣는다", async () => {
    const got = await patched(MERGED, m => m.replace("가을 행사", `<a href="https://a.kr">누리집</a>`))
    assert.deepEqual([got.paths, got.reasons], [["https://a.kr"], []])
  })
  it("한 문단에 둘을 적으면 필드도 둘이고 앞뒤 글은 그대로다", async () => {
    const got = await patched(TEXT, m => m.replace("가을 행사", "[하나](https://a.kr), [둘](https://b.kr) 끝"))
    assert.deepEqual([got.paths, got.markdown.split("\n\n")[1]], [["https://a.kr", "https://b.kr"], "[하나](https://a.kr), [둘](https://b.kr) 끝"])
  })
  it("이미 있던 링크는 새 링크로 보지 않고, 이스케이프한 글자는 링크로 만들지 않는다", async () => {
    const got = await patched(`${TEXT}\n\n자료 ${LINK}`, m => m.replace("가을 행사", "겨울 행사"))
    assert.deepEqual([got.paths.length, got.reasons], [1, []])
    assert.deepEqual((await patched(TEXT, m => m.replace("가을 행사", "가을 \\[누리집\\](https://a.kr)"))).paths, [])
  })
  it("글 일부에 강조가 든 링크는 글자로 남기고 알린다", async () => {
    const got = await patched(TEXT, m => m.replace("가을 행사", "[누**리**집](https://a.kr)"))
    assert.deepEqual([got.paths, got.reasons], [[], [LINK_AS_TEXT]])
  })
  it("HWP 5.x 는 글자로 넣고 알린다. 들어가지 않은 편집에는 알리지 않는다", async () => {
    const run = async (md: string, edit: (m: string) => string) => {
      const src = await docOf("hwp", md), r = await patchHwp(src, edit(await markdownOf(src)))
      return r.skipped.filter(s => s.reason === LINK_AS_TEXT).map(s => [s.after, s.partial])
    }
    assert.deepEqual(await run(TEXT, m => m.replace("가을 행사", `가을 ${LINK}`)), [[LINK, true]])
    assert.deepEqual(await run(TEXT, m => m.replace("가을 행사", `가을 행사\n\n새 문단 ${LINK}`)), [])
  })
})
