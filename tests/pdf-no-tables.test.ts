/**
 * #64 — PDF 표 감지 opt-out (`parse(buf, { tables: false })` · CLI `--no-tables`)
 *
 * 시각적 테두리 박스(시험지 안내문·보기 상자)가 선 기반 표로 잡히면 주변 본문이
 * 셀 매핑으로 끌려 들어가 읽기 순서가 뒤집히는데, 표 감지를 끌 방법이 없었다.
 * 끈 경로는 그리드·클러스터·한국어 특수표를 모두 건너뛰고 자연 읽기순 텍스트만 낸다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { OPS } from "../src/pdf/ops.js"
import { extractPageBlocksWithLines } from "../src/pdf/page-blocks.js"
import { parsePdfDocument } from "../src/pdf/parser.js"
import type { NormItem } from "../src/pdf/text-line.js"

function ni(text: string, x: number, y: number, w: number, h = 10, fontSize = 10): NormItem {
  return { text, x, y, w, h, fontSize, fontName: "f1", isHidden: false }
}

function lineOpList(segs: Array<[number, number, number, number]>): { fnArray: number[]; argsArray: unknown[][] } {
  const fnArray: number[] = []
  const argsArray: unknown[][] = []
  for (const [x1, y1, x2, y2] of segs) {
    fnArray.push(OPS.constructPath)
    argsArray.push([[OPS.moveTo, OPS.lineTo], [x1, y1, x2, y2]])
    fnArray.push(OPS.stroke)
    argsArray.push([])
  }
  return { fnArray, argsArray }
}

/** 3행×2열 표 괘선 */
const GRID_SEGS: Array<[number, number, number, number]> = [
  [100, 550, 500, 550], [100, 600, 500, 600], [100, 650, 500, 650], [100, 700, 500, 700],
  [100, 550, 100, 700], [300, 550, 300, 700], [500, 550, 500, 700],
]

const cellItems = (): NormItem[] => [
  ni("구분", 110, 670, 30), ni("내용", 310, 670, 30),
  ni("항목A", 110, 615, 30), ni("1234", 310, 615, 30),
  ni("항목B", 110, 565, 30), ni("5678", 310, 565, 30),
]

