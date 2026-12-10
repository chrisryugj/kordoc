/**
 * 55차 리뷰: 결과를 쓰는 MCP 도구가 출력 파일이 입력의 하드 링크(다른 이름·다른 확장자, 같은 파일)면 원본을 덮었다.
 * convert_to_hwpx 는 경로 글자만 견주었고 extract_profile·render_document·crop_regions·extract_tables 는 보지 않았다.
 * 값 파일(fill_form fields_file)·도장 그림(place_seal)·생성 그림(generate_document image_dir)도 입력이다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFile, readFile, link, mkdir, copyFile, readdir } from "node:fs/promises"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { markdownToHwpx, parse } from "../src/index.js"
import { call, withRoot } from "./review46-mcp.js"

const sha = async (p: string) => createHash("sha256").update(await readFile(p)).digest("hex")
const HWP = join(import.meta.dirname, "fixtures", "textbox-nested", "textbox-nested.hwp")
// 1x1 PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")

async function hwpx(root: string, md = "# 제목\n\n| 성명 | 부서 |\n|---|---|\n| 홍길동 | 기획팀 |\n\n서명: (인)\n"): Promise<string> {
  const p = join(root, "원본.hwpx")
  await writeFile(p, Buffer.from(await markdownToHwpx(md)))
  return p
}

/** 출력 자리에 입력의 하드 링크를 두고 도구를 부른 뒤 거절됐는지·입력이 그대로인지 */
async function refused(tool: string, args: Record<string, unknown>, input: string, before: string): Promise<void> {
  const r = await call(tool, args)
  assert.ok(r.isError, `${tool} 가 거절하지 않았다: ${r.text.slice(0, 160)}`)
  assert.equal(await sha(input), before, `${tool} 가 입력 파일을 바꿨다`)
}

test("convert_to_hwpx: output_path 가 입력 HWP 의 하드 링크면 거절", async () => {
  await withRoot(async root => {
    const src = join(root, "원본.hwp")
    await copyFile(HWP, src)
    const out = join(root, "바꾼.hwpx")
    await link(src, out)
    await refused("convert_to_hwpx", { file_path: src, output_path: out }, src, await sha(src))
  })
})

test("extract_profile: output_path(.json)가 입력 HWPX 의 하드 링크면 거절", async () => {
  await withRoot(async root => {
    const src = await hwpx(root)
    const out = join(root, "profile.json")
    await link(src, out)
    await refused("extract_profile", { hwpx_path: src, output_path: out }, src, await sha(src))
  })
})

test("render_document: output_path(.svg·.png)가 입력의 하드 링크면 거절", async () => {
  await withRoot(async root => {
    const src = await hwpx(root)
    const before = await sha(src)
    await link(src, join(root, "미리보기.svg"))
    await refused("render_document", { file_path: src, format: "svg", output_path: join(root, "미리보기.svg") }, src, before)
    await link(src, join(root, "미리보기.png"))
    await refused("render_document", { file_path: src, format: "png", pages: "1", output_path: join(root, "미리보기.png") }, src, before)
  })
})

test("render_document: 쪽마다 붙는 파일 이름(_page_NNN)이 입력의 하드 링크면 아무 쪽도 쓰지 않고 거절", async () => {
  await withRoot(async root => {
    const para = "본문 문장입니다. 쪽을 채우려고 여러 번 되풀이합니다. ".repeat(8)
    const src = await hwpx(root, Array.from({ length: 40 }, (_, i) => `${i + 1}. ${para}`).join("\n\n"))
    const before = await sha(src)
    const dir = join(root, "쪽")
    await mkdir(dir)
    await link(src, join(dir, "p_page_002.svg"))
    await refused("render_document", { file_path: src, format: "svg", pages: "1-2", output_path: join(dir, "p.svg") }, src, before)
    assert.deepEqual((await readdir(dir)).sort(), ["p_page_002.svg"])
  })
})

test("extract_tables·crop_regions: 출력 폴더의 tables.json·regions.json 이 입력의 하드 링크면 거절", async () => {
  await withRoot(async root => {
    const src = await hwpx(root)
    const before = await sha(src)
    await mkdir(join(root, "표"))
    await link(src, join(root, "표", "tables.json"))
    await refused("extract_tables", { file_path: src, output_dir: join(root, "표"), visual: "all" }, src, before)
    await mkdir(join(root, "조각"))
    await link(src, join(root, "조각", "regions.json"))
    await refused("crop_regions", { file_path: src, output_dir: join(root, "조각") }, src, before)
  })
})

test("extract_tables·crop_regions: 새 폴더에는 그대로 쓴다", async () => {
  await withRoot(async root => {
    const src = await hwpx(root)
    const t = await call("extract_tables", { file_path: src, output_dir: join(root, "표"), visual: "all" })
    assert.ok(!t.isError, t.text)
    assert.ok((await readdir(join(root, "표"))).includes("tables.json"))
    const c = await call("crop_regions", { file_path: src, output_dir: join(root, "조각") })
    assert.ok(!c.isError, c.text)
    assert.ok((await readdir(join(root, "조각"))).includes("regions.json"))
  })
})

test("fill_form: 출력이 값 파일(fields_file)의 하드 링크면 거절", async () => {
  await withRoot(async root => {
    const src = await hwpx(root)
    const fields = join(root, "값.json")
    await writeFile(fields, JSON.stringify({ 성명: "김철수" }))
    await link(fields, join(root, "채움.hwpx"))
    await refused("fill_form", { file_path: src, fields_file: fields, output_path: join(root, "채움.hwpx") }, fields, await sha(fields))
  })
})

test("place_seal: 출력이 도장 그림의 하드 링크면 거절", async () => {
  await withRoot(async root => {
    const src = await hwpx(root)
    const seal = join(root, "seal.png")
    await writeFile(seal, PNG)
    const before = await sha(seal)
    await link(seal, join(root, "도장.hwpx"))
    await refused("place_seal", { file_path: src, image_path: seal, output_path: join(root, "도장.hwpx") }, seal, before)
  })
})

test("patch_document: 출력이 image_dir 에서 읽은 교체 그림의 하드 링크면 거절", async () => {
  await withRoot(async root => {
    const src = join(root, "원본.hwpx")
    await writeFile(src, Buffer.from(await markdownToHwpx("# 제목\n\n![image](a.png)\n\n끝 문단\n", { images: { "a.png": new Uint8Array(PNG) } })))
    const parsed = await parse(await readFile(src), { layoutTables: "keep" })
    assert.ok(parsed.success)
    const old = /!\[image\]\(([^)]+)\)/.exec(parsed.markdown)![1]
    const fresh = join(root, "new.png")
    await writeFile(fresh, PNG)
    await link(fresh, join(root, "고친.hwpx"))
    await refused("patch_document", { file_path: src, edited_markdown: parsed.markdown.replace(`(${old})`, "(new.png)"), image_dir: root, output_path: join(root, "고친.hwpx") }, fresh, await sha(fresh))
  })
})

test("generate_document: 출력이 image_dir 에서 읽은 그림의 하드 링크면 거절", async () => {
  await withRoot(async root => {
    const seal = join(root, "seal.png")
    await writeFile(seal, PNG)
    await link(seal, join(root, "생성.hwpx"))
    await refused("generate_document", { markdown: "# 제목\n\n![](seal.png)\n", image_dir: root, output_path: join(root, "생성.hwpx") }, seal, await sha(seal))
  })
})
