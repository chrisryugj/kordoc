/**
 * 61차 리뷰: v5 조판.
 *  가. □(한 줄 강제 단계)는 장평 90·자간 -5 로도 넘치면 어절 단위 자연 줄바꿈만 했다. 한 줄보다 긴 어절이 있으면 그 어절이 다음 줄로
 *      넘어간 뒤 쪼개져 첫 줄 "□⇥市‧대학‧민간이" 만 남고 양쪽 정렬로 공백이 42배 벌어졌다(방침서 정답지 33586650 원문).
 *      넘치는 □ 도 다른 항목처럼 여러 줄 맞춤을 하고, 한 줄보다 긴 어절은 그 어절 안에서 끊는 글자 단위 조판을 받는다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"
import { fitCharBreaks, fitParagraph } from "../src/hwpx/fit-line.js"
import { faceClassForGen, measureTextWidth, simulateWrap } from "../src/hwpx/text-metrics.js"
import { resolveGongmun, mmToHwpunit } from "../src/hwpx/gongmun.js"
import { markerLayout } from "../src/hwpx/gen-marker.js"
import { polishGongmunText } from "../src/hwpx/gongmun-typo.js"

async function gen(md: string, gongmun: Record<string, unknown>): Promise<{ sec: string; head: string }> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { gongmun: gongmun as never }))
  return { sec: await zip.file("Contents/section0.xml")!.async("string"), head: await zip.file("Contents/header.xml")!.async("string") }
}
function paraWith(sec: string, needle: string): string {
  for (const m of sec.matchAll(/<hp:p\b[^>]*>(?:(?!<hp:p\b)[\s\S])*?<\/hp:p>/g)) if (m[0].includes(needle)) return m[0]
  return ""
}
const paraPrOf = (head: string, id: string) => head.match(new RegExp(`<hh:paraPr id="${id}"[\\s\\S]*?</hh:paraPr>`))?.[0] ?? ""

test("가. 한 줄보다 긴 어절이 있는 넘치는 □ 항목은 글자 단위 줄바꿈(KEEP_WORD)", async () => {
  const md = "# 제목\n\n> 위원회를 구성하고자 함\n\n## 추진 체계\n\n- 市‧대학‧민간이 함께하는‘서울RISE위원회(서울혁신대학지원위원회)’구성\n  - 협력 거버넌스 구축\n"
  for (const preset of ["bangchim", "report"]) {
    const { sec, head } = await gen(md, { preset })
    const p = paraWith(sec, "서울RISE위원회")
    const id = p.match(/paraPrIDRef="(\d+)"/)![1]
    assert.ok(/breakNonLatinWord="KEEP_WORD"/.test(paraPrOf(head, id)), `${preset}: □ 문단이 어절 단위: 첫 줄이 크게 벌어진다`)
  }
})

/**
 * 나. 통지·회의록 본문: 스펙 (e) 표(통지 15pt·회의록 14pt/130%)는 v5 이전 계획값이었고 실측과 다르다. 통지 꼴 실결재(알림·안내·통지
 *     시행문 23건) 본문 최빈은 12pt 16건·13pt 6건·15pt 1건, 줄간격 160% 12건 → 법정형 스킴(굴림체 12pt 160%)이 맞다. 회의록은 코퍼스
 *     원본이 없어 기안문 법정형(484건) 값을 따른다. 프리셋 기본값(resolveGongmun)도 스킴과 같게 둔다(통지 15·회의록 14/130 은 정적
 *     글자 모양·levels 크기 판정만 흔들었다).
 */
test("나. 통지·회의록 본문은 법정형 실측(굴림체 12pt 160%), 프리셋 기본값도 같다. 명시 옵션은 그대로 적용", async () => {
  const md = "# 회의 제목\n\n- 안건 하나\n- 안건 둘\n"
  for (const preset of ["notice", "minutes"]) {
    const { sec, head } = await gen(md, { preset })
    const p = paraWith(sec, "안건 하나")
    const run = [...p.matchAll(/<hp:run charPrIDRef="(\d+)">/g)].map((m) => m[1]).pop()!
    assert.equal(head.match(new RegExp(`<hh:charPr id="${run}" height="(\\d+)"`))?.[1], "1200", `${preset} 본문 크기`)
    assert.ok(/lineSpacing type="PERCENT" value="160"/.test(paraPrOf(head, p.match(/paraPrIDRef="(\d+)"/)![1])), `${preset} 줄간격`)
    const r = resolveGongmun({ preset })
    assert.deepEqual([r.bodyHeight, r.lineSpacing], [1200, 160], `${preset} 프리셋 기본값`)
  }
  const { sec, head } = await gen(md, { preset: "minutes", bodyPt: 14, lineSpacing: 130 })
  const p = paraWith(sec, "안건 하나")
  const run = [...p.matchAll(/<hp:run charPrIDRef="(\d+)">/g)].map((m) => m[1]).pop()!
  assert.equal(head.match(new RegExp(`<hh:charPr id="${run}" height="(\\d+)"`))?.[1], "1400")
  assert.ok(/lineSpacing type="PERCENT" value="130"/.test(paraPrOf(head, p.match(/paraPrIDRef="(\d+)"/)![1])))
})

