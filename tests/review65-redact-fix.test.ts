/**
 * 65차 가리기 수정을 다시 본 것: 고치면서 새로 생긴 누락과 과잉 가림. 값은 전부 합성.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { deflateRawSync, inflateRawSync } from "node:zlib"
import JSZip from "jszip"
import { hwpxToHwp, markdownToHwpx, parse, redactMarkdown } from "../src/index.js"
import { redactDocument } from "../src/redact-doc.js"
import type { RedactRule } from "../src/redact.js"

const CFB = createRequire(import.meta.url)("cfb")
const RULES: RedactRule[] = ["rrn", "phone", "email", "card", "account", "brn", "passport", "driver", "name"]
const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const gfm = (...rows: string[][]): string => rows.map((r, i) => `| ${r.join(" | ")} |` + (i ? "" : `\n|${r.map(() => " --- |").join("")}`)).join("\n")
/** 한 문단을 강제 줄바꿈으로 나눈 DOCX */
async function docx(...lines: string[]): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
  zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`)
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r>${lines.map((s) => `<w:t>${s}</w:t>`).join("<w:br/>")}</w:r></w:p></w:body></w:document>`)
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }))
}
/** 같은 글을 HWPX·HWP 로 만들어 가린 결과 본문과 결과 마크다운 */
async function files(md: string, rules: RedactRule[] = RULES): Promise<Array<[string, string]>> {
  const hwpx = new Uint8Array(await markdownToHwpx(md))
  const out: Array<[string, string]> = []
  for (const [what, doc] of [["HWPX", hwpx], ["HWP", new Uint8Array(await hwpxToHwp(ab(hwpx)))]] as const) {
    const r = await redactDocument(doc, { rules })
    assert.deepEqual([r.residual, r.unscanned], [[], []], what)
    const re = await parse(ab(r.data!))
    assert.ok(re.success)
    out.push([`${what} 파일`, re.markdown], [`${what} 마크다운`, r.markdown])
  }
  return out
}

describe("65차 다시 보기: 자료 행을 새 열 머리로 보지 않는다", () => {
  const CASES: Array<[string, string, string[]]> = [
    ["은행·구분처럼 머리 낱말로 끝나는 칸이 반을 넘는 명단", gfm(["성명", "은행", "지급 구분"], ["홍길동", "국민은행", "일시"], ["김영희", "농협은행", "일시"], ["이서준", "신한은행", "일시"]), ["홍길동", "김영희", "이서준"]],
    ["이름이 '율' 로 끝남", gfm(["성명", "보호자"], ["김하율", "이서율"], ["홍길동", "김영희"]), ["김하율", "이서율", "홍길동", "김영희"]],
    ["이름 열에 낀 대표전화 행", gfm(["담당자", "업무"], ["홍길동", "접수"], ["대표전화", "안내"], ["김영희", "회계"]), ["홍길동", "김영희"]],
    ["계좌 열에 글이 적힌 행", gfm(["계좌번호", "은행", "지급 구분"], ["110234567890", "국민은행", "일시"], ["추후 제출", "농협은행", "일시"], ["110234567891", "신한은행", "일시"]), ["110234567890", "110234567891"]],
  ]
  for (const [what, md, values] of CASES) {
    it(what, async () => {
      for (const [where, text] of [["마크다운", redactMarkdown(md, { rules: RULES }).text], ...await files("명단\n\n" + md)]) {
        for (const v of values) assert.ok(!text.includes(v), `${where}: ${v} 남음\n${text}`)
      }
    })
  }
})

