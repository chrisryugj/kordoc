/**
 * 59차 리뷰: MCP redact_document 인자
 *  - rules: [] 이면 아무것도 찾지 않고 "탐지 0건" 으로 끝났다(재검사도 빈 규칙이라 늘 0건). 빈 규칙은 거절(use_model 이면 인명·주소 규칙이 더해져 받는다)
 *  - mask_char "1"·"-" 처럼 라이브러리가 받지 않는 글자는 문서를 다 읽은 뒤 일반 Error 라 "문서 처리 중 오류가 발생했습니다" 로 끝났다.
 *    입력 검사에서 할 일을 적어 거절한다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { markdownToHwpx } from "../src/index.js"
import { call, withRoot } from "./review46-mcp.js"

const MD = "# 제목\n\n연락처 010-1234-5678 이메일 a@b.com"

test("redact_document: rules 가 빈 배열이면 거절", async () => {
  await withRoot(async root => {
    const src = join(root, "a.hwpx")
    writeFileSync(src, Buffer.from(await markdownToHwpx(MD)))
    const r = await call("redact_document", { file_path: src, rules: [], output_path: join(root, "o.hwpx") })
    // 고치기 전: "탐지: 0건 (없음)" 으로 성공
    assert.equal(r.isError, true, r.text)
    assert.match(r.text, /rules 가 비어 있어/)
    const dry = await call("redact_document", { file_path: src, rules: [], dry_run: true })
    assert.equal(dry.isError, true, dry.text)
    // 기본 규칙은 그대로
    const ok = await call("redact_document", { file_path: src, output_path: join(root, "o.hwpx") })
    assert.ok(!ok.isError, ok.text)
    assert.match(ok.text, /탐지: 4건/)
  })
})

test("redact_document: 받지 않는 mask_char 는 할 일을 적어 거절", async () => {
  await withRoot(async root => {
    const src = join(root, "a.hwpx")
    writeFileSync(src, Buffer.from(await markdownToHwpx(MD)))
    for (const mask_char of ["1", "-", "x", " ", "@"]) {
      const out = join(root, "o.hwpx")
      const r = await call("redact_document", { file_path: src, mask_char, output_path: out })
      // 고치기 전: "마스킹 실패: 문서 처리 중 오류가 발생했습니다"
      assert.equal(r.isError, true, r.text)
      assert.doesNotMatch(r.text, /문서 처리 중 오류/)
      assert.match(r.text, /mask_char .* 는 쓸 수 없습니다.*보이는 1글자를 주세요/, JSON.stringify(mask_char))
      assert.equal(existsSync(out), false)
    }
    for (const mask_char of ["*", "■"]) {
      const r = await call("redact_document", { file_path: src, mask_char, dry_run: true })
      assert.ok(!r.isError, r.text)
      assert.match(r.text, new RegExp(`010-\\${mask_char === "*" ? "*" : mask_char}{4}-5678`))
    }
  })
})