test("나. 통지 levels 에 준 15pt 는 프리셋 기본값과 같다고 버려지지 않는다", async () => {
  const { sec, head } = await gen("# 제목\n\n- 첫째 항목\n- 둘째 항목\n", { preset: "notice", levels: { 0: { pt: 15 } } })
  const p = paraWith(sec, "첫째 항목")
  const run = [...p.matchAll(/<hp:run charPrIDRef="(\d+)">/g)].map((m) => m[1]).pop()!
  assert.equal(head.match(new RegExp(`<hh:charPr id="${run}" height="(\\d+)"`))?.[1], "1500")
})

/**
 * 다. (의심 확인) 압축 판정은 가용폭 98%(여유 2%), 조판 예측 도구는 100% 로 잰다. 고아 줄 판정도 98% 에서만 해, 실폭에서 마지막 줄이
 *     짧아지는 압축을 골랐다(광진구 □ 4줄 문단: 98% 에서 마지막 줄 24% → 실폭 7%). 고아 줄은 두 폭 모두에서 본다.
 */
test("다. 고아 줄은 여유 폭과 실폭 둘 다에서 판정", () => {
  const text = polishGongmunText("개인정보 보호: 차량번호는 개인정보에 해당하므로 최소 수집, 보관기간 설정, 접근 권한 관리 등 「개인정보 보호법」에 따라 처리하고, 영상정보처리기기 설치 시 안내판 설치 등 관련 절차 이행")
  const W = mmToHwpunit(210 - 18 - 18), lay = markerLayout("HY견고딕", 16, 0, "□"), textW = W - lay.left - lay.hang
  const f = fitParagraph(text, "HY견고딕", 16, textW, textW, 90) ?? { ratio: 100, spacing: 0 }
  const fc = faceClassForGen("HY견고딕")
  for (const k of [0.98, 1]) {
    const w = simulateWrap(text, textW * k, textW * k, 1600, f.ratio, "keep", { faceClass: fc, spacingPct: f.spacing })
    assert.ok(w.lastLineWidth > textW * 0.22, `폭 ${k}: 마지막 줄 ${(w.lastLineWidth / textW * 100).toFixed(0)}% (${f.ratio}/${f.spacing})`)
  }
})

/**
 * 라. (의심 확인) 글자 단위 줄 끝 허용 자리(목록 구분자)가 "· , 、 /" 뿐이라 가운뎃점으로 흔히 쓰는 ㆍ(U+318D, 시행규칙 넷째 특수기호)·
 *     ‧(U+2027)·․(U+2024)·∙(U+2219) 목록은 구분자 뒤에서 끊지 못했다(같은 목록을 · 로 쓰면 끊음).
 */
test("라. ㆍ‧․∙ 가운뎃점 목록도 구분자 뒤에서 끊는다", () => {
  const fc = faceClassForGen("휴먼명조")
  const gu = ["강남", "강서", "광진", "금천", "동작", "서초", "성동", "성북", "영등포", "은평", "종로"]
  // ․ 는 폭이 0.176em 이라 목록이 짧다: 줄 끝이 구분자에 오는 폭이 다르다
  for (const [dot, W] of [["ㆍ", 32500], ["․", 38800], ["‧", 32500], ["∙", 32500]] as const) {
    const text = `서대문구 계획서 기준 서울시와 11개 구(${gu.join(dot)})가 ChatGPT 기반 플랫폼을 SaaS로 사용`
    const f = fitCharBreaks(text, "휴먼명조", 14, W, W, 90)
    assert.ok(f, `${dot}: 글자 단위`)
    const starts = simulateWrap(text, W, W, 1400, f!.ratio, "charAll", { faceClass: fc, spacingPct: f!.spacing }).starts.slice(1)
    assert.ok(starts.every((i) => text[i - 1] === " " || text[i - 1] === dot), `${dot}: ${starts.map((i) => text.slice(i - 2, i + 2)).join(" ")}`)
  }
})

test("가. 공백·목록 구분자 자리로 안 될 때만 긴 어절 안에서 끊고, 보통 어절은 쪼개지 않는다", () => {
  const W = 45000, fc = faceClassForGen("HY견고딕")
  const text = "市‧대학‧민간이 함께하는‘서울RISE위원회(서울혁신대학지원위원회)’구성 및 운영 계획을 올해 안에 수립하여 추진"
  const f = fitCharBreaks(text, "HY견고딕", 17, W, W, 90)
  assert.ok(f, "긴 어절 문단은 글자 단위")
  const long = [...text.matchAll(/[^ ]+/g)].filter((m) => measureTextWidth(m[0], 1700, 100, { faceClass: fc }) > W * 0.98).map((m) => [m.index, m.index + m[0].length])
  const starts = simulateWrap(text, W, W, 1700, f!.ratio, "charAll", { faceClass: fc, spacingPct: f!.spacing }).starts.slice(1)
  assert.ok(starts.length > 0 && starts.every((s) => text[s - 1] === " " || long.some(([a, b]) => s > a && s < b)), starts.map((s) => text.slice(s - 2, s + 2)).join(" "))
  // 한 줄에 드는 어절만 있으면 글자 단위로 내지 않는다
  assert.equal(fitCharBreaks("가나다 라마바 사아자 차카타 파하", "HY견고딕", 17, W, W, 90), null)
})
