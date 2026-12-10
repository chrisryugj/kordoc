/**
 * 생성 재현(gen-repro): 방침서 원고의 "* …" 주석 줄은 양쪽 정렬(16건 문서별 최빈값 14건 중 13), "※ …" 는 왼쪽 그대로.
 * 글꼴·크기는 ※ 참고와 같다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { buildOutline } from "../src/hwpx/outline.js"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"
import { resolveGongmun } from "../src/hwpx/gongmun.js"
import { pickScheme } from "../src/hwpx/gongmun-scheme.js"

describe("방침서 * 주석 줄 정렬", () => {
  it("아웃라인: * 목록·* 문단은 star, ※ 는 아니다", () => {
    const o = buildOutline(parseMarkdownToBlocks("□ 배경\n\n* 목록 주석\n\n※ 참고 글\n"), { gaejosik: true, consumeTitle: true, summaryFromQuote: true })
    assert.deepEqual(o.nodes.filter((n) => n.kind === "ref").map((n) => (n as { star?: boolean }).star ?? false), [true, false])
  })

  it("스킴: 방침서만 noteAlign 양쪽, ref 는 왼쪽", () => {
    const s = pickScheme(resolveGongmun({ preset: "bangchim" }), true)
    assert.equal(s.noteAlign, "JUSTIFY")
    assert.equal(s.ref.align, "LEFT")
    assert.equal(pickScheme(resolveGongmun({ preset: "report" }), true).noteAlign, undefined)
  })

  it("생성본: * 줄은 양쪽, ※ 줄은 왼쪽", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("# 계획\n\n> 목적\n\n## 추진계획\n\n□ 배경\n\nㅇ 현황\n\n* 별표 주석 글\n\n※ 참고 글\n", { gongmun: { preset: "bangchim" } }))
    const s = await zip.file("Contents/section0.xml")!.async("string")
    const head = await zip.file("Contents/header.xml")!.async("string")
    const alignOf = (text: string) => {
      const i = s.indexOf(text), id = s.slice(s.lastIndexOf("<hp:p ", i), i).match(/paraPrIDRef="(\d+)"/)![1]
      return head.match(new RegExp(`<hh:paraPr id="${id}"[\\s\\S]*?horizontal="(\\w+)"`))![1]
    }
    assert.equal(alignOf("별표 주석 글"), "JUSTIFY")
    assert.equal(alignOf("참고 글"), "LEFT")
  })
})
