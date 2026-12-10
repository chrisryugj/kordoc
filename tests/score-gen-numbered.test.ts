/**
 * 생성 재현(gen-repro): 방침서 숫자 위계(1. → 1) → ①) 의 줄간격·정렬은 숫자 위계 정답지(35530133) 최빈값.
 * 1. 170%·1) 170% 왼쪽·① 170%, 넷째 단계 - 는 문서 기본(190%).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { resolveGongmun } from "../src/hwpx/gongmun.js"
import { pickScheme } from "../src/hwpx/gongmun-scheme.js"
import { flatSec } from "./gen-xml.js"

describe("방침서 숫자 위계 줄간격·정렬", () => {
  it("스킴: 1.·1)·① 170%, 1) 왼쪽, - 는 문서 기본", () => {
    const s = pickScheme(resolveGongmun({ preset: "bangchim" }), false, true)
    assert.deepEqual(s.levels.slice(0, 3).map((l) => l.lineSp), [170, 170, 170])
    assert.equal(s.levels[1].align, "LEFT")
    assert.equal(s.levels[0].align ?? "JUSTIFY", "JUSTIFY")
    assert.equal(s.levels[3].lineSp ?? s.lineSp, 190)
  })

  it("□ㅇ 위계(숫자 위계 아님)는 그대로 190% 양쪽", () => {
    const s = pickScheme(resolveGongmun({ preset: "bangchim" }), true, false)
    assert.equal(s.levels[1].lineSp ?? s.lineSp, 190)
    assert.equal(s.levels[1].align ?? "JUSTIFY", "JUSTIFY")
  })

  it("lineSpacing 을 주면 숫자 위계 단계도 그 값을 따른다", () => {
    const s = pickScheme(resolveGongmun({ preset: "bangchim", lineSpacing: 160 }), false, true)
    assert.deepEqual(s.levels.slice(0, 4).map((l) => l.lineSp ?? s.lineSp), [160, 160, 160, 160])
  })

  it("생성본 1) 문단은 왼쪽 정렬 170%", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("# 계획\n\n> 목적\n\n## 가. 추진개요\n\n1. 추진근거\n\n1) 청년기본법 제4조\n\n① 전국 청년 고용률 하락\n\n- 체감실업률 15.6%\n", { gongmun: { preset: "bangchim" } }))
    const s = flatSec(await zip.file("Contents/section0.xml")!.async("string"))
    const head = await zip.file("Contents/header.xml")!.async("string")
    const prOf = (text: string) => {
      const i = s.indexOf(text), id = s.slice(s.lastIndexOf("<hp:p ", i), i).match(/paraPrIDRef="(\d+)"/)![1]
      return head.match(new RegExp(`<hh:paraPr id="${id}"[\\s\\S]*?</hh:paraPr>`))![0]
    }
    const p1 = prOf("1) 청년기본법")
    assert.match(p1, /horizontal="LEFT"/)
    assert.match(p1, /<hh:lineSpacing type="PERCENT" value="170"/)
    assert.match(prOf("① 전국"), /<hh:lineSpacing type="PERCENT" value="170"/)
    assert.match(prOf("- 체감실업률"), /<hh:lineSpacing type="PERCENT" value="190"/)
  })
})
