// 102차: 건너뛴 항목의 before·after 는 80자 요약인데 그림 주소와 각주 글은 그대로 실었다. 그림을 data: 주소로 바꾼 편집은 항목 하나가 수십만 자가 되어
// MCP patch_document 가 응답 상한에 맞추다 목록을 통째로 비웠고(사유와 코드가 빈 답), CLI 는 그 주소를 화면에 다 찍었다
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { hwpxToHwp, markdownToHwpx, parse, patchHwp, patchHwpx } from "../src/index.js"
import { encodePng } from "../src/image/transcode.js"
import { call, withRoot } from "./review46-mcp.js"

const DATA_URI = `data:image/png;base64,${"A".repeat(300_000)}`

test("patch: 건너뛴 항목의 앞뒤 글은 80자 요약이고, 응답은 사유와 코드를 늘 싣는다", () => withRoot(async dir => {
  const note = "각주 글 ".repeat(100).trim()
  const hwpx = new Uint8Array(await markdownToHwpx(`# 제목\n\n![image](a.png)\n\n본문[^1]\n\n[^1]: ${note}`, { images: { "a.png": encodePng(1, 1, new Uint8Array([9, 0, 0, 255])) } }))
  for (const [original, patch] of [[hwpx, patchHwpx], [new Uint8Array(await hwpxToHwp(hwpx)), patchHwp]] as const) {
    const source = await parse(original, { layoutTables: "keep" })
    assert.ok(source.success)
    const edited = source.markdown.replace("image_001.png", DATA_URI).replace(/ ?\(주: [^\n]*\)/, "")
    assert.ok(!edited.includes("(주:") && edited.includes(DATA_URI))
    const { skipped } = await patch(original, edited)
    for (const code of ["FOOTNOTE_MARK", "IMAGE_SWAP_NO_FILE"]) assert.ok(skipped.some(s => s.reasonCode === code), code)
    for (const s of skipped) for (const text of [s.before, s.after]) assert.ok((text?.length ?? 0) <= 80, `${s.reasonCode} ${text?.length}자`)
    assert.match(skipped.find(s => s.reasonCode === "IMAGE_SWAP_NO_FILE")!.after!, /^!\[image\]\(data:image\/png;base64,A+\.\.\.$/)
  }
  writeFileSync(join(dir, "원본.hwpx"), hwpx)
  const source = await parse(hwpx, { layoutTables: "keep" })
  assert.ok(source.success)
  const reply = await call("patch_document", { file_path: join(dir, "원본.hwpx"), edited_markdown: source.markdown.replace("image_001.png", DATA_URI), output_path: join(dir, "결과.hwpx") })
  assert.match(reply.text, /미적용·부분 적용 1건:\n {2}- 그림 교체: .+ — !\[image\]\(data:/)
  assert.match(reply.text, /\n사유 코드\(위 차례\): IMAGE_SWAP_NO_FILE\n/)
  assert.ok(reply.text.length < 2_000)
}))
