/**
 * 각주가 달린 본문 문단의 글 고치기 (patch, HWPX·HWP 같은 시험). 파서가 본문에 끼운 각주 번호("1)")를 떼어야 문서 글과 맞는데, 각주 글에
 * "; " 가 들어 있거나 문단이 밑줄·글머리표 문단이면 떼지 못해 그 문단을 고칠 수 없었다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { docOf, edit, FORMATS, markdownOf } from "./fixtures/patch-doc.js"
import { B, headDoc } from "./fixtures/head-doc.js"

const NOTE = "\n\n[^a]: 위원회 예규, 2020. 7. 29.; 홍길동, 연구 보고서, 35면\n[^b]: 둘째 각주"

/** 안에 각주 문단이 든 문단은 headDoc 이 못 바꾼다 */
const bulleted = (xml: string): string => xml.replace(new RegExp(`(<hp:p\\b[^>]*?paraPrIDRef=")\\d+((?:(?!<hp:p\\b)[\\s\\S])*?)${B}`), "$18$2")

for (const format of FORMATS) describe(`patch: 각주가 달린 본문 문단 (${format})`, () => {
  const same = async (src: Uint8Array, change: (md: string) => string) => {
    const r = await edit(format, src, change)
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
  }

  it("각주 글 안에 '; ' 가 든 문단", async () => {
    const src = await docOf(format, `앞 문단의 글\n\n심사지침[^a]과 지정고시[^b]의 기준을 2025. 1. 7. 비교\n\n뒤 문단의 글${NOTE}`)
    assert.match(await markdownOf(src), /심사지침1\)과 지정고시2\)의 기준.*\(주: 1\) 위원회 예규.*; 홍길동/)
    await same(src, md => md.replace("1. 7. 비교", "7. 15. 비교"))
    await same(src, md => md.replace("기준을", "잣대를").replace("둘째 각주", "고친 각주"))
  })

  it("밑줄 친 문단", async () => {
    const src = await docOf(format, `앞 문단의 글\n\n<u>부담금은 2025. 1. 7. 정한 것으로 해석된다.</u>[^b]\n\n뒤 문단의 글${NOTE}`)
    await same(src, md => md.replace("1. 7. 정한", "7. 15. 정한"))
  })

  it("글머리표를 찍는 문단", async () => {
    const src = await headDoc(format, `앞 문단의 글\n\n${B}심사지침[^a]의 기준을 2025. 1. 7. 비교\n\n뒤 문단의 글${NOTE}`, bulleted)
    assert.match(await markdownOf(src), /- 심사지침1\)의 기준/)
    await same(src, md => md.replace("1. 7. 비교", "7. 15. 비교"))
  })
})
