/** 만든 공문서를 읽은 글로 다시 만들기: 옵션이 찍는 표지 값·결재란·두문과 결문·목차가 본문에 한 번 더 들어가지 않는다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import type { GongmunOptions } from "../src/hwpx/gongmun.js"

const BODY = "# 산책로 정비 알림\n\n> 산책로를 정비하고자 함\n\n## 추진 배경\n\n민원이 32건 있었습니다.\n\n## 추진 계획\n\n노면을 고칩니다.\n\n붙임  위치도 1부.\n"
const cover = { date: "2031. 1. 2.", org: "가온시" }, approval = ["담당", "과장"], reportInfo = "담당 김가온(☎450-0000)", summary = "산책로 세 곳을 정비함"
const docHead = { org: "가온시", to: "내부결재", via: "" }
const docFoot = { sender: "가온시장", drafter: "주무관 김가온", approver: "과장 박다온", cooperator: "재정과장 최마루, 감사관 정하늘", docNum: "총무과-12", address: "가온로 1", phone: "02-000-0000" }

const make = (md: string, gongmun: GongmunOptions) => markdownToHwpx(md, { gongmun })
const again = async (md: string, gongmun: GongmunOptions) => (await parse(Buffer.from(await make(md, gongmun)))).markdown
/** 문서에 찍힌 글(글자와 숫자만) */
async function printed(md: string, gongmun: GongmunOptions): Promise<string> {
  const zip = await JSZip.loadAsync(await make(md, gongmun))
  return plain((await zip.file("Contents/section0.xml")!.async("string")).replace(/<[^>]*>/g, ""))
}
const plain = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, "")
const times = (text: string, word: string) => text.split(plain(word)).length - 1

