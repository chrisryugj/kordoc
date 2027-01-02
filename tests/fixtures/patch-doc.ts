/** patch 시험용 문서: 마크다운으로 만든 HWPX·HWP 를 편집 마크다운으로 고치고 다시 읽는다 */

import assert from "node:assert/strict"
import JSZip from "jszip"
import { hwpToHwpx, hwpxToHwp, markdownToHwpx, parse, patchHwp, patchHwpx } from "../../src/index.js"

export type Format = "hwpx" | "hwp"
export const FORMATS: Format[] = ["hwpx", "hwp"]
export const EMPHASIS = /강조\(굵게·밑줄 등\) 추가·삭제는 미지원/
export const STYLE_ONLY = /텍스트 외 변경/

/** 마크다운 → 문서. edit 는 HWPX 본문 XML 을 손보고, hwp 면 그 HWPX 를 HWP 로 바꾼다 */
export async function docOf(format: Format, md: string, edit: (section: string) => string = x => x, header: (h: string) => string = x => x): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md))
  const section = edit(await zip.file("Contents/section0.xml")!.async("string"))
  zip.file("Contents/section0.xml", section)
  zip.file("Contents/header.xml", header(await zip.file("Contents/header.xml")!.async("string")))
  const hwpx = await zip.generateAsync({ type: "uint8array" })
  return format === "hwp" ? new Uint8Array(await hwpxToHwp(hwpx)) : hwpx
}

export async function markdownOf(data: Uint8Array): Promise<string> {
  const r = await parse(data as unknown as ArrayBuffer, { layoutTables: "keep" })
  assert.ok(r.success)
  return r.markdown.trim()
}

/** 글이 든 run 마다 "글[서식]": 마크다운에 표지가 안 보이는 머리말 등의 실제 글자 모양 */
export async function runsOf(format: Format, data: Uint8Array): Promise<string[]> {
  const zip = await JSZip.loadAsync(format === "hwp" ? await hwpToHwpx(data) : data)
  const head = await zip.file("Contents/header.xml")!.async("string"), xml = await zip.file("Contents/section0.xml")!.async("string")
  return [...xml.matchAll(/<hp:run charPrIDRef="(\d+)"[^>]*>(?:(?!<\/hp:run>)[\s\S])*?<hp:t>([^<]+)<\/hp:t>/g)].map(m => {
    const shape = new RegExp(`<hh:charPr\\b[^>]*\\bid="${m[1]}"[\\s\\S]*?</hh:charPr>`).exec(head)?.[0] ?? ""
    return m[2] + (/<hh:bold/.test(shape) ? "[굵게]" : "") + (/<hh:supscript/.test(shape) ? "[위]" : "") + (/<hh:subscript/.test(shape) ? "[아래]" : "") + (/textColor="#0000FF"/i.test(shape) ? "[파랑]" : "")
  })
}

export interface Edited { applied: number; notes: string[]; codes: string[]; back: string; want: string; runs: string[]; data: Uint8Array; verification?: { added: number; removed: number; modified: number; unchanged: number } }
export async function edit(format: Format, src: Uint8Array, change: (md: string) => string): Promise<Edited> {
  const md = await markdownOf(src), want = change(md)
  assert.notEqual(want, md, `편집할 글이 마크다운에 없음: ${md}`)
  const r = await (format === "hwp" ? patchHwp : patchHwpx)(src, want)
  assert.ok(r.success, JSON.stringify(r))
  const data = r.data ?? src
  return { applied: r.applied, notes: r.skipped.map(s => s.reason), codes: r.skipped.map(s => s.reasonCode), back: await markdownOf(data), want, runs: await runsOf(format, data), data, verification: r.verification?.stats }
}

export const table = (cell: string, label = "가나") => `| 구분 | 내용 |\n| --- | --- |\n| ${label} | ${cell} |`
