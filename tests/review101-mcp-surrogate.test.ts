// 101차: MCP 응답을 글자 수로 자르는 자리가 이모지·확장 한자(UTF-16 두 자리 글자) 한가운데면 반쪽이 JSON 에 "\ud83d" 로 나갔다.
// 파이썬 공식 MCP 클라이언트(pydantic)·러스트 클라이언트는 그런 JSON 을 읽지 못해 답을 통째로 버리고, 그 호출은 시간 상한까지 멈춘다
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { markdownToHwpx } from "../src/index.js"
import { capResponseText } from "../src/mcp.js"
import { withPasswordHints } from "../src/mcp/shared.js"
import { call, withRoot } from "./review46-mcp.js"

const wellFormed = (s: string) => (s as string & { isWellFormed(): boolean }).isWellFormed()

test("capResponseText: 두 자리 글자를 가르지 않고, 이어 읽을 자리도 자른 자리와 같다", () => {
  const text = "머리" + "😀".repeat(50)
  for (const max of [11, 12]) {
    const out = capResponseText(text, max, { from: 100, head: 2 })
    assert.ok(wellFormed(out), String(max))
    const shown = out.slice(0, out.indexOf("\n\n… ["))
    assert.equal(shown, "머리" + "😀".repeat(max === 11 ? 4 : 5))
    assert.match(out, new RegExp(`char_offset 을 ${100 + shown.length - 2} 로`))
  }
})

test("parse_document: 상한 자리에 이모지가 걸린 문서도 온전한 글로 답하고 끝까지 이어 읽힌다", async () => {
  await withRoot(async root => {
    for (const pre of ["", "가"]) {
      const f = join(root, `emoji${pre.length}.hwpx`)
      await writeFile(f, Buffer.from(await markdownToHwpx([pre + "시작", ...Array.from({ length: 220 }, () => "😀".repeat(500))].join("\n\n"))))
      let all = "", offset: number | undefined
      for (let n = 0; n < 5; n++) {
        const r = await call("parse_document", { file_path: f, ...(offset ? { char_offset: offset } : {}) })
        assert.ok(wellFormed(r.text), `${pre || "빈"} 머리, ${n + 1}번째 답에 반쪽 글자`)
        all += r.text
        const next = /char_offset 을 (\d+) 로/.exec(r.text)?.[1]
        if (!next) break
        offset = Number(next)
      }
      assert.equal(all.match(/😀/gu)?.length, 110_000, "빠지거나 겹친 글자")
    }
  })
})

test("도구 응답을 내보내는 곳: 다른 데서 남은 반쪽 글자는 U+FFFD 로 바꾼다", async () => {
  let answer: (() => Promise<{ content: { text: string }[] }>) | undefined
  const server = withPasswordHints({ tool: (...args: unknown[]) => { answer = args.at(-1) as typeof answer } } as never)
  server.tool("x", {}, async () => ({ content: [{ type: "text", text: "요약 \ud83d" }] }))
  assert.equal((await answer!()).content[0].text, "요약 \ufffd")
})

test("compare_documents·parse_chunks: 줄·청크를 자른 자리에도 반쪽 글자가 없다", async () => {
  await withRoot(async root => {
    const a = join(root, "a.hwpx"), b = join(root, "b.hwpx"), c = join(root, "c.hwpx")
    await writeFile(a, Buffer.from(await markdownToHwpx("가".repeat(199) + "𠮷田 이름이 든 문단")))
    await writeFile(b, Buffer.from(await markdownToHwpx("가".repeat(199) + "𠮷田 이름이 든 문단 고침")))
    assert.ok(wellFormed((await call("compare_documents", { file_path_a: a, file_path_b: b })).text))
    for (const pre of ["", "가"]) {
      await writeFile(c, Buffer.from(await markdownToHwpx(pre + "😀".repeat(150_000))))
      const chunk = JSON.parse((await call("parse_chunks", { file_path: c })).text).chunks[0] as { text: string; text_truncated?: boolean }
      assert.ok(chunk.text_truncated && wellFormed(chunk.text) && chunk.text.length > 190_000, String(chunk.text.length))
    }
  })
})