describe("65차 다시 보기: 칸을 이어 읽을 때 통계표 숫자를 지우지 않는다", () => {
  const MONTHS = Array.from({ length: 12 }, (_, i) => `${i + 1}월`)
  const STATS: Array<[string, string]> = [
    ["빈 값을 '-' 로 적은 은행별 실적", gfm(["기관", "1분기", "전년", "2분기", "전년", "3분기"], ["농협은행", "1523", "-", "2045", "-", "3312"], ["우리은행", "2023", "-", "1890", "-", "2210"], ["입금", "1523", "-", "2045", "-", "3312"])],
    ["달마다 한 자리 건수", gfm(["구분", ...MONTHS], ["은행", ..."312450213142"], ["입금", ..."312450213142"], ["운전면허", ..."124503112045"])],
  ]
  for (const [what, md] of STATS) {
    it(what, async () => {
      for (const [where, text] of await files("통계\n\n" + md)) assert.ok(text.includes(md.split("\n").slice(2).join("\n")), `${where}\n${text}`)
    })
  }
  it("번호 이름을 적은 칸·열 머리가 있으면 같은 모양도 가린다", async () => {
    const md = [gfm(["항목", "가", "나", "다", "라", "마"], ["계좌번호", "110", "-", "234567", "-", "89012"], ["국민은행 계좌", "123456", "-", "04", "-", "123457"]),
      gfm(["항목", ..."123456789012"], ["계좌번호", ..."110234567890"], ["운전면허번호", ..."112465432101"])].join("\n\n")
    for (const [where, text] of await files("서식\n\n" + md)) {
      const flat = text.split("\n").map((l) => l.replace(/[\s|]/g, ""))
      for (const v of ["계좌번호●●●●●●●●7890", "운전면허번호1124●●●●●●●●"]) assert.ok(flat.includes(v), `${where}: ${v}\n${text}`)
      assert.ok(flat.some((l) => /^계좌번호(?:110|●●●)-●●●●●●-89012$/.test(l)) && flat.some((l) => /^국민은행계좌●●●●●●-(?:04|●●)-123457$/.test(l)), `${where}\n${text}`)
    }
  })
})

describe("65차 다시 보기: 한 칸에 여러 줄로 적은 숫자를 번호로 잇지 않는다", () => {
  const br = (...lines: string[]): string => lines.join("<br>")
  it("이름표 없는 줄(연도 네 줄, 생년월일 꼴 금액 두 줄)과 은행·입금 옆 두 줄 숫자는 그대로", async () => {
    const md = [gfm(["구분", "내역"], ["연도", br("2010", "2011", "2012", "2013")], ["실적", br("1203", "3456", "7812", "9034")], ["금액", br("350607", "1250000")]),
      gfm(["기관", "건수"], ["국민은행", br("12345", "67890")], ["입금", br("123456", "789012")]), gfm(["구분", "은행"], ["건수", br("12345", "67890")])].join("\n\n")
    assert.equal(redactMarkdown(md).text, md)
    for (const [where, text] of await files("통계\n\n" + md)) for (const row of md.split("\n").filter((l) => /\d/.test(l))) assert.ok(text.includes(row), `${where}: ${row}\n${text}`)
  })
  it("줄이 이어진 본문의 입금 합계도 그대로", async () => {
    const zip = await docx("입금 합계 123456", "7890123 원")
    const r = await redactDocument(zip)
    assert.deepEqual([r.markdownHits, r.residual], [[], []])
  })
  it("이름표가 있으면 같은 꼴도 가린다", async () => {
    const md = gfm(["성명", "주민등록번호", "계좌번호", "카드번호"], ["가온", br("850315", "2002390"), br("110234", "567890"), br("5312", "9275", "9487", "3511")])
    for (const [where, text] of await files("명단\n\n" + md)) {
      for (const v of ["2002390", "110234", "9275", "9487"]) assert.ok(!text.includes(v), `${where}: ${v}\n${text}`)
    }
  })
})

describe("65차 다시 보기: 이름표가 번호를 가리킬 때만 앞 0 이 빠진 번호·띄운 계좌로 본다", () => {
  const same = (s: string): void => assert.equal(redactMarkdown(s).text, s)
  it("콜센터·상담 예산과 주민등록 인구, 은행 옆 연도·구간은 그대로", () => {
    for (const s of ["콜센터 운영비 1120000000원", "상담 실적 누계 1023456789", "전화 1120000000원 지출", "주민등록 인구 1013123456", "국민은행 실적 2023 - 2024 - 2025", "국민은행 2023 - 2024 - 2025", "농협 구간 1000 - 2000 - 3000",
      gfm(["구분", "콜센터 예산"], ["2026년", "1120000000"]), gfm(["구분", "주민등록 인구"], ["계", "1013123456"])]) same(s)
  })
  it("번호 이름표 뒤는 가린다 (괄호 설명·칸 경계 건너도)", () => {
    const md = (s: string): string => redactMarkdown(s).text
    assert.equal(md("휴대전화(본인): 1023456789"), "휴대전화(본인): 10●●●●6789")
    assert.equal(md("주민등록번호: 1013123456"), "주민등록번호: 101●●●●●●●")
    assert.equal(md("| 연락처 | 1023456789 |\n| --- | --- |\n| 휴대폰 번호 | 1098765432 |"), "| 연락처 | 10●●●●6789 |\n| --- | --- |\n| 휴대폰 번호 | 10●●●●5432 |")
    assert.equal(md(gfm(["성명", "휴대전화(본인)"], ["가온", "1023456789"])), gfm(["성명", "휴대전화(본인)"], ["가온", "10●●●●6789"]))
    assert.equal(md("계좌번호(예금주 가온) 123456 - 04 - 123457"), "계좌번호(예금주 가온) ●●●●●● - ●● - 123457")
    assert.equal(md("국민은행 123456 - 04 - 123457"), "국민은행 ●●●●●● - ●● - 123457")
    assert.equal(md(gfm(["성명", "환급 계좌"], ["가온", "123456 - 04 - 123457"])), gfm(["성명", "환급 계좌"], ["가온", "●●●●●● - ●● - 123457"]))
  })
})

