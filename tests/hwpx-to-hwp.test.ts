import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { hwpToHwpx, markdownToHwpx, hwpxToHwp, parse } from "../src/index.js"
import { buildGongmunOptions } from "../src/hwpx/gongmun-surface.js"
import { registerGenerateTools } from "../src/mcp/tools-generate.js"

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c90000000049454e44ae426082", "hex")
const MD = "# 2027년 업무 계획\n\n## 1. 추진배경\n\n- 대상 1,234건 처리\n  - 세부 항목 정리\n\n| 구분 | 내용 |\n| --- | --- |\n| 1단계 | 조사 |\n\n수식 $\\frac{a}{b}+x^2$ 있음.\n\n![그림](p.png)\n"
const isHwp = (b: Uint8Array) => Buffer.from(b.subarray(0, 4)).toString("hex") === "d0cf11e0"
// 생성본 HWPX 파서는 kordoc 이 만든 장 띠·인용 상자를 제목·인용으로 되읽는다 — 글자만 맞춘다
const letters = (s: string | undefined) => (s ?? "").replace(/[^\p{L}\p{N}]/gu, "")

test("hwpxToHwp: 생성한 HWPX 를 HWP 5.0 으로 — 쪽 설정·수식·그림·공문서 프리셋 글이 그대로 되읽힌다", async () => {
  const cases = [
    undefined,
    { page: { columns: 2, columnLine: true }, inlineMath: true },
    { gongmun: buildGongmunOptions({ preset: "official" }) },
  ]
  for (const opts of cases) {
    const hwpx = await markdownToHwpx(MD, { ...opts, images: { "p.png": PNG } })
    const warnings: string[] = []
    const hwp = await hwpxToHwp(hwpx, { warnings })
    assert.ok(isHwp(hwp))
    assert.deepEqual(warnings, [])
    const [a, b] = [await parse(Buffer.from(hwpx)), await parse(Buffer.from(hwp))]
    assert.equal(b.fileType, "hwp")
    assert.equal(letters(b.markdown), letters(a.markdown))
    assert.match(b.markdown ?? "", /!\[image\]/)
  }
})

// 생성본의 구역을 둘로 늘리고(둘째는 글과 용지가 다르다) 머리의 구역 수와 단 정의를 고친다
async function twoSections(secCnt: number, dropColumns: boolean): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("첫 구역 글"))
  const text = (name: string) => zip.file(name)!.async("string")
  let first = await text("Contents/section0.xml")
  if (dropColumns) first = first.replace(/<hp:ctrl><hp:colPr\b[^>]*\/><\/hp:ctrl>/, "")
  assert.equal(first.includes("<hp:colPr"), !dropColumns)
  zip.file("Contents/section0.xml", first)
  zip.file("Contents/section1.xml", first.replace("첫 구역 글", "둘째 구역 글").replace(/(<hp:pagePr\b[^>]*\bwidth=")\d+/, "$150000").replace(/(<hp:margin\b[^>]*\bleft=")\d+/, "$12345"))
  zip.file("Contents/header.xml", (await text("Contents/header.xml")).replace(/secCnt="\d+"/, `secCnt="${secCnt}"`))
  zip.file("Contents/content.hpf", (await text("Contents/content.hpf"))
    .replace(/<opf:item id="section0"[^>]*\/>/, m => m + m.replaceAll("section0", "section1")).replace(/<opf:itemref idref="section0"[^>]*\/>/, m => m + m.replace("section0", "section1")))
  return zip.generateAsync({ type: "uint8array" })
}

test("hwpxToHwp: 머리의 구역 수가 실제보다 적거나 단 정의가 없는 구역도 글과 용지·여백을 옮긴다", async () => {
  const page = async (hwpx: Uint8Array, n: number) => {
    const xml = await (await JSZip.loadAsync(hwpx)).file(`Contents/section${n}.xml`)!.async("string")
    return ["width", "height"].map(k => new RegExp(`<hp:pagePr\\b[^>]*\\b${k}="(\\d+)`).exec(xml)?.[1])
      .concat(["left", "right", "top", "bottom", "header", "footer"].map(k => new RegExp(`<hp:margin\\b[^>]*\\b${k}="(\\d+)`).exec(xml)?.[1]))
  }
  for (const [secCnt, dropColumns] of [[2, false], [1, false], [2, true], [1, true]] as const) {
    const name = `secCnt ${secCnt}, 단 정의 ${dropColumns ? "없음" : "있음"}`
    const src = await twoSections(secCnt, dropColumns)
    const hwp = await hwpxToHwp(src), back = await hwpToHwpx(hwp)
    const r = await parse(Buffer.from(hwp))
    assert.equal(r.markdown?.trim(), "첫 구역 글\n\n둘째 구역 글", name)
    for (const n of [0, 1]) assert.deepEqual(await page(back, n), await page(src, n), `${name}, 구역 ${n}`)
    assert.equal((await page(back, 1))[0], "50000", name)
  }
})

