// 101차: generate --image-dir·MCP image_dir 가 마크다운 참조만 읽어, 병합 칸이 있는 표(kordoc 이 HTML 로 낸다)의 <img src> 그림은 "image" 글자로
// 바뀌고 경고도 없었다. 실문서 HWPX 15건을 md 로 뽑아 다시 만들면 6건에서 그림이 빠졌다(24개 가운데 19개인 문서 포함). 폴더를 아예 주지 않은 때도 말이 없었다
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import JSZip from "jszip"
import { imageRefUrls } from "../src/shared/image-ref.js"
import { call, withRoot } from "./review46-mcp.js"
import { budget } from "./time-budget.js"

const png = (n: number) => Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" + `0000000d4944415478da63f8ffff3f0005fe02fea7d6a4c90000000049454e44ae4260${(0x82 + n).toString(16)}`, "hex")
const MD = '# 제목\n\n![image](images/내%20문서/image_001.png)\n\n<table>\n<tr><td colspan="2">사진 <img src="images/내%20문서/image_002.png" alt="image"></td></tr>\n<tr><td>가</td><td>나</td></tr>\n</table>\n'

test("imageRefUrls: 마크다운 참조와 HTML 표의 <img src>, 닫히지 않은 태그가 많아도 빠르다", () => {
  assert.deepEqual(imageRefUrls(MD), ["images/내%20문서/image_001.png", "images/내%20문서/image_002.png"])
  assert.deepEqual(imageRefUrls(`<IMG alt='x' src='a&amp;b.png'/> <img alt="없음">`), ["a&b.png"])
  // 코드 속 예문은 그림이 아니다. HTML 표 칸의 백틱은 글자다
  assert.deepEqual(imageRefUrls("`![a](a.png)` \\![b](b.png) ![c](c`1.png) `x`\n\n```md\n![d](d.png)\n```\n\n```![e](e.png)``` ![f](f.png)\n<td>`<img src=\"g.png\">`</td>"), ["c`1.png", "f.png", "g.png"])
  assert.deepEqual(imageRefUrls("- 가\n\n      ```\n\n![h](h.png)"), ["h.png"])
  const t = performance.now()
  imageRefUrls("<img ".repeat(200_000))
  assert.ok(performance.now() - t < budget(1_000))
})

test("generate: 병합 표 칸의 그림도 넣고, 폴더를 주지 않으면 빠진 그림을 알린다 (CLI·MCP)", async () => {
  await withRoot(async root => {
    await mkdir(join(root, "images", "내 문서"), { recursive: true })
    for (const n of [1, 2]) await writeFile(join(root, "images", "내 문서", `image_00${n}.png`), png(n))
    const embedded = async (file: string) => {
      const zip = await JSZip.loadAsync(await readFile(file))
      const all = await Promise.all(Object.values(zip.files).filter(f => !f.dir && f.name.startsWith("BinData/")).map(f => f.async("nodebuffer")))
      return [1, 2].filter(n => all.some(b => b.equals(png(n))))
    }
    const out = join(root, "out.hwpx")
    const withDir = await call("generate_document", { markdown: MD, output_path: out, image_dir: root })
    assert.ok(!withDir.isError, withDir.text)
    assert.deepEqual(await embedded(out), [1, 2])
    assert.doesNotMatch(withDir.text, /넣지 않았습니다/)
    const without = await call("generate_document", { markdown: MD, output_path: out })
    assert.match(without.text, /그림 2개를 넣지 않았습니다\(images\/내%20문서\/image_001\.png …\)\. 넣으려면 image_dir/)

    await writeFile(join(root, "m.md"), MD)
    const cli = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "generate", join(root, "m.md"), "-o", join(root, "cli.hwpx"), "--plain", ...args], { encoding: "utf8", timeout: 60_000 })
    assert.match(cli().stderr, /그림 2개를 넣지 않았습니다.*--image-dir/)
    const r = cli("--image-dir", root)
    assert.equal(r.status, 0, r.stderr)
    assert.doesNotMatch(r.stderr, /넣지 않았습니다/)
    assert.deepEqual(await embedded(join(root, "cli.hwpx")), [1, 2])
  })
})
