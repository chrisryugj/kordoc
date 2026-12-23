/**
 * 사용자 OcrProvider 와 PDF 그림 영역 (#225) — 텍스트층이 멀쩡한 쪽의 글 없는 큰 그림(차트)도 ocr: true 처럼 영역을 골라
 * 프로바이더에 넘긴다. 쪽 전체가 아니라 영역을 잘라 넘기고, 결과는 그 영역 자리에 들어간다. 본문 글은 그대로.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import type { OcrProvider } from "../src/types.js"
import { toArrayBuffer } from "../src/utils.js"
import { jpegPagePdf } from "./fixtures/sdk-docs.js"

const W = 595, H = 842

/** 본문 글 다섯 줄(위) + JPEG 그림 하나(가운데, 쪽 면적 약 16%) + 맺음 글 한 줄(아래) */
function textAndChartPdf(jpeg: Buffer, iw: number, ih: number): ArrayBuffer {
  const lines = ["World population outlook report", "The body text layer on this page is intact.", "Population grows until the middle of the century.",
    "Regional shares change over the coming decades.", "The chart below shows shares by region."]
  const text = lines.map((t, i) => `BT /F1 12 Tf 72 ${760 - i * 20} Td (${t}) Tj ET`).join("\n")
  return onePagePdf(`${text}\nq 395 0 0 200 100 300 cm /Im0 Do Q\nBT /F1 12 Tf 72 250 Td (Source: population survey tables.) Tj ET`, jpeg, iw, ih)
}

/** 본문 글 한 줄 + 괘선 2×2 표: 머리 행 글 두 칸, 몸 행 왼쪽 칸 글·오른쪽 칸 JPEG 그림(쪽 면적 약 9%) — 레이아웃 표 칸에 든 차트 */
function tableChartPdf(jpeg: Buffer, iw: number, ih: number): ArrayBuffer {
  const rules = "0.8 w 72 300 450 300 re S 297 300 m 297 600 l S 72 560 m 522 560 l S"
  const cells = [[80, 575, "Regional timeline"], [305, 575, "Shares by age group"],
    [80, 530, "World 2002 2039 2070"], [80, 510, "Asia 2012 2035 2054"], [80, 490, "Europe 1996 2023"]]
    .map(([x, y, t]) => `BT /F1 11 Tf ${x} ${y} Td (${t}) Tj ET`).join("\n")
  return onePagePdf(`BT /F1 12 Tf 72 700 Td (World population outlook report) Tj ET\n${rules}\n${cells}\nq 210 0 0 220 305 320 cm /Im0 Do Q`, jpeg, iw, ih)
}

/** 쪽 하나(콘텐츠 스트림 + 그림 XObject Im0 + Helvetica F1)짜리 PDF */
function onePagePdf(contentText: string, jpeg: Buffer, iw: number, ih: number, box = `[0 0 ${W} ${H}]`): ArrayBuffer {
  return toArrayBuffer(jpegPagePdf(contentText, jpeg, iw, ih, box))
}

