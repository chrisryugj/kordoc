/** 마크다운 → HWPX: 링크·각주를 감싸거나 걸치는 강조 표지가 글자로 찍히지 않는다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { budget } from "./time-budget.js"

type Options = Parameters<typeof markdownToHwpx>[1]

/** 본문 run 을 [글자 모양, 글] 로 (빈 run 은 뺀다) */
async function runs(md: string, options?: Options): Promise<Array<[string, string]>> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, options))
  const xml = await zip.file("Contents/section0.xml")!.async("string")
  return [...xml.matchAll(/<hp:run charPrIDRef="(\d+)">((?:(?!<\/hp:run>)[\s\S])*)<\/hp:run>/g)]
    .map(m => [m[1], [...m[2].matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map(t => t[1]).join("")] as [string, string])
    .filter(r => r[1])
}

describe("markdownToHwpx 링크를 감싼 강조", () => {
  it("굵은 링크·기운 링크: 표지는 걷고 글은 굵게·기울임, 주소는 그대로", async () => {
    const plain = (await runs("보통 **굵게** *기울임*"))
    const bold = plain.find(r => r[1] === "굵게")![0], italic = plain.find(r => r[1] === "기울임")![0], normal = plain[0][0]
    assert.deepEqual(await runs("**[공고문](https://a.kr/x)** 과 *[별지](https://a.kr/y)* 참고"),
      [[bold, "공고문"], [normal, " 과 "], [italic, "별지"], [normal, " 참고"]])
    const r = await parse(await markdownToHwpx("보통 **[공고문](https://a.kr/x)** 참고"))
    assert.ok(r.success)
    assert.match(r.markdown, /\[(?:\*\*)?공고문(?:\*\*)?\]\(https:\/\/a\.kr\/x\)/)
    assert.doesNotMatch(r.markdown, /\\\*/)
  })

  it("강조가 링크를 걸치면 앞뒤 글과 링크가 모두 굵다", async () => {
    const out = await runs("**자세한 내용은 [누리집](https://a.kr) 참고** 바람")
    const [bold, normal] = [out[0][0], out.at(-1)![0]]
    assert.notEqual(bold, normal)
    assert.deepEqual(out, [[bold, "자세한 내용은 "], [bold, "누리집"], [bold, " 참고"], [normal, " 바람"]])
  })

  it("안팎 강조가 겹치면 굵은 기울임이고, 링크 글 안 코드는 코드 그대로", async () => {
    const both = (await runs("***둘다***"))[0][0], code = (await runs("`cp`"))[0][0]
    assert.deepEqual(await runs("**[*가*](https://a.kr)**"), [[both, "가"]])
    assert.deepEqual(await runs("**[`cp`](https://a.kr)**"), [[code, "cp"]])
  })

  it("각주 표시를 걸친 강조도 짝을 찾는다", async () => {
    const out = await runs("**중점 과제[^1] 추진**\n\n[^1]: 주석 글")
    assert.ok(out.every(r => !r[1].includes("*")), JSON.stringify(out))
    assert.ok(out.some(r => r[1].includes("주석 글")))
  })

  it("공문서 모드와 표 칸도 같다", async () => {
    for (const [md, o] of [["# 보고\n\n- **[공고문](https://a.kr/x)** 참고", { gongmun: { preset: "report" } }], ["| 가 | 나 |\n| --- | --- |\n| 1 | **[글](https://a.kr)** |", undefined]] as Array<[string, Options]>)
      assert.ok((await runs(md, o)).every(r => !r[1].includes("*")), md)
  })

  it("강조가 아닌 별과 코드 속 링크 꼴은 글자로 남는다", async () => {
    const text = async (md: string) => (await runs(md)).map(r => r[1]).join("")
    assert.equal(await text("4대* [도입](https://a.kr), 단가* 적용"), "4대* 도입, 단가* 적용")
    assert.equal(await text("\\*[글](https://a.kr)\\*"), "*글*")
    assert.equal(await text("`**[글](주소)**` 꼴"), "**[글](주소)** 꼴")
    assert.equal(await text("[^없음] 과 **굵게**"), "[^없음] 과 굵게")
  })

  it("굵은 글 속 코드에 별이 있어도 뒤따르는 링크 글과 코드 짝이 어긋나지 않는다", async () => {
    const [[bold], [code], [normal]] = await runs("**굵게**`코드` 보통")
    assert.deepEqual(await runs("**가 `a**b` 나** 다 `마` [글](https://a.kr/x) 바 `사` 끝"),
      [[bold, "가 "], [code, "a**b"], [bold, " 나"], [normal, " 다 "], [code, "마"], [normal, " "], [normal, "글"], [normal, " 바 "], [code, "사"], [normal, " 끝"]])
    assert.deepEqual(await runs("앞 ``a ` [글](https://a.kr)`` 와 `` `b` `` 뒤 ` 끝"), [[normal, "앞 "], [code, "a ` [글](https://a.kr)"], [normal, " 와 "], [code, "`b`"], [normal, " 뒤 ` 끝"]])
  })

  it("낱말에 붙은 별은 링크나 코드 앞에서도 강조를 열지 않는다", async () => {
    for (const md of ["4대*[도입](https://a.kr), 단가* 적용", "4대*`도입`, 단가* 적용"])
      assert.equal((await runs(md)).map(r => r[1]).join(""), "4대*도입, 단가* 적용")
  })

  it("링크·그림 바로 뒤 글자가 내부 표지처럼 보여도 그대로 낸다", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
    const out = await runs("가 ![x](a.png)l5\\* [글](https://a.kr)l7\\* \\*l9\\* $x$p3\\*", { images: { "a.png": png }, inlineMath: true })
    assert.equal(out.map(r => r[1]).join(""), "가 l5* 글l7* *l9* p3*")
  })

  it("링크가 많은 문단도 글 길이에 비례한다", async () => {
    const t = performance.now()
    await markdownToHwpx("**[글](https://a.kr)** ".repeat(10_000))
    assert.ok(performance.now() - t < budget(4000))
  })
})
