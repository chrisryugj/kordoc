/** 공문서의 사진 표: 첫 줄이 사진이면 머리 줄이 아니다. 머리 줄로 적어 바탕색이 비치고, 여러 쪽에 걸치면 첫 사진 줄이 쪽마다 되풀이됐다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, renderDocumentToScene } from "../src/index.js"

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
const pic = `![현장](${PNG})`, img = `<img src="${PNG}" alt="현장">`

/** 마지막 표의 머리 줄 반복·머리 칸 수·첫 줄 칸의 바탕색 */
async function lastTable(md: string, preset: string): Promise<{ repeat: string; heads: number; fills: (string | undefined)[] }> {
  const zip = await JSZip.loadAsync(Buffer.from(await markdownToHwpx(md, { gongmun: { preset: preset as "report" } })))
  const sec = await zip.file("Contents/section0.xml")!.async("string"), head = await zip.file("Contents/header.xml")!.async("string")
  const t = sec.slice(sec.lastIndexOf("<hp:tbl "))
  const row = t.slice(t.indexOf("<hp:tr>"), t.indexOf("</hp:tr>"))
  const fills = [...row.matchAll(/<hp:tc [^>]*borderFillIDRef="(\d+)"/g)].map(m =>
    /faceColor="(#\w{6})"/.exec(new RegExp(`<hh:borderFill id="${m[1]}"[\\s\\S]*?</hh:borderFill>`).exec(head)![0])?.[1])
  return { repeat: /repeatHeader="(\d)"/.exec(t)![1], heads: (t.match(/<hp:tc [^>]*header="1"/g) ?? []).length, fills }
}

describe("공문서의 사진 표", () => {
  const photo = {
    "사진 줄과 설명 줄": `| ${pic} | ${pic} |\n| --- | --- |\n| 사진 1. 정비 전 | 사진 2. 정비 후 |`,
    "사진과 설명이 한 칸": `| ${pic}<br>정비 전 | ${pic}<br>정비 후 |\n| --- | --- |\n| 3월 | 4월 |`,
    "빈칸이 섞인 사진 줄": `| ${pic} | |\n| --- | --- |\n| 사진 1. 정비 전 | |`,
    "HTML 표": `<table><tr><th>${img}</th><th>${img}</th></tr><tr><td colspan="2">정비 전과 후</td></tr></table>`,
  }
  const text = {
    "글 머리 줄": `| 구분 | 사진 |\n| --- | --- |\n| 정비 전 | ${pic} |`,
    "사진 옆에 글": `| 구분 | ${pic} |\n| --- | --- |\n| 정비 전 | 3월 |`,
    "글 앞의 작은 그림": `| ${pic} 구분 | ${pic} 내용 |\n| --- | --- |\n| 정비 전 | 3월 |`,
    "넣지 못하는 그림": `| ![구분](https://example.com/a.png) | ![내용](https://example.com/b.png) |\n| --- | --- |\n| 정비 전 | 3월 |`,
    "HTML 표의 글 머리 줄": `<table><tr><th>구분</th><th>사진</th></tr><tr><td colspan="2">${img}</td></tr></table>`,
  }
  for (const preset of ["report", "official", "gaejosik"]) {
    for (const [name, table] of Object.entries(photo)) {
      it(`${preset}: ${name}은 머리 줄로 적지 않는다`, async () => {
        const t = await lastTable(`# 점검 결과\n\n${table}\n`, preset)
        assert.deepEqual([t.repeat, t.heads], ["0", 0])
        assert.deepEqual(t.fills.filter(Boolean), [])
      })
    }
    for (const [name, table] of Object.entries(text)) {
      it(`${preset}: ${name}은 그대로 머리 줄이다`, async () => {
        const t = await lastTable(`# 점검 결과\n\n${table}\n`, preset)
        assert.deepEqual([t.repeat, t.heads], ["1", 2])
        assert.ok(t.fills.every(Boolean))
      })
    }
  }

  it("여러 쪽에 걸쳐도 첫 사진 줄이 되풀이되지 않는다", async () => {
    const rows = Array.from({ length: 30 }, (_, i) => `| ${pic} | ${pic} |\n| 사진 ${i * 2 + 1}. 가 | 사진 ${i * 2 + 2}. 나 |`)
    const md = `# 점검 결과\n\n${rows[0].replace("\n", "\n| --- | --- |\n")}\n${rows.slice(1).join("\n")}\n`
    const pages = [...(await renderDocumentToScene(await markdownToHwpx(md, { gongmun: { preset: "report" } }), {})).pageSvgs.values()].map(p => typeof p === "string" ? p : p.svg)
    assert.ok(pages.length > 1, "전제: 여러 쪽")
    assert.equal(pages.join("").match(/<use [^>]*href="#bin/g)?.length, 60)
  })
})