describe("65차 다시 보기: 여권과·여권팀은 여권번호 이름표가 아니다", () => {
  it("부서 이름 옆 관리번호·물품번호는 그대로", () => {
    for (const s of ["민원여권과 관리번호 AB1234567", "여권팀 연락 담당 B1234567 물품", "여권 신청서 접수번호 AB1234567", gfm(["부서", "물품번호"], ["민원여권과", "AB1234567"], ["여권팀", "P12345678"])]) assert.equal(redactMarkdown(s).text, s)
  })
  it("여권 이름표 뒤 외국 여권은 가린다", () => {
    const md = (s: string): string => redactMarkdown(s).text
    assert.equal(md("여권 E12345678"), "여권 E●●●●●●●●")
    assert.equal(md("여권번호(중국) EA1234567"), "여권번호(중국) E●●●●●●●●")
    assert.equal(md("여권번호(미국): 123456789"), "여권번호(미국): 1●●●●●●●●")
    assert.equal(md("Passport No. P1234567A"), "Passport No. P●●●●●●●●")
    assert.equal(md(gfm(["부서", "여권번호"], ["민원여권과", "E12345678"])), gfm(["부서", "여권번호"], ["민원여권과", "E●●●●●●●●"]))
  })
})

describe("65차 다시 보기: 문서 이력 스트림을 검사했는지", () => {
  const u16 = (s: string): Buffer => Buffer.from(s, "utf16le")
  const rec = (type: number, data: Buffer): Buffer => { const h = Buffer.alloc(5); h[0] = type; h.writeUInt32LE(data.length, 1); return Buffer.concat([h, data]) }
  const redact = async (data: Buffer, deflate = true): Promise<{ r: Awaited<ReturnType<typeof redactDocument>>; text: string }> => {
    const cfb = CFB.parse(Buffer.from(await hwpxToHwp(await markdownToHwpx("본문 글") as ArrayBuffer)))
    CFB.utils.cfb_add(cfb, "/DocHistory/VersionLog0", deflate ? deflateRawSync(data) : data)
    const r = await redactDocument(new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer), { rules: RULES })
    const out = Buffer.from(CFB.find(CFB.parse(Buffer.from(r.data!)), "/DocHistory/VersionLog0").content)
    return { r, text: deflate ? inflateRawSync(out).subarray(5).toString("utf16le") : "" }
  }
  it("빈 이력은 검사할 글이 없으니 미검사가 아니다", async () => {
    for (const deflate of [true, false]) assert.deepEqual((await redact(Buffer.alloc(0), deflate)).r.unscanned, [])
    assert.deepEqual((await redact(Buffer.concat([rec(0x10, Buffer.alloc(6)), rec(0x11, Buffer.alloc(0))]))).r.unscanned, [])
  })
  it("모르는 종류의 레코드에 든 글도 문단으로 읽는다", async () => {
    const { r, text } = await redact(rec(0x32, u16("<HWPML><BODY><P><TEXT><CHAR>성명: 김가온 연락처 010-</CHAR></TEXT><TEXT><CHAR>2345</CHAR></TEXT><TEXT><CHAR>-6789</CHAR></TEXT></P></BODY></HWPML>")))
    assert.deepEqual(r.unscanned, [])
    assert.ok(!text.includes("김가온") && !text.includes("2345"), text)
  })
  it("글로 읽히지 않는 긴 레코드는 미검사로 알린다", async () => {
    for (const type of [0x31, 0x40]) {
      const { r } = await redact(rec(type, Buffer.from(Array.from({ length: 400 }, (_, i) => (i * 37 + 11) & 0xff))))
      assert.equal(r.unscanned.length, 1, type.toString(16))
    }
  })
})
