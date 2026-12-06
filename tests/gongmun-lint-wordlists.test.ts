/**
 * 표기법 낱말표 보강 — 외래어(국립국어원 외래어 표기 용례의 오표기)·공공언어(국립국어원 다듬은 말)·
 * 맞춤법(표준국어대사전, 한글 맞춤법 제40항, 표준어 규정 제12항·제17항)에 더한 낱말이 걸려 바른 말을 제안하고,
 * 같은 글자가 다른 낱말·활용형·kordoc 프리셋 표지로 쓰인 자리에는 걸리지 않는지 본다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { lintGongmunText, LOANWORD_FIXES, PLAIN_FIXES, SPELLING_FIXES } from "../src/hwpx/gongmun-lint.js"

const DICT_RULES = ["LOANWORD_ERROR", "PLAIN_LANGUAGE", "SPELLING_ERROR"]
const hits = (text: string, rule: string) => lintGongmunText(text).filter((f) => f.rule === rule)
const dictHits = (text: string) => lintGongmunText(text).filter((f) => DICT_RULES.includes(f.rule))

const ADDED: Record<string, { table: ReadonlyArray<readonly [string, string]>; pairs: [string, string][] }> = {
  LOANWORD_ERROR: {
    table: LOANWORD_FIXES,
    pairs: [
      ["데이타", "데이터"], ["비젼", "비전"], ["디지탈", "디지털"], ["심포지움", "심포지엄"], ["페스티발", "페스티벌"],
      ["레크레이션", "레크리에이션"], ["메카니즘", "메커니즘"], ["매커니즘", "메커니즘"], ["엘레베이터", "엘리베이터"],
      ["블럭", "블록"], ["멤버쉽", "멤버십"], ["마켓팅", "마케팅"], ["샷시", "새시"], ["레포트", "리포트"], ["쇼파", "소파"],
      ["카운셀러", "카운슬러"], ["스티로폴", "스티로폼"], ["악세서리", "액세서리"], ["디렉토리", "디렉터리"],
      ["컨테스트", "콘테스트"], ["로얄티", "로열티"],
    ],
  },
  PLAIN_LANGUAGE: {
    table: PLAIN_FIXES,
    pairs: [
      ["금회", "이번"], ["금반", "이번"], ["금월", "이달"], ["금명간", "오늘내일 사이"], ["금후", "앞으로"], ["차후", "앞으로"],
      ["차년도", "다음 연도"], ["작금", "요즈음"], ["견양", "서식"], ["징구", "거두기"], ["상신", "올림"], ["요망", "바람"],
      ["회람", "돌려 보기"], ["시말서", "경위서"], ["연인원", "총인원"], ["수범", "모범"], ["시건", "잠금"],
      ["소정의", "정해진"], ["차제에", "이번 기회에"], ["여타", "그 밖의"],
    ],
  },
  SPELLING_ERROR: {
    table: SPELLING_FIXES,
    pairs: [
      ["인삿말", "인사말"], ["짜집기", "짜깁기"], ["비로서", "비로소"], ["일찌기", "일찍이"], ["더우기", "더욱이"],
      ["애시당초", "애당초"], ["안성마춤", "안성맞춤"], ["통채", "통째"], ["휴계실", "휴게실"], ["휴계소", "휴게소"],
      ["뇌졸증", "뇌졸중"], ["절대절명", "절체절명"], ["윗어른", "웃어른"],
      ["익숙치", "익숙지"], ["넉넉치", "넉넉지"], ["생각컨대", "생각건대"], ["윗층", "위층"], ["윗쪽", "위쪽"],
      ["있읍니다", "있습니다"], ["없읍니다", "없습니다"],
    ],
  },
}

describe("표기법 낱말표 보강", () => {
  for (const [rule, { table, pairs }] of Object.entries(ADDED)) {
    it(`${rule} — 더한 낱말이 걸리고 바른 말을 제안, 바른 말은 무위반`, () => {
      for (const [wrong, right] of pairs) {
        assert.ok(table.some(([w, r]) => w === wrong && r === right), `${wrong} → ${right} 가 낱말표에 있어야 함`)
        const found = hits(`○ ${wrong} 확인`, rule)
        assert.equal(found.length, 1, wrong)
        assert.equal(found[0].match, wrong)
        assert.equal(found[0].suggest, `${wrong} → ${right}`)
        assert.deepEqual(dictHits(`○ ${right} 확인`), [], `바른 말 '${right}' 은 낱말 검사에 걸리지 않음`)
      }
    })
  }

  it("낱말표에 겹친 낱말이 없고, 바른 표기 안에 다른 오기가 들어 있지 않다", () => {
    for (const table of [LOANWORD_FIXES, PLAIN_FIXES, SPELLING_FIXES]) {
      const words = table.map(([w]) => w)
      assert.equal(new Set(words).size, words.length)
    }
    // 외래어 표는 낱말 경계 없이 찾으므로 제안대로 고친 글이 다시 걸리면 안 된다
    for (const [, right] of LOANWORD_FIXES) {
      assert.ok(!LOANWORD_FIXES.some(([w]) => right.includes(w)), right)
    }
  })

  it("조사가 붙은 어절도 잡는다 — 걸린 조각은 낱말까지", () => {
    const [a] = hits("서류를 통채로 보관", "SPELLING_ERROR")
    assert.equal(a.match, "통채")
    assert.equal(a.column, "서류를 ".length + 1)
    assert.equal(hits("윗층에서 회의", "SPELLING_ERROR")[0].suggest, "윗층 → 위층")
    assert.equal(hits("여타의 사항은 별도 안내", "PLAIN_LANGUAGE")[0].match, "여타")
    assert.equal(hits("차년도의 예산 편성", "PLAIN_LANGUAGE")[0].suggest, "차년도 → 다음 연도")
    assert.equal(hits("보도블럭 교체 공사", "LOANWORD_ERROR")[0].suggest, "블럭 → 블록")
  })

  it("활용형·다른 낱말의 일부·표 칸은 걸지 않는다", () => {
    assert.deepEqual(dictHits("결재를 상신하였으며 협조를 요망하는 공문"), [], "'-하다' 활용형은 다른 어절")
    assert.deepEqual(dictHits("금반지 1개와 소통채널(SNS) 운영, 시건방진 태도"), [], "앞뒤에 글자가 붙은 다른 낱말")
    assert.deepEqual(dictHits("행정중심복합도시건설청과 사회복지공동모금회"), [], "기관 이름 속 '시건'·'금회'")
    assert.deepEqual(dictHits("오렌지 주스와 데이터베이스, 블록 쌓기"), [], "바른 외래어·다른 낱말 속 글자")
    assert.deepEqual(hits("| 금월 | 전월 |\n|---|---|\n| 10 | 9 |", "PLAIN_LANGUAGE"), [], "공공언어는 표 줄을 건너뜀")
  })

  it("뜻이 갈리거나 kordoc 프리셋이 쓰는 꼴은 낱말표에 넣지 않았다", () => {
    assert.deepEqual(dictHits("신분증 지참 후 입장"), [], "지참 — 다듬은 말은 遲參(늦게 참석), 공문은 대개 持參")
    assert.deepEqual(dictHits("전체가 아닌 일부인 경우"), [], "일부인 — '일부 + 이다' 활용과 같은 꼴")
    assert.deepEqual(dictHits("자리를 내주는 것"), [], "내주 — '내주다' 활용과 같은 꼴")
    assert.deepEqual(dictHits("간간히 들리는 소리, 번번히 펼친 종이"), [], "표준국어대사전에 따로 오른 표제어")
    assert.deepEqual(hits("## 별첨 경제·민생 입법 추진실적", "PLAIN_LANGUAGE"), [], "업무보고 프리셋의 별첨 띠")
  })
})
