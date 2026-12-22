/**
 * 확인(통과 기대): MCP 쓰기 도구의 출력 경로 방어: 심볼릭 링크 끝·KORDOC_ROOT 밖·숨김 폴더·에이전트 지침 파일 이름·
 * 링크 조상 디렉터리를 거부한다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFile, symlink, mkdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { markdownToHwpx } from "../src/index.js"
import { call, withRoot } from "./review46-mcp.js"
import { NO_SYMLINK } from "./symlink.js"

test("출력 경로 방어", async () => {
  await withRoot(async root => {
    const src = join(root, "a.hwpx")
    await writeFile(src, Buffer.from(await markdownToHwpx("# 제목\n\n본문 문장입니다.\n")))
    const outside = join(root, "..", `outside-${Date.now()}`)
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, "victim.hwpx"), "keep")
    if (!NO_SYMLINK) {
      await symlink(join(outside, "victim.hwpx"), join(root, "link.hwpx"))
      await symlink(outside, join(root, "linkdir"))
    }
    const cases: Record<string, string> = {
      ...(!NO_SYMLINK && { "링크 끝": join(root, "link.hwpx"), "링크 조상": join(root, "linkdir", "new", "x.hwpx") }),
      "루트 밖": join(outside, "y.hwpx"),
      "숨김 폴더": join(root, ".claude", "x.hwpx"),
    }
    for (const [name, out] of Object.entries(cases)) {
      const r = await call("add_memo", { file_path: src, anchor: "본문", text: "메모", output_path: out })
      assert.ok(r.isError, name)
    }
    const md = await call("fill_form", { file_path: src, fields: { 성명: "x" }, output_format: "markdown", output_path: join(root, "CLAUDE.md") })
    assert.ok(md.isError)
    assert.equal(await readFile(join(outside, "victim.hwpx"), "utf-8"), "keep")
  })
})
