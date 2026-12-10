/**
 * 생성 재현(gen-repro): 방침서 장 상자(1×3) 번호칸 줄간격 160%, 제목칸 150%.
 * 장 상자가 있는 방침서 15건 중 13건의 번호칸이 160%(150% 는 2건), 제목칸 150% 는 11건.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"

async function gen(md: string, gongmun: Record<string, unknown>) {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { gongmun: gongmun as never }))
  return { s: await zip.file("Contents/section0.xml")!.async("string"), head: await zip.file("Contents/header.xml")!.async("string") }
}

const lineSpOf = (s: string, head: string, text: string) => {
  const i = s.indexOf(`<hp:t>${text}</hp:t>`)
  const id = s.slice(s.lastIndexOf("<hp:p ", i), i).match(/paraPrIDRef="(\d+)"/)![1]
  return Number(head.match(new RegExp(`<hh:paraPr id="${id}"[\\s\\S]*?<hh:lineSpacing type="PERCENT" value="(\\d+)"`))![1])
}

describe("방침서 장 상자 줄간격", () => {
  it("번호칸 160%·제목칸 150% (번호가 숫자든 로마 숫자든)", async () => {
    for (const h2 of ["## 1. 추진개요", "## 추진개요"]) {
      const { s, head } = await gen(`# 계획\n\n> 목적\n\n${h2}\n\n□ 추진배경\n`, { preset: "bangchim" })
      const label = h2.includes("1.") ? "1" : "Ⅰ"
      assert.equal(lineSpOf(s, head, label), 160, h2)
      assert.equal(lineSpOf(s, head, "추진개요"), 150, h2)
    }
  })

  it("광진구 장 제목(밑줄형) 번호칸은 그대로 150%", async () => {
    const { s, head } = await gen("# 계획\n\n## 추진개요\n\n□ 추진배경\n", { preset: "gwangjin" })
    assert.equal(lineSpOf(s, head, "Ⅰ"), 150)
  })
})
