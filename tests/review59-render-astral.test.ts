/**
 * 59차 리뷰: 렌더가 확장 평면 글자(확장 B 한자 등, 서로게이트 쌍)를 글자마다 <text> 하나로 그렸다. 쌍의 뒤 슬롯이 빈 자리라 조각이
 * 거기서 끊겼다. 59KB HWPX(확장 B 한자 180만 자)가 SVG 2.53억 바이트·RSS 1.78GB. 이제 서로게이트 빈 자리로만 갈린 잇단 조각은
 * 한 <text> 안에 조각마다 <tspan x> 로 묶고(글자 자리는 같다), 문서 SVG 그리기 총량에 상한을 둔다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { renderDocument } from "../src/render/document.js"
import { hwpx, section, para, renderInChild } from "./review50-render.js"

const EXTB = "\u{20000}\u{20001}\u{2A6D6}\u{30000}"

async function svgOf(body: string): Promise<string> {
  const r = await renderDocument(await hwpx(section("", body)), { format: "svg" })
  return r.assets.map(a => String(a.data)).join("\n")
}

/** <text …>글</text> 와 <text …><tspan x>글</tspan>…</text> 를 [x, 글] 조각으로 펼친다 */
function pieces(svg: string): Array<[number, string]> {
  const out: Array<[number, string]> = []
  for (const m of svg.matchAll(/<text ([^>]*)>([\s\S]*?)<\/text>/g)) {
    if (m[2].startsWith("<tspan ")) for (const s of m[2].matchAll(/<tspan x="([^"]*)">([\s\S]*?)<\/tspan>/g)) out.push([Number(s[1]), s[2]])
    else out.push([Number(/\bx="([^"]*)"/.exec(m[1])![1]), m[2]])
  }
  return out
}

test("확장 평면 글자가 잇따르면 글자마다 <text> 를 따로 내지 않는다 (글자 60개 문단 둘에 <text> 4개 이하)", async () => {
  const svg = await svgOf(para(EXTB.repeat(15)) + para(EXTB.repeat(15)))
  const texts = svg.split("<text ").length - 1
  // 고치기 전: 글자마다 <text> 하나라 120개
  assert.ok(texts <= 4, `<text> ${texts}개`)
  const ps = pieces(svg)
  assert.equal(ps.map(p => p[1]).join(""), EXTB.repeat(30))
  // 한 줄 안 글자 x 는 왼쪽에서 오른쪽으로: 뒤로 가는 곳은 새 줄 머리뿐(문단 둘이 두 줄씩)
  const back = ps.filter((p, k) => k > 0 && p[0] <= ps[k - 1][0]).length
  assert.equal(back, texts - 1)
})

test("확장 평면 글자 SVG 가 글자당 60자 미만", async () => {
  const svg = await svgOf(Array.from({ length: 20 }, () => para(EXTB.repeat(15))).join(""))
  const plain = await svgOf("")
  const per = (svg.length - plain.length) / 1200
  // 고치기 전: 글자당 140자 남짓(글꼴 목록까지 실은 <text> 하나)
  assert.ok(per < 60, `글자당 ${per.toFixed(0)}자`)
})

test("보통 글은 종전처럼 조각마다 <text> 하나(묶지 않는다)", async () => {
  const svg = await svgOf(para("가나다  라마바"))
  assert.doesNotMatch(svg, /<tspan /)
})

test("문서 SVG 그리기 총량 상한: 넘으면 RSS 를 키우지 않고 오류로 끝낸다", async () => {
  // 확장 B 한자 문단 4만 5천 개(글자 270만 자): 묶어도 그리기 6,400만 자를 넘는다
  const body = Array.from({ length: 45_000 }, () => para(EXTB.repeat(15))).join("")
  const r = renderInChild("extb-45000.hwpx", await hwpx(section("", body)), "scene")
  assert.equal(r.ok, false, JSON.stringify(r))
  assert.match(r.error ?? "", /SVG 그리기 총량/)
  assert.ok(r.maxRssMB < 1500, `최대 RSS ${r.maxRssMB}MB`)
})
