// 101차: patch_document 의 미적용 목록이 응답 상한(200,000자)을 넘으면 그 뒤의 사유 코드·경고·대체본 경로가 잘려, 편집 내용을 다 담은 대체본이
// 만들어졌는데도 받는 쪽은 알 수 없었다. 안내도 이 도구에 없는 쪽 범위(parse_pages)를 가리켰다
import { test } from "node:test"
import assert from "node:assert/strict"
import { patchReply } from "../src/mcp/tools-form.js"

const skip = (i: number) => ({ reason: "블록 추가: 앞 원문 블록을 못 찾아 미지원", reasonCode: "BLOCK_ADD_UNSUPPORTED" as const, after: `새로 넣은 문단 ${i} ${"글 ".repeat(40)}` })
const reply = (n: number) => patchReply({ head: ["✓ 0개 변경 적용"], skipped: Array.from({ length: n }, (_, i) => skip(i)), tail: ["경고 하나", "대체본(편집 내용 전부 반영) → /x/out.rewrite.hwpx"] })

test("미적용이 많아 상한을 넘으면 목록만 줄이고 대체본·경고는 남긴다", () => {
  const text = reply(5_000)
  assert.ok(text.length <= 200_000, String(text.length))
  assert.match(text, /대체본\(편집 내용 전부 반영\) → \/x\/out\.rewrite\.hwpx$/)
  assert.match(text, /경고 하나/)
  assert.match(text, /미적용·부분 적용 5000건/)
  const shown = text.match(/^ {2}- /gm)!.length
  assert.match(text, new RegExp(`… 외 ${(5_000 - shown).toLocaleString()}건`))
  assert.equal(/^사유 코드\(위 차례\): (.*)$/m.exec(text)![1].split(", ").length, shown, "사유 코드는 보인 줄과 같은 수")
})

test("상한 안이면 종전 응답 그대로", () => {
  const text = reply(2)
  assert.equal(text, [
    "✓ 0개 변경 적용", "미적용·부분 적용 2건:",
    `  - 블록 추가: 앞 원문 블록을 못 찾아 미지원 — 새로 넣은 문단 0 ${"글 ".repeat(40)}`,
    `  - 블록 추가: 앞 원문 블록을 못 찾아 미지원 — 새로 넣은 문단 1 ${"글 ".repeat(40)}`,
    "사유 코드(위 차례): BLOCK_ADD_UNSUPPORTED, BLOCK_ADD_UNSUPPORTED",
    "경고 하나", "대체본(편집 내용 전부 반영) → /x/out.rewrite.hwpx",
  ].join("\n"))
})
