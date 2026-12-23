/**
 * kordoc lint 가 문서를 읽는 parse 옵션: 쪽 수를 쓰는 견본 대비 검수(--pack·--writing)가 아니면 줄을 다시 짜지 않는다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { lintParseOptions } from "../src/cli/commands-generate.js"

describe("lint parse 옵션", () => {
  it("쪽 수를 쓰지 않으면 reflowPages: false, 쓰면 기본 경로", () => {
    assert.deepEqual(lintParseOptions("/tmp/a.hwpx", false), { filePath: "/tmp/a.hwpx", reflowPages: false })
    assert.deepEqual(lintParseOptions(undefined, false), { reflowPages: false })
    assert.deepEqual(lintParseOptions("/tmp/a.hwpx", true), { filePath: "/tmp/a.hwpx" })
    assert.deepEqual(lintParseOptions(undefined, true), {})
  })
})
