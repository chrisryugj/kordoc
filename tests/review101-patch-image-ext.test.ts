// 101차: patch 는 편집본의 image_002.png 를 원본 추출의 이름(원본 그림이 BMP 면 image_002.bmp)으로 맞춘 뒤 새 그림을 읽는다. 다른 문서에서 kordoc 으로
// 뽑은 그림(이름이 늘 image_NNN)으로 바꾸면, 파일이 있는데도 "새 그림 파일을 읽지 못함" 으로 건너뛰었다
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { markdownToHwpx, parse, patchHwpx } from "../src/index.js"
import { patchImageLoader } from "../src/shared/generate-images.js"
import { call, withRoot } from "./review46-mcp.js"

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
/** 1×1 24비트 BMP */
const BMP = Buffer.from("424d3a0000000000000036000000280000000100000001000000010018000000000004000000000000000000000000000000000000000000ff00", "hex")

test("patch: 원본 그림과 형식이 다른 image_002.png 로 바꿔도 그 파일을 읽는다", () => withRoot(async dir => {
  mkdirSync(join(dir, "images", "B"), { recursive: true })
  for (const n of [2, 3]) writeFileSync(join(dir, "images", "B", `image_00${n}.png`), PNG)
  const load = async (asked: string, ...urls: string[]) => {
    const data = await patchImageLoader(urls.map(url => `![image](${url})`).join("\n\n"), dir)(asked)
    return data && Buffer.from(data)
  }
  assert.deepEqual(await load("images/B/image_002.bmp", "images/B/image_002.png"), PNG)
  assert.equal(await load("images/B/image_003.bmp", "images/B/image_003.jpg"), undefined, "적힌 .jpg 가 없으면 다른 그림(.png)으로 대신하지 않는다")
  writeFileSync(join(dir, "images", "B", "image_002.bmp"), BMP)
  assert.deepEqual(await load("images/B/image_002.bmp", "images/B/image_002.png"), PNG, "두 형식이 다 있으면 적힌 쪽")
  assert.deepEqual(await load("images/B/image_002.bmp", "images/B/image_002.png", "images/B/image_002.jpg"), BMP, "한 번호를 두 확장자로 적었으면 가를 수 없어 종전처럼")

  const original = new Uint8Array(await markdownToHwpx("# 제목\n\n![image](a.bmp)\n\n가운데 문단\n\n![image](b.bmp)\n\n끝 문단", { images: { "a.bmp": new Uint8Array(BMP), "b.bmp": new Uint8Array(BMP) } }))
  const source = await parse(original.slice().buffer, { layoutTables: "keep" })
  assert.ok(source.success)
  const edited = source.markdown.replace("image_001.png", "images/B/image_002.png")
  const result = await patchHwpx(original, edited, { images: patchImageLoader(edited, dir) })
  assert.deepEqual([result.applied, result.skipped], [1, []])

  const [hwpx, md, cli, mcp] = ["원본.hwpx", "편집.md", "cli.hwpx", "mcp.hwpx"].map(name => join(dir, name))
  writeFileSync(hwpx, original)
  writeFileSync(md, edited)
  const run = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "patch", hwpx, md, "-o", cli, "--silent"], { encoding: "utf8", timeout: 60_000 })
  assert.equal(run.status, 0, run.stderr)
  const reply = await call("patch_document", { file_path: hwpx, edited_markdown: edited, output_path: mcp, image_dir: dir })
  assert.ok(!reply.isError, reply.text)
  for (const data of [result.data!, readFileSync(cli), readFileSync(mcp)]) {
    const again = await parse(new Uint8Array(data).buffer)
    assert.ok(again.success && PNG.equals(Buffer.from(again.images![0].data)))
  }
}))
