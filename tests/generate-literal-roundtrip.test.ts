/**
 * 원문 글자 왕복: 파서가 마크다운에 내는 표기(문단·GFM 칸은 역슬래시 이스케이프, HTML 칸은 문자 참조와 글자 그대로)를
 * 생성기(markdownToHwpx)가 같은 글자로 되읽는가. 글자 \ $ < > & * _ # | [ ] 를 문단·GFM 표 칸·HTML 표 칸(병합 표)에서 본다.
 * 양쪽이 이스케이프된 굵게 짝("\*\*글\*\*")은 붙여 넣기 흔적으로 보고 굵게로 읽는 것이 정해진 동작이라(paste-clean) 여기서 다루지 않는다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parse } from "../src/index.js"
import type { IRBlock } from "../src/types.js"

/** 원문 글자열들. IR 글은 원문 "$" 만 "\$" 로 담는다 */
const LITERALS = [
  "가 \\ $ < > & * _ # | [ ] 나",
  "a*b_c#d|e[f]g\\h$i<j>k&l",
  "# 머리 아님, 1. 번호 아님, - 목록 아님",
  "[글](http://a.kr) 아닌 [글] (괄호) ![그림] <b>굵게</b> &amp; &#91; a_b_c *별 하나* ~물결~ `백틱`",
  "끝 역슬래시 \\",
]
const ir = (s: string): string => s.replace(/\$/g, "\\$")

async function read(md: string): Promise<{ markdown: string; blocks: IRBlock[] }> {
  const p = await parse(Buffer.from(await markdownToHwpx(md)), { layoutTables: "keep" })
  assert.ok(p.success)
  if (!p.success) throw new Error(p.error)
  return { markdown: p.markdown, blocks: p.blocks }
}

/** 문서 A 의 IR 글이 want 이고, A 의 마크다운으로 다시 만든 문서 B 도 같은 IR 글·같은 마크다운인가 */
async function roundtrip(md: string, pick: (blocks: IRBlock[]) => string[], want: string[], name: string): Promise<void> {
  const a = await read(md)
  assert.deepEqual(pick(a.blocks), want, `${name}: 첫 문서`)
  const b = await read(a.markdown)
  assert.deepEqual(pick(b.blocks), want, `${name}: 되읽은 문서\n${a.markdown}`)
  assert.equal(b.markdown, a.markdown, `${name}: 마크다운`)
}

const mdEscape = (s: string): string => s.replace(/[\\`*_{}[\]()#+\-.!|<>~$=&]/g, "\\$&")
const htmlEscape = (s: string): string => ir(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

test("문단의 원문 글자는 파싱 → 생성 → 파싱에서 그대로다", async () => {
  await roundtrip(LITERALS.map(mdEscape).join("\n\n") + "\n", blocks => blocks.filter(b => b.type === "paragraph").map(b => b.text ?? ""), LITERALS.map(ir), "문단")
})

test("GFM 표 칸의 원문 글자는 파싱 → 생성 → 파싱에서 그대로다", async () => {
  const md = "| 머리 | 값 |\n|---|---|\n" + LITERALS.map((l, i) => `| ${mdEscape(l)} | ${i} |`).join("\n") + "\n"
  await roundtrip(md, blocks => blocks.find(b => b.type === "table")!.table!.cells.slice(1).map(r => r[0].text), LITERALS.map(ir), "GFM 칸")
})

test("HTML 표 칸(병합 표)의 원문 글자는 파싱 → 생성 → 파싱에서 그대로다", async () => {
  const md = `<table>\n<tr><td colspan="2">머리</td></tr>\n${LITERALS.map((l, i) => `<tr><td>${htmlEscape(l)}</td><td>${i}</td></tr>`).join("\n")}\n</table>\n`
  await roundtrip(md, blocks => blocks.find(b => b.type === "table")!.table!.cells.slice(1).map(r => r[0].text), LITERALS.map(ir), "HTML 칸")
})
