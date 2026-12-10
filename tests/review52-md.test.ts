/**
 * 52차 리뷰 재현: 마크다운 출력 제곱 시간(출력 바이트는 그대로여야 한다).
 * - M1 escapeGfm 보호 스팬 정규식이 여는 "![" 마다 같은 꼬리를 다시 훑었다("![" 8만 번 10.4초)
 * - M2 밑줄 묶음마다 줄 머리·끝을 다시 찾았다("가_ " 8만 번 5.9초)
 * - M3 굵은 조각 앞뒤 빈칸을 /^(\s*)([\s\S]*?)(\s*)$/ 로 갈라 가운데 긴 빈칸에서 되짚었다(빈칸 8만 개 3.5초)
 * - M4 plain 의 그림 참조·링크 정규식(그리고 같은 꼴의 <img·굵게)이 여는 표지마다 줄 끝까지 다시 훑었다("[" 8만 개 6.1초)
 * - M5 그 글을 담은 압축 659바이트 HWPX("![" 6만 번) parse 11.8초
 * 시간 사례는 자식 프로세스(review52-child.ts)로 돌린다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { blocksToMarkdown, escapeGfm } from "../src/table/builder.js"
import { toPlainMarkdown } from "../src/plain-markdown.js"
import type { IRBlock } from "../src/types.js"
import { runCase } from "./review52.js"

const LIMIT = 3000

describe("M1·M2·M3 마크다운 출력 시간", () => {
  it("M1 \"![\" 8만 번 문단", () => {
    const r = runCase("md-image-open")
    assert.ok(r.ms < LIMIT, JSON.stringify(r))
    assert.equal(r.len, 160_000)
  })
  it("M2 \"가_ \" 8만 번 문단", () => {
    const r = runCase("md-underscore")
    assert.ok(r.ms < LIMIT, JSON.stringify(r))
    assert.equal(r.len, "가\\_ ".length * 80_000 - 1) // 단어 끝 밑줄은 이스케이프, 문단 끝 빈칸은 걷힌다
  })
  it("M3 굵은 조각 가운데 빈칸 8만 개", () => {
    const r = runCase("md-bold-spaces")
    assert.ok(r.ms < LIMIT, JSON.stringify(r))
    assert.equal(r.len, 80_006)
  })
})

describe("M4 plain 마크다운 시간", () => {
  for (const name of ["plain-bracket", "plain-image-open", "plain-img-tag", "plain-bold"]) {
    it(name, () => {
      const r = runCase(name)
      assert.ok(r.ms < LIMIT, JSON.stringify(r))
    })
  }
})

describe("M5 압축 HWPX", () => {
  it("\"![\" 6만 번 문단 하나(압축 659바이트) parse", () => {
    const r = runCase("hwpx-image-open")
    assert.ok(r.ms < LIMIT, JSON.stringify(r))
    assert.equal(r.len, 120_000)
  })
})

describe("출력은 종전과 같다", () => {
  it("보호 스팬: 그림 참조·안전 링크 주소·수식·맨 주소는 이스케이프하지 않고, 나머지는 이스케이프", () => {
    assert.equal(escapeGfm("![i_1](a_b.png) [t](https://a.kr/x_y) $a_b$ https://a.kr/p_q *x*"),
      "![i_1](a_b.png) [t](https://a.kr/x_y) $a_b$ https://a.kr/p_q \\*x\\*")
    assert.equal(escapeGfm("![a](javascript:x) ](javascript:x) $$a_b$$ $x"), "![a\\](javascript:x) \\](javascript:x) $$a_b$$ $x")
    assert.equal(escapeGfm("![![![a](b_c)"), "![![![a](b_c)")
  })
  it("밑줄: 단어 안·빈칸 사이 밑줄은 그대로, 밑줄뿐인 줄·단어 끝 밑줄은 이스케이프", () => {
    assert.equal(escapeGfm("snake_case 성명: ______ 끝\n___\n_강조_"), "snake_case 성명: ______ 끝\n\\_\\_\\_\n\\_강조\\_")
    assert.equal(escapeGfm("_ _ _\n가 _ 나"), "\\_ \\_ \\_\n가 _ 나")
  })
  it("굵은 조각의 앞뒤 빈칸은 표지 밖으로", () => {
    const b: IRBlock[] = [{ type: "paragraph", text: "x", spans: [{ text: "a" }, { text: " \t가 나\t ", bold: true }, { text: "b" }] }]
    assert.equal(blocksToMarkdown(b), "a \t**가 나**\t b")
  })
  it("plain: 그림 참조·<img>·링크 주소·밑줄·굵게만 걷는다", () => {
    assert.equal(toPlainMarkdown("![i](a.png) 글 <img src=\"x\"> [링크](https://a.kr) [글](#x) **굵게** <u>밑</u> \\**아님**"),
      "글  링크 [글](#x) 굵게 밑 \\**아님**")
    assert.equal(toPlainMarkdown("**a **b** c**"), "a **b c**")
  })
})
