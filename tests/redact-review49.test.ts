/**
 * 49차 리뷰 가리기(redact) 결함 재현. 가렸다고 보고하고 사본에 개인정보가 남던 자리:
 * 미리보기 글의 칸 나눔 번호(H1)·잘린 끝 조각(L1), 이름 가리기를 켜도 남던 문서 정보 작성자(M1), HWP 변경 추적의 지운 글과
 * 넣은 글이 붙은 번호(M2), 삽입 그림 EXIF 글(M3), 33단 넘게 중첩된 표 칸(L2).
 * 값은 전부 합성(주민번호는 생년월일 자리만 맞춘 가상 값, 도메인 example.*). 실문서는 쓰지 않는다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { createRequire } from "node:module"
import { markdownToHwpx, hwpxToHwp, DEFAULT_REDACT_RULES, type RedactRule } from "../src/index.js"
import { redactDocument } from "../src/redact-doc.js"
import { scrubHwpx } from "../src/redact-hwpx.js"
import { previewPii, scrubImageMeta, crc32, type ScrubCtx } from "../src/redact-scrub.js"
import { buildHwp5, paragraph, rec, hancomDeflate, hwp5Leaks, hwp5Stream, hwpxLeaks, chunk } from "./fixtures/redact-fixtures.js"
import { budget } from "./time-budget.js"

const CFB = createRequire(import.meta.url)("cfb")
const NAME_RULES: RedactRule[] = [...DEFAULT_REDACT_RULES, "name"]
const utf16 = (s: string): Buffer => Buffer.from(s, "utf16le")
const u8 = async (zip: JSZip): Promise<Uint8Array> => new Uint8Array(await zip.generateAsync({ type: "uint8array" }))
const entry = async (data: Uint8Array, name: string): Promise<string> => (await JSZip.loadAsync(data)).file(name)!.async("string")

const SPLIT_MD = [
  "| 항목 | 앞 | 가운데 | 뒤 |",
  "| --- | --- | --- | --- |",
  "| 주민등록번호 | 900101 | - | 1234567 |",
  "| 휴대전화 | 010 | 8765 | 5678 |",
].join("\n")
/** 한컴이 저장하는 미리보기 글 꼴: 표 한 행이 한 줄, 칸마다 <칸 글> */
const HANCOM_PRV = "<항목><앞><가운데><뒤>\r\n<주민등록번호><900101><-><1234567>\r\n<휴대전화><010><8765><5678>\r\n"

describe("R49-H1 미리보기 글의 칸 나눔 번호", () => {
  it("HWPX Preview/PrvText.txt: 칸을 넘는 주민번호 뒷자리·전화 가운데 자리를 가리고 잔존 0", async () => {
    const z = await JSZip.loadAsync(await markdownToHwpx(SPLIT_MD))
    z.file("Preview/PrvText.txt", HANCOM_PRV)
    const doc = await u8(z)
    // 재검사도 같은 경로: 가리지 않은 원본을 check 로 훑으면 미리보기의 두 번호가 보고된다
    const ctx: ScrubCtx = { rules: DEFAULT_REDACT_RULES, maskChar: "●", literals: [] }
    const before = (await scrubHwpx(doc, ctx, "check")).hits.filter((h) => h.part === "Preview/PrvText.txt")
    assert.deepEqual(before.map((h) => h.rule).sort(), ["phone", "rrn"])

    const r = await redactDocument(doc)
    assert.deepEqual(r.residual, [])
    const prv = await entry(r.data!, "Preview/PrvText.txt")
    assert.ok(prv.includes("<주민등록번호><900101><-><●●●●●●●>"), prv)
    assert.ok(prv.includes("<휴대전화><010><●●●●><5678>"), prv)
    assert.ok(r.fileHits.some((h) => h.part === "Preview/PrvText.txt" && h.where === "preview" && h.rule === "phone"))
  })

  it("HWP 5.x PrvText 스트림도 같은 결과", async () => {
    const hwp = Buffer.from(await hwpxToHwp(await markdownToHwpx(SPLIT_MD)))
    const cfb = CFB.parse(hwp)
    CFB.find(cfb, "/PrvText").content = utf16(HANCOM_PRV)
    const r = await redactDocument(new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer))
    assert.deepEqual(r.residual, [])
    assert.deepEqual(hwp5Leaks(r.data!, { rrnBack: "1234567", phoneMid: "<8765>" }), [])
    assert.ok(hwp5Stream(r.data!, "/PrvText").toString("utf16le").includes("<휴대전화><010><●●●●><5678>"))
  })

  it("칸이 한 행으로 안 보이는 미리보기 줄의 주민번호 뒷자리도 본문 표에서 가린 조각(리터럴)으로 가린다", async () => {
    const z = await JSZip.loadAsync(await markdownToHwpx(SPLIT_MD))
    z.file("Preview/PrvText.txt", "<주민등록번호><900101><->\r\n<1234567>\r\n")
    const r = await redactDocument(await u8(z))
    assert.deepEqual(r.residual, [])
    assert.ok((await entry(r.data!, "Preview/PrvText.txt")).includes("<●●●●●●●>"))
  })

  it("번호 종류 라벨이 없는 행은 칸이 이어져도 그대로 (오탐 방지)", () => {
    const ctx: ScrubCtx = { rules: DEFAULT_REDACT_RULES, maskChar: "●", literals: [] }
    assert.deepEqual(previewPii("<접수 번호><770303><-><2345678>\r\n<○ 휴대용무전기><1600><1600>\r\n", ctx), [])
  })
})

