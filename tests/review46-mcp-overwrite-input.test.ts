/**
 * 재현: 결과를 쓰는 MCP 도구 가운데 redact_document·generate_document(견본)·build_agency_pack·convert_to_hwpx 는 출력이
 * 입력과 같으면 거부하는데, patch_document·add_memo·place_seal·fill_form 은 거부하지 않고 입력 파일을 덮어쓴다.
 * (writeOutputFile 은 기존 파일을 truncate 뒤 다시 쓴다: 원본이 사라진다)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFile, readFile } from "node:fs/promises"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { markdownToHwpx } from "../src/index.js"
import { call, withRoot } from "./review46-mcp.js"

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex")
// 1x1 PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")

async function setup(root: string) {
  const src = join(root, "원본.hwpx")
  await writeFile(src, Buffer.from(await markdownToHwpx("# 제목\n\n본문 문장입니다.\n\n| 성명 |  |\n|---|---|\n| 서명 | (인) |\n")))
  await writeFile(join(root, "seal.png"), PNG)
  return { src, before: sha(await readFile(src)) }
}

test("대조: redact_document 는 출력=입력을 거부", async () => {
  await withRoot(async root => {
    const { src, before } = await setup(root)
    const r = await call("redact_document", { file_path: src, output_path: src })
    assert.ok(r.isError, r.text)
    assert.equal(sha(await readFile(src)), before)
  })
})

for (const [tool, args] of [
  ["patch_document", (src: string) => ({ file_path: src, edited_markdown: "# 제목\n\n고친 문장입니다.\n\n| 성명 |  |\n|---|---|\n| 서명 | (인) |\n", output_path: src })],
  ["add_memo", (src: string) => ({ file_path: src, anchor: "본문", text: "메모", output_path: src })],
  ["place_seal", (src: string, root: string) => ({ file_path: src, image_path: join(root, "seal.png"), output_path: src })],
  ["fill_form", (src: string) => ({ file_path: src, fields: { 성명: "홍길동" }, output_path: src })],
] as const) {
  test(`결함: ${tool} 가 출력=입력이면 원본을 덮어쓴다`, async () => {
    await withRoot(async root => {
      const { src, before } = await setup(root)
      const r = await call(tool, (args as any)(src, root))
      const after = sha(await readFile(src))
      assert.ok(r.isError && after === before, `${tool} 가 입력 파일을 덮어썼다`)
    })
  })
}
