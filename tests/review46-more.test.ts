/** 46차 리뷰: 공유 문자열 빠른 길 규칙 · MCP 긴 글 이어 읽기(char_offset) · 콘텐츠 컨트롤 깊은 중첩 · 쪽 정보 없는 DOCX 의 쪽 범위 알림 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { parse } from "../src/index.js"
import { makeDocx, makeXlsx, p } from "./review46-ooxml.js"
import { call, withRoot } from "./review46-mcp.js"

const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const sst = (items: string[]) => `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${items.length}">${items.join("")}</sst>`
const cells = (n: number) => `<row r="1">${Array.from({ length: n }, (_, i) => `<c r="${String.fromCharCode(65 + i)}1" t="s"><v>${i}</v></c>`).join("")}</row>`

test("공유 문자열: 기본·숫자 엔티티, 여러 run, 후리가나(rPh) 빼기, 빈 si, CDATA 가 있으면 DOM 길과 같은 값", async () => {
  const items = [
    "<si><t>A&amp;B &lt;1&gt; &#44032;&#xB098;</t></si>",
    "<si><r><t>가</t></r><r><rPr><b/></rPr><t xml:space=\"preserve\"> 나</t></r></si>",
    "<si><t>漢字</t><rPh sb=\"0\" eb=\"2\"><t>かんじ</t></rPh></si>",
    "<si/>",
    "<si><t>$5 값</t></si>",
  ]
  const fast = await parse(ab(await makeXlsx([{ name: "S", rows: cells(items.length) }], { sharedStrings: sst(items) })))
  // CDATA 가 든 파트는 DOM 길로 읽는다: 같은 칸들이 같은 글이어야 한다
  const slow = await parse(ab(await makeXlsx([{ name: "S", rows: cells(items.length + 1) }], { sharedStrings: sst([...items, "<si><t><![CDATA[끝]]></t></si>"]) })))
  assert.ok(fast.success && slow.success)
  assert.match(fast.markdown, /\| A&B <1> 가나 \| 가 나 \| 漢字 \| \\\$5 값 \|/)
  assert.doesNotMatch(fast.markdown, /かんじ/)
  assert.ok(slow.markdown.includes("| A&B <1> 가나 | 가 나 | 漢字 | \\$5 값 | 끝 |"))
})

test("MCP: 상한에서 잘린 긴 DOCX 는 char_offset 으로 끝까지 이어 읽는다", async () => {
  await withRoot(async root => {
    const f = join(root, "big.docx")
    const paras = Array.from({ length: 6000 }, (_, i) => p(`${i}번째 문단 `.repeat(6)))
    paras.push(p("맨끝에만있는글"))
    await writeFile(f, await makeDocx(paras.join("")))
    let r = await call("parse_document", { file_path: f })
    const seen = [r.text]
    for (let k = 0; k < 10 && !r.text.includes("맨끝에만있는글"); k++) {
      const m = /char_offset 을 (\d+) 로/.exec(r.text)
      assert.ok(m, "잘린 응답에 이어 읽을 자리가 없다")
      r = await call("parse_document", { file_path: f, char_offset: Number(m[1]) })
      seen.push(r.text)
    }
    assert.match(r.text, /맨끝에만있는글/)
    // 이어 읽은 조각 사이에 빠진 문단이 없다
    const nums = new Set(seen.join("\n").match(/\d+(?=번째 문단)/g))
    assert.equal(nums.size, 6000)
    const pages = await call("parse_pages", { file_path: f, pages: "2" })
    assert.match(pages.text, /쪽 정보 없음/)
  })
})

test("DOCX: 콘텐츠 컨트롤 3만 겹 안의 문단도 읽고, 쪽 정보 없는 문서에 쪽 범위를 주면 알린다", async () => {
  const n = 30_000
  const deep = await parse(ab(await makeDocx("<w:sdt><w:sdtContent>".repeat(n) + p("깊은글") + "</w:sdtContent></w:sdt>".repeat(n))))
  assert.ok(deep.success, deep.success ? "" : deep.error)
  assert.match(deep.markdown, /깊은글/)
  const r = await parse(ab(await makeDocx(p("첫 문단") + p("둘째 문단"))), { pages: "5" })
  assert.ok(r.success)
  assert.ok(r.warnings?.some(w => w.code === "PAGE_BOUNDARY_APPROXIMATE"))
})