describe("R49-L1 한컴이 자른 미리보기 글 끝의 번호 조각", () => {
  const md = "| 연락처 | 비고 |\n| --- | --- |\n| 010-2345-6789 | 없음 |"
  const prv = "<가>".repeat(330) + "\r\n<연락처><비고>\r\n<010-2345-67"

  it("HWPX: 본문에서 찾은 번호의 앞부분이면 그 번호의 가림 꼴대로 가린다", async () => {
    const z = await JSZip.loadAsync(await markdownToHwpx(md))
    z.file("Preview/PrvText.txt", prv)
    const r = await redactDocument(await u8(z))
    assert.deepEqual(r.residual, [])
    assert.ok((await entry(r.data!, "Preview/PrvText.txt")).endsWith("<010-●●●●-67"))
  })

  it("HWP 5.x: 같은 조각을 가린다", async () => {
    const hwp = Buffer.from(await hwpxToHwp(await markdownToHwpx(md)))
    const cfb = CFB.parse(hwp)
    CFB.find(cfb, "/PrvText").content = utf16(prv + ">\r\n")
    const r = await redactDocument(new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer))
    assert.deepEqual(r.residual, [])
    assert.ok(hwp5Stream(r.data!, "/PrvText").toString("utf16le").endsWith("<010-●●●●-67>\r\n"))
  })

  it("본문에서 찾은 값의 앞부분이 아니거나, 짧은 숫자 조각이거나, 잘릴 만큼 길지 않은 글이면 글 끝도 그대로 (오탐 방지)", () => {
    const ctx: ScrubCtx = {
      rules: DEFAULT_REDACT_RULES, maskChar: "●", literals: [
        { norm: "010-2345-6789", value: "010-2345-6789", masked: "010-●●●●-6789", rule: "phone" },
        { norm: "1234567", value: "1234567", masked: "●●●●●●●", rule: "rrn" }, // 칸 나눔 번호에서 온 통째 가림 조각
      ],
    }
    const long = "<가>".repeat(330) + "\r\n"
    assert.deepEqual(previewPii(long + "<2026-12-10>", ctx), [])
    assert.deepEqual(previewPii(long + "<1010-23", ctx), []) // 영숫자 뒤에 붙은 조각은 다른 값의 일부
    assert.deepEqual(previewPii(long + "<수량><12>", ctx), []) // 4자 미만 숫자 조각
    assert.deepEqual(previewPii("<연락처>\r\n<010-2345-67", ctx), []) // 한컴이 자르는 길이보다 짧으면 잘린 글이 아니다
  })
})

/** OLE 속성 집합(VT_LPWSTR): 한컴 \x05HwpSummaryInformation 꼴 */
function summaryInfo(props: Array<[number, string]>): Buffer {
  const header = Buffer.alloc(48)
  header.writeUInt16LE(0xfffe, 0); header.writeUInt32LE(1, 24)
  Buffer.from("60b6a29f6110d411b4c6006097c09d8c", "hex").copy(header, 28); header.writeUInt32LE(48, 44)
  const bodies = props.map(([, s]) => {
    const str = utf16(s + "\0")
    const b = Buffer.alloc(8 + Math.ceil(str.length / 4) * 4)
    b.writeUInt32LE(0x1f, 0); b.writeUInt32LE(s.length + 1, 4); str.copy(b, 8)
    return b
  })
  const table = Buffer.alloc(8 + props.length * 8)
  let off = table.length
  props.forEach(([id], i) => { table.writeUInt32LE(id, 8 + i * 8); table.writeUInt32LE(off, 12 + i * 8); off += bodies[i].length })
  table.writeUInt32LE(off, 0); table.writeUInt32LE(props.length, 4)
  return Buffer.concat([header, table, ...bodies])
}

