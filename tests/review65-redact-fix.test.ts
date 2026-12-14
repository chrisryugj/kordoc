/**
 * 65차 가리기 수정을 다시 본 것: 고치면서 새로 생긴 누락과 과잉 가림. 값은 전부 합성.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { hwpxToHwp, markdownToHwpx, parse, redactMarkdown } from "../src/index.js"
import { redactDocument } from "../src/redact-doc.js"
import type { RedactRule } from "../src/redact.js"

const RULES: RedactRule[] = ["rrn", "phone", "email", "card", "account", "brn", "passport", "driver", "name"]
const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const gfm = (...rows: string[][]): string => rows.map((r, i) => `| ${r.join(" | ")} |` + (i ? "" : `\n|${r.map(() => " --- |").join("")}`)).join("\n")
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
