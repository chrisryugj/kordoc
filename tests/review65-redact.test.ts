/**
 * 65차 리뷰 가리기(redact) 결함 재현. 가렸다고 한 파일에 번호가 남고 잔존 0·성공으로 끝나던 자리들.
 * 값은 전부 합성(주민번호는 생년월일 자리만 맞춘 가상 값, 도메인 example.*). 실문서는 쓰지 않는다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { deflateRawSync, inflateRawSync, inflateSync } from "node:zlib"
import JSZip from "jszip"
import { hwpxToHwp, markdownToHwpx, parse, redactKeepMatcher, redactMarkdown, redactText } from "../src/index.js"
import { redactDocument } from "../src/redact-doc.js"
import type { RedactRule } from "../src/redact.js"
import { budget } from "./time-budget.js"

const CFB = createRequire(import.meta.url)("cfb")
const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const ROSTER_RULES: RedactRule[] = ["rrn", "phone", "email", "card", "account", "brn", "passport", "driver", "name"]
const masked = (s: string, rules?: RedactRule[]): string => redactMarkdown(s, rules ? { rules } : undefined).text
/** 결과 파일을 다시 읽은 본문 */
async function body(data: Uint8Array): Promise<string> {
  const r = await parse(ab(data))
  assert.ok(r.success)
  return r.markdown
}
/** 같은 글을 HWPX·HWP 로 만들어 가린 뒤 결과 본문·결과 마크다운을 검사 */
async function bothFiles(md: string, rules: RedactRule[], test: (text: string, what: string) => void): Promise<void> {
  const hwpx = new Uint8Array(await markdownToHwpx(md))
  for (const [what, doc] of [["HWPX", hwpx], ["HWP", new Uint8Array(await hwpxToHwp(ab(hwpx)))]] as const) {
    const r = await redactDocument(doc, { rules })
    assert.deepEqual(r.residual, [], what)
    assert.deepEqual(r.unscanned, [], what)
    test(await body(r.data!), `${what} 파일`)
    test(r.markdown, `${what} 마크다운`)
  }
}

describe("65차 1: 명단 표의 열 머리 (제목 행·두 줄 머리·세로 병합·칸 안 표)", () => {
  const HEAD = ["부서", "성명", "주민등록번호", "계좌번호", "여권번호"]
  const P = [["홍길동", "9001011234568", "110234567890", "M12345678"], ["김영희", "8503152002390", "352012345678", "M23456789"], ["이서준", "7706121946111", "100212345678", "M34567890"]]
  const tr = (c: string[], t = "td"): string => `<tr>${c.map((x) => `<${t}>${x}</${t}>`).join("")}</tr>`
  const table = (rows: string[]): string => ["<table>", ...rows, "</table>"].join("\n")
  const clean = (text: string, what = ""): void => {
    for (const row of P) for (const v of row) assert.ok(!text.includes(v), `${what}: ${v} 남음\n${text}`)
  }
  const merged = table([tr(HEAD, "th"), `<tr><td rowspan="3">총무과</td>${P[0].map((x) => `<td>${x}</td>`).join("")}</tr>`, tr(P[1]), tr(P[2])])
  const titled = table([`<tr><th colspan="5">2026년 강사료 지급 명단</th></tr>`, tr(HEAD), ...P.map((r) => tr(["총무과", ...r]))])
  const twoRow = table([`<tr><th rowspan="2">부서</th><th colspan="4">인적사항</th></tr>`, tr(HEAD.slice(1)), ...P.map((r) => tr(["총무과", ...r]))])
  const nested = table([`<tr><td>지급 대상</td><td>${table([tr(HEAD, "th"), ...P.map((r) => tr(["총무과", ...r]))])}</td></tr>`, tr(["비고", "없음"])])

  for (const [what, html] of [["부서 칸 세로 병합", merged], ["맨 위 제목 행", titled], ["두 줄 머리", twoRow], ["칸 안 표", nested]] as const) {
    it(`${what}: 마크다운`, () => clean(masked(html, ROSTER_RULES)))
    it(`${what}: HWPX·HWP`, () => bothFiles("강사료\n\n" + html, ROSTER_RULES, clean))
  }
  it("병합하지 않은 제목 행이 첫 줄인 파이프 표 (엑셀)", () => {
    const row = (c: string[]): string => `| ${c.join(" | ")} |`
    clean(masked([row(["강사료 지급 명단", "", "", "", ""]), "| --- | --- | --- | --- | --- |", row(HEAD), ...P.map((r) => row(["총무과", ...r]))].join("\n"), ROSTER_RULES))
  })
  it("표 중간에 새로 시작한 열 머리, 종류를 말하지 않는 아랫줄 머리(계좌 아래 번호)", () => {
    const md = table([tr(["사업명", "금액"], "th"), tr(["가온 사업", "12345678901"]), tr(["성명", "여권번호"]), tr(["홍길동", "M12345678"])])
    assert.ok(masked(md).includes("<td>M●●●●●●●●</td>"))
    assert.ok(masked(md).includes("<td>12345678901</td>"), "이름표 없는 금액은 그대로")
    const two = table([`<tr><th rowspan="2">업체</th><th colspan="2">환급 계좌</th></tr>`, tr(["번호", "금액"]), tr(["가온", "110234567890", "12345678901"])])
    assert.ok(masked(two).includes("<td>●●●●●●●●7890</td><td>12345678901</td>"), masked(two))
  })
  it("왼쪽 칸 글에 다른 라벨(은행)이 있어도 열 머리가 말하는 번호를 가린다", () => {
    assert.ok(masked("| 은행 | 여권번호 |\n| --- | --- |\n| 국민은행 | M12345678 |").includes("M●●●●●●●●"))
  })
  it("결재란: 직함 열 머리 아래 이름 (제목 행·병합이 있어도)", () => {
    const md = table([`<tr><th colspan="2">대시민공개</th><th rowspan="2">결재</th><th>담당자</th><th>진압2팀장</th></tr>`, tr(["가온센터", "", "홍길동", "김영희"])])
    const text = masked(md, ["name"])
    assert.ok(text.includes("홍●●") && text.includes("김●●"), text)
    assert.ok(text.includes("가온센터"))
  })
  it("관리번호·금액 열은 그대로", () => {
    const md = table([`<tr><th colspan="3">등록 현황</th></tr>`, tr(["연번", "관리번호", "금액"]), tr(["1", "110234567890", "8503152002390"])])
    assert.equal(masked(md, ROSTER_RULES), md)
  })
})

