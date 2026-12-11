/**
 * 60차 리뷰: 쪽 본문보다 긴(또는 남은 자리보다 긴) 각주를 다음 쪽으로 잇지 않는다.
 * page-stories footNoteStories 는 쪽마다 각주 영역 = 각주 높이 합으로 잡고 구분선을 "본문 바닥 − 영역" 에 둔다.
 * 영역이 본문 높이를 넘으면 구분선·각주 첫 줄이 용지 위(음수 y)로 나가고, 본문 높이 가까이면 각주가 본문 글 위에 겹쳐 그려진다.
 * 생성기 원고(조판 캐시 없음): 각주 50줄 분량이면 구분선 y=3.3pt(위 여백 안), 각주 글이 본문 첫 문단(y=121.9) 위에 겹친다.
 * 70줄이면 구분선 y=−316.7, 각주 첫 줄이 용지 밖. 200줄이면 각주 글 400 조각 중 301개가 용지 밖.
 * 한글은 넘치는 각주를 다음 쪽 각주 자리로 잇는다. 남은 자리부터 줄 단위로 채우고 넘친 줄은 다음 쪽(필요하면 쪽을 늘려)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, renderDocument } from "../src/index.js"

const line = "가나다라마바사아자차카타파하 일이삼사오육칠팔구십 문단 글입니다 "

async function pages(n: number): Promise<Array<{ svg: string; h: number }>> {
  const md = `본문 첫 문단[^a]\n\n뒤 문단\n\n[^a]: ` + Array.from({ length: n }, (_, i) => `각주줄${i} ${line}`).join(" ")
  const r = await renderDocument(new Uint8Array(await markdownToHwpx(md)), { format: "svg" })
  return r.assets.map(a => {
    const svg = typeof a.data === "string" ? a.data : new TextDecoder().decode(a.data as Uint8Array)
    return { svg, h: Number(/viewBox="0 0 [\d.]+ ([\d.]+)"/.exec(svg)![1]) }
  })
}

for (const n of [50, 70, 200]) {
  test(`각주 ${n}줄 분량: 각주 구분선·글이 용지 안에 있고 본문 글과 겹치지 않는다`, async () => {
    const all = await pages(n)
    let noteTexts = 0
    for (const [k, { svg, h }] of all.entries()) {
      const texts = [...svg.matchAll(/<text[^>]*\by="([-\d.]+)"[^>]*>([^<]*)<\/text>/g)].map(m => ({ y: +m[1], t: m[2] }))
      const off = texts.filter(t => t.y < 0 || t.y > h)
      assert.equal(off.length, 0, `${k + 1}쪽 용지 밖 글 ${off.length}개 (예: ${JSON.stringify(off.slice(0, 2))})`)
      const rule = [...svg.matchAll(/<line[^>]*y1="([-\d.]+)"/g)].map(m => +m[1])
      const body = texts.filter(t => t.t.includes("본문 첫 문단") || t.t.includes("뒤 문단"))
      for (const b of body) assert.ok(rule.length && Math.min(...rule) > b.y, `${k + 1}쪽 구분선 y=${Math.min(...rule)} 이 본문 글 y=${b.y} 아래여야`)
      noteTexts += texts.filter(t => /각주줄|가나|일이|문단 글/.test(t.t)).length
    }
    assert.ok(all[0].svg.includes("본문 첫 문단"))
    assert.ok(noteTexts >= n, `각주 줄이 빠지지 않아야(${noteTexts})`)
  })
}