async function chartJpeg(width: number, height: number): Promise<Buffer | null> {
  let sharp: typeof import("sharp")["default"]
  try { sharp = (await import("sharp")).default } catch { return null }
  const sx = width / 790, sy = height / 400 // 790×400 기준 막대를 늘인다
  const bars = [0.2, 0.35, 0.25, 0.2].map((f, i) => `<rect x="${(40 + i * 180) * sx}" y="${(300 - f * 600) * sy}" width="${120 * sx}" height="${f * 600 * sy}" fill="#${["36c", "c63", "3a6", "a3c"][i]}"/>`).join("")
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="white"/>${bars}</svg>`
  return sharp(Buffer.from(svg)).jpeg().toBuffer()
}

async function chartPdf(): Promise<ArrayBuffer | null> {
  const jpeg = await chartJpeg(790, 400)
  return jpeg ? textAndChartPdf(jpeg, 790, 400) : null
}

const pngSize = (png: Uint8Array) => ({ width: Buffer.from(png).readUInt32BE(16), height: Buffer.from(png).readUInt32BE(20) })

describe("OcrProvider: 텍스트층 쪽의 그림 영역 (#225)", () => {
  it("그림 영역만 잘라 프로바이더를 부르고, 결과를 그림 자리(본문 글 사이)에 넣는다", async (t) => {
    const pdf = await chartPdf()
    if (!pdf) { t.skip("sharp 미설치"); return }
    const calls: { width: number; height: number; page: number }[] = []
    const ocr: OcrProvider = async (image, page) => { calls.push({ ...pngSize(image), page }); return "2050 Asia 54% Africa 26%" }
    const r = await parse(pdf, { ocr })
    assert.ok(r.success)
    const md = r.markdown
    assert.equal(calls.length, 1, "그림 하나에 한 번")
    assert.equal(calls[0].page, 1)
    // 쪽 전체(가로 595pt)가 아니라 그림 영역(395×200pt)만 — 가로세로 비가 그림과 같다
    assert.ok(Math.abs(calls[0].width / calls[0].height - 395 / 200) < 0.05, JSON.stringify(calls[0]))
    const at = md.indexOf("2050 Asia 54%")
    assert.ok(at > md.indexOf("shows shares by region") && at < md.indexOf("Source: population"), md)
    assert.ok(md.includes("The body text layer on this page is intact."), "본문 글은 그대로")
    assert.ok(r.warnings?.some(w => w.code === "OCR_APPLIED" && w.message.includes("사용자 프로바이더")), JSON.stringify(r.warnings))
  })

  it("프로바이더가 빈 글을 돌려주면 본문만 남고 OCR_FAILED 경고", async (t) => {
    const pdf = await chartPdf()
    if (!pdf) { t.skip("sharp 미설치"); return }
    const r = await parse(pdf, { ocr: async () => "  " })
    assert.ok(r.success)
    assert.ok(r.markdown.includes("The body text layer on this page is intact."))
    assert.ok(r.warnings?.some(w => w.code === "OCR_FAILED"), JSON.stringify(r.warnings))
    assert.ok(!r.warnings?.some(w => w.code === "OCR_APPLIED"), JSON.stringify(r.warnings))
  })

  it("ocr: false 면 프로바이더 경로가 없다 — 그림 영역은 고르지 않는다", async (t) => {
    const pdf = await chartPdf()
    if (!pdf) { t.skip("sharp 미설치"); return }
    const r = await parse(pdf, { ocr: false })
    assert.ok(r.success)
    assert.ok(!r.warnings?.some(w => w.code === "OCR_APPLIED"))
  })
})

const scan = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q\n`
const mark = (label: string) => `/Artifact << /Subtype /Watermark >> BDC q 0.8 g BT /F1 48 Tf 180 410 Td (${label}) Tj ET Q EMC\n`
const amount = "BT /F1 11 Tf 70 710 Td (7002 USD) Tj ET\n"

function taggedScan(jpeg: Buffer, label: string): ArrayBuffer {
  return onePagePdf(scan + mark(label), jpeg, 120, 170)
}

it("그림 없이 태그 문구가 있는 쪽은 스캔으로 보지 않고 품질은 본문만 센다", async t => {
  const jpeg = await chartJpeg(120, 170)
  if (!jpeg) { t.skip("sharp 미설치"); return }
  let calls = 0
  for (const body of ["", amount]) {
    const pdf = onePagePdf(body + mark("CONFIDENTIAL"), jpeg, 120, 170)
    for (const ocr of [false, async () => { calls++; return "CONFIDENTIAL" }] as const) {
      const r = await parse(pdf, { ocr })
      assert.ok(r.success)
      assert.equal(r.markdown, body ? "CONFIDENTIAL\n\n7002 USD" : "CONFIDENTIAL")
      assert.equal(r.pageQuality?.[0].textChars, body ? 7 : 0)
      assert.ok(!r.isImageBased && !r.warnings?.some(w => w.code === "NEEDS_OCR"))
    }
  }
  assert.equal(calls, 0)
})

it("스캔 위의 짧은 금액과 OCR 글자 수를 비교할 때 첫 줄의 표식은 빼고 센다", async t => {
  const jpeg = await chartJpeg(120, 170)
  if (!jpeg) { t.skip("sharp 미설치"); return }
  const pdf = onePagePdf(scan + amount + mark("CONFIDENTIAL"), jpeg, 120, 170)
  const off = await parse(pdf, { ocr: false })
  assert.ok(off.success && off.markdown.includes("7002 USD"))
  assert.ok(off.warnings?.some(w => w.code === "NEEDS_OCR"))
  let calls = 0
  for (const text of ["CONFIDENTIAL", "CONFIDENTIAL\r\nREF", "CONFIDENTIAL\rREF"]) {
    const r = await parse(pdf, { ocr: async () => { calls++; return text } })
    assert.ok(r.success)
    assert.equal(r.markdown, off.markdown)
    assert.equal(r.pageQuality?.[0].textChars, 7)
    assert.ok(!r.pageQuality?.[0].ocrApplied && !r.warnings?.some(w => w.code === "OCR_APPLIED"))
  }
  assert.equal(calls, 3)
  const more = await parse(pdf, { ocr: async () => "CONFIDENTIAL\n7002 USD received" })
  assert.ok(more.success && more.pageQuality?.[0].ocrApplied)
  assert.deepEqual(more.blocks.filter(b => b.type === "paragraph").map(b => b.text), ["CONFIDENTIAL", "7002 USD received"])
  assert.equal(more.markdown.match(/CONFIDENTIAL/g)?.length, 1)
})

it("스캔 쪽을 읽지 못하면 워터마크와 원본 그림을 남기고 OCR 적용으로 세지 않는다", async t => {
  const jpeg = await chartJpeg(120, 170)
  if (!jpeg) { t.skip("sharp 미설치"); return }
  const pdf = taggedScan(jpeg, "DRAFT")
  const off = await parse(pdf, { ocr: false })
  assert.ok(off.success)
  assert.equal(off.markdown, "DRAFT\n\n![image](image_001.png)")
  for (const text of [" ", "DRAFT"]) {
    const empty = await parse(pdf, { ocr: async () => text })
    assert.ok(empty.success)
    assert.equal(empty.markdown, off.markdown)
    assert.deepEqual(empty.images, off.images)
    assert.ok(empty.warnings?.some(w => w.code === "OCR_FAILED"))
    assert.ok(!empty.warnings?.some(w => w.code === "OCR_APPLIED"), JSON.stringify(empty.warnings))
    assert.ok(empty.warnings?.some(w => w.code === "NEEDS_OCR"))
    assert.ok(!empty.pageQuality?.[0].ocrApplied)
  }
})

async function tableChartPdfOrNull(): Promise<ArrayBuffer | null> {
  const jpeg = await chartJpeg(420, 440)
  return jpeg ? tableChartPdf(jpeg, 420, 440) : null
}

describe("OcrProvider: 표 칸 안 그림 영역 (#225)", () => {
  it("레이아웃 표 칸에 든 그림의 결과는 표와 겹쳐도 버리지 않고 그 칸에 넣는다", async (t) => {
    const pdf = await tableChartPdfOrNull()
    if (!pdf) { t.skip("sharp 미설치"); return }
    const calls: { width: number; height: number }[] = []
    const ocr: OcrProvider = async (image) => { calls.push(pngSize(image)); return "2050 Asia 54% Africa 26%" }
    const r = await parse(pdf, { ocr })
    assert.ok(r.success)
    assert.equal(calls.length, 1, "그림 하나에 한 번")
    assert.ok(Math.abs(calls[0].width / calls[0].height - 210 / 220) < 0.05, JSON.stringify(calls[0]))
    const table = r.blocks.find(b => b.type === "table")?.table
    assert.ok(table, JSON.stringify(r.blocks.map(b => b.type)))
    const row = table.cells.find(cs => cs.some(c => c.text.includes("World 2002")))
    assert.ok(row, JSON.stringify(table.cells))
    const left = row.find(c => c.text.includes("World 2002"))!, right = row.find(c => c !== left)!
    assert.ok(right.text.includes("2050 Asia 54%"), "그림이 놓인 오른쪽 칸에 " + JSON.stringify(row))
    assert.ok(right.blocks?.some(b => b.type === "paragraph" && b.text?.includes("2050 Asia 54%")), "칸 blocks 에도")
    assert.ok(!left.text.includes("2050"), "왼쪽 칸 글은 그대로")
    assert.equal(r.markdown.split("2050 Asia 54%").length - 1, 1, "표 밖에 다시 나오지 않는다\n" + r.markdown)
    assert.ok(!r.warnings?.some(w => w.code === "SKIPPED_IMAGE"), JSON.stringify(r.warnings))
  })

  it("ocr: false 면 그 칸은 비어 있다", async (t) => {
    const pdf = await tableChartPdfOrNull()
    if (!pdf) { t.skip("sharp 미설치"); return }
    const r = await parse(pdf, { ocr: false })
    assert.ok(r.success)
    const table = r.blocks.find(b => b.type === "table")?.table
    assert.ok(table)
    assert.ok(table.cells.flat().every(c => !c.blocks?.some(b => b.type === "paragraph" && /2050/.test(b.text ?? ""))))
    assert.ok(!r.warnings?.some(w => w.code === "OCR_APPLIED"))
  })
})