describe("65차 1: 파일 한 곳에서만 걸린 값", () => {
  it("미리보기 글에만 이름표가 있어도 본문의 같은 값을 가린다 (미리보기만 가리고 잔존 0 이던 것)", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("접수 메모\n\n가온 M12345678 다음 쪽"))
    zip.file("Preview/PrvText.txt", "접수 메모\r\n여권번호 M12345678\r\n")
    const r = await redactDocument(new Uint8Array(await zip.generateAsync({ type: "uint8array" })))
    assert.deepEqual(r.residual, [])
    assert.ok(!(await body(r.data!)).includes("M12345678"))
    assert.ok(!r.markdown.includes("M12345678"))
  })
})

/** 표 칸 문단 하나(글 mark)를 여러 문단으로 나눈 HWPX: 좁은 칸에서 Enter 로 줄을 바꾼 꼴 */
async function splitCells(md: string, parts: Record<string, string[]>): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md))
  let sec = await zip.file("Contents/section0.xml")!.async("string")
  for (const [mark, lines] of Object.entries(parts)) {
    const i = sec.indexOf(mark)
    const a = sec.lastIndexOf("<hp:p ", i), b = sec.indexOf("</hp:p>", i) + 7
    const one = sec.slice(a, b)
    sec = sec.slice(0, a) + lines.map((s) => one.replace(mark, s)).join("") + sec.slice(b)
  }
  zip.file("Contents/section0.xml", sec)
  return new Uint8Array(await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }))
}