describe("R49-M1 문서 정보의 작성자·마지막 저장한 사람 (이름 가리기)", () => {
  const hpfWith = async (): Promise<Uint8Array> => {
    const z = await JSZip.loadAsync(await markdownToHwpx("# 민원 처리 결과\n\n신청인 이영희 씨의 민원을 처리했습니다.\n"))
    const hpf = await z.file("Contents/content.hpf")!.async("string")
    z.file("Contents/content.hpf", hpf.replace("<opf:metadata>",
      `<opf:metadata><opf:meta name="creator" content="text">김철수</opf:meta><opf:meta name="lastsaveby" content="text">박민수</opf:meta>`))
    return u8(z)
  }

  it("HWPX content.hpf creator·lastsaveby 를 통째로 가린다 (한 칸에 한 번만 센다)", async () => {
    const r = await redactDocument(await hpfWith(), { rules: NAME_RULES })
    assert.deepEqual(r.residual, [])
    assert.deepEqual(await hwpxLeaks(r.data!, { a: "김철수", b: "박민수" }), [])
    const hpf = await entry(r.data!, "Contents/content.hpf")
    assert.ok(hpf.includes(`name="creator" content="text">●●●<`) && hpf.includes(`name="lastsaveby" content="text">●●●<`), hpf)
    assert.equal(r.fileHits.filter((h) => h.part === "Contents/content.hpf" && h.rule === "name").length, 2)
  })

  it("이름 가리기를 끄면 작성자 칸은 그대로 (기본 룰 동작 유지)", async () => {
    const r = await redactDocument(await hpfWith())
    assert.ok((await entry(r.data ?? await hpfWith(), "Contents/content.hpf")).includes(">김철수<"))
  })

  it("HWP 5.x 요약 정보 작성자(4)·마지막 저장한 사람(8)을 가리고 제목은 둔다", async () => {
    const doc = buildHwp5(paragraph(0, ["신청인 이영희 씨의 민원을 처리했습니다."]), {
      "/\x05HwpSummaryInformation": summaryInfo([[2, "민원 처리 결과"], [4, "김철수"], [8, "박민수"]]),
    })
    const r = await redactDocument(doc, { rules: NAME_RULES })
    assert.deepEqual(r.residual, [])
    assert.deepEqual(hwp5Leaks(r.data!, { author: "김철수", lastAuthor: "박민수" }), [])
    assert.deepEqual(hwp5Leaks(r.data!, { title: "민원 처리 결과" }).length > 0, true)
    assert.equal(r.fileHits.filter((h) => h.where === "metadata" && h.rule === "name").length, 2)
  })

  it("HWP 5.x 요약 정보 제목 글에도 인명 룰이 걸린다 (조각 훑기는 인명 룰을 뺀다)", async () => {
    const doc = buildHwp5(paragraph(0, ["본문"]), {
      "/\x05HwpSummaryInformation": summaryInfo([[2, "민원인 홍길동 님"]]),
    })
    const r = await redactDocument(doc, { rules: NAME_RULES })
    assert.deepEqual(hwp5Leaks(r.data!, { title: "홍길동" }), [])
  })
})