test("hwpxToHwp: 배분·평행 다단의 종류를 옮긴다 (모두 일반 다단이 되던 것)", async () => {
  const src = await markdownToHwpx("왼쪽 글\n\n오른쪽 글", { page: { columns: 2 } }), name = "Contents/section0.xml"
  const types = async (hwpx: Uint8Array) => [...(await (await JSZip.loadAsync(hwpx)).file(name)!.async("string")).matchAll(/<hp:colPr\b[^>]*\btype="([^"]*)"[^>]*\bcolCount="2"/g)].map(m => m[1])
  for (const type of ["NEWSPAPER", "BALANCED_NEWSPAPER", "PARALLEL"]) {
    const zip = await JSZip.loadAsync(src)
    zip.file(name, (await zip.file(name)!.async("string")).replace(/(<hp:colPr\b[^>]*\btype=")NEWSPAPER/, `$1${type}`))
    const hwpx = await zip.generateAsync({ type: "uint8array" })
    assert.deepEqual(await types(hwpx), [type])
    assert.deepEqual(await types(await hwpToHwpx(await hwpxToHwp(hwpx))), [type])
  }
})

test("hwpxToHwp: 암호 문서는 할 일을 알리는 KordocError 로, 읽지 못하는 파일은 같은 스레드에서도 Error 로 끝난다", async () => {
  const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
  zip.file("META-INF/manifest.xml", '<odf:manifest><odf:file-entry full-path="Contents/section0.xml"><odf:encryption-data/></odf:file-entry></odf:manifest>')
  const locked = await zip.generateAsync({ type: "uint8array" })
  for (const worker of [false, true]) {
    await assert.rejects(hwpxToHwp(locked, { worker }), (e: Error) => e.name === "KordocError" && /암호로 보호된 HWPX/.test(e.message) && /암호를 해제해 저장한 사본/.test(e.message) && !/password/.test(e.message))
    await assert.rejects(hwpxToHwp(Buffer.from("HWPX 가 아닌 글"), { worker }), (e: Error) => e instanceof Error && e.message.length > 0)
  }
})

test("CLI generate -o x.hwp 는 HWP 로, --json bytes 는 쓴 파일 크기", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-to-hwp-"))
  try {
    await writeFile(join(dir, "a.md"), "# 제목\n\n본문 문단.\n")
    const out = join(dir, "a.hwp")
    const r = spawnSync(process.execPath, ["--import", "tsx", cli, "generate", join(dir, "a.md"), "-o", out, "--json"], { encoding: "utf8", timeout: 60000 })
    assert.equal(r.status, 0, r.stderr)
    const bytes = await readFile(out)
    assert.ok(isHwp(bytes))
    assert.equal(JSON.parse(r.stdout).bytes, bytes.byteLength)
    assert.match(r.stderr, /HWP 생성/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("MCP generate_document output_path .hwp 는 HWP 로", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-to-hwp-mcp-"))
  const previousRoot = process.env.KORDOC_ROOT
  try {
    process.env.KORDOC_ROOT = dir
    let callback: any
    registerGenerateTools({ tool(name: string, ...args: any[]) {
      if (name === "generate_document") callback = args.at(-1)
    } } as any)
    const out = join(dir, "보고서.hwp")
    const result = await callback({ markdown: "# 제목\n\n본문 문단.\n", output_path: out, preset: "보고서" })
    assert.ok(!result.isError, JSON.stringify(result))
    assert.match(result.content[0].text, /✓ HWP 생성/)
    assert.ok(isHwp(await readFile(out)))
  } finally {
    if (previousRoot === undefined) delete process.env.KORDOC_ROOT
    else process.env.KORDOC_ROOT = previousRoot
    await rm(dir, { recursive: true, force: true })
  }
})
