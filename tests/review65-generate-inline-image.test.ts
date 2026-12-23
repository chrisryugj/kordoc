/**
 * 65차 리뷰 gen-image-2: 글·목록·인용문 속 그림은 바이트를 받았어도 말없이 대체 글로 바뀌었다(경고 없음). 파일 이름에 괄호가 있는
 * 그림도 같았고, 업무보고·개조식 장 제목에는 "![s](small.png)" 원문이 찍혔다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import JSZip from "jszip"
import { markdownToHwpx, validateHwpx, type MarkdownToHwpxOptions } from "../src/index.js"
import { loadGenerationImages } from "../src/shared/generate-images.js"

/** 머리(IHDR)만 있는 PNG: 크기만 잰다 */
function png(w: number, h: number): Uint8Array {
  const b = new Uint8Array(64)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  new DataView(b.buffer).setUint32(16, w); new DataView(b.buffer).setUint32(20, h)
  return b
}
const images = { "small.png": png(400, 300), "wide.png": png(4000, 800), "사진(1).png": png(40, 30), "사진 2.png": png(40, 30) }

async function gen(md: string, options: MarkdownToHwpxOptions = {}) {
  const warnings: string[] = []
  const buf = await markdownToHwpx(`# 제목\n\n${md}\n`, { images, warnings, ...options })
  assert.equal((await validateHwpx(buf)).ok, true)
  const x = await (await JSZip.loadAsync(buf)).file("Contents/section0.xml")!.async("string")
  const pics = [...x.matchAll(/<hp:pic\b[\s\S]*?<hp:sz width="(\d+)"[^>]*? height="(\d+)"/g)].map((m) => [+m[1], +m[2]])
  const text = x.replace(/<hp:pic\b[\s\S]*?<\/hp:pic>/g, "▣").replace(/<hp:tab\b[^>]*\/>/g, "\t").replace(/<hp:nbSpace\/>/g, " ").replace(/<\/hp:p>/g, "\n").replace(/<[^>]+>/g, "")
  return { pics, text, warnings: warnings.filter((w) => /이미지/.test(w)) }
}

const PRESETS: Array<[string, MarkdownToHwpxOptions]> = [["plain", {}], ...["official", "report", "ministry", "gaejosik", "press"].map((preset) => [preset, { gongmun: { preset } }] as [string, MarkdownToHwpxOptions])]
for (const [name, options] of PRESETS) {
  test(`${name}: 글·목록·인용문·링크 속 그림이 글자 자리에 들어간다`, async () => {
    const r = await gen("앞글 ![s](small.png) 뒷글\n\n- 항목 ![s](small.png) 끝\n- ![s](wide.png)\n\n본문\n\n> 인용 ![s](small.png)\n\n[![배너](small.png)](https://example.go.kr)", options)
    assert.equal(r.pics.length, 5, r.text)
    assert.match(r.text, /앞글 ▣ 뒷글/); assert.match(r.text, /항목 ▣ 끝/); assert.match(r.text, /인용 ▣/)
    assert.deepEqual(r.warnings, [])
    assert.ok(r.pics[2][0] < 48189 && Math.abs(r.pics[2][0] / r.pics[2][1] - 5) < 0.01, "글 줄 안 큰 그림은 본문 폭보다 좁게")
  })

  test(`${name}: 이름에 괄호·빈칸이 있거나 제목 글이 붙은 그림`, async () => {
    const r = await gen('![현장](사진(1).png)\n\n![현장](사진 2.png)\n\n![x](small.png "설명 글")\n\n| 전 | 후 |\n|---|---|\n| ![a](사진(1).png) | ![b](사진 2.png) |', options)
    assert.equal(r.pics.length, 5, r.text)
    assert.ok(!/png|현장|설명/.test(r.text), r.text)
  })

  test(`${name}: 제목 안 그림은 원문이 찍히지 않고, 들어가지 않은 그림은 경고`, async () => {
    const r = await gen("## 절 ![로고](small.png)\n\n본문", options)
    assert.ok(!r.text.includes("small.png"), r.text)
    assert.ok(r.pics.length === 1 || r.warnings.some((w) => w.includes("small.png")), `그림 ${r.pics.length}, 경고 ${r.warnings}`)
  })
}