describe("읽은 글로 공문서를 다시 만들기", () => {
  const seoul: GongmunOptions[] = [{ cover }, { cover: { ...cover, dept: "도시재생과" }, docInfo: { docNum: "총무과-12", date: "2031. 3. 4.", disclosure: "공개" }, approval, toc: true }, { approval, reportInfo, summary }, { checklist: { na: [2], notes: { 1: "검토함" } } }]
  const cases: Record<string, GongmunOptions[]> = {
    기안문: [{ docHead, docFoot }, { docHead: { ...docHead, to: "가온구청장" }, docFoot: { ...docFoot, approvers: ["국장 이나래"], recipients: "가온경찰서장" } }, { docHead: { to: "내부결재" }, docFoot: { drafter: "주무관 김가온" } }, { approval, reportInfo }],
    보고서: seoul, 서울방침: seoul, 광진구: seoul,
    업무보고: [{}, { cover: { ...cover, label: "대외주의" } }],
    통지: [{ approval }, { noticeHead: { no: "가온시 공고 제2031-1호", date: "2031. 5. 6.", sender: "가온시장" } }],
    개조식: [{}, { cover, approval, reportInfo }, { cover: false, summary }],
    보도자료: [{}, { press: { release: "2031. 5. 6.(화) 09:00", distribute: "2031. 5. 5.(월)", sub: ["노면 세 곳 정비"], contact: { dept: "도시재생과", manager: "과장 이나래", phone: "02-333-4444" } } },
      { press: { contact: { dept: "도시재생과", people: [{ role: "담당자", title: "주무관", name: "박다온", phone: "02-333-5555" }] } } }],
  }
  for (const [preset, list] of Object.entries(cases)) {
    it(`${preset}: 같은 옵션으로 다시 만들면 같은 글이다`, async () => {
      for (const o of list) {
        const gongmun = { preset, ...o } as GongmunOptions, first = await again(BODY, gongmun)
        assert.equal(await again(first, gongmun), first, JSON.stringify(o))
      }
    })
  }

  it("표지의 날짜와 기관명을 주지 않으면 원고에 있는 표지의 값을 쓴다", async () => {
    for (const preset of ["보고서", "광진구", "업무보고", "개조식"] as GongmunOptions["preset"][]) {
      const first = await again(BODY, { preset, cover: { ...cover, dept: "도시재생과" } })
      assert.equal(await again(first, { preset, cover: true }), first, preset)
    }
  })

  it("표지 날짜 다음의 그림과 항목 줄은 기관명이 아니다", async () => {
    for (const line of ["![기관 로고](logo.png)", "○ 노면 정비"]) {
      const md = `# 산책로 정비 알림\n\n2031. 1. 2.\n\n${line}\n\n## 추진 배경\n\n노면을 고칩니다.`
      for (const preset of ["업무보고", "개조식"] as GongmunOptions["preset"][])
        assert.equal(await printed(md, { preset, cover: true }), await printed(md.replace("\n\n2031. 1. 2.", ""), { preset, cover: { date: "2031. 1. 2." } }), `${preset}: ${line}`)
    }
  })

  it("기안문 두문의 제목 줄은 문서 제목이 된다", async () => {
    for (const body of ["노면을 고칩니다.", "## 추진 배경\n\n노면을 고칩니다."]) {
      const text = await printed(`가온시\n\n수신 내부결재\n\n(경유)\n\n제목 산책로 정비 알림\n\n${body}`, { preset: "기안문", docHead })
      assert.equal(times(text, "제목"), 1, body)
      assert.equal(times(text, "산책로 정비 알림"), 1, body)
    }
  })

  it("보도자료 제목은 다시 읽을 때도 # 제목이다", async () => {
    assert.match(await again(BODY, { preset: "보도자료" }), /^# 산책로 정비 알림$/m)
  })

  it("그 서식이 찍지 않는 옵션의 글은 본문에 남는다", async () => {
    const o = { cover: { ...cover, dept: "도시재생과" }, docInfo: { docNum: "총무과-12" }, approval: ["실무자", "부서장"], reportInfo, summary, toc: true }
    const words = [...Object.values(o.cover), "총무과-12", ...o.approval, reportInfo, summary, "목차"], lines = words.join("\n\n")
    for (const preset of ["기안문", "업무보고", "통지", "회의록", "개조식", "보도자료"] as GongmunOptions["preset"][])
      for (const md of [`${lines}\n\n# 산책로 정비 알림\n\n노면을 고칩니다.`, `# 산책로 정비 알림\n\n${lines}\n\n노면을 고칩니다.`]) {
        const text = await printed(md, { preset, ...o })
        for (const w of words) assert.ok(times(text, w) > 0, `${preset}: ${w}`)
      }
  })

  it("항목을 글로 적은 목차와 장이 없는 문서의 목차는 그대로 둔다", async () => {
    for (const preset of ["보고서", "업무보고", "개조식"] as GongmunOptions["preset"][]) {
      const text = await printed("# 산책로 정비 알림\n\n목 차\n\nⅠ. 추진 배경 3\n\n## 추진 배경\n\n노면을 고칩니다.", { preset, toc: true })
      assert.equal(times(text, "목차"), 2, preset)
      const noChapter = await printed("# 산책로 정비 알림\n\n목 차\n\n| Ⅰ | 추진 배경 | 3 |\n| --- | --- | --- |\n\n노면을 고칩니다.", { preset, toc: true })
      assert.equal(times(noChapter, "추진 배경"), 1, preset)
    }
  })

  it("옵션과 다른 글과 본문의 같은 글은 그대로 둔다", async () => {
    // "12. 1." 과 "1. 21." 은 구분 기호를 빼면 같은 글자다
    const dates = await printed("2031. 1. 21.\n\n# 산책로 정비 알림\n\n노면을 고칩니다.\n\n가온시", { preset: "보고서", cover: { date: "2031. 12. 1.", org: "가온시" } })
    assert.equal(times(dates, "2031. 1. 21."), 2) // 표지의 2031. 12. 1. 도 글자만 보면 같다
    assert.equal(times(dates, "가온시"), 2)
    // 본문 끝에 적은 담당자 표는 결문의 사람들과 같아도 결문이 아니다
    const people = "| 주무관 | 과장 |\n| --- | --- |\n| 김가온 | 박다온 |"
    const foot = await printed(`# 산책로 정비 알림\n\n노면을 고칩니다.\n\n${people}`, { preset: "기안문", docHead, docFoot })
    assert.equal(times(foot, "김가온"), 2)
    // 내부결재 결문에는 발신명의를 찍지 않는다
    const sender = await printed("# 산책로 정비 알림\n\n노면을 고칩니다.\n\n가온시장\n\n시행 총무과-12 접수", { preset: "기안문", docHead, docFoot })
    assert.equal(times(sender, "가온시장"), 1)
  })
})
