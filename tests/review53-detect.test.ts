/**
 * 53차 리뷰 재현: 형식 판별 (src/detect.ts, src/parse.ts dispatch, src/hwp3/parser.ts)
 * - L3 PDF 는 0번 자리 "%PDF" 만 보아 앞에 BOM·CRLF 가 붙으면 "지원하지 않는 파일 형식" 이었다. 첫 1024바이트 안 "%PDF-" 를 찾아 그 자리부터
 * - L4 OLE2 Word 문서(.doc)·PowerPoint(.ppt)가 HWP 파서로 가서 "FileHeader 스트림 없음" PARSE_ERROR 였다. UNSUPPORTED_FORMAT 과 할 일
 * - L5 HWP3 는 23바이트 글만 보아 그 뒤가 쓰레기여도 HWP3 로 갔고, 본문에서 문단을 하나도 못 읽어도 경고 없는 빈 성공이었다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import CFB from "cfb"
import { detectFormat, detectOle2Format, parse } from "../src/index.js"
import { textPdf } from "./fixtures/sdk-docs.js"

const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const cat = (...parts: (string | Uint8Array)[]): Uint8Array => Buffer.concat(parts.map(p => typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p)))

describe("L3 앞에 바이트가 붙은 PDF", () => {
  const pdf = textPdf([[300, 300]], "Prefixed PDF text layer line")
  for (const [name, head] of [["BOM", "\xef\xbb\xbf"], ["CRLF", "\r\n"], ["메일 머리 1000바이트", "X".repeat(1000) + "\n"]] as const) {
    it(`${name} 뒤 PDF 를 PDF 로 읽고 원본과 같은 마크다운`, async () => {
      const buf = cat(head, pdf)
      assert.equal(detectFormat(ab(buf)), "pdf")
      const [a, b] = [await parse(ab(buf)), await parse(ab(pdf))]
      assert.ok(a.success && b.success, JSON.stringify(a.success ? "" : a.error))
      assert.equal(a.markdown, b.markdown)
      assert.match(a.markdown, /Prefixed PDF text layer line/)
    })
  }

  it("1024바이트 밖 %PDF- 는 PDF 가 아니다", () => {
    assert.equal(detectFormat(ab(cat("X".repeat(1024), pdf))), "unknown")
  })

  it("앞부분에 %PDF- 글이 든 HWPML·그림은 그 형식 그대로", () => {
    const hml = cat('<?xml version="1.0" encoding="UTF-8"?><HWPML Version="2.8"><HEAD><DOCSUMMARY><TITLE>%PDF-1.4 설명</TITLE></DOCSUMMARY></HEAD></HWPML>')
    assert.equal(detectFormat(ab(hml)), "hwpml")
    const gif = cat("GIF89a", new Uint8Array(20), "%PDF-1.4")
    assert.equal(detectFormat(ab(gif)), "image")
  })
})

/** 스트림 이름 → 바이트로 OLE2(CFB) 파일 */
function ole2(streams: Record<string, string>): Uint8Array {
  const doc = CFB.utils.cfb_new()
  for (const [name, data] of Object.entries(streams)) CFB.utils.cfb_add(doc, `/${name}`, Buffer.from(data))
  return new Uint8Array(CFB.write(doc, { type: "buffer" }) as Buffer)
}

describe("L4 HWP 스트림이 없는 OLE2", () => {
  const cases = [
    ["Word 97-2003", { WordDocument: "w".repeat(600), "1Table": "t" }, /Word 97-2003 문서\(\.doc\)는 지원하지 않습니다.*\.docx/],
    ["그 밖 OLE2", { Foo: "f".repeat(600) }, /HWP 5\.x·XLS·PowerPoint 스트림이 없는 OLE2 복합 문서/],
  ] as const
  for (const [name, streams, message] of cases) {
    it(`${name}: UNSUPPORTED_FORMAT 과 할 일 (HWP 파서로 보내지 않는다)`, async () => {
      const buf = ole2(streams)
      assert.equal(detectFormat(ab(buf)), "hwp", "OLE2 매직은 그대로 hwp")
      assert.equal(detectOle2Format(ab(buf)), "unknown", "공개 판별 값은 그대로")
      const r = await parse(ab(buf))
      assert.equal(r.success, false)
      if (r.success) return
      assert.equal(r.code, "UNSUPPORTED_FORMAT", r.error)
      assert.match(r.error, message)
    })
  }
})

describe("L4 PowerPoint 97-2003 은 PPT 파서로", () => {
  it("본문 스트림이 깨진 .ppt 는 HWP 파서로 가지 않고 PPT 로 CORRUPTED", async () => {
    const buf = ole2({ "PowerPoint Document": "p".repeat(600), "Current User": "u" })
    assert.equal(detectOle2Format(ab(buf)), "unknown", "공개 판별 값은 그대로")
    const r = await parse(ab(buf))
    assert.equal(r.success, false)
    if (r.success) return
    assert.equal(r.fileType, "ppt")
    assert.equal(r.code, "CORRUPTED", r.error)
  })
})

const SIGNATURE = "HWP Document File V3.00 \x1a\x01\x02\x03\x04\x05"
/** HWP3: 서명 30 + DocInfo 128 + DocSummary 1008 + 본문 */
const hwp3 = (sig: string, body: Uint8Array) => cat(sig, new Uint8Array(128 + 1008), body)

describe("L5 HWP3 서명과 빈 본문", () => {
  it("23바이트 글 뒤가 쓰레기면 HWP3 가 아니다", async () => {
    const buf = hwp3("HWP Document File V3.00garbage", new Uint8Array(4096))
    assert.equal(detectFormat(ab(buf)), "unknown")
    const r = await parse(ab(buf))
    assert.equal(r.success, false)
    if (!r.success) assert.equal(r.code, "UNSUPPORTED_FORMAT")
  })

  it("서명 뒤 7바이트가 NUL 인 파일은 그대로 HWP3", () => {
    assert.equal(detectFormat(ab(hwp3("HWP Document File V3.00" + "\0".repeat(7), new Uint8Array(64)))), "hwp3")
    assert.equal(detectFormat(ab(hwp3(SIGNATURE, new Uint8Array(64)))), "hwp3")
  })

  it("본문 4KB 에서 문단을 하나도 못 읽으면 빈 성공 대신 PARTIAL_PARSE 경고", async () => {
    const r = await parse(ab(hwp3(SIGNATURE, new Uint8Array(4096))))
    assert.ok(r.success, r.success ? "" : r.error)
    assert.ok(r.warnings?.some(w => w.code === "PARTIAL_PARSE" && /문단을 하나도 읽지 못했습니다/.test(w.message)), JSON.stringify(r.warnings))
  })

  it("문단이 있는 HWP3 에는 그 경고가 없다", async () => {
    const text = Buffer.from("Hello".split("").flatMap(c => [c.charCodeAt(0), 0])) // hchar: ASCII 는 그 값
    const head = Buffer.alloc(43); head[0] = 1; head.writeUInt16LE(5, 1) // followPrev=1, 글자 5개
    const body = cat(new Uint8Array(16), head, text, new Uint8Array(43)) // 글꼴·스타일 0, 문단 하나, 리스트 끝
    const r = await parse(ab(hwp3(SIGNATURE, body)))
    assert.ok(r.success, r.success ? "" : r.error)
    assert.match(r.markdown, /Hello/)
    assert.ok(!r.warnings?.some(w => /문단을 하나도/.test(w.message)), JSON.stringify(r.warnings))
  })
})