function buildSyntheticPdf(contentStream: string, form = "", annotation = "", box = "[0 0 612 792]"): ArrayBuffer {
  const annot = annotation ? `/Annots [<< /Type /Annot /Subtype /${annotation} /Rect [170 565 470 661] /AP << /N 6 0 R >> >>]` : ""
  const resources = form ? "/XObject << /Mark 6 0 R >> /ExtGState << /Fade << /ca 0.25 >> /Medium << /ca 0.45 >> /Dark << /ca 0.6 >> /Opaque << /ca 1 >> /Stroke << /CA 0.25 >> /Clear << /ca 0 >> >>" : ""
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox ${box} /Resources << /Font << /F1 4 0 R /arXivStAmP 4 0 R >> /Properties << /WM << /Subtype /Watermark >> >> ${resources} >> /Contents 5 0 R ${annot} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${contentStream.length} >>\nstream\n${contentStream}\nendstream`,
  ]
  if (form) {
    objects.push(`<< /Type /XObject /Subtype /Form /BBox [0 -6 100 26] /Resources << /Font << /F1 4 0 R >> >> /Length ${form.length} >>\nstream\n${form}\nendstream`)
  }
  let pdf = "%PDF-1.4\n"
  const offsets: number[] = []
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length)
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`
  }
  const xrefPos = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) pdf += String(o).padStart(10, "0") + " 00000 n \n"
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`
  const buf = Buffer.from(pdf, "latin1")
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

/** 괘선 표(3행×2열)만 있는 PDF */
const tableOnlyPdf = () => buildSyntheticPdf(
  "1 w\n" +
  "100 550 m 500 550 l S\n100 600 m 500 600 l S\n100 650 m 500 650 l S\n100 700 m 500 700 l S\n" +
  "100 550 m 100 700 l S\n300 550 m 300 700 l S\n500 550 m 500 700 l S\n" +
  "BT /F1 10 Tf 110 665 Td (GUBUN) Tj ET\nBT /F1 10 Tf 310 665 Td (AMOUNT) Tj ET\n" +
  "BT /F1 10 Tf 110 615 Td (ALPHA) Tj ET\nBT /F1 10 Tf 310 615 Td (12345) Tj ET\n" +
  "BT /F1 10 Tf 110 565 Td (BRAVO) Tj ET\nBT /F1 10 Tf 310 565 Td (67890) Tj ET",
)

describe("#64 PDF 표 감지 opt-out", () => {
  it("기본값은 종전대로 괘선 그리드를 표로 낸다 (계약 불변)", () => {
    const blocks = extractPageBlocksWithLines(cellItems(), 1, lineOpList(GRID_SEGS), 612, 792)
    assert.ok(blocks.some(b => b.type === "table"), "기본 경로는 표 감지")
  })

  it("끄면 표 블록이 없고 셀 텍스트가 통째로 본문으로 남는다", () => {
    const blocks = extractPageBlocksWithLines(cellItems(), 1, lineOpList(GRID_SEGS), 612, 792, undefined, false)
    assert.ok(!blocks.some(b => b.type === "table"), "표 블록 없음")
    const text = blocks.map(b => b.text || "").join("\n")
    for (const t of ["구분", "내용", "항목A", "1234", "항목B", "5678"]) {
      assert.ok(text.includes(t), `${t} 유실: ${text}`)
    }
    // 같은 열 안에서는 위→아래 순서가 보존된다 (읽기 순서 역전 없음)
    assert.ok(text.indexOf("항목A") < text.indexOf("항목B"), text)
    assert.ok(text.indexOf("구분") < text.indexOf("항목A"), text)
  })

  it("parse 옵션 tables:false 가 마크다운 표 문법을 없앤다 (E2E)", async () => {
    const on = await parsePdfDocument(tableOnlyPdf())
    assert.ok(on.markdown.includes("|"), "기본 파싱은 마크다운 표를 낸다")

    const off = await parsePdfDocument(tableOnlyPdf(), { tables: false })
    assert.ok(!off.blocks.some(b => b.type === "table"), "표 블록 없음")
    assert.ok(!off.markdown.includes("|"), `표 문법 잔류: ${off.markdown}`)
    for (const t of ["GUBUN", "AMOUNT", "ALPHA", "12345", "BRAVO", "67890"]) {
      assert.ok(off.markdown.includes(t), `${t} 유실: ${off.markdown}`)
    }
  })
})

// #64와 달리 표 감지는 켜 둔다. 같은 제목과 세 행에 워터마크의 배치와 표현 방식만 바꾼다.
describe("PDF 텍스트 워터마크와 표 읽기 순서 (OCR 끔)", () => {
  const rows = [["Item A", "7001 USD"], ["Item B", "7002 USD"], ["Item C", "7003 USD"]]
  const body = "BT /F1 20 Tf 50 710 Td (DRAFT bulletin) Tj ET\n" +
    rows.map(([item, amount], i) => {
      const y = 620 - 27 * i
      return `BT /F1 11 Tf 50 ${y} Td (${item}) Tj ET\nBT /F1 11 Tf 340 ${y} Td (${amount}) Tj ET\n`
    }).join("")
  const scan = "q 612 0 0 792 0 0 cm BI /W 1 /H 1 /CS /RGB /BPC 8 ID \xff\x00\x00 EI Q\n"
  const watermark = "/Artifact << /Type /Pagination /Subtype /Watermark >> BDC\n" +
    "q 0.85 g BT /F1 72 Tf 0.707 0.707 -0.707 0.707 170 590 Tm (DRAFT) Tj ET Q\nEMC\n"

  // 별도 Form XObject에 문구를 넣고 페이지에서 회전·확대·투명도를 지정한 경우.
  const form = "BT /F1 24 Tf (DRAFT) Tj ET\n"
  function placeForm(matrix: string) {
    return `/Artifact << /Subtype /Watermark /Type /Pagination >> BDC\nq ${matrix} cm /Fade gs /Mark Do Q\nEMC\n`
  }

  async function read(stream: string, mark = "", annotation = "") {
    const doc = await parsePdfDocument(buildSyntheticPdf(stream, mark, annotation), { ocr: false })
    assert.ok(!doc.warnings?.some(w => w.code === "OCR_APPLIED" || w.code === "PARTIAL_PARSE"))
    return doc
  }

  async function verify(stream: string, mark = "", label = "DRAFT", annotation = "") {
    const doc = await read(stream, mark, annotation)
    assert.ok(doc.markdown.includes("DRAFT bulletin"), doc.markdown)
    const tables = doc.blocks.filter(b => b.type === "table")
    assert.deepEqual(tables.map(b => b.table?.cells.map(row => row.map(cell => cell.text))), [rows])
    const labels = doc.blocks.filter(b => b.type === "paragraph" && b.text === label)
    assert.equal(labels.length, label ? 1 : 0, doc.markdown)
    if (label) assert.equal(doc.blocks[0], labels[0])
  }

  it("대조본과 그리지 않은 Form은 항목과 금액을 세 행으로 묶는다", async () => {
    await verify(body, "", "")
    await verify(body, form, "")
  })

  it("직접 그린 워터마크와 같은 단어가 제목에 있어도 둘 다 보존한다", async () => {
    await verify(body + watermark)
    await verify(watermark + body)
  })

  const diagonal = "0.707 0.707 -0.707 0.707 170 590"
  const untagged = (label: string, matrix = diagonal, size = 72, paint = "/Fade gs") =>
    `q ${paint} BT /F1 ${size} Tf ${matrix} Tm (${label}) Tj ET Q\n`

  // 본문은 쪽 회전과 반대로 돌려 담는다. 긴 태그 문구는 용지에 가로로 찍어 본문과 방향이 다르다.
  const fixed = "/Artifact /WM BDC BT /F1 10 Tf 97 158 Td (This document was made for internal review by the audit committee only.) Tj ET EMC\n"
  const stamp = (matrix: string) => `BT /arXivStAmP 20 Tf ${matrix} Tm (arXiv:2401.12345v2 [cs.CL]) Tj ET\n`
  const url = "https://example.org/report"
  const linkedPage = (uri = url, rect = "165 575 370 765", box = "[0 0 612 792]") =>
    `${box} /Annots [<< /Type /Annot /Subtype /Link /Rect [${rect}] /A << /S /URI /URI (${uri}) >> >>]`

  it("태그와 사선 추론으로 분리한 워터마크의 링크를 한 번 남기고 주소는 품질에 세지 않는다", async () => {
    const prose = "BT /F1 11 Tf 50 620 Td (First item listed for inspection here.) Tj ET\n" +
      "BT /F1 11 Tf 50 593 Td (Second item from the department.) Tj ET\n"
    for (const [label, text] of [
      [untagged("OPEN"), "OPEN"],
      [watermark, "DRAFT"],
      [watermark.replace(diagonal, "1 0 0 1 170 670"), "DRAFT"],
    ]) {
      const stream = prose + label
      const plain = await read(stream, form)
      const doc = await parsePdfDocument(buildSyntheticPdf(stream, form, "", linkedPage()), { ocr: false })
      assert.equal(doc.blocks[0].text, `[${text}](${url})`)
      assert.equal(doc.markdown, plain.markdown.replace(text, `[${text}](${url})`))
      assert.equal(doc.pages?.[0].markdown, doc.markdown)
      assert.deepEqual(doc.blocks.slice(1), plain.blocks.slice(1))
      assert.deepEqual(doc.pageQuality, plain.pageQuality)
    }
  })

  it("원점이 옮겨진 회전 쪽에서도 보이는 문구와 링크를 같은 좌표로 맞춘다", async () => {
    const stream = `q 0 1 -1 0 829 53 cm\n${body}${watermark}Q\n`
    const box = linkedPage(url, "64 218 254 373", "[37 53 829 665] /Rotate 90")
    const doc = await parsePdfDocument(buildSyntheticPdf(stream, form, "", box))
    assert.equal(doc.blocks[0].text, `[DRAFT](${url})`)
    assert.deepEqual(doc.blocks.slice(1), (await read(body)).blocks)
  })

  it("표시 문구 밖의 본문 링크만 본문에 두고 안전하지 않은 주소는 버린다", async () => {
    const stream = watermark + "BT /F1 12 Tf 50 510 Td (Report) Tj ET\n"
    const doc = await parsePdfDocument(buildSyntheticPdf(stream, form, "", linkedPage(url, "48 505 110 525")))
    assert.equal(doc.markdown, `DRAFT\n\n[Report](${url})`)
    const unsafe = await parsePdfDocument(buildSyntheticPdf(stream, form, "", linkedPage("javascript:alert")))
    assert.equal(unsafe.markdown, "DRAFT\n\nReport")
  })

  const twoLines = "BT /F1 11 Tf 50 620 Td (First item listed for inspection in this department.) Tj ET\n" +
    "BT /F1 11 Tf 50 593 Td (Second item from the department for next year.) Tj ET\n"
  for (const [name, stream, extra] of [
    ["긴 태그 문구와 표", body, fixed],
    ["세로 논문 도장만 있는 쪽", stamp("0 1 -1 0 32 237"), ""],
    ["가로 논문 인용만 있는 쪽", stamp("1 0 0 1 50 72"), ""],
    ["세로 논문 도장", body + stamp("0 1 -1 0 32 237"), ""],
    ["가로 논문 인용", body + stamp("1 0 0 1 50 72"), ""],
    ["대각선 문구와 표", body + untagged("DRAFT"), ""],
    ["대각선 문구와 본문", twoLines + untagged("DRAFT"), ""],
    ["불투명한 제목", body + untagged("DRAFT", diagonal, 72, "0.85 g"), ""],
    ["스캔과 문구", "q 612 0 0 792 0 0 cm BI /W 1 /H 1 /CS /RGB /BPC 8 ID \xff\x00\x00 EI Q\n" + untagged("DRAFT"), ""],
  ]) it(`${name} 문서에서 원점과 회전이 달라도 읽기 순서와 글자 수를 지킨다`, async () => {
    const flat = await read(stream + extra, form)
    for (const [degrees, matrix, box] of [
      [90, "0 1 -1 0 829 53", "[37 53 829 665]"],
      [180, "-1 0 0 -1 649 845", "[37 53 649 845]"],
      [270, "0 -1 1 0 37 665", "[37 53 829 665]"],
    ]) {
      const bytes = buildSyntheticPdf(`q ${matrix} cm\n${stream}Q\n${extra}`, form, "", `${box} /Rotate ${degrees}`)
      const doc = await parsePdfDocument(bytes, { ocr: false })
      assert.equal(doc.markdown, flat.markdown, `/Rotate ${degrees}`)
      assert.deepEqual(doc.blocks, flat.blocks, `/Rotate ${degrees}`)
      assert.deepEqual(doc.pageQuality, flat.pageQuality)
    }
  })

  it("숫자 워터마크는 보존하고 쪽 번호만 거른다", async () => {
    const numbered = (n: string) => watermark.replace("DRAFT", n) + `BT /F1 10 Tf 290 20 Td (${n}) Tj ET\n`
    const doc = await read(numbered("1"))
    assert.equal(doc.markdown, "1")
    assert.deepEqual(doc.pages?.map(p => p.markdown), ["1"])
    const kept = await parsePdfDocument(buildSyntheticPdf(numbered("1")), { ocr: false, removeHeaderFooter: false })
    assert.equal(kept.markdown, "1\n\n1")
    assert.equal((await read(numbered("2026"))).markdown, "2026\n\n2026")
  })

  it("줄표로 감싼 숫자는 같은 쪽번호와 구분해 워터마크만 남긴다", async () => {
    const doc = await read(watermark.replace("DRAFT", "- 12 -") +
      "BT /F1 10 Tf 50 510 Td (Body text.) Tj ET\nBT /F1 10 Tf 290 20 Td (- 12 -) Tj ET\n")
    assert.deepEqual(doc.blocks.map(b => b.text), ["- 12 -", "Body text.", "- 12 -"])
    assert.equal(doc.markdown, "- 12 -\n\nBody text.")
    assert.equal(doc.pages?.[0].markdown, doc.markdown)
  })

  it("스캔 첫 줄의 숫자 워터마크를 따로 남기고 본문 끝의 쪽번호만 거른다", async () => {
    const doc = await parsePdfDocument(buildSyntheticPdf(scan + watermark.replace("DRAFT", "- 12 -")), {
      ocrWatermark: true, ocr: async () => "- 12 -\nScanned body.\n- 12 -",
    })
    assert.deepEqual(doc.blocks.filter(b => b.type === "paragraph").map(b => b.text), ["- 12 -", "Scanned body.\n- 12 -"])
    assert.equal(doc.markdown, "- 12 -\n\nScanned body.")
    assert.equal(doc.pages?.[0].markdown, doc.markdown)
  })

  it("워터마크가 줄표 하나여도 스캔의 다음 줄 쪽번호를 함께 남기지 않는다", async () => {
    const doc = await parsePdfDocument(buildSyntheticPdf(scan + watermark.replace("DRAFT", "-")), {
      ocrWatermark: true, ocr: async () => "-\n- 12 -\nScanned body.",
    })
    assert.equal(doc.markdown, "-\nScanned body.")
    assert.equal(doc.pages?.[0].markdown, doc.markdown)
  })

  it("본문을 가로지르는 반투명 대각선 문구는 OCR 설정과 무관하게 표와 분리한다", async () => {
    const clean = await read(body)
    const mark = untagged("DRAFT")
    for (const stream of [mark + body, body + mark, body + "q 2.12 -2.12 2.12 2.12 145 650 cm /Fade gs /Mark Do Q\n"]) {
      const bytes = buildSyntheticPdf(stream, form)
      for (const ocrWatermark of [undefined, false, true]) {
        const doc = await parsePdfDocument(bytes, { ocr: false, ocrWatermark })
        assert.equal(doc.markdown, "DRAFT\n\n" + clean.markdown)
        assert.deepEqual(doc.blocks.slice(1), clean.blocks)
        assert.equal(doc.pageQuality?.[0]?.textChars, 54)
      }
    }
  })

  const middle = "0.707 0.707 -0.707 0.707 225 330"
  const line = (y: number) =>
    `BT /F1 12 Tf 50 ${y} Td (The documentation for this proposal includes the annual accounts and the original invoices.) Tj ET\n`
  const prose = [430, 395, 360].map(line).join("")
  const medium = untagged("REVIEW", middle, 56, "/Medium gs")

  it("쪽 가운데 사선이 짧은 두 열 사이를 세 행에 걸쳐 지나면 표와 분리한다", async () => {
    const cells = rows.map(([item, amount], i) => {
      const y = 430 - 30 * i
      return `BT /F1 11 Tf 105 ${y} Td (${item}) Tj ET\nBT /F1 11 Tf 435 ${y} Td (${amount}) Tj ET\n`
    }).join("")
    const clean = await read(cells)
    assert.deepEqual(clean.blocks[0].table?.cells.map(row => row.map(cell => cell.text)), rows)
    for (const mark of [medium, untagged("REVIEW", "0.259 -0.966 0.966 0.259 275 505", 56)]) {
      const doc = await read(cells + mark, form)
      assert.equal(doc.blocks[0].text, "REVIEW", doc.markdown)
      assert.deepEqual(doc.blocks.slice(1), clean.blocks)
    }
  })

  it("좌우 눈금이나 위치가 다른 차트 값 사이의 사선 제목은 그대로 둔다", async () => {
    for (const values of [
      [10, 20, 30].map((value, i) => [[42, value], [550, value]]),
      [0, 1, 2].map(i => [[50 + i * 30, "USD 150"], [440 - i * 30, "USD 380"]]),
    ]) {
      const chart = "60 500 m 60 290 l 540 290 l 540 500 l S\n" + values.map((row, i) =>
        row.map(([x, value]) => `BT /F1 11 Tf ${x} ${430 - 30 * i} Td (${value}) Tj ET\n`).join("")).join("")
      const title = untagged("SALES", middle, 56, "/Medium gs")
      assert.deepEqual((await read(chart + title, form)).blocks,
        (await read(chart + title.replace("/Medium gs", "0 g"), form)).blocks)
    }
  })

  it("45% 채우기 사선은 쪽 가운데에서 본문 두 줄을 직접 가를 때 분리한다", async () => {
    const clean = await read(prose)
    for (const stream of [prose + medium, medium + prose]) {
      const doc = await read(stream, form)
      assert.equal(doc.blocks[0].text, "REVIEW")
      assert.deepEqual(doc.blocks.slice(1), clean.blocks)
      assert.equal(doc.pageQuality?.[0].textChars, clean.pageQuality![0].textChars + 6)
    }
  })

  const splitLabel = (stream: string) => stream.replace("(REVIEW) Tj", "(RE) Tj /Span BMC (VI) Tj EMC (EW) Tj")

  it("본문보다 먼저 찍은 불투명한 옅은 사선은 긴 글줄 세 줄을 가르면 따로 읽는다", async () => {
    const clean = await read(prose)
    for (const label of [untagged("REVIEW", middle, 56, "0.84 g"),
      untagged("REVIEW", "0.707 -0.707 0.707 0.707 225 465", 56, "0.94 0.88 0.78 rg")]) {
      for (const mark of [label, splitLabel(label)]) {
        const doc = await read(mark + prose)
        assert.equal(doc.blocks[0].text, "REVIEW")
        assert.deepEqual(doc.blocks.slice(1), clean.blocks)
        assert.equal(doc.pageQuality?.[0].textChars, clean.pageQuality![0].textChars + 6)
      }
    }
  })

  it("불투명한 사선이 나중에 그린 사각형에 완전히 가려지면 다시 꺼내지 않는다", async () => {
    const cover = "q 1 g 0 0 612 792 re f Q\n"
    const mark = untagged("REVIEW", middle, 56, "0.88 0.91 0.82 rg")
    const doc = await read(mark + cover + prose)
    assert.deepEqual(doc.blocks, (await read(cover + prose)).blocks)
    assert.ok(!doc.markdown.includes("REVIEW"))
  })

  it("옅은 바탕 문구의 공백을 따로 그려도 낱말과 본문을 그대로 읽는다", async () => {
    const mark = untagged("IN REVIEW", middle, 52, "0.84 g")
    const whole = await read(mark + prose)
    assert.equal(whole.blocks[0].text, "IN REVIEW")
    for (const parts of ["(IN) Tj /Span BMC ( ) Tj EMC (REVIEW) Tj", "(IN ) Tj /Span BMC (REVIEW) Tj EMC"]) {
      const split = await read(mark.replace("(IN REVIEW) Tj", parts) + prose)
      assert.deepEqual(split.blocks, whole.blocks)
      assert.deepEqual(split.pageQuality, whole.pageQuality)
    }
  })

  it("문구와 본문 사이에 그린 도형이나 그림이 문구에 닿을 수 있으면 분리를 보류한다", async () => {
    const mark = untagged("REVIEW", middle, 56, "0.84 g")
    const image = "BI /W 1 /H 1 /CS /RGB /BPC 8 ID \xff\x00\x00 EI"
    for (const drawing of [
      "q 1 g 180 365 220 120 re f Q\n", `q 220 0 0 120 180 365 cm ${image} Q\n`,
      "q 1 g 10 730 m 210 240 410 240 600 730 c h f Q\n",
      "q 1 g 1 0 0 1 0 -360 cm 180 730 m 400 730 l 280 780 l h f Q\n",
      "q 1 g 20 730 60 25 re 220 380 50 40 re f Q\n",
      "q 1 G 450 w 30 640 m 250 633 l 570 640 l S Q\n",
    ]) {
      const space = "BT /F1 10 Tf 25 540 Td ( ) Tj ET\n"
      for (const stream of [mark + drawing, space + mark + drawing, mark + space + drawing]) {
        const pale = await read(stream + prose)
        const title = await read(stream.replace("0.84 g", "0 g") + prose)
        assert.deepEqual(pale.blocks, title.blocks, stream)
      }
    }
    const clean = await read(prose)
    for (const header of [
      "q 0.7 g 0 730 612 50 re f Q\n", `q 612 0 0 50 0 730 cm ${image} Q\n`,
      "q 0.5 g 180 730 m 400 730 l 280 780 l h f Q\n",
      "q 0.5 g 1 0 0 1 0 360 cm 10 380 m 210 330 410 330 600 380 c h f* Q\n",
      "q 0.5 g 20 730 60 25 re 220 730 50 40 re f Q\n",
    ]) {
      const above = await read(mark + header + prose)
      assert.equal(above.blocks[0].text, "REVIEW")
      assert.deepEqual(above.blocks.slice(1), clean.blocks)
    }
  })

  it("보이지 않는 OCR 글 뒤에 스캔을 그린 쪽에서는 스캔까지 가림을 확인한다", async () => {
    const layer = prose.replaceAll("BT", "BT 3 Tr")
    const header = "q 0.8 g 20 730 m 240 730 l 100 770 l h f Q\n"
    const label = untagged("REVIEW", middle, 56, "0.84 g")
    for (const mark of [label, splitLabel(label)]) {
      // 글의 순서가 같은 두 파일에서 스캔 그림의 순서만 바꾼다.
      const behind = await read(mark + header + layer + scan)
      const plain = await read(mark.replace("0.84 g", "0 g") + header + layer + scan)
      assert.deepEqual(behind.blocks, plain.blocks)
      const over = await read(scan + mark + header + layer)
      assert.equal(over.blocks[0].text, "REVIEW")
      assert.deepEqual(over.blocks.slice(1), (await read(scan + header + layer)).blocks)
    }
  })

  it("옅은 대각선이라도 본문 뒤에 그린 제목·짧은 본문·숫자 줄·링크·흰 글자는 그대로 둔다", async () => {
    const mark = untagged("REVIEW", middle, 56, "0.84 g")
    const numbers = [430, 395, 360].map(y =>
      `BT /F1 10 Tf 50 ${y} Td (0123456789 0123456789 0123456789 0123456789 0123456789 0123456789) Tj ET\n`).join("")
    const dark = mark.replace("0.84 g", "0 g")
    const twoLines = line(360) + line(395)
    for (const [stream, plain] of [[prose + mark, prose + dark], [mark + twoLines, dark + twoLines],
      [mark + numbers, dark + numbers], [mark.replace("0.84 g", "1 g") + prose, dark + prose],
      [mark.replace("0.84 g", "0.4 0.9 1 rg") + prose, dark + prose],
      [mark.replace("0.84 g", "0.99 g /Dark gs") + prose, dark + prose]]) {
      const white = /(?:^|\s)(?:1|0\.99) g\b/.test(stream)
      const { blocks } = await read(stream, form)
      // 흰 종이 위의 흰 글자는 자리만 그대로고 "보이지 않는 글" 표시가 붙는다
      assert.equal(blocks.some(b => b.invisibleText?.some(t => t.reason === "color")), white, stream.slice(0, 80))
      assert.deepEqual(blocks.map(({ invisibleText: _, ...b }) => b), (await read(plain, form)).blocks)
    }
    const linked = (label: string) => parsePdfDocument(buildSyntheticPdf(label + prose, "", "", linkedPage(url, "220 325 390 505")), { ocr: false })
    assert.deepEqual((await linked(mark)).blocks, (await linked(dark)).blocks)
  })

  it("같은 줄을 여러 조각으로 찍어도 사선 문구와 본문을 한 덩이로 찍었을 때처럼 읽는다", async () => {
    for (const label of [medium, untagged("REVIEW", "0.966 0.259 -0.259 0.966 195 355", 56)]) {
      for (const stream of [prose + label, label + prose]) {
        const whole = await read(stream, form)
        const split = await read(splitLabel(stream), form)
        assert.equal(whole.blocks[0].text, "REVIEW")
        assert.deepEqual(split.blocks, whole.blocks)
        assert.deepEqual(split.pageQuality, whole.pageQuality)
      }
    }
  })

  it("쪽 중심 밖에서도 긴 본문 세 줄을 직접 가로지르는 사선 문구는 분리한다", async () => {
    const text = [580, 545, 510].map(line).join("")
    const clean = await read(text)
    for (const matrix of ["0.707 0.707 -0.707 0.707 155 480", "0.707 -0.707 0.707 0.707 215 615"]) {
      const mark = untagged("REVIEW", matrix, 56, "/Medium gs")
      for (const label of [mark, splitLabel(mark)]) {
        const doc = await read(text + label, form)
        assert.equal(doc.blocks[0].text, "REVIEW")
        assert.deepEqual(doc.blocks.slice(1), clean.blocks)
        assert.equal(doc.pageQuality?.[0].textChars, clean.pageQuality![0].textChars + 6)
      }
    }
  })

  it("큰 사선이 좁은 단의 긴 본문 세 줄을 가르면 본문 글자 크기로 폭을 잰다", async () => {
    const rows = (text: string, at = (_y: number) => 103) =>
      [510, 545, 580].map(y => `BT /F1 9 Tf ${at(y)} ${y} Td ${text} ET\n`).join("")
    const mark = untagged("REVIEW", "0.707 0.707 -0.707 0.707 120 460", 90, "/Medium gs")
    for (const text of [rows("(Each item has a separate code.) Tj"),
      rows("(Each item) Tj /Span BMC ( has a separate) Tj EMC ( code.) Tj")]) {
      const clean = await read(text)
      for (const label of [mark, splitLabel(mark)]) {
        const doc = await read(text + label, form)
        assert.equal(doc.blocks[0].text, "REVIEW")
        assert.deepEqual(doc.blocks.slice(1), clean.blocks)
      }
    }
    // 긴 일련번호나 끝만 살짝 닿은 글줄은 긴 본문으로 세지 않는다.
    for (const text of [rows("(012345678901234567890123456) Tj"),
      rows("(Each item has a separate code.) Tj", y => y - 342)]) {
      const opaque = await read(text + mark.replace("/Medium gs", "0 g"), form)
      assert.deepEqual((await read(text + mark, form)).blocks, opaque.blocks)
    }
  })

  it("한 곳에 몰린 줄이나 짧은 눈금, 두 줄에만 걸친 사선 문구는 쪽 중심 밖에서 분리하지 않는다", async () => {
    const mark = untagged("REVIEW", "0.707 0.707 -0.707 0.707 155 480", 56, "/Medium gs")
    for (const text of [
      [510, 580].map(line).join(""),
      [510, 515, 520].map(line).join(""),
      [510, 545, 580].map(y => `BT /F1 12 Tf ${y - 330} ${y} Td (100) Tj ET\n`).join(""),
    ]) {
      assert.deepEqual((await read(text + mark, form)).blocks, (await read(text + mark.replace("/Medium gs", "0 g"), form)).blocks)
    }
  })

  it("다른 줄의 링크는 그대로 두고 본문을 가로지르는 사선 문구를 분리한다", async () => {
    const bodyLink = "BT /F1 12 Tf 55 695 Td (Read the original report) Tj ET\n"
    const parse = (s: string, rect: string) =>
      parsePdfDocument(buildSyntheticPdf(s, form, "", linkedPage(url, rect)), { ocr: false })
    for (const rect of ["50 690 225 710", "225 710 50 690"]) {
      const clean = await parse(bodyLink + prose, rect)
      assert.ok(clean.markdown.includes(url))
      for (const mark of [medium, splitLabel(medium)]) {
        const doc = await parse(bodyLink + prose + mark, rect)
        assert.equal(doc.blocks[0].text, "REVIEW")
        assert.deepEqual(doc.blocks.slice(1), clean.blocks)
        assert.equal(doc.pageQuality![0].textChars, clean.pageQuality![0].textChars + 6)
      }
    }
    // 사선 끝 또는 이어 붙인 글의 기준선에 걸린 링크는 분리 전의 판정을 지킨다.
    for (const rect of ["320 455 390 508", "293 326 470 338"]) {
      const stream = prose + splitLabel(medium)
      assert.deepEqual((await parse(stream, rect)).blocks, (await parse(stream.replace("/Medium gs", "0 g"), rect)).blocks)
    }
  })

  it("사선을 둘러싼 사각형의 빈 모서리에 있는 본문 링크는 문구와 겹치지 않는다", async () => {
    const text = "BT /F1 12 Tf 100 470 Td (Read the original report) Tj ET\n" + prose
    for (const rect of ["98 468 240 485", "240 485 98 468"]) {
      const parse = (label: string) =>
        parsePdfDocument(buildSyntheticPdf(text + label, form, "", linkedPage(url, rect)), { ocr: false })
      const clean = await parse("")
      assert.ok(clean.markdown.includes(`[Read the original report](${url})`))
      for (const label of [medium, splitLabel(medium)]) {
        const doc = await parse(label)
        assert.equal(doc.blocks[0].text, "REVIEW")
        assert.deepEqual(doc.blocks.slice(1), clean.blocks)
      }
    }
  })

  it("회전 쪽의 본문 링크와 사선을 구별하고 조각 하나에 걸린 주소도 지킨다", async () => {
    const heading = "BT /F1 12 Tf 55 695 Td (Read the original report) Tj ET\n"
    const stream = `q 0 1 -1 0 829 53 cm\n${heading}${prose}${splitLabel(medium)}Q\n`
    const box = linkedPage(url, "119 103 139 278", "[37 53 829 665] /Rotate 90")
    const doc = await parsePdfDocument(buildSyntheticPdf(stream, form, "", box), { ocr: false })
    assert.equal(doc.blocks[0].text, "REVIEW")
    assert.ok(doc.markdown.includes(`[Read the original report](${url})`))
    const link = linkedPage(url, "354 348 448 361")
    const steep = untagged("REVIEW", "0.259 0.966 -0.966 0.259 275 280", 56, "/Medium gs")
      .replace("(REVIEW) Tj", "(RE) Tj /Span BMC (VIEW) Tj EMC")
    const parse = (s: string) => parsePdfDocument(buildSyntheticPdf(prose + s, form, "", link), { ocr: false })
    const opaque = await parse(steep.replace("/Medium gs", "0 g"))
    assert.ok(opaque.markdown.includes(url), opaque.markdown)
    assert.deepEqual((await parse(steep)).blocks, opaque.blocks)
  })

  it("한 줄을 낱말로 나눠 그려도 사선이 직접 가른 본문 세 줄을 알아본다", async () => {
    const words = "(Every) Tj /Span BMC ( entry) Tj EMC ( lists) Tj /Span BMC ( the) Tj EMC ( quantity) Tj /Span BMC ( and) Tj EMC ( price.) Tj"
    const text = [510, 545, 580].map(y => `BT /F1 12 Tf 120 ${y} Td ${words} ET\n`).join("")
    const mark = untagged("REVIEW", "0.707 0.707 -0.707 0.707 155 480", 56, "/Medium gs")
    const doc = await read(text + mark, form)
    assert.equal(doc.blocks[0].text, "REVIEW")
    assert.deepEqual(doc.blocks.slice(1), (await read(text)).blocks)
    // 폭을 더하면 긴 본문처럼 보여도 열 간격을 가로지른 두 조각은 한 줄로 잇지 않는다.
    const cells = [510, 545, 580].map(y =>
      `BT /F1 12 Tf 55 ${y} Td (Budget forecast) Tj ET BT /F1 12 Tf 350 ${y} Td (Current quarter) Tj ET\n`).join("")
    assert.deepEqual((await read(cells + mark, form)).blocks, (await read(cells + mark.replace("/Medium gs", "0 g"), form)).blocks)
  })

  it("문구의 기준선 대신 획 안쪽이 긴 본문 세 줄과 겹쳐도 분리한다", async () => {
    const text = [543, 565, 587].map(line).join("")
    const title = untagged("REVIEW", "0.966 0.259 -0.259 0.966 155 458", 76, "/Medium gs")
    const doc = await read(text + title, form)
    assert.equal(doc.blocks[0].text, "REVIEW")
    assert.deepEqual(doc.blocks.slice(1), (await read(text)).blocks)
  })

  it("중간 농도의 제목·여백 글·링크와 더 진한 글은 본문에 둔다", async () => {
    for (const stream of [
      body + untagged("REVIEW", diagonal, 56, "/Medium gs"),
      line(395) + medium,
      line(620) + line(593) + untagged("REVIEW", diagonal, 56, "/Medium gs"),
      prose + medium + untagged("SALES", diagonal, 56, "/Medium gs"),
      prose + medium.replace("/Medium", "/Dark"),
      prose + medium.replace("(REVIEW) Tj", "(RE) Tj /Span BMC 0 8 Td (VIEW) Tj EMC"),
      prose + medium.replace("BT", "BT 2 Tr"),
      prose + medium.replace("(REVIEW) Tj", "(REV) Tj /Fade gs (IEW) Tj"),
    ]) {
      const opaque = await read(stream.replace(/\/(Medium|Dark|Fade) gs/g, "0 g"), form)
      assert.deepEqual((await read(stream, form)).blocks, opaque.blocks, stream)
    }
    const linked = (stream: string) => parsePdfDocument(buildSyntheticPdf(stream, form, "", linkedPage(url, "220 325 390 505")), { ocr: false })
    const doc = await linked(prose + medium)
    assert.deepEqual(doc.blocks, (await linked(prose + medium.replace("/Medium gs", "0 g"))).blocks)
    assert.ok(doc.markdown.includes(url))
    const split = splitLabel(prose + medium)
    assert.deepEqual((await linked(split)).blocks, (await linked(split.replace("/Medium gs", "0 g"))).blocks)
  })

  it("15도와 75도 사선도 가운데에서 두 줄을 직접 가르면 분리한다", async () => {
    const clean = await read(prose)
    for (const matrix of ["0.966 0.259 -0.259 0.966 195 355", "0.259 -0.966 0.966 0.259 275 505"]) {
      for (const paint of ["/Fade gs", "/Medium gs"]) {
        const mark = untagged("REVIEW", matrix, 56, paint)
        const doc = await read(prose + mark, form)
        assert.equal(doc.blocks[0].text, "REVIEW", matrix)
        assert.deepEqual(doc.blocks.slice(1), clean.blocks)
        assert.deepEqual((await read(line(395) + mark, form)).blocks,
          (await read(line(395) + mark.replace(paint, "0 g"), form)).blocks)
      }
    }
  })

  it("가로나 세로에 가까운 글은 본문 여러 줄과 겹쳐도 그대로 둔다", async () => {
    for (const matrix of ["0.985 0.174 -0.174 0.985 195 359", "0.174 -0.985 0.985 0.174 285 510"]) {
      const mark = untagged("REVIEW", matrix, 56)
      const opaque = await read(prose + mark.replace("/Fade gs", "0 g"), form)
      assert.deepEqual((await read(prose + mark, form)).blocks, opaque.blocks)
    }
  })

  const taggedCopy = (paint = "") =>
    `/Artifact /WM BDC q ${paint} BT /F1 16 Tf 110 430 Td (COPY) Tj ET Q EMC\n`

  it("태그가 있는 문구 앞뒤의 반투명 사선도 분리하고 표와 본문 글자 수를 지킨다", async () => {
    const mark = untagged("DRAFT")
    const plain = await read(body + mark, form)
    const diagonalCopy = "/Artifact /WM BDC\n" + untagged("COPY", "0.707 0.707 -0.707 0.707 110 430", 44) + "EMC\n"
    for (const copy of [taggedCopy(), taggedCopy("/Fade gs"), diagonalCopy]) {
      for (const mixed of [copy + mark, mark + copy]) {
        const doc = await read(body + mixed, form)
        assert.equal(doc.blocks[0].text, "DRAFT COPY")
        assert.deepEqual(doc.blocks.slice(1), plain.blocks.slice(1))
        assert.deepEqual(doc.pageQuality, plain.pageQuality)
      }
    }
    const repeated = await read(body + taggedCopy().replace("COPY", "DRAFT") + mark, form)
    assert.equal(repeated.blocks[0].text, "DRAFT DRAFT")
    assert.deepEqual(repeated.blocks.slice(1), plain.blocks.slice(1))
    assert.deepEqual(repeated.pageQuality, plain.pageQuality)
  })

  it("닫히지 않은 태그 안의 다른 사선과 태그 밖 두 사선은 본문으로 둔다", async () => {
    const mark = untagged("DRAFT"), extra = untagged("SALES", "0.707 0.707 -0.707 0.707 120 185")
    for (const stream of [taggedCopy() + mark + extra, mark + "/Artifact /WM BDC\n" + extra]) {
      const doc = await read(body + stream, form)
      assert.deepEqual(doc.blocks, (await read(body + stream.replaceAll("/Fade gs", "0 g"), form)).blocks)
    }
  })

  it("추론한 표시 문구를 빼고 양쪽 본문 길이를 비교해 더 많이 읽은 OCR만 채택한다", async () => {
    const short = "BT /F1 12 Tf 190 620 Td (7002) Tj ET\nBT /F1 12 Tf 215 645 Td (8003) Tj ET\n"
    const pdf = buildSyntheticPdf(scan + short + untagged("DRAFT"), form)
    for (const prefix of ["DRAFT\n", ""]) {
      const more = await parsePdfDocument(pdf, { ocr: async () => prefix + "7002 8003 OK" })
      assert.equal(more.pageQuality?.[0].textChars, 13)
      assert.equal(more.blocks[0].text, "DRAFT")
      assert.ok(more.pageQuality?.[0].ocrApplied, more.markdown)
      assert.equal(more.blocks[1].text, "7002 8003 OK")
      const same = await parsePdfDocument(pdf, { ocr: async () => prefix + "7002 8003" })
      assert.ok(!same.pageQuality?.[0].ocrApplied)
    }
  })

  it("본문 두 줄에 걸친 임의 문구는 이스케이프하고 외부 OCR을 부르지 않는다", async () => {
    const prose = "BT /F1 12 Tf 50 618 Td (A long paragraph crossing the seal, from a plain registration form.) Tj ET\n" +
      "BT /F1 12 Tf 50 590 Td (Payment due today. Retain your receipt for verification.) Tj ET\n"
    const mark = untagged("A$<u>B", "0.866 0.5 -0.5 0.866 120 570")
    let calls = 0
    const doc = await parsePdfDocument(buildSyntheticPdf(prose + mark, form), {
      ocr: async () => { calls++; return "unexpected" },
    })
    assert.equal(calls, 0)
    assert.equal(doc.blocks[0].text, "A\\$\\<u>B")
    assert.deepEqual(doc.blocks.slice(1), (await read(prose)).blocks)
    const mixed = await read(prose + taggedCopy() + mark, form)
    assert.equal(mixed.blocks[0].text, "A\\$\\<u>B COPY")
    assert.deepEqual(mixed.pageQuality, doc.pageQuality)
  })

  it("분리한 글자도 텍스트층 글자 수에 넣어 짧은 쪽을 스캔으로 오인하지 않는다", async () => {
    const short = "BT /F1 12 Tf 50 620 Td (AA) Tj ET BT /F1 12 Tf 340 620 Td (12) Tj ET\n" +
      "BT /F1 12 Tf 50 593 Td (BB) Tj ET BT /F1 12 Tf 340 593 Td (34) Tj ET\n"
    const bytes = buildSyntheticPdf(short + untagged("DRAFT"), form)
    const doc = await parsePdfDocument(bytes, { ocr: false })
    assert.equal(doc.blocks[0].text, "DRAFT")
    assert.equal(doc.pageQuality?.[0]?.textChars, 13)
    assert.ok(!doc.isImageBased)
  })

  it("표지의 기관명과 날짜 사이에 놓인 제목은 쪽 가운데라도 그대로 둔다", async () => {
    const cover = "BT /F1 12 Tf 50 750 Td (Department of sales) Tj ET\nBT /F1 12 Tf 470 120 Td (June 2026) Tj ET\n"
    const title = untagged("SALES", "0.707 0.707 -0.707 0.707 225 330", 56)
    assert.deepEqual((await read(cover + title, form)).blocks, (await read(cover + title.replace("/Fade gs", "0 g"), form)).blocks)
  })

  it("두 막대의 값에 윗변이 닿는 대각선 차트 제목은 그대로 둔다", async () => {
    const chart = "60 600 m 60 188 l 550 188 l S\n" +
      "q 0.65 g 198 188 25 200 re f 229 188 25 228 re f Q\n" +
      "BT /F1 10 Tf 195 395 Td (USD 120) Tj ET\nBT /F1 10 Tf 226 423 Td (USD 145) Tj ET\n"
    const title = untagged("SALES", "0.707 0.707 -0.707 0.707 225 330", 56)
    const years = "BT /F1 12 Tf 200 160 Td (2022) Tj ET\nBT /F1 12 Tf 232 160 Td (2023) Tj ET\n"
    for (const prefix of [chart, chart + years, chart + years + taggedCopy(),
      chart + years + "BT /F1 12 Tf 225 650 Td (Annual sales) Tj ET\n"]) {
      const opaque = await read(prefix + title.replace("/Fade gs", "0 g"), form)
      assert.deepEqual((await read(prefix + title, form)).blocks, opaque.blocks)
    }
  })

  it("표시 문구의 위쪽이 두 본문 줄을 덮는 경우에도 순서를 지킨다", async () => {
    const prose = "BT /F1 10 Tf 195 395 Td (Current month 12000 USD) Tj ET\nBT /F1 10 Tf 226 423 Td (Invoiced items 145) Tj ET\n"
    const mark = untagged("DRAFT", "0.707 0.707 -0.707 0.707 225 330", 56)
    const doc = await read(prose + mark, form)
    assert.equal(doc.blocks[0].text, "DRAFT")
    assert.deepEqual(doc.blocks.slice(1), (await read(prose)).blocks)
  })

  it("표 가운데 빈칸만 가로지른 문구도 채우기가 흐릴 때만 분리한다", async () => {
    const grid = [225, 300, 395, 510, 585].map(y => `65 ${y} m 545 ${y} l S\n`).join("") +
      [65, 175, 395, 545].map(x => `${x} 225 m ${x} 585 l S\n`).join("")
    const labels = [[80, 540, "Name"], [246, 540, "Detail"], [440, 540, "Total"], [80, 430, "Note"],
      [80, 343, "Filed"], [80, 250, "Data"], [246, 250, "Address"], [440, 250, "1750"]]
      .map(([x, y, t]) => `BT /F1 12 Tf ${x} ${y} Td (${t}) Tj ET\n`).join("")
    const mark = untagged("DRAFT", "0.707 0.707 -0.707 0.707 225 330", 56)
    const clean = await read(grid + labels)
    const faint = await read(grid + labels + mark, form)
    const opaque = await read(grid + labels + mark.replace("/Fade gs", "0 g"), form)
    assert.equal(clean.blocks[0].table?.cells[2][1].text, "")
    assert.equal(opaque.blocks[0].table?.cells[2][1].text, "DRAFT")
    assert.equal(faint.blocks[0].text, "DRAFT")
    assert.deepEqual(faint.blocks.slice(1), clean.blocks)
  })

  it("쪽 가운데 도표 눈금 사이의 반투명 범례는 그대로 둔다", async () => {
    const chart = "60 600 m 60 188 l 550 188 l S\n" +
      [0, 20, 40, 60, 80, 100].map((v, i) => `BT /F1 12 Tf 33 ${205 + 74 * i} Td (${v}) Tj ET\n`).join("") +
      [0, 10, 20, 30, 40, 50].map((v, i) => `BT /F1 12 Tf ${70 + 86 * i} 160 Td (${v}) Tj ET\n`).join("")
    const legend = untagged("SALES", "0.707 0.707 -0.707 0.707 225 330", 56)
    const opaque = await read(chart + legend.replace("/Fade gs", "0 g"), form)
    const faint = await read(chart + legend, form)
    assert.deepEqual(faint.blocks, opaque.blocks)
  })

  const scanTitle = "RESTRICTED HANDLING ONLY"
  const scanMark = untagged(scanTitle, "0.707 0.707 -0.707 0.707 75 110", 48)
  const counter = (n = "1", x = 290, y = 20) => `BT /F1 11 Tf ${x} ${y} Td (${n}) Tj ET\n`

  it("스캔 한 쪽에 대각선 문구만 있어도 본문을 OCR로 읽고 문구는 남긴다", async () => {
    for (const label of ["RESTRICTED HANDLING ONLY", "DRAFT"]) {
      const mark = untagged(label, "0.707 0.707 -0.707 0.707 75 110", 48)
      const bytes = buildSyntheticPdf(scan + mark, form)
      const off = await parsePdfDocument(bytes, { ocr: false })
      assert.equal(off.markdown, label)
      let calls = 0
      const doc = await parsePdfDocument(bytes, { ocr: async () => { calls++; return "Scanned body." } })
      assert.equal(calls, 1)
      assert.equal(doc.markdown, label + "\n\nScanned body.")
    }
  })

  for (const [name, stream, label, chars] of [
    ["쪽 번호", scanMark + counter(), scanTitle, 1],
    ["태그 문구", scanMark + taggedCopy(), "COPY " + scanTitle, 0],
    ["반투명 태그 문구와 번호", taggedCopy("/Fade gs") + counter() + scanMark, "COPY " + scanTitle, 1],
  ] as const) it(`스캔의 사선과 ${name}만으로 본문 OCR을 건너뛰지 않는다`, async () => {
    const bytes = buildSyntheticPdf(scan + stream, form)
    const off = await parsePdfDocument(bytes, { ocr: false, removeHeaderFooter: false })
    assert.ok(off.warnings?.some(w => w.code === "NEEDS_OCR"))
    assert.equal(off.pageQuality?.[0]?.textChars, chars)
    assert.equal(off.markdown, label + (chars ? "\n\n1" : ""))
    let calls = 0
    const on = await parsePdfDocument(bytes, { ocr: async () => { calls++; return "Scanned body." } })
    assert.equal(calls, 1)
    assert.equal(on.markdown, label + "\n\nScanned body.")
  })

  it("쪽 번호는 원점과 회전을 반영한 여백에서만 찾는다", async () => {
    for (const [matrix, box] of [
      ["1 0 0 1 180 330", "[180 330 792 1122]"],
      ["0 1 -1 0 829 53", "[37 53 829 665] /Rotate 90"],
      ["-1 0 0 -1 649 845", "[37 53 649 845] /Rotate 180"],
      ["0 -1 1 0 37 665", "[37 53 829 665] /Rotate 270"],
    ]) {
      const bytes = buildSyntheticPdf(`q ${matrix} cm\n` + scan + scanMark + counter() + "Q\n", form, "", box)
      const doc = await parsePdfDocument(bytes, { ocr: false, removeHeaderFooter: false })
      assert.equal(doc.markdown, scanTitle + "\n\n1")
      assert.equal(doc.pageQuality?.[0]?.textChars, 1)
      assert.ok(doc.warnings?.some(w => w.code === "NEEDS_OCR"))
    }
  })

  it("같은 스캔의 본문 숫자·금액·머리말과 불투명한 제목은 그대로 둔다", async () => {
    for (const [stream, kept] of [
      [scan + scanMark + counter("2026"), "2026"],
      [scan + scanMark + counter("72", 290, 755), "72"],
      [scan + scanMark + counter("1", 290, 340), "1"],
      [scan + scanMark + counter("1", 50, 20), "1"],
      [scan + scanMark + counter("Invoice", 50, 750), "Invoice"],
      [scan + scanMark + counter() + counter("1", 290, 755), "1"],
      [scan + scanMark + counter().replace("11 Tf", "32 Tf"), "1"],
      [scan + scanMark + counter().replace("290 20 Td", "0 1 -1 0 290 20 Tm"), "1"],
      [scan + scanMark.replace("/Fade gs", "0 g") + counter(), "1"],
      [scan + scanMark.replace("/Fade", "/Medium") + counter(), "1"],
      [scan + scanMark.replace(`(${scanTitle}) Tj`, "(RESTRICTED) Tj /Opaque gs ( HANDLING ONLY) Tj") + counter(), "1"],
      [scan + scanMark + untagged("DRAFT"), "DRAFT"],
      [scan.replace("612 0 0 792", "20 0 0 20") + scanMark + counter(), "1"],
    ]) {
      let calls = 0
      const doc = await parsePdfDocument(buildSyntheticPdf(stream, form), {
        ocr: async () => { calls++; return "unexpected" }, removeHeaderFooter: false,
      })
      assert.equal(calls, 0, stream)
      assert.ok(doc.markdown.includes(scanTitle), doc.markdown)
      assert.ok(doc.markdown.includes(kept), doc.markdown)
      assert.ok(!doc.warnings?.some(w => w.code === "NEEDS_OCR"))
    }
  })

  it("사선 조각을 붙인 뒤의 중심점만 그림에 들어가면 그림의 OCR 후보를 유지한다", async () => {
    const image = "q 240 0 0 145 319 235 cm BI /W 1 /H 1 /CS /RGB /BPC 8 ID \xff\x00\x00 EI Q\n"
    const stream = image + prose + splitLabel(medium)
    const off = await read(stream, form)
    assert.equal(off.blocks[0].text, "REVIEW")
    assert.ok(off.warnings?.some(w => w.code === "SKIPPED_IMAGE"))
    let calls = 0
    const on = await parsePdfDocument(buildSyntheticPdf(stream, form), {
      ocr: async () => { calls++; return "Chart total 431" },
    })
    assert.equal(calls, 1)
    assert.ok(on.markdown.includes("Chart total 431"))
  })

  it("그림 위에 있던 문구를 분리해도 글 없는 그림으로 바꾸지 않는다", async () => {
    const image = "q 210 0 0 150 120 535 cm BI /W 1 /H 1 /CS /RGB /BPC 8 ID \xff\x00\x00 EI Q\n"
    let calls = 0
    for (const extra of ["", taggedCopy()]) {
      const doc = await parsePdfDocument(buildSyntheticPdf(image + body + extra + untagged("DRAFT"), form), {
        ocr: async () => { calls++; return "unexpected" },
      })
      assert.equal(calls, 0)
      assert.equal(doc.blocks[0].text, extra ? "DRAFT COPY" : "DRAFT")
      assert.ok(!doc.warnings?.some(w => w.code === "SKIPPED_IMAGE" || w.code === "OCR_FAILED"))
    }
  })

  it("같은 자리의 불투명한 대각선 제목은 회색이어도 본문으로 읽는다", async () => {
    for (const paint of ["0 g", "0.85 g", "1 g", "0 0 1 rg"]) {
      const doc = await read(body + untagged("DRAFT", diagonal, 72, paint), form)
      assert.equal(doc.markdown.match(/DRAFT/g)?.length, 2)
      assert.notEqual(doc.blocks[0].text, "DRAFT")
    }
  })

  it("대각선 글에 불투명한 윤곽선이나 글자 클립이 있으면 반투명 채우기만으로 분리하지 않는다", async () => {
    const mark = untagged("DRAFT")
    await verify(body + mark.replace("BT", "BT 0 Tr"), form)
    for (const mode of [1, 2, 4, 5, 6]) {
      const title = mark.replace("BT", `BT ${mode} Tr`)
      const opaque = await read(body + title.replace("/Fade gs", "0 g"), form)
      const faint = await read(body + title, form)
      assert.deepEqual(faint.blocks, opaque.blocks, `${mode} Tr`)
    }
  })

  it("채우기와 긋기, 보이지 않는 글, 한 낱말 중간에 바뀐 불투명도를 구별한다", async () => {
    const mark = untagged("DRAFT")
    for (const alt of [
      mark.replace("/Fade", "/Stroke"), mark.replace("/Fade", "/Clear"),
      mark.replace("BT", "BT 3 Tr"), mark.replace("(DRAFT) Tj", "(DRA) Tj /Opaque gs (FT) Tj"),
    ]) {
      const doc = await read(body + alt, form)
      assert.notEqual(doc.blocks[0].text, "DRAFT")
      assert.equal(doc.pageQuality?.[0]?.textChars, 54)
    }
  })

  it("한 줄 제목, 도표 눈금 옆 범례, 작은 글씨, 가로·세로 글씨에는 투명도만으로 순서를 바꾸지 않는다", async () => {
    const chart = "60 370 m 60 185 l 420 185 l S\n" +
      [0, 20, 40, 60].map((v, i) => `BT /F1 10 Tf 36 ${200 + 45 * i} Td (${v}) Tj ET\n`).join("")
    for (const extra of [
      untagged("DRAFT", "0.707 0.707 -0.707 0.707 65 637"),
      chart + untagged("SALES", "0.707 0.707 -0.707 0.707 120 185"),
      untagged("DRAFT", diagonal, 14),
      untagged("DRAFT", "1 0 0 1 170 590"),
      untagged("DRAFT", "0 1 -1 0 170 545"),
      untagged("DRAFT") + untagged("COPY", "0.707 0.707 -0.707 0.707 50 270"),
    ]) {
      const opaque = await read(body + extra.replaceAll("/Fade gs", "0 g"), form)
      const faint = await read(body + extra, form)
      assert.deepEqual(faint.blocks, opaque.blocks, extra)
    }
  })

  for (const [position, matrix] of [
    ["오른쪽 위 모서리", "0.354 -0.354 0.354 0.354 520 770"],
    ["왼쪽 여백 세로", "0 1 -1 0 28 520"],
    ["표 위 대각선", "2.12 2.12 -2.12 2.12 170 590"],
  ]) {
    it(`${position}의 반투명 Form은 행·셀을 바꾸지 않는다`, async () => {
      await verify(body + placeForm(matrix), form)
    })
  }

  it("폭이 0인 워터마크도 본문의 숨은 글과 합쳐 한 번만 경고한다", async () => {
    const hidden = "BT /F1 12 Tf 0 0 0 1 100 400 Tm (HIDDEN) Tj ET\n"
    const visible = "BT /F1 18 Tf 70 388 Td (VISIBLE) Tj ET\n"
    for (const [extra, label] of [["", ""], [hidden.replace("400", "300"), visible]]) {
      const plain = await read(body + extra + hidden)
      const tagged = await read(body + extra + "/Artifact /WM BDC\n" + label + hidden + "EMC\n")
      assert.ok(plain.warnings?.some(w => w.code === "HIDDEN_TEXT_FILTERED"))
      assert.deepEqual(tagged.warnings, plain.warnings)
      assert.equal(tagged.markdown, (label ? "VISIBLE\n\n" : "") + plain.markdown)
      assert.deepEqual(tagged.pageQuality, plain.pageQuality)
    }
  })

  for (const [name, transform, partial, full] of [
    ["세로", "0 1 -1 0 58 400", "58 390 200 120", "30 390 200 120"],
    ["180도 회전", "-1 0 0 -1 180 390", "180 390 90 30", "100 365 90 30"],
    ["기울임", "1 0 -0.8 1 180 390", "180 390 90 30", "155 380 130 40"],
    ["세로 확대", "1 0 0 3 180 390", "175 385 100 35", "175 380 100 80"],
    ["가로 확대", "2 0 0 1 180 390", "175 380 110 50", "175 380 160 35"],
    ["가로 반전", "-100 Tz 1 0 0 1 180 390", "180 385 100 35", "100 380 90 40"],
  ]) it(`${name} 표시 문구는 글자 영역 전체를 덮은 경우에만 숨긴다`, async () => {
    const mark = `/Artifact /WM BDC q BT /F1 20 Tf ${transform} Tm (DRAFT) Tj ET Q EMC\n`
    const draw = (rect: string) => mark + `q 1 g ${rect} re f Q\n` + body
    await verify(draw(partial))
    const hidden = await read(draw(full))
    assert.equal(hidden.markdown, (await read(body)).markdown)
    assert.ok(hidden.warnings?.some(w => w.code === "HIDDEN_TEXT_FILTERED"))
  })

  it("표식 한 줄을 태그나 글꼴이 나눠도 진행 방향과 실제 공백을 지킨다", async () => {
    for (const matrix of ["1 0 0 1 110 430", "0 1 -1 0 110 430", "0.707 0.707 -0.707 0.707 110 430", "0.707 -0.707 0.707 0.707 110 430"]) {
      const tagged = (runs: string) => `/Artifact /WM BDC BT /F1 44 Tf ${matrix} Tm ${runs} ET EMC\n`
      await verify(body + tagged("(CONFI) Tj /Span BMC (DENTIAL) Tj EMC"), "", "CONFIDENTIAL")
      await verify(body + tagged("(STAFF ) Tj /Span BMC (ONLY) Tj EMC"), "", "STAFF ONLY")
      await verify(body + tagged("(INV-) Tj /arXivStAmP 44 Tf (12345) Tj"), "", "INV-12345")
    }
  })

  it("쪽 밖의 표식 조각을 이어서 드러내거나 같은 줄의 보이는 조각을 버리지 않는다", async () => {
    for (const [matrix, label] of [["-1 0 0 -1 60 470", "W"], ["1 0 0 1 -100 470", "M"]]) {
      const stream = `/Artifact /WM BDC BT /F1 200 Tf ${matrix} Tm (W) Tj /Span BMC (M) Tj EMC ET EMC\n`
      const doc = await read(body + stream)
      assert.equal(doc.blocks[0].text, label)
      assert.ok(doc.warnings?.some(w => w.code === "HIDDEN_TEXT_FILTERED"))
      assert.deepEqual(doc.blocks.slice(1), (await read(body)).blocks)
    }
  })

  it("다른 줄의 표식과 떨어진 문구를 한 낱말로 붙이지 않는다", async () => {
    const lower = "/Artifact /WM BDC BT /F1 24 Tf 100 210 Td (IN) Tj /Span BMC (TERNAL) Tj EMC ET EMC\n"
    const upper = "/Artifact /WM BDC BT /F1 24 Tf 100 650 Td (A) Tj 220 0 Td (B) Tj ET EMC\n"
    await verify(lower + body + upper, "", "A B INTERNAL")
    await verify(upper + body + lower, "", "A B INTERNAL")
    const first = "/Artifact /WM BDC BT /F1 24 Tf 100 650 Td (A) Tj ET EMC\n"
    const second = "/Artifact /WM BDC BT /F1 24 Tf 116.008 650 Td (B) Tj ET EMC\n"
    await verify(body + first + second, "", "A B")
  })

  it("한 대각선 문구의 조각이 금액 칸에 섞이지 않고 별개의 문구는 추정하지 않는다", async () => {
    const split = untagged("DRAFT").replace("(DRAFT) Tj", "(DR) Tj /Span BMC (AFT) Tj EMC")
    const doc = await read(body + split, form)
    assert.equal(doc.blocks[0].text, "DRAFT")
    assert.equal(doc.pageQuality?.[0].textChars, 54)
    assert.deepEqual(doc.blocks.slice(1), (await read(body)).blocks)
    const tagged = await read(body + split + taggedCopy(), form)
    assert.equal(tagged.blocks[0].text, "DRAFT COPY")
    assert.deepEqual(tagged.pageQuality, doc.pageQuality)
    const mixed = split.replace("(AFT)", "/Opaque gs (AFT)")
    const shifted = split.replace("(AFT)", "160 0 Td (AFT)")
    const interrupted = split.replace("(AFT)", "/Opaque gs (.) Tj EMC /Span BMC /Fade gs (AFT)")
    const suffix = mixed.replace("(DR)", "(DRAFT)").replace("(AFT)", "(ER)")
    const prefix = split.replace("170 590", "135 555").replace("(DR)", "/Opaque gs (X)").replace("(AFT)", "/Fade gs (DRAFT)")
    for (const stream of [mixed, shifted, interrupted, suffix, prefix]) {
      assert.deepEqual((await read(body + stream, form)).blocks, (await read(body + stream.replace("/Fade gs", "0 g"), form)).blocks)
    }
  })

  it("36pt 사선은 회전 행렬의 반올림과 무관하게 분리하고 35.9pt는 그대로 둔다", async () => {
    for (const m of ["0.707", "0.70710678", "0.707107"]) {
      const matrix = `${m} ${m} -${m} ${m} 75 110`
      const exact = await read(scan + untagged(scanTitle, matrix, 36), form)
      const small = await read(scan + untagged(scanTitle, matrix, 35.9), form)
      assert.equal(exact.pageQuality?.[0].textChars, 0)
      assert.ok(exact.warnings?.some(w => w.code === "NEEDS_OCR"))
      assert.equal(small.pageQuality?.[0].textChars, scanTitle.replace(/ /g, "").length)
      assert.ok(!small.warnings?.some(w => w.code === "NEEDS_OCR"))
    }
  })

  it("스캔 위의 한 대각선 문구가 여러 조각이어도 본문을 OCR로 읽는다", async () => {
    const mark = scanMark.replace(`(${scanTitle}) Tj`, "(RESTRICTED ) Tj /Span BMC (HAND) Tj EMC /arXivStAmP 48 Tf (LING ONLY) Tj")
    const bytes = buildSyntheticPdf(scan + mark, form)
    const off = await parsePdfDocument(bytes, { ocr: false })
    assert.equal(off.markdown, scanTitle)
    assert.equal(off.pageQuality?.[0].textChars, 0)
    let calls = 0
    const on = await parsePdfDocument(bytes, { ocr: async () => { calls++; return "Scanned body." } })
    assert.equal(calls, 1)
    assert.equal(on.markdown, scanTitle + "\n\nScanned body.")
  })

  it("이름으로 참조한 속성과 중첩된 내용도 EMC까지만 분리한다", async () => {
    const mark = "/Artifact /WM BDC\n/Span BMC\n" + placeForm("2 2 -2 2 170 590") + "EMC EMC\n"
    await verify(mark + body, form)
    await verify(body + "/Artifact /WM BDC\n" + form + "EMC\n")
  })

  it("행 사이에 끼운 표식도 콘텐츠 순서와 무관하게 같은 표를 낸다", async () => {
    const lines = body.split("\n")
    for (const at of [1, 2, 4, 6]) {
      const input = lines.slice()
      input.splice(at, 0, placeForm("1.4 -1.4 1.4 1.4 240 640"))
      await verify(input.join("\n"), form)
    }
  })

  it("폼 내부에서 닫지 않은 표식이 폼 뒤의 본문까지 묶지 않는다", async () => {
    const input = "q 1 0 0 1 100 740 cm /Mark Do Q\n" + body
    const a = await read(input, "/Artifact /WM BDC\n" + form)
    const b = await read(input, form)
    assert.equal(a.markdown, b.markdown)
  })

  it("Watermark 주석의 보이는 모양을 본문과 분리한다", async () => {
    await verify(body, form, "DRAFT", "Watermark")
  })

  it("일반 Artifact, 다른 태그의 Subtype, 닫히지 않은 표식은 본문 그대로 읽는다", async () => {
    for (const stream of ["/Artifact BMC\n" + body + "EMC", "/Span /WM BDC\n" + body + "EMC", "/Artifact /WM BDC\n" + body]) {
      await verify(stream, "", "")
    }
  })

  it("회전한 논문 식별 도장만 분리하고 일반 글꼴·가로 인용은 그대로 둔다", async () => {
    const label = "arXiv:2401.12345v2 [cs.CL]"
    const stamp = (font: string, matrix: string) => `BT /${font} 20 Tf ${matrix} Tm (${label}) Tj ET\n`
    for (const matrix of ["0 1 -1 0 32 237", "0.707 0.707 -0.707 0.707 155 230"]) {
      await verify(body + stamp("arXivStAmP", matrix), "", label)
    }
    for (const extra of [stamp("arXivStAmP", "1 0 0 1 50 72"), stamp("F1", "0 1 -1 0 32 237")]) {
      const doc = await read(body + extra)
      assert.ok(doc.markdown.includes(label))
      assert.notEqual(doc.blocks[0].text, label)
    }
  })
})
