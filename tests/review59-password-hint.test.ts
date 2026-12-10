/**
 * 59차 리뷰: 암호 문서 오류가 모든 MCP 도구에서 "password 옵션에 열기 암호를 지정하세요" 였는데, password 인자가 있는 도구는
 * parse_document·render_document·convert_to_hwpx 셋뿐이다. 다른 도구는 없는 인자를 주고 같은 오류를 되풀이했다.
 * password 인자가 있는 도구는 그 인자로, 없는 도구는 암호를 해제한 사본이나 password 를 받는 읽기 도구로 안내한다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { copyFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { call, withRoot } from "./review46-mcp.js"

const FIX = (name: string) => fileURLToPath(new URL(`./fixtures/password/${name}`, import.meta.url))

test("암호 문서: password 인자가 있는 도구는 그 인자로 안내한다", async () => {
  await withRoot(async root => {
    const hwpx = join(root, "a.hwpx"), hwp3 = join(root, "b.hwp")
    copyFileSync(FIX("HWP5-password-123456.hwpx"), hwpx)
    copyFileSync(FIX("HWP3-password-123456.hwp"), hwp3)
    for (const [tool, args] of [
      ["parse_document", { file_path: hwpx }],
      ["parse_document", { file_path: hwp3 }],
      ["convert_to_hwpx", { file_path: hwp3, output_path: join(root, "c.hwpx") }],
    ] as const) {
      const r = await call(tool, args)
      assert.equal(r.isError, true, `${tool}: ${r.text}`)
      assert.match(r.text, /password 인자에 열기 암호를 넣어 다시 호출하세요/, `${tool}: ${r.text}`)
    }
    // 암호를 주면 열린다
    const ok = await call("parse_document", { file_path: hwpx, password: "123456" })
    assert.ok(!ok.isError, ok.text)
  })
})

test("암호 문서: password 인자가 없는 도구는 없는 인자를 시키지 않는다", async () => {
  await withRoot(async root => {
    const hwpx = join(root, "a.hwpx"), png = join(root, "s.png")
    copyFileSync(FIX("HWP5-password-123456.hwpx"), hwpx)
    writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
    for (const [tool, args] of [
      ["parse_pages", { file_path: hwpx, pages: "1" }],
      ["parse_form", { file_path: hwpx }],
      ["parse_table", { file_path: hwpx, table_index: 0 }],
      ["compare_documents", { file_path_a: hwpx, file_path_b: hwpx }],
      ["add_memo", { file_path: hwpx, anchor: "가", text: "메모", output_path: join(root, "m.hwpx") }],
      ["patch_document", { file_path: hwpx, edited_markdown: "본문", output_path: join(root, "p.hwpx") }],
      ["fill_form", { file_path: hwpx, fields: { 성명: "홍길동" }, output_path: join(root, "f.hwpx") }],
      ["place_seal", { file_path: hwpx, image_path: png, output_path: join(root, "s.hwpx") }],
      ["redact_document", { file_path: hwpx, dry_run: true }],
      ["fill_form", { file_path: hwpx, fields: { 성명: "홍길동" }, output_format: "markdown" }],
      ["lint_document", { file_path: hwpx }],
    ] as const) {
      const r = await call(tool, args)
      assert.equal(r.isError, true, `${tool}: ${r.text}`)
      // 고치기 전: "password 옵션에 열기 암호를 지정하세요." (이 도구에는 password 인자가 없다)
      assert.doesNotMatch(r.text, /password 옵션에 열기 암호를 지정하세요/, `${tool}: ${r.text}`)
      assert.match(r.text, new RegExp(`${tool} 은\\(는\\) 열기 암호를 받지 않습니다.*parse_document·render_document 의 password 인자`), `${tool}: ${r.text}`)
    }
  })
})
