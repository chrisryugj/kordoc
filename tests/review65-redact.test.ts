/**
 * 65차 리뷰 가리기(redact) 결함 재현. 가렸다고 한 파일에 번호가 남고 잔존 0·성공으로 끝나던 자리들.
 * 값은 전부 합성(주민번호는 생년월일 자리만 맞춘 가상 값, 도메인 example.*). 실문서는 쓰지 않는다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { hwpxToHwp, markdownToHwpx, parse, redactMarkdown, redactText } from "../src/index.js"
import { redactDocument } from "../src/redact-doc.js"
import type { RedactRule } from "../src/redact.js"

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