describe("R49-M2 HWP 5.x 변경 추적: 지운 글과 넣은 글이 붙은 번호", () => {
  const DEL = "010-2345-6789"
  const text = `연락처 ${DEL}1588-0000 대표`
  /** PARA_RANGE_TAG(0x46) 한 칸: [시작, 끝, 종류<<24] */
  const range = (from: number, to: number, kind: number): Buffer => {
    const b = Buffer.alloc(12); b.writeUInt32LE(from, 0); b.writeUInt32LE(to, 4); b.writeUInt32LE(kind << 24, 8); return b
  }
  /** 압축 + 변경 추적 비트, 스트림 목록 그대로 */
  const tracked = (streams: Record<string, Buffer>): Uint8Array => {
    const fh = Buffer.alloc(256); fh.write("HWP Document File", 0, "ascii"); fh[35] = 5; fh.writeUInt32LE(1 | (1 << 14), 36)
    const cfb = CFB.utils.cfb_new()
    CFB.utils.cfb_add(cfb, "/FileHeader", fh)
    CFB.utils.cfb_add(cfb, "/DocInfo", hancomDeflate(Buffer.alloc(0)))
    for (const [p, d] of Object.entries(streams)) CFB.utils.cfb_add(cfb, p, hancomDeflate(d))
    return new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer)
  }
  const del = range(4, 4 + DEL.length, 0x11)
  const ins = range(4 + DEL.length, 4 + DEL.length + 9, 0x10)

  it("BodyText: 지움 구간 경계를 끊어 지운 번호를 가린다", async () => {
    const doc = tracked({ "/BodyText/Section0": Buffer.concat([paragraph(0, [text]), rec(0x46, 1, del)]) })
    const r = await redactDocument(doc)
    assert.deepEqual(hwp5Leaks(r.data ?? doc, { DEL }), [])
    assert.deepEqual(r.residual, [])
  })

  it("번호 가운데를 고치면 최종본 번호만이 아니라 지운 조각(고치기 전 번호)도 가린다 (65차)", async () => {
    // 네 자리를 통째로 고친 것은 경계를 끊은 글 "010- 1234 5678" 이 우연히 전화 모양이라 종전에도 걸렸다: 두 자리만 고친다
    for (const [line, cut, add, want] of [["연락처 010-123456-9012 대표", "34", "56", "연락처 010-●●●●●●-9012 대표"], ["주민등록번호 900101-123443568 끝", "34", "43", "주민등록번호 900101-●●●●●●●●● 끝"],
      ["메일 gildongsun@example.kr 끝", "dong", "sun", "메일 g●●●●●●●●●@example.kr 끝"], ["연락처 010-12345678-9012 대표", "1234", "5678", "연락처 010-●●●●●●●●-9012 대표"]]) {
      const at = line.indexOf(cut + add), mid = at + cut.length
      const doc = tracked({ "/BodyText/Section0": Buffer.concat([paragraph(0, [line]), rec(0x46, 1, Buffer.concat([range(at, mid, 0x11), range(mid, mid + add.length, 0x10)]))]) })
      const r = await redactDocument(doc)
      const data = hwp5Stream(r.data ?? doc, "/BodyText/Section0", true)
      assert.ok(data.includes(Buffer.from(want, "utf16le")), line)
      assert.deepEqual(r.residual, [])
    }
  })

  it("ViewText(한컴이 그리는 지운 글까지 둔 사본)도 문단 단위로 넣음·지움 경계를 끊어 가린다", async () => {
    const doc = tracked({
      "/BodyText/Section0": paragraph(0, ["연락처 1588-0000 대표"]),
      "/ViewText/Section0": Buffer.concat([paragraph(0, [text]), rec(0x46, 1, Buffer.concat([del, ins]))]),
    })
    const r = await redactDocument(doc)
    assert.deepEqual(hwp5Leaks(r.data ?? doc, { DEL }), [])
    assert.deepEqual(r.residual, [])
  })

  it("형광펜 같은 다른 영역 태그는 끊지 않는다 (번호 안을 칠해도 그대로 잡는다)", async () => {
    const doc = tracked({ "/BodyText/Section0": Buffer.concat([paragraph(0, ["연락처 010-2345-6789 끝"]), rec(0x46, 1, range(8, 12, 2))]) })
    const r = await redactDocument(doc)
    assert.deepEqual(hwp5Leaks(r.data!, { v: "010-2345-6789" }), [])
  })

  it("넣은 구간 경계가 번호 가운데 있어도 최종본 꼴로 이어 보고 가린다", async () => {
    for (const [text, from, to] of [["연락처 01023456789 끝", 11, 15], ["연락처 010-2345-6789 끝", 13, 17]] as const) {
      const doc = tracked({ "/BodyText/Section0": Buffer.concat([paragraph(0, [text]), rec(0x46, 1, range(from, to, 0x10))]) })
      const r = await redactDocument(doc)
      assert.deepEqual(r.residual, [], text)
      assert.deepEqual(hwp5Leaks(r.data!, { v: text.slice(4, -2) }), [], text)
    }
  })

  it("지운 글이 번호 가운데 끼어도 지운 글을 뺀 최종본 번호를 가린다", async () => {
    // "010-23" + 지운 "가" + "45-6789": 최종본(파서 본문)은 010-2345-6789
    const doc = tracked({ "/BodyText/Section0": Buffer.concat([paragraph(0, ["연락처 010-23가45-6789 끝"]), rec(0x46, 1, range(10, 11, 0x11))]) })
    const r = await redactDocument(doc)
    assert.deepEqual(r.residual, [])
    assert.deepEqual(hwp5Leaks(r.data!, { a: "2345", b: "-23" }), [])
  })
})