test("바이트가 없는 글 속 그림은 종전대로 대체 글", async () => {
  const r = await gen("앞글 ![도표](none.png) 뒷글", { images: undefined })
  assert.match(r.text, /앞글 도표 뒷글/)
  assert.deepEqual([r.pics.length, r.warnings.length], [0, 0])
})

test("한글이 못 읽는 형식은 경고", async () => {
  const r = await gen("앞글 ![도표](a.webp) 뒷글", { images: { "a.webp": new Uint8Array([1, 2, 3, 4]), "unused.png": png(1, 1) } })
  assert.deepEqual([r.pics.length, r.warnings.length], [0, 1])
  assert.match(r.warnings[0], /a\.webp/); assert.doesNotMatch(r.warnings[0], /unused/)
})

test("중첩 표 안 그림도 들어간다", async () => {
  const r = await gen('<table><tr><td>가<table><tr><td>나</td><td><img src="wide.png"></td></tr></table></td><td>다</td></tr></table>')
  assert.equal(r.pics.length, 1); assert.ok(r.pics[0][0] < 12000, String(r.pics[0]))
})

test("--image-dir: 이름에 괄호·빈칸이 있는 파일을 읽는다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-img-"))
  try {
    for (const n of ["사진(1).png", "사진 2.png", "a.png"]) writeFileSync(join(dir, n), png(2, 2))
    const r = await loadGenerationImages('![x](사진(1).png)\n![y](사진 2.png)\n![z](a.png "설명")\n', dir)
    assert.deepEqual(Object.keys(r.images), ["사진(1).png", "사진 2.png", "a.png"])
    assert.deepEqual(r.warnings, [])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("닫히지 않은 그림 표기가 이어져도 제곱으로 돌지 않는다", async () => {
  const t0 = process.cpuUsage().user
  await gen("![a](".repeat(40000))
  assert.ok(process.cpuUsage().user - t0 < 4e6)
})

test("HTML 칸에서 그림으로 넣지 못한 참조는 대체 글로 남는다", async () => {
  for (const [, options] of PRESETS) {
    const r = await gen("<table><tr><td>확인![별표](제3조 관련)</td><td>![도면]()</td><td>![현장](폴더/사진 9.png)</td></tr></table>", options)
    assert.match(r.text, /확인별표/); assert.match(r.text, /도면/); assert.match(r.text, /현장/)
  }
})

test("HTML 칸의 <img> 도 넣지 못하면 대체 글이 제자리에 남고, 넣은 그림은 대체 글을 남기지 않는다", async () => {
  for (const [, options] of PRESETS) {
    const r = await gen(`<table><tr><td colspan="2">앞 <img src="https://example.com/a.png" alt="외부 &amp; 로고"> 뒤</td></tr><tr><td><img alt='현장 사진' src='폴더/사진 9.png'></td><td>글 <img src="small.png" alt="작은 그림"></td></tr></table>`, options)
    assert.match(r.text, /앞 외부 &amp; 로고 뒤/); assert.match(r.text, /현장 사진/)
    assert.equal(r.pics.length, 1, r.text)
    assert.doesNotMatch(r.text, /작은 그림/)
  }
})

test("보고서 계열 문서 제목·과제 소제목·참고 상자에도 그림 원문이 찍히지 않는다", async () => {
  for (const preset of ["report", "plan", "ministry", "bangchim", "gwangjin"]) {
    const warnings: string[] = []
    const buf = await markdownToHwpx("# 제목 ![로고](small.png)\n\n## 장\n\n### 절\n\n#### 소제목 ![로고](small.png)\n\n본문\n\n> 참고 ![로고](small.png)\n", { images, warnings, gongmun: { preset: preset as "report" } })
    const x = await (await JSZip.loadAsync(buf)).file("Contents/section0.xml")!.async("string")
    assert.ok(!x.replace(/<[^>]+>/g, "").includes("small.png"), preset)
  }
})
