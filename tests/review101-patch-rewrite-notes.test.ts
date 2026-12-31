// 101차: patch 의 대체본(<출력>.rewrite.hwpx)은 원본을 견본으로 새로 쓰면 본문과 표의 그림이 빠지는데, CLI 와 MCP 는 엔진 경고를 버리고
// "편집 내용 전부 반영" 이라고 알렸다. 표에 열 하나를 더한 실문서 20건 모두에서 그림이 빠졌다(24개 → 0개 등)
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { rewriteEdited, rewriteNotes } from "../src/roundtrip/rewrite-fallback.js"
import { call, withRoot } from "./review46-mcp.js"

const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
const TABLE = "| 구분 | 값 |\n| --- | --- |\n| 가 | 1 |"
const PICTURES = '![그림](a.png)\n\n<table><tr><td colspan="2"><img src="a.png"></td></tr><tr><td>칸</td><td><img src="a.png"></td></tr></table>'

test("patch: 대체본에서 빠진 그림을 알리고, 빠진 것이 없을 때만 전부 반영이라고 한다", () => withRoot(async dir => {
  const [hwpx, md, out, rewrite] = ["원본.hwpx", "편집.md", "결과.hwpx", "결과.rewrite.hwpx"].map(name => join(dir, name))
  const run = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "patch", hwpx, md, "-o", out, ...args], { encoding: "utf8", timeout: 60_000 })
  const prepare = async (body: string) => {
    const original = new Uint8Array(await markdownToHwpx(`# 제목\n\n첫 문단\n\n${body}\n\n끝 문단`, { images: { "a.png": PNG } }))
    const source = await parse(original.slice().buffer, { layoutTables: "keep" })
    assert.ok(source.success)
    // 열을 더한 편집은 제자리에 반영하지 못해 대체본이 나온다
    const edited = source.markdown.replace(/^\| 구분 .*\|\n\|.*\|\n\| 가 .*\|$/m, "| 구분 | 값 | 비고 |\n| --- | --- | --- |\n| 가 | 1 | 더한 열 |")
    assert.ok(edited.includes("더한 열"), source.markdown)
    writeFileSync(hwpx, original)
    writeFileSync(md, edited)
    return { original, edited }
  }
  const pictures = async (path: string) => {
    const again = await parse(new Uint8Array(readFileSync(path)).buffer)
    assert.ok(again.success)
    return (again.markdown.match(/image_\d+\.png/g) ?? []).length
  }

  const { original, edited } = await prepare(`${PICTURES}\n\n${TABLE}`)
  const aboutPictures = (warnings: string[]) => warnings.filter(w => w.includes("그림"))
  const lost = "대체본: 그림 3개 가운데 3개가 들어 있지 않습니다(새로 쓴 문서에는 본문과 표의 그림을 옮기지 않음)"
  const shown = run()
  assert.equal(shown.status, 2, shown.stderr)
  assert.deepEqual([await pictures(out), await pictures(rewrite)], [3, 0], "전제: 제자리 수정본에는 그림이 있고 대체본에는 없다")
  assert.ok(!shown.stderr.includes("전부 반영"), shown.stderr)
  assert.ok(shown.stderr.includes(`[kordoc] ⚠️ ${lost}\n`), shown.stderr)
  const json = JSON.parse(run("--json").stdout)
  assert.equal(json.rewrite, rewrite)
  assert.deepEqual(aboutPictures(json.warnings), [lost])
  const reply = await call("patch_document", { file_path: hwpx, edited_markdown: edited, output_path: join(dir, "mcp.hwpx") })
  assert.ok(reply.text.includes(`⚠️ ${lost}\n`) && !reply.text.includes("전부 반영"), reply.text)
  // 견본으로 못 쓰는 원본은 기본 서식으로 쓰고 그림 자리만 비워 둔다
  const plain = await rewriteEdited(original.slice(0, 100), true, edited, true)
  assert.equal(plain?.how, "plain")
  assert.deepEqual(rewriteNotes(plain).notes, [lost])
  const inline = await rewriteEdited(original.slice(0, 100), true, `![그림](data:image/png;base64,${Buffer.from(PNG).toString("base64")})\n\n![그림](a.png)`, true)
  assert.deepEqual(rewriteNotes(inline).notes, [lost.replace("3개 가운데 3개", "2개 가운데 1개")], "글에 든 data: 그림은 들어간다")
  assert.equal(rewriteNotes({ how: "patch", warnings: ["미리보기 그림은 그대로"] }).what, "편집 내용 전부 반영", "제자리에 반영한 대체본은 편집이 다 들어갔는지 확인한 판")

  await prepare(TABLE)
  const clean = run()
  assert.equal(clean.status, 2, clean.stderr)
  assert.ok(clean.stderr.includes("대체본(편집 내용 전부 반영, 원본 서식 견본)") && !clean.stderr.includes("⚠️ 대체본"), clean.stderr)
  assert.ok(!JSON.stringify(JSON.parse(run("--json").stdout).warnings ?? []).includes("대체본"))

  // 틀 표가 있는 문서를 기본 출력으로 뽑아 틀 안 줄을 지우면 어느 칸을 고칠지 몰라 제자리 수정은 실패하고 대체본만 나온다
  const zip = await JSZip.loadAsync(await markdownToHwpx("# 제목\n\n![그림](a.png)\n\n<table><tr><td>가. 첫째<br>나. 둘째</td></tr></table>\n\n끝 문단", { images: { "a.png": PNG } }))
  const section = await zip.file("Contents/section0.xml")!.async("string")
  zip.file("Contents/section0.xml", section.replace(/(<hp:t(?:bl|c)\b[^>]*\bborderFillIDRef=")2"/g, '$11"'))
  const framed = await zip.generateAsync({ type: "uint8array" }), visual = await parse(framed.slice().buffer)
  assert.ok(visual.success)
  writeFileSync(hwpx, framed)
  writeFileSync(md, visual.markdown.replace(/나\. 둘째\n*/, ""))
  const failed = run("--json"), report = JSON.parse(failed.stdout)
  assert.deepEqual([failed.status, report.success, report.rewrite], [2, false, rewrite], failed.stdout)
  assert.deepEqual(aboutPictures(report.warnings), [lost.replace("3개 가운데 3개", "1개 가운데 1개")])
}))