describe("HWP 5.x 메모 작성자: 가린 뒤 재검사에서 거짓 잔존이 없다 (ViewText 도 레코드 단위로 보게 되며 드러남)", () => {
  it("이름 가리기를 켜고 가린 메모 작성자 \"●●●\" 를 잔존으로 다시 세지 않는다", async () => {
    const { addMemoHwpx } = await import("../src/index.js")
    const memo = await addMemoHwpx(await markdownToHwpx("# 민원 처리 결과 통보\n\n본문"), [{ anchor: "민원 처리 결과 통보", text: "검토 의견: 확인함", author: "이담당" }])
    const hwp = await hwpxToHwp(new Uint8Array(memo.buffer))
    const bytes = (hwp as { data?: Uint8Array }).data ?? (hwp as unknown as Uint8Array)
    assert.ok(hwp5Leaks(bytes, { author: "이담당" }).length > 0, "원본 메모에 작성자가 있어야 한다")
    const r = await redactDocument(bytes, { rules: ["name"] })
    assert.deepEqual(hwp5Leaks(r.data!, { author: "이담당" }), [])
    assert.deepEqual(r.residual, [])
  })
})

/** APP1 Exif 만 든 작은 JPEG. entries: [태그, 형식, 값 바이트] (값은 모두 데이터 영역에) */
function exifJpeg(entries: Array<[number, number, Buffer]>, order: "II" | "MM" = "II"): Buffer {
  const le = order === "II"
  const ifd = 8, dataOff = ifd + 2 + entries.length * 12 + 4
  const tiff = Buffer.alloc(dataOff + entries.reduce((n, [, , v]) => n + v.length, 0))
  const w16 = (v: number, o: number): void => { if (le) tiff.writeUInt16LE(v, o); else tiff.writeUInt16BE(v, o) }
  const w32 = (v: number, o: number): void => { if (le) tiff.writeUInt32LE(v, o); else tiff.writeUInt32BE(v, o) }
  tiff.write(order, 0, "ascii"); w16(42, 2); w32(ifd, 4); w16(entries.length, ifd)
  let at = dataOff
  entries.forEach(([tag, type, v], i) => {
    const e = ifd + 2 + i * 12
    w16(tag, e); w16(type, e + 2); w32(v.length, e + 4); w32(at, e + 8)
    v.copy(tiff, at); at += v.length
  })
  const app1 = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff])
  const len = Buffer.alloc(2); len.writeUInt16BE(app1.length + 2)
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), len, app1, Buffer.from([0xff, 0xda, 0x00, 0x02, 0xff, 0xd9])])
}