describe("65차 2: 한 칸 안에서 줄이 바뀐 번호", () => {
  const V = { XXRRN: ["900101-", "1234568"], XXTEL: ["010-2345-", "6789"], XXMAIL: ["gildong.hong@", "example.kr"], XXCUT: ["010-98", "76-5432"], XXDOM: ["gaon.lee@exam", "ple.kr"] }
  const ROW = "| 성명 | 주민등록번호 | 연락처 | 전자우편 | 비상연락 | 전자우편 |\n| --- | --- | --- | --- | --- | --- |\n| 홍길동 | XXRRN | XXTEL | XXMAIL | XXCUT | XXDOM |"
  const left = (text: string): string[] => Object.values(V).map((v) => v.join("")).filter((v) => text.replace(/<br>|\s/g, "").includes(v))

  it("마크다운만 내는 형식(<br>)과 같은 글: HWPX·HWP 칸 문단", async () => {
    const hwpx = await splitCells("명단\n\n" + ROW, V)
    for (const doc of [hwpx, new Uint8Array(await hwpxToHwp(ab(hwpx)))]) {
      const r = await redactDocument(doc)
      assert.deepEqual(r.residual, [])
      const text = await body(r.data!)
      assert.ok(text.includes("900101-<br>●●●●●●●"), text)
      assert.ok(text.includes("010-●●●●-<br>6789") && text.includes("010-●●<br>●●-5432"), text)
      assert.deepEqual(left(text), [])
      assert.deepEqual(left(r.markdown), [])
    }
  })
  it("DOCX 칸 문단과 문단 안 강제 줄바꿈", async () => {
    const p = (s: string): string => `<w:p><w:r><w:t>${s}</w:t></w:r></w:p>`
    const tc = (s: string[]): string => `<w:tc>${s.map(p).join("")}</w:tc>`
    const zip = new JSZip()
    zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
    zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`)
    zip.file("word/document.xml", `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>신청인 주민등록번호 900101-</w:t><w:br/><w:t>1234568</w:t></w:r></w:p><w:tbl><w:tr>${tc(["성명"])}${tc(["주민등록번호"])}${tc(["연락처"])}</w:tr><w:tr>${tc(["홍길동"])}${tc(["850315-", "2002390"])}${tc(V.XXTEL)}</w:tr></w:tbl></w:body></w:document>`)
    const r = await redactDocument(new Uint8Array(await zip.generateAsync({ type: "uint8array" })))
    assert.deepEqual(r.residual, [])
    for (const v of ["1234568", "2002390", "2345"]) assert.ok(!r.markdown.includes(v), r.markdown)
  })
  it("나뉜 전자우편의 앞말은 문서의 다른 낱말로 퍼지지 않고, 이은 주소는 퍼진다", async () => {
    const doc = await splitCells("information 안내 (옛 주소 center_information@example.kr)\n\n" + ROW, { XXMAIL: ["center.information@", "example.kr"] })
    const r = await redactDocument(doc)
    const text = await body(r.data!)
    assert.ok(text.includes("information 안내"), text)
    assert.ok(!text.includes("center.information@"), text)
    assert.deepEqual(r.residual, [])
  })
  it("줄마다 따로 적은 숫자·이름표는 붙여 읽지 않는다", async () => {
    const md = "| 구분 | 실적 | 문의 |\n| --- | --- | --- |\n| 가온 | XXNUM | XXMAIL |"
    const doc = await splitCells("실적\n\n" + md, { XXNUM: ["202", "45012", "34", "110234", "567890"], XXMAIL: ["E-mail", "hong@example.kr"] })
    const r = await redactDocument(doc)
    const text = await body(r.data!)
    assert.ok(text.includes("202<br>45012<br>34<br>110234<br>567890"), text)
    assert.ok(text.includes("E-mail<br>h●●●@example.kr"), text)
    assert.deepEqual(r.fileHits.filter((h) => h.part.includes("section0")).length, 1, "한 번만 센다")
  })
})

describe("65차 3: 칸에 나눠 적은 번호 두 꼴", () => {
  const row = (c: string[]): string => `| ${c.join(" | ")} |`
  const sep = (n: number): string => row(Array(n).fill("---"))
  it("한 칸에 한 글자씩 적는 서식 (주민등록번호 14칸, 사업자등록번호 12칸)", async () => {
    const md = ["서식", "", row(["항목", ...Array.from("123456789012345".slice(1), () => " ")]), sep(15),
      row(["주민등록번호", ..."900101-1234568"]), row(["사업자등록번호", ..."123-45-56040", " ", " "]), row(["문항 점수", ..."90010112345682"])].join("\n")
    await bothFiles(md, ["rrn", "brn", "phone", "account"], (text, what) => {
      const flat = text.split("\n").map((l) => l.replace(/[\s|]/g, ""))
      assert.ok(flat.includes("주민등록번호900101-●●●●●●●"), `${what}\n${text}`)
      assert.ok(flat.includes("사업자등록번호123-45-●●●●●"), `${what}\n${text}`)
      assert.ok(flat.includes("문항점수90010112345682"), `${what}: 이름표 없는 한 자리 숫자 칸은 그대로\n${text}`)
    })
  })
  it("세로로 병합한 라벨 칸 아래 줄의 한 글자 칸", () => {
    const boxes = (s: string): string => [...s].map((c) => `<td>${c}</td>`).join("")
    const md = `<table>\n<tr><th colspan="15">신청인</th></tr>\n<tr><td rowspan="2">주민등록번호</td>${boxes("900101-1234568")}</tr>\n<tr>${boxes("850315-2002390")}</tr>\n</table>`
    return bothFiles("서식\n\n" + md, ["rrn"], (text, what) => {
      const flat = text.replace(/<[^>]*>/g, "")
      assert.ok(!flat.includes("1234568") && !flat.includes("2002390"), `${what}\n${text}`)
    })
  })
  it("앞·뒤를 다른 열에 적고 라벨은 열 머리에만", async () => {
    const md = ["참가자", "", row(["연번", "성명", "주민등록번호(앞)", "주민등록번호(뒤)"]), sep(4), row(["1", "홍길동", "900101", "1234568"]), row(["2", "김영희", "850315", "2002390"])].join("\n")
    await bothFiles(md, ["rrn"], (text, what) => {
      for (const v of ["1234568", "2002390"]) assert.ok(!text.includes(v), `${what}\n${text}`)
      assert.ok(text.includes("900101"))
    })
  })
  it("열 머리가 번호 종류를 말하지 않는 숫자 칸은 이어 읽지 않는다", () => {
    const md = [row(["연도", "접수", "처리"]), sep(3), row(["1", "900101", "1234568"]), row(["2", "010", "23456789"])].join("\n")
    return bothFiles("통계\n\n" + md, ["rrn", "phone"], (text, what) => assert.ok(text.includes("1234568") && text.includes("23456789"), what))
  })
  it("본문 마크다운에 안 나오는 표(머리말)의 열 머리 값", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문\n\n| 성명 | 계좌번호 |\n| --- | --- |\n| 홍길동 | 110234567890 |"))
    let sec = await zip.file("Contents/section0.xml")!.async("string")
    sec = sec.replace(/<hp:tbl\b[\s\S]*<\/hp:tbl>/, (t) => `<hp:ctrl><hp:header id="1" applyPageType="BOTH"><hp:subList id=""><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${t}</hp:run></hp:p></hp:subList></hp:header></hp:ctrl>`)
    zip.file("Contents/section0.xml", sec)
    zip.remove("Preview/PrvText.txt")
    const r = await redactDocument(new Uint8Array(await zip.generateAsync({ type: "uint8array" })))
    const xml = await (await JSZip.loadAsync(r.data!)).file("Contents/section0.xml")!.async("string")
    assert.ok(!xml.includes("110234567890"))
    assert.deepEqual(r.residual, [])
  })
})

describe("65차 4: JPEG 미리보기 그림", () => {
  /** 크기만 맞는 JPEG 머리 (JFIF·DHT·SOF0·SOS) */
  const jpeg = (w: number, h: number): Buffer => Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc4, 0, 3, 0, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 1, 2, 3, 0xff, 0xd9])
  const withImage = async (img: Buffer): Promise<Array<[Uint8Array, (d: Uint8Array) => Promise<Buffer>]>> => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("문의 010-2345-6789"))
    const hwp = CFB.parse(Buffer.from(await hwpxToHwp(await zip.generateAsync({ type: "arraybuffer" }))))
    CFB.utils.cfb_add(hwp, "/PrvImage", img)
    zip.file("Preview/PrvImage.jpg", img)
    return [
      [new Uint8Array(await zip.generateAsync({ type: "uint8array" })), async (d) => Buffer.from(await (await JSZip.loadAsync(d)).file("Preview/PrvImage.jpg")!.async("uint8array"))],
      [new Uint8Array(CFB.write(hwp, { type: "buffer" }) as Buffer), async (d) => Buffer.from(CFB.find(CFB.parse(Buffer.from(d)), "/PrvImage").content)],
    ]
  }
  it("같은 크기의 흰 그림으로 바꾼다", async () => {
    for (const [doc, image] of await withImage(jpeg(724, 1024))) {
      const r = await redactDocument(doc)
      assert.deepEqual([r.residual, r.unscanned], [[], []])
      const out = await image(r.data!)
      assert.equal(out.readUInt32BE(0), 0x89504e47)
      assert.deepEqual([out.readUInt32BE(16), out.readUInt32BE(20)], [724, 1024])
      const px = inflateSync(out.subarray(out.indexOf("IDAT") + 4, out.indexOf("IEND") - 8))
      assert.ok(px.every((v, i) => v === (i % 725 === 0 ? 0 : 0xff)), "모두 흰 화소")
    }
  })
  it("모르는 형식이면 성공이 아니라 미검사로 알린다", async () => {
    for (const [doc] of await withImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 아무 그림"))) {
      const r = await redactDocument(doc)
      assert.equal(r.unscanned.length, 1)
      assert.match(r.unscanned[0], /PrvImage/)
      assert.ok(!r.warnings.some((w) => w.includes("흰 이미지로 바꿨")))
    }
  })
})

describe("65차 5: 라벨이 있어도 표기 때문에 남던 번호", () => {
  const hit = (s: string): string[] => redactText(s).hits.map((h) => `${h.rule} ${h.masked}`)
  it("하이픈 앞뒤를 띄운 계좌·카드·사업자등록번호·운전면허번호", () => {
    assert.deepEqual(hit("계좌번호: 국민은행 123456 - 04 - 123457"), ["account ●●●●●● - ●● - 123457"])
    assert.deepEqual(hit("카드번호: 5312 - 9275 - 9487 - 3511"), ["card 5312 - ●●●● - ●●●● - 3511"])
    assert.deepEqual(hit("카드번호: 3769 - 766368 - 71631"), ["card 3769 - ●●●●●● - ●1631"])
    assert.deepEqual(hit("사업자등록번호: 123 - 45 - 56040"), ["brn 123 - 45 - ●●●●●"])
    assert.deepEqual(hit("운전면허번호: 11 - 24 - 654321 - 01"), ["driver 11 - 24 - ●●●●●● - ●●"])
  })
  it("구분자를 하나만 친 전화", () => {
    assert.deepEqual(hit("휴대전화: 010-34567891"), ["phone 010-●●●●7891"])
    assert.deepEqual(hit("홍길동 010-34567891"), ["phone 010-●●●●7891"])
    assert.deepEqual(hit("휴대전화: 010 45678912"), ["phone 010 ●●●●8912"])
    assert.deepEqual(hit("전화: 02-4501299"), ["phone 02-●●●1299"])
  })
  it("이름표에 붙인 번호, 괄호 국가번호, 가운뎃점 모양이 다른 번호", () => {
    assert.deepEqual(hit("TEL02-450-1234 / FAX02-450-1235"), ["phone 02-●●●-1234", "phone 02-●●●-1235"])
    assert.deepEqual(hit("H.P010-2345-6789"), ["phone 010-●●●●-6789"])
    assert.deepEqual(hit("(+82)10-2345-6789"), ["phone (+82)10-●●●●-6789"])
    assert.deepEqual(hit("010ㆍ2345ㆍ6789"), ["phone 010ㆍ●●●●ㆍ6789"])
    for (const s of ["HOTEL02-450-1234", "PHP010-2345-6789", "KTEL02-450-1234"]) assert.deepEqual(hit(s), [], s)
  })
  it("밑줄에 닿은 번호 (기입란·첨부 이름)", () => {
    assert.deepEqual(hit("연락처: ____010-5678-9123____"), ["phone 010-●●●●-9123"])
    assert.deepEqual(hit("주민등록번호: ____850315-2002390____"), ["rrn 850315-●●●●●●●"])
    assert.deepEqual(hit("붙임 1. 동의서_홍길동_010-6789-1234.pdf"), ["phone 010-●●●●-1234"])
    assert.deepEqual(hit("전자우편: __gildong.hong@example.kr__"), ["email g●●●●●●●●●●●@example.kr"])
    assert.deepEqual(hit("메일 gd_hong@example.kr"), ["email g●●●●●●@example.kr"])
  })
  it("엑셀에서 앞 0 이 빠진 주민등록번호·휴대전화: 열 머리가 말할 때만", () => {
    const md = (h1: string, h2: string): string => `| 성명 | ${h1} | ${h2} |\n| --- | --- | --- |\n| 김영희 | 101013234567 | 1023456789 |\n| 이서준 | 1013123456 | 1123456789 |`
    assert.equal(masked(md("주민등록번호", "휴대전화")), md("주민등록번호", "휴대전화").replace("101013234567", "10101●●●●●●●").replace("1013123456", "101●●●●●●●").replace("1023456789", "10●●●●6789").replace("1123456789", "11●●●●6789"))
    assert.equal(masked(md("접수액", "집행액")), md("접수액", "집행액"))
  })
  it("이름표 없는 같은 모양은 그대로", () => {
    for (const s of ["구간 1234 - 5678 - 9012 - 3456", "123 - 45 - 56040", "11 - 24 - 654321 - 01", "02-4501299", "과목 010 45678912",
      "입금 기간 2026-01-15 - 2026-01-20", "문서작성(0212340201_20v1)", "IMG_01023456789_1.jpg", "자료_110234567890_v2"]) assert.deepEqual(hit(s), [], s)
  })
})

describe("65차 6: 연도로 시작하는 관리번호는 계좌가 아니다", () => {
  it("이름표 없는 일련번호·제…호는 그대로, 계좌 이름표가 있으면 가린다", () => {
    for (const s of ["지정번호 2019-141-0002", "제2024-315-0012호", "제12-345-67890호", "2020-009-0003", "관리번호 2024-0115-123456"]) assert.equal(masked(s), s)
    const md = "| 기관 | 번호 |\n| --- | --- |\n| 가온센터 | 2019-141-0002 |"
    assert.equal(masked(md), md)
    assert.equal(masked("계좌번호 2019-141-000212"), "계좌번호 ●●●●-●●●-000212")
    assert.equal(masked("110-234-567890"), "●●●-●●●-567890")
  })
})

describe("65차 8: 문서 이력(DocHistory)이 든 HWP", () => {
  const T = (s: string, cs: number): string => `<TEXT CharShape="${cs}"><CHAR>${s}</CHAR></TEXT>`
  const u16 = (s: string): Buffer => Buffer.from(s, "utf16le")
  const rec = (type: number, data: Buffer): Buffer => { const h = Buffer.alloc(5); h[0] = type; h.writeUInt32LE(data.length, 1); return Buffer.concat([h, data]) }
  const cell = (c: number, s: string): string => `<CELL ColAddr="${c}" ColSpan="1" RowAddr="0" RowSpan="1"><PARALIST><P>${T(s, 0)}</P></PARALIST></CELL>`
  const last = `<HWPML Version="2.5"><HEAD SecCnt="1"><DOCSUMMARY><AUTHOR>박지난</AUTHOR></DOCSUMMARY></HEAD><BODY><SECTION Id="0"><P>${T("성명: 김가온 연락처 010-", 0)}${T("2345", 1)}${T("-6789 주민등록번호 900101-", 0)}${T("1234568", 1)}</P>`
    + `<P><TEXT><TABLE><ROW>${cell(0, "주민등록번호")}${cell(1, "850315")}${cell(2, "-")}${cell(3, "2002390")}</ROW></TABLE><CHAR/></TEXT></P></SECTION></BODY></HWPML>`
  const diff = `<HMLDIFF><INSERT PATH="P[3]"><P>${T("성명: 이지운 주소: 서울특별시 광진구 자양로 117, 101동 1203호 연락처 010-9876-5432", 0)}</P></INSERT><UPDATE OLD="성명: 오하람 010-5555-6666" PATH="CHAR[1]"/></HMLDIFF>`
  const doc = async (streams: Record<string, Buffer>): Promise<Uint8Array> => {
    const cfb = CFB.parse(Buffer.from(await hwpxToHwp(await markdownToHwpx("본문 글") as ArrayBuffer)))
    for (const [name, data] of Object.entries(streams)) CFB.utils.cfb_add(cfb, `/DocHistory/${name}`, deflateRawSync(data))
    return new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer)
  }
  const stream = (d: Uint8Array, name: string): Buffer => inflateRawSync(Buffer.from(CFB.find(CFB.parse(Buffer.from(d)), `/DocHistory/${name}`).content))
  const RULES: RedactRule[] = [...ROSTER_RULES, "address"]

  for (const [what, wrap] of [["레코드", (type: number, s: string) => Buffer.concat([rec(0x10, Buffer.alloc(6)), rec(0x22, u16("최기록")), rec(type, u16(s)), rec(0x11, Buffer.alloc(0))])], ["글뿐인 스트림", (_: number, s: string) => u16(s)]] as const) {
    it(`지난 판의 갈린 번호·이름·주소·작성자를 가린다 (${what})`, async () => {
      const src = { HistoryLastDoc: wrap(0x31, last), VersionLog0: wrap(0x30, diff) }
      const r = await redactDocument(await doc(src), { rules: RULES })
      assert.deepEqual([r.residual, r.unscanned], [[], []])
      for (const [name, data] of Object.entries(src)) {
        const out = stream(r.data!, name)
        assert.equal(out.length, data.length, "같은 길이")
        const text = out.toString("latin1").replace(/\0/g, "") + out.toString("utf16le") + out.subarray(1, out.length - 1 + (out.length % 2)).toString("utf16le")
        const flat = text.replace(/<[^>]*>/g, "")
        for (const v of ["2345", "1234568", "2002390", "9876", "5555", "박지난", "김가온", "이지운", "자양로", "최기록", "오하람"]) assert.ok(!flat.includes(v) && !text.includes(v), `${name}: ${v}`)
        assert.ok(text.includes("<P>"), "태그는 그대로")
      }
    })
  }
  it("읽지 못한 이력은 미검사로 알린다", async () => {
    const r = await redactDocument(await doc({ HistoryLastDoc: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 200, 201]) }), { rules: RULES })
    assert.equal(r.unscanned.length, 1)
    assert.match(r.unscanned[0], /문서 이력/)
  })
})

describe("65차 9: 남길 글(keep)이 다른 사람 값을 남기지 않는다", () => {
  const keep = ["서울특별시 광진구 자양로 117", "김민수", "가온시청 031-123-4567", "시청로 12-3, 101동 202호"]
  const text = (s: string): string => redactText(s, { rules: ["name", "address", "phone"], keep }).text
  it("부번·번지가 다른 주소는 가린다", () => {
    assert.equal(text("접수처 주소: 서울특별시 광진구 자양로 117"), "접수처 주소: 서울특별시 광진구 자양로 117")
    assert.equal(text("신청인 주소: 서울특별시 광진구 자양로 11-7"), "신청인 주소: 서울특별시 광진구 ●●● ●●-●")
    const m = redactKeepMatcher(keep)!
    assert.equal(m("시청로 12-3 101동 202호", "시청로 12-3 101동 202호", 0), true)
    assert.equal(m("시청로 123, 101동 202호", "시청로 123, 101동 202호", 0), false)
    assert.equal(m("시청로 12", "주소 시청로 123", 3), false)
  })
  it("남길 이름의 앞부분이 다른 낱말에 이어져도 다른 사람이다", () => {
    assert.equal(text("담당자 성명: 김민수"), "담당자 성명: 김민수")
    assert.equal(text("신청인 성명: 김민 수령일 2026. 12. 1."), "신청인 성명: 김● 수령일 2026. 12. 1.")
  })
  it("번호는 종전처럼 구분 글자를 무시한다", () => {
    assert.equal(text("문의 031 123 4567"), "문의 031 123 4567")
  })
})

describe("65차 가: 가림표·밑줄이 길게 이어진 글은 글자 수에 비례", () => {
  it("별표·샵·밑줄 20만 자를 10초 안에 (종전 별표 4만 자에 3.7초, 글자 수의 제곱)", () => {
    const n = 200_000
    const t0 = Date.now()
    for (const s of ["*".repeat(n), "#".repeat(n), "a" + "*".repeat(n), "a_".repeat(n / 2), "a__".repeat(n / 3 | 0), "a*".repeat(n / 2), "__a".repeat(n / 3 | 0) + "@"]) {
      assert.deepEqual(redactText(s).hits, [])
      assert.deepEqual(redactMarkdown(s).hits, [])
    }
    assert.ok(Date.now() - t0 < budget(10_000), `${Date.now() - t0}ms`)
  })
  it("이미 가린 로컬파트 꼬리에서 시작하지 않고, 글머리 가림표 뒤 주소는 가린다", () => {
    assert.equal(masked("전자우편 j*********5@example.com"), "전자우편 j*********5@example.com")
    assert.equal(redactText("*hong@example.com").text, "*h●●●@example.com")
    assert.equal(redactText("●●hong@example.com").text, "●●h●●●@example.com")
  })
})

describe("65차 나: 변경 추적에서 번호 가운데를 고친 곳 (HWPX)", () => {
  const del = (s: string): string => `<hp:deleteBegin Id="1" TcId="1" paraend="0"/>${s}<hp:deleteEnd Id="1" TcId="1" paraend="0"/>`
  const ins = (s: string): string => `<hp:insertBegin Id="2" TcId="2" paraend="0"/>${s}<hp:insertEnd Id="2" TcId="2" paraend="0"/>`
  const run = (s: string): string => `<hp:run charPrIDRef="0">${s}</hp:run>`
  const para = (s: string): string => `<hp:p paraPrIDRef="0" styleIDRef="0">${s}</hp:p>`
  const hidden = (s: string): string => run(`<hp:ctrl><hp:hiddenComment><hp:subList id="">${para(run(s))}</hp:subList></hp:hiddenComment></hp:ctrl>`)
  const redact = async (inner: string): Promise<{ xml: string; r: Awaited<ReturnType<typeof redactDocument>> }> => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("시험"))
    zip.file("Contents/section0.xml", (await zip.file("Contents/section0.xml")!.async("string")).replace("</hs:sec>", para(inner) + "</hs:sec>"))
    const r = await redactDocument(new Uint8Array(await zip.generateAsync({ type: "uint8array" })))
    return { r, xml: await (await JSZip.loadAsync(r.data!)).file("Contents/section0.xml")!.async("string") }
  }
  const views = (xml: string): string[] => ["delete", "insert"].map((k) => xml.replace(new RegExp(`<hp:${k}Begin[^>]*>[\\s\\S]*?<hp:${k}End[^>]*>`, "g"), "").replace(/<[^>]*>/g, ""))
  const CASES: Array<[string, string, string[]]> = [
    ["전화 가운데를 고침", `연락처 010-${del("1234")}${ins("5678")}-9012`, ["1234", "5678"]],
    ["가운데 일부만 고침", `연락처 010-12${del("34")}${ins("56")}-9012`, ["1234", "1256"]],
    ["끝을 고침", `연락처 010-1234-${del("5678")}${ins("9012")}`, ["1234"]],
    ["주민번호 뒷자리 일부", `주민등록번호 900101-12${del("34")}${ins("43")}568`, ["1234568", "1243568"]],
    ["전자우편 일부", `메일 gil${del("dong")}${ins("sun")}.hong@example.kr`, ["gildong", "gilsun"]],
    ["글자 하나를 끼움", `연락처 010-234${ins("5")}-6789`, ["2345"]],
  ]
  for (const [what, text, values] of CASES) {
    it(`${what}: 최종본과 고치기 전 글 모두 가리고 잔존 0`, async () => {
      for (const inner of [run(`<hp:t>${text}</hp:t>`), hidden(`<hp:t>${text}</hp:t>`)]) {
        const { xml, r } = await redact(inner)
        assert.deepEqual(r.residual, [], what)
        for (const v of values) for (const s of views(xml)) assert.ok(!s.includes(v), `${what}: ${v} → ${s.slice(-60)}`)
      }
    })
  }
  it("표지가 run 사이에 있거나 칸에 나눠 적은 번호", async () => {
    const { xml, r } = await redact(run("<hp:t>연락처 010-</hp:t>") + run(`<hp:t>${del("1234")}</hp:t>`) + run(`<hp:t>${ins("5678")}-9012</hp:t>`))
    assert.deepEqual(r.residual, [])
    assert.ok(!xml.includes("1234") && !xml.includes("5678"))
  })
})

describe("65차 다: 여권 이름표 뒤 외국 여권번호", () => {
  const hit = (s: string): string[] => redactMarkdown(s).hits.map((h) => `${h.rule} ${h.masked}`)
  it("글자·자릿수가 다른 외국 여권도 가린다", () => {
    for (const v of ["E12345678", "EA1234567", "B1234567", "P1234567A", "TR1234567", "AB123456", "123456789"]) {
      const want = [`passport ${v[0]}${"●".repeat(v.length - 1)}`]
      assert.deepEqual(hit(`여권번호: ${v} (외국)`), want)
      assert.deepEqual(hit(`| 성명 | 국적 | 여권번호 |\n| --- | --- | --- |\n| 가온 | 외국 | ${v} |`), want)
    }
  })
  it("이름표가 없거나 다른 번호면 그대로", () => {
    for (const s of ["모델 EA1234567", "부품 P1234567A", "여권 발급 123456789건", "여권 발급 건수 123456789", "여권과 문서 ABC1234567", "접수 E12345678"]) assert.deepEqual(hit(s), [], s)
  })
})
