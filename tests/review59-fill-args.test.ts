/**
 * 59차 리뷰: MCP fill_form 인자
 *  - fields 가 문자열 배열 값을 못 받았다(fields_file 은 반복 양식용 배열을 받는다). 스키마가 막아 반복 양식을 인자로 채울 수 없었다
 *  - file_path 와 template 을 같이 주면 template 을 쓰고 file_path 를 말없이 버렸다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { markdownToHwpx, parse } from "../src/index.js"
import { call, withRoot } from "./review46-mcp.js"

test("fill_form: fields 에 반복 양식용 문자열 배열 값을 받는다", async () => {
  await withRoot(async root => {
    const src = join(root, "rep.hwpx")
    writeFileSync(src, Buffer.from(await markdownToHwpx("| 성명 |  |\n|---|---|\n\n중간 본문\n\n| 성명 |  |\n|---|---|\n")))
    for (const output_format of ["hwpx-preserve", "markdown"] as const) {
      const out = join(root, output_format === "markdown" ? "out.md" : "out.hwpx")
      // 고치기 전: 스키마(z.record(string, string))가 배열 값을 거절(ZodError)
      const r = await call("fill_form", { file_path: src, fields: { 성명: ["홍길동", "김철수"] }, output_format, output_path: out })
      assert.ok(!r.isError, r.text)
      const reparsed = output_format === "markdown" ? undefined : await parse(out)
      const md = reparsed === undefined ? r.text : reparsed.success ? reparsed.markdown : ""
      assert.match(md, /홍길동/, output_format)
      assert.match(md, /김철수/, output_format)
    }
  })
})

test("fill_form: file_path 와 template 을 같이 주면 거절", async () => {
  await withRoot(async root => {
    const src = join(root, "form.hwpx")
    writeFileSync(src, Buffer.from(await markdownToHwpx("| 성명 |  |\n|---|---|\n")))
    const r = await call("fill_form", { file_path: src, template: "gian", fields: { 성명: "홍길동" }, output_format: "markdown" })
    // 고치기 전: 내장 기안문 서식을 채우고 file_path 는 버렸다
    assert.equal(r.isError, true, r.text)
    assert.match(r.text, /file_path 와 template 중 하나만/)
    const one = await call("fill_form", { file_path: src, fields: { 성명: "홍길동" }, output_format: "markdown" })
    assert.ok(!one.isError, one.text)
    assert.match(one.text, /홍길동/)
  })
})