describe("R49-M3 삽입 그림 EXIF 글", () => {
  it("HWPX BinData JPEG 의 설명(ASCII)·XPComment(UTF-16LE)를 같은 길이로 가린다", async () => {
    const jpg = exifJpeg([[0x010e, 2, Buffer.from("담당 010-2345-6789\0", "latin1")], [0x9c9c, 1, Buffer.from("메일 hong@example.com\0", "utf16le")]])
    const z = await JSZip.loadAsync(await markdownToHwpx("본문 연락처 010-1111-2222 입니다"))
    z.file("BinData/image1.jpg", jpg)
    const r = await redactDocument(await u8(z))
    assert.deepEqual(r.residual, [])
    assert.deepEqual(await hwpxLeaks(r.data!, { tel: "010-2345-6789", mail: "hong@example.com" }), [])
    const out = Buffer.from(await (await JSZip.loadAsync(r.data!)).file("BinData/image1.jpg")!.async("uint8array"))
    assert.equal(out.length, jpg.length)
    assert.ok(r.warnings.some((w) => w.includes("EXIF")))
  })

  it("큰 끝(MM) EXIF 의 Artist·UserComment(ASCII 머리)도 가린다", () => {
    const jpg = exifJpeg([[0x013b, 2, Buffer.from("tel 02-345-6789\0", "latin1")], [0x9286, 7, Buffer.from("ASCII\0\0\0hong@example.com", "latin1")]], "MM")
    const ctx: ScrubCtx = { rules: DEFAULT_REDACT_RULES, maskChar: "●", literals: [] }
    const found: string[] = []
    assert.equal(scrubImageMeta(jpg, ctx, "mask", (h) => found.push(h.rule)), true)
    assert.deepEqual(found.sort(), ["email", "phone"])
    assert.ok(!jpg.includes(Buffer.from("345-6789")) && !jpg.includes(Buffer.from("hong@example")))
  })

  it("PNG eXIf 청크도 가리고 CRC 를 다시 계산한다", () => {
    const tiff = exifJpeg([[0x010e, 2, Buffer.from("tel 010-2345-6789\0", "latin1")]]).subarray(12, -6)
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("eXIf", Buffer.from(tiff)), chunk("IEND", Buffer.alloc(0))])
    const ctx: ScrubCtx = { rules: DEFAULT_REDACT_RULES, maskChar: "●", literals: [] }
    assert.equal(scrubImageMeta(png, ctx, "mask", () => {}), true)
    assert.ok(!png.includes(Buffer.from("2345-6789")))
    const at = png.indexOf("eXIf") - 4, len = png.readUInt32BE(at)
    assert.equal(png.readUInt32BE(at + 8 + len), crc32(png.subarray(at + 4, at + 8 + len)))
  })

  it("항목 수천 개가 같은 큰 값을 가리켜도 한 번만 훑는다 (처리 시간이 항목 수에 비례하지 않게)", () => {
    const n = 3000
    const big = Buffer.alloc(256 * 1024, 0x20)
    Buffer.from("tel 010-2345-6789").copy(big, big.length - 20)
    const ifd = 8, dataOff = ifd + 2 + n * 12 + 4
    const tiff = Buffer.alloc(dataOff + big.length)
    tiff.write("II", 0, "latin1"); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(ifd, 4); tiff.writeUInt16LE(n, ifd)
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12
      tiff.writeUInt16LE(0x010e, e); tiff.writeUInt16LE(2, e + 2); tiff.writeUInt32LE(big.length - i, e + 4); tiff.writeUInt32LE(dataOff + i, e + 8)
    }
    big.copy(tiff, dataOff)
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("eXIf", tiff), chunk("IEND", Buffer.alloc(0))])
    const ctx: ScrubCtx = { rules: DEFAULT_REDACT_RULES, maskChar: "●", literals: [] }
    const t0 = Date.now()
    assert.equal(scrubImageMeta(png, ctx, "mask", () => {}), true)
    assert.ok(Date.now() - t0 < budget(5000), `${Date.now() - t0}ms`)
    assert.ok(!png.includes(Buffer.from("2345-6789")))
  })

  it("끝이 잘린 PNG eXIf 청크(CRC 자리 없음)도 오류 없이 가린다", () => {
    const tiff = exifJpeg([[0x010e, 2, Buffer.from("tel 010-2345-6789\0", "latin1")]]).subarray(12, -6)
    const head = Buffer.alloc(8); head.writeUInt32BE(tiff.length, 0); head.write("eXIf", 4, "latin1")
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), head, tiff])
    const ctx: ScrubCtx = { rules: DEFAULT_REDACT_RULES, maskChar: "●", literals: [] }
    assert.equal(scrubImageMeta(png, ctx, "mask", () => {}), true)
    assert.ok(!png.includes(Buffer.from("2345-6789")))
  })
})

describe("R49-L2 33단 넘게 중첩된 표 칸", () => {
  it("run 이 가른 번호를 문단 단위로 가리고 잔존 0", async () => {
    const z = await JSZip.loadAsync(await markdownToHwpx("| a | b |\n| --- | --- |\n| 1 | 2 |"))
    const sec = await z.file("Contents/section0.xml")!.async("string")
    const tbl = sec.match(/<hp:tbl\b[\s\S]*?<\/hp:tbl>/)![0]
    let body = `<hp:t>연락처 010-23</hp:t></hp:run><hp:run charPrIDRef="1"><hp:t>45-6789 끝</hp:t>`
    for (let d = 0; d < 36; d++) body = tbl.replace(/<hp:t>1<\/hp:t>/, `<hp:t>칸</hp:t></hp:run><hp:run charPrIDRef="0">${body}`)
    z.file("Contents/section0.xml", sec.replace("</hs:sec>", `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${body}</hp:run></hp:p></hs:sec>`))
    const r = await redactDocument(await u8(z))
    assert.deepEqual(r.residual, [])
    const out = await entry(r.data!, "Contents/section0.xml")
    assert.ok(out.includes("연락처 010-●●</hp:t>") && out.includes(">●●-6789 끝<"), "깊은 칸의 번호가 가려져야 함")
  })
})
