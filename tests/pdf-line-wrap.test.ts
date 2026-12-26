import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { WrapLexicon, wrapJoiner, startsNewItem, softWrapPair, bodyLineJoins, joinPageBreakWraps, splitPageBreakWraps, PARA_LAST_LINE, PARA_FIRST_LEFT, type WrapLine } from "../src/pdf/line-wrap.js"
import type { IRBlock } from "../src/types.js"
import { blocksToPages } from "../src/page-markdown.js"
import { blocksToMarkdown } from "../src/table/builder.js"
import { cellTextToString, type TextItem } from "../src/pdf/line-detector.js"
import { extractPageBlocksFallback } from "../src/pdf/page-blocks.js"
import { detectClusterTables, type ClusterItem } from "../src/pdf/cluster-detector.js"
import { joinClusterCellLines } from "../src/pdf/cluster-cell-text.js"
import type { NormItem } from "../src/pdf/text-line.js"
import { budget } from "./time-budget.js"

/** 문서 줄 안 글을 쌓은 어휘 사전 */
function lexOf(...lines: string[]): WrapLexicon {
  const lex = new WrapLexicon()
  for (const l of lines) lex.addLine(l)
  return lex
}

describe("wrapJoiner — 꺾인 자리 붙임/띄움 (hwpx↔pdf 실측 사례)", () => {
  it("반각 가운뎃점 ･·한 점 리더 ․ 로 끝난 줄도 이어진 낱말 (공연･전시･영화･⏎도서, 국민건강보험공단․⏎국세청)", () => {
    assert.equal(wrapJoiner("문화(공연･전시･영화･", "도서) 지원"), "")
    assert.equal(wrapJoiner("국민건강보험공단․", "국세청 등"), "")
    assert.equal(wrapJoiner("다음을 참고․․", "자료"), " ")
    // 다음 줄이 가운뎃점·붙임표로 바로 이어지면 한 어절, 띄어 쓴 글머리는 아니다
    assert.equal(wrapJoiner("공동 해결", "‧대응이 필요하다"), "")
    assert.equal(wrapJoiner("‘생산-가공", "-유통’ 전 과정"), "")
    assert.equal(wrapJoiner("다음과 같다", "- 첫째 항목"), " ")
    // 각주 별표·닫는 따옴표 뒤 조사도 앞 어절의 꼬리다
    assert.equal(wrapJoiner("안전조치 사업자*", "에 대해"), "")
    assert.equal(wrapJoiner("근로장려금 1천원*", "으로, 근로"), "")
    assert.equal(wrapJoiner("‘공공임대주택”", "이라면서, 이"), "")
  })

  it("한글 낱말 뒤 여는 괄호로 꺾인 줄 — 문서가 줄 안에서 붙여 쓰면 붙이고 띄워 쓰면 띄운다 (공동주택⏎(아파트))", () => {
    // 같은 글자 쌍("택(")이 없어도 문서의 괄호 표기 습관으로 정한다
    const joined = lexOf("국민연금(노령연금)과 기초연금(국비)을", "시설(경로당) 대상", "청년(19~34세) 대상")
    assert.equal(wrapJoiner("층간소음 예방 공동주택", "(아파트) 구조로 연출한", joined), "")
    const spaced = lexOf("국민연금 (노령연금)과 기초연금 (국비)을", "시설 (경로당) 대상", "청년 (19~34세) 대상")
    assert.equal(wrapJoiner("층간소음 예방 공동주택", "(아파트) 구조로 연출한", spaced), " ")
    // 서술 끝 뒤 괄호는 따로 선 덧말 — 증거와 무관하게 띄운다
    assert.equal(wrapJoiner("지원을 확대한다", "(붙임 참조)", joined), " ")
    // 다음 줄 전체가 괄호 하나(제목 줄바꿈)·띄어 쓴 괄호 이름표·줄 안에서 띄어 쓴 그 두 어절은 띄운다
    assert.equal(wrapJoiner("외국정부 초청 장학생 카드", "(유학국 도착신고서)", joined), " ")
    assert.equal(wrapJoiner("참여수당 등 제공", "(성장 유형) 미취업 청년에게", joined), " ")
    const product = lexOf("국민연금(노령연금)과 기초연금(국비)을", "시설(경로당) 대상", "섬유탈취제 강력탈취 (상쾌한향-에이) 제품")
    assert.equal(wrapJoiner("섬유탈취제 강력탈취", "(상쾌한향-에이) 제품", product), " ")
  })

  it("다음 줄 첫 어절이 조사·어미뿐이면 붙인다 (또⏎는, 제7조의9⏎에, 박물관’⏎으로)", () => {
    assert.equal(wrapJoiner("사망자 또는 행방불명자의 배우자 또", "는 자녀"), "")
    assert.equal(wrapJoiner("법률」 제7조의9", "에 따라 아래와 같이"), "")
    assert.equal(wrapJoiner("‘제1종 전문박물관’", "으로 정식 등록되었으며"), "")
    assert.equal(wrapJoiner("하였", "다. 이에 따라"), "")
    // 글자 단위 줄 나눔(대규모유통업법 행정예고) — 어절 첫머리에 오지 않는 어미·겹조사
    assert.equal(wrapJoiner("곱한 금액으로 산정되", "는데, 부과기준율이"), "")
    assert.equal(wrapJoiner("부과기준율도 필요해", "졌다. 이에 따라"), "")
    assert.equal(wrapJoiner("제1호부터 제11호", "까지와 같다"), "")
  })

  it("수 가운데서 꺾인 줄은 붙인다 — 모자란 천 단위 묶음·괄호 안 소수 (공공재정 부정수급 보도자료 \"1,2⏎96억\", \"(23.⏎7개월)\")", () => {
    assert.equal(wrapJoiner("2025년 1,2", "96억 원으로"), "")
    assert.equal(wrapJoiner("시·도교육청(23.", "7개월), 중앙"), "")
    assert.equal(wrapJoiner("총 1,2", "960억"), " ")
    assert.equal(wrapJoiner("다음과 같다(1.", "2. 이하"), " ")
    // 괄호 안 날짜에서 꺾여 다음 줄이 "6." 으로 시작해도 항목 번호가 아니다 (생활안전 공모전 "(4.1⏎6.~5.16.)")
    assert.equal(wrapJoiner("공모전’(4.1", "6.~5.16.) 심사 결과"), "")
    assert.equal(startsNewItem("공모전’(4.1", "6.~5.16.) 심사 결과"), false)
    assert.equal(startsNewItem("다음과 같다.", "6. 기타"), true)
    // 네 자리 연도가 갈린 줄 (공공재정 부정수급 "2023년부터 20⏎25년까지")
    assert.equal(wrapJoiner("2023년부터 20", "25년까지 공공기관"), "")
    assert.equal(wrapJoiner("총 30", "25년 동안"), " ")
  })

  it("한글 없는 중·일문 꺾임은 붙인다 — 띄어쓰기가 없는 글 (kpipa 계약서 중문·일문, LibreOffice)", () => {
    assert.equal(wrapJoiner("和海外出版社或海外著作权代理商（代", "理中介商）之间有用。"), "")
    assert.equal(wrapJoiner("有很多种类，", "因此很难提出一个模式"), "")
    assert.equal(wrapJoiner("著作権者に支払う", "ものとする。"), "")
    // 한글이 섞인 줄(국한문)은 이 규칙 밖 — 어절 사이 꺾임
    assert.equal(wrapJoiner("大韓民國 政府", "國務總理 발표"), " ")
  })

  it("받침에 맞을 때만 이·가 를 조사로 본다 (기업⏎이 / 우리나라⏎가)", () => {
    assert.equal(wrapJoiner("제약바이오 중소벤처기업", "이 현장에서 겪는"), "")
    assert.equal(wrapJoiner("“우리나라", "가 책임 있는"), "")
  })

  it("하다·되다 활용은 명사 뒤에만 붙이고, -야·-으로 뒤 보조 용언은 띄운다", () => {
    assert.equal(wrapJoiner("목표 100개소를 이미 달성", "하였으며, 현장지원"), "")
    assert.equal(wrapJoiner("통신할 수 있어야", "하며 선교내에서"), " ")
    assert.equal(wrapJoiner("설치를 기본으로", "하고 도시지역"), " ")
  })

  it("앞 줄이 조사·어미로 끝난 온전한 어절이면 띄운다 (특별공로자의⏎배우자, 서남해안과⏎제주)", () => {
    assert.equal(wrapJoiner("특별공로상이자 및 특별공로자의", "배우자"), " ")
    assert.equal(wrapJoiner("표시한 부분에 주의를", "기울이도록 해"), " ")
    // "과" 가 받침 뒤 조사 — 한 글자 증거("과제")가 있어도 어절 끝이 먼저
    assert.equal(wrapJoiner("우리나라도 서남해안과", "제주 연안을", lexOf("국가 과제 추진")), " ")
  })

  it("쉼표·쌍점 뒤는 띄우고, 가운뎃점 뒤는 붙인다", () => {
    assert.equal(wrapJoiner("4.19혁명공로자,", "공상공무원, 특별공로상이자"), " ")
    assert.equal(wrapJoiner("누전차단기 등 소방·", "가스·전기 분야의"), "")
  })

  it("문서 어휘 증거: 한 어절 안에만 나오면 붙이고, 두 어절로만 나오면 띄운다", () => {
    const joined = lexOf("대상 재일학도의용군인 및 가족", "공상공무원 특별공로상이자")
    assert.equal(wrapJoiner("무공수훈자, 보국수훈자, 재", "일학도의용군인, 4.19혁명부상자", joined), "")
    assert.equal(wrapJoiner("4.19혁명부상자, 공상공무", "원 및 특별공로상이자", joined), "")
    // 법령 사전에 없는 낱말로 잰다. 사전에 든 꼴("기후위기")은 글자 쌍 띄움 증거보다 사전을 따른다(아래 사전 시험)
    assert.equal(wrapJoiner("주요 축제", "준비 대응", lexOf("최근 축제 준비 극복")), " ")
    assert.equal(wrapJoiner("주요 축제", "준비 대응", lexOf("최근 축제준비 극복")), "")
  })

  it("한 음절 조각: 줄 안에서 홀로 선 적 없으면 붙이고 낱말(등)이면 띄운다", () => {
    // "등" 은 줄 안에서 홀로 선 어절로 나오지만 "등|주" 이웃 증거는 없다 — 조각 검사가 가른다
    const lex = lexOf("가 국제우편 등 기타 경로", "하나 둘")
    assert.equal(wrapJoiner("기상재난 대응체계를 살", "펴보고, 명절 기간", lex), "")
    assert.equal(wrapJoiner("특송화물 · 국제우편 등", "주요 반입경로에", lex), " ")
  })

  it("받침으로 가린 조사 꼴(과·이·가·와)로 끝난 어절 뒤 한 음절 조각은 붙인다 (결재란 데이터전략과⏎장)", () => {
    const lex = lexOf("수신 인사과장 (경유)", "데이터전략과에서는 아래와 같이 요청합니다", "이 법 시행 전")
    assert.equal(wrapJoiner("데이터전략과", "장", lex, false), "")
    assert.equal(wrapJoiner("정산 금액 추가", "분 반영", lex), "")
    // 조사 뒤 새 어절 — 두 음절 넘는 조각, 홀로 서는 한 음절(및·등), 문서 줄 안에 홀로 선 한 음절(법)은 띄운다
    assert.equal(wrapJoiner("교육과", "훈련을 강화", lex), " ")
    assert.equal(wrapJoiner("국민과", "등 관계자", lex), " ")
    assert.equal(wrapJoiner("헌법과", "법 체계", lex), " ")
  })

  it("한자 낱말 뒤 줄 머리 조사도 앞 어절에 붙인다 (對數正規分布)⏎를 따를)", () => {
    assert.equal(wrapJoiner("대수정규분포(log-normal distribution, 對數正規分布)", "를 따를 경우에는", undefined, false), "")
    assert.equal(wrapJoiner("국제연합(國際聯合)", "의 결의", new WrapLexicon()), "")
    // 한자 뒤 새 어절은 종전대로 띄운다
    assert.equal(wrapJoiner("국제연합(國際聯合)", "결의안 채택", new WrapLexicon()), " ")
  })

  it("닫힌 부류 한 음절(및·등)은 앞 쪽에 아직 안 나왔어도 조각으로 보지 않는다 (첫 쪽 보전⏎및)", () => {
    const empty = new WrapLexicon()
    assert.equal(wrapJoiner("해양자원의 보전", "및 지속가능한 활용", empty), " ")
    assert.equal(wrapJoiner("국제우편 등", "주요 반입경로에", empty), " ")
    assert.equal(wrapJoiner("대응체계를 살", "펴보고", empty), "")
  })

  it("영문끼리·숫자끼리는 한 글자 증거에 속지 않고 띄운다", () => {
    const lex = lexOf("the data format", "2026 년 11:00 시작")
    assert.equal(wrapJoiner("the Accession of Costa Rica", "to the Digital", lex), " ")
    assert.equal(wrapJoiner("(일) 11:00", "2026. 9. 21.", lex), " ")
  })

  it("수 뒤 단위는 붙인다 (위원 2⏎명을)", () => {
    assert.equal(wrapJoiner("과기정통부가 추천한 위원 2", "명을 포함하고"), "")
  })

  it("날짜로 끝난 줄(서식 서명란)의 '일' 은 조각이 아니다 — 다음 줄이 괄호면 증거대로", () => {
    const empty = new WrapLexicon()
    assert.equal(wrapJoiner("년 월 일", "신고인 (서명 또는 인)", empty), " ")
    assert.equal(wrapJoiner("2026년 9월 24일", "신청인 (서명)", empty), " ")
    assert.equal(wrapJoiner("(청장 후보자 윤희근)은 7월 28일", "(목)부터 전국의", lexOf("신청은 7월 29일(금)까지 받는다")), "")
    // 날짜가 아닌 한 음절 조각은 종전대로 ("주시기 바⏎랍니다")
    assert.equal(wrapJoiner("납부하여 주시기 바", "랍니다.", empty), "")
    // 요일 괄호는 문서가 괄호를 띄워 쓰는 쪽이어도 날짜에 붙인다 — 항목 머리 "(가)" 꼴로 끊지도 않는다
    const spaced = lexOf("모집 공고 (안) 붙임 (서식) 참조 (예시) 자료", "신청 기간 (1차) 접수 (2차) 심사")
    assert.equal(wrapJoiner("경찰청은 7월 28일", "(목)부터 전국의", spaced), "")
    assert.equal(startsNewItem("경찰청은 7월 28일", "(목)부터 전국의"), false)
    assert.equal(startsNewItem("다음과 같다", "(가) 첫째 항목"), true)
  })

  it("되다 활용 앞 주격 '이'·인용 '-라' 뒤 하다는 띄우고, 명사 뒤 하다·되다는 붙인다", () => {
    assert.equal(wrapJoiner("내용 확인 후 최종 승인이", "되며, 기관담당자 변경"), " ")
    assert.equal(wrapJoiner("시행규칙(이하 “규칙”이라", "한다) 제3조제2항에"), " ")
    assert.equal(wrapJoiner("업무현황 파악이 용이", "하도록 하고"), "")
    assert.equal(wrapJoiner("‘가능성 희박’으로 평가", "되어 제외됐다"), "")
  })

  it("시·할·데·뒤·된·바 는 홀로 쓰는 한 음절 낱말이라 조각으로 붙이지 않는다", () => {
    const empty = new WrapLexicon()
    assert.equal(wrapJoiner("구제급여 지급신청 시", "제출한 서류는 제외합니다.", empty), " ")
    assert.equal(wrapJoiner("다음 각 호의 행위를 할", "수 있다.", empty), " ")
    assert.equal(wrapJoiner("경쟁력을 강화하는 데", "기여할 것으로", empty), " ")
    assert.equal(wrapJoiner("제재처분의 원인이 된", "사실의 경위", empty), " ")
    assert.equal(wrapJoiner("(모자 벗은 상반신으로", "뒤 그림 없이 6개월", empty), " ")
  })
})

describe("wrapJoiner — 겹조사·계사·접미사·명사+하다 (보도자료 출력 판정 실측)", () => {
  it("겹조사·계사·-였던 은 홀로 서지 않는다 — 앞 어절에 붙인다", () => {
    for (const [prev, next] of [["물가 수준", "에서도 상승"], ["공익 신고자", "에게는 보상금"], ["자문단원들", "께서 주신"], ["회원 가입", "보다도 중요한"],
      ["이중 구조", "이나, 개선"], ["관련 자료", "이다. 이에"], ["대형 사고", "였던 만큼"]]) assert.equal(wrapJoiner(prev, next), "", prev + "⏎" + next)
  })
  it("줄 머리로 넘어온 접미사 -화 하다·-량·-성 은 붙인다 (\"성과\" 는 낱말)", () => {
    for (const [prev, next] of [["계획을 구체", "화할 예정"], ["벼 수확", "량을 늘린"], ["혈압계의 정확", "성을 높인"]]) assert.equal(wrapJoiner(prev, next), "", prev + "⏎" + next)
    assert.equal(wrapJoiner("이러한", "성과를 바탕으로"), " ")
  })
  it("명사 끝 록·자·고 뒤 하다 활용은 붙이고, 어미 -도록·-토록·-고자·인용 -다고 뒤와 조사 \"도\" 뒤는 보조 용언이라 띄운다", () => {
    for (const [prev, next] of [["회의 내용을 기록", "하고 있다"], ["펀드에 지분투자", "하며, 성장을"]]) assert.equal(wrapJoiner(prev, next), "", prev + "⏎" + next)
    for (const [prev, next] of [["제출하도록", "하고"], ["포함토록", "하는 것은"], ["늘어나기도", "했다."], ["추진하고자", "한다."], ["개선했다고", "한다."],
      ["성과를 도출하겠다”고", "하였다."], ["정말 기쁘고, 나도", "할 수 있다"], ["해야", "하며"], ["원칙으로", "하고"]])
      assert.equal(wrapJoiner(prev, next), " ", prev + "⏎" + next)
  })
})

describe("wrapJoiner — 다음 줄을 여는 괄호 (보도자료 출력 판정 실측)", () => {
  it("두 음절 넘는 한글 낱말 뒤 어절 안에서 닫히는 괄호 풀이는 붙인다", () => {
    const lex = lexOf("본문 줄")
    for (const [prev, next] of [["전자공시시스템", "(DART)에 공시"], ["안전신문고 누리집", "(safetyreport.go.kr)이나 앱"], ["‘씨제이", "(CJ)포디플렉스’"]])
      assert.equal(wrapJoiner(prev, next, lex), "", prev + "⏎" + next)
  })
  it("한 음절·조사·서술 끝 뒤, 단위만 든 괄호, 숫자로 여는 괄호, 어절 밖으로 이어지는 덧말은 띄운다", () => {
    const lex = lexOf("본문 줄")
    for (const [prev, next] of [["위원으로 위촉함", "(추후 변경"], ["벼 이삭비율", "(%)"], ["만기는 일정기간", "(2년‧3년‧5년"], ["설비용량을", "(현재 기준)"],
      ["시·도의회 등", "(국회의원)"], ["주간 건축공사", "(추정가격 100억원)"]])
      assert.equal(wrapJoiner(prev, next, lex), " ", prev + "⏎" + next)
  })
})

describe("wrapJoiner — 어절 머리 증거", () => {
  it("앞 조각 꼬리 + 뒤 조각 두 음절이 줄 안 어절 머리로 나오면 붙인다 (가향담배 보도자료 \"담배⏎제품으로\" ← \"담배제품\")", () => {
    // 글자 쌍 증거는 갈린다("전자담배 제품을" 띄움 — 꼬리가 "전자담배"라 거부권은 아니다) — 어절 머리만 판정한다
    const lex = lexOf("가향 담배제품 규제를 강화하고", "일반 전자담배 제품을 포함한다")
    assert.equal(wrapJoiner("액상형 전자 담배", "제품으로, 청소년 흡연을", lex), "")
    // 칸 글(세로 이름표 "학⏎위⏎기⏎준")에는 쓰지 않는다
    assert.equal(wrapJoiner("액상형 전자 담배", "제품으로, 청소년 흡연을", lex, false), " ")
  })
  it("이은 꼴이 괄호·조사를 붙인 어절 줄기로만 나와도 붙인다 (\"국제⏎에너지기구\" ← \"국제에너지기구(IEA)는\")", () => {
    // "누리 마루에" 가 있어 글자 쌍 증거가 갈리고 어절 머리 증거("누리 마" 거부권)로도 못 붙이는 자리 — 줄기 "누리마루관" 이 증거다
    const lex = lexOf("행사는 누리마루관(APEC)에서 열린다", "그 누리 마루에 앉았다")
    assert.equal(wrapJoiner("정상들은 누리", "마루관에 모였다", lex), "")
    // 두 조각 줄기를 띄어 쓴 이웃이 있으면 붙이지 않고, 칸 글(heads=false)에는 쓰지 않는다
    assert.equal(wrapJoiner("정상들은 누리", "마루관에 모였다", lexOf("행사는 누리마루관(APEC)에서 열린다", "그 누리 마루에 앉았다", "오늘 누리 마루관을 둘러봤다")), " ")
    assert.equal(wrapJoiner("정상들은 누리", "마루관에 모였다", lex, false), " ")
  })
  it("줄 끝 어절 꼬리와 뒤 조각을 이은 꼴이 어절 줄기로 나오면 붙인다 (\"서울지방중대범죄⏎수사청\" ← \"중대범죄수사청은\")", () => {
    const lex = lexOf("이번에 중대범죄수사청은 조직을 신설한다", "범죄 수사 체계를 바꾼다")
    assert.equal(wrapJoiner("신설한다. 서울지방중대범죄", "수사청 마약수사국 산하에", lex), "")
    // 꼬리와 뒤 조각 줄기를 띄어 쓴 이웃이 있으면 붙이지 않고, 칸 글(heads=false)에는 쓰지 않는다
    assert.equal(wrapJoiner("신설한다. 서울지방중대범죄", "수사청 마약수사국 산하에", lexOf("이번에 중대범죄수사청은 조직을 신설한다", "그 중대범죄 수사청 직원")), " ")
    assert.equal(wrapJoiner("신설한다. 서울지방중대범죄", "수사청 마약수사국 산하에", lex, false), " ")
  })
  it("같은 꼬리 뒤에 그 음절로 시작하는 어절을 띄어 쓴 적이 있으면 붙이지 않는다 (\"지식재산⏎보호\" ← \"지식재산 보호의\")", () => {
    const lex = lexOf("소속 지식재산보호협력국장은 말했다", "그리고 지식재산 보호의 중요성이 커졌다")
    assert.equal(wrapJoiner("효과적인 기술‧지식재산", "보호 전략을 마련", lex), " ")
  })
  it("첫 음절만 맞는 다른 복합어는 증거가 아니다 (편람 \"처리⏎방안\" ← \"처리방법\". 법령 사전에 든 \"처리방안\" 대신 \"점검⏎방안\" 으로 잰다)", () => {
    const lex = lexOf("이 문서의 점검방법을 따른다", "시설 점검 방침을 정했다")
    assert.equal(wrapJoiner("시설 점검", "방안에 관한 규정", lex), " ")
  })
})

describe("startsNewItem — 줄 머리 새 항목", () => {
  it("글머리표·번호·조항은 새 항목", () => {
    assert.equal(startsNewItem("앞 줄", "○ 통계분야에 대한 지식"), true)
    // "# " 도 글머리다(위험물 사용 신청서 "…제출 필요" ⏎ "# 화기․위험물의 예") — 붙은 "#3" 은 아니다
    assert.equal(startsNewItem("[별지 서식 제4호] 제출 필요", "# 화기․위험물의 예"), true)
    assert.equal(startsNewItem("부스 번호는", "#3 입니다"), false)
    assert.equal(startsNewItem("앞 줄", "- 일급: 80,240원"), true)
    assert.equal(startsNewItem("앞 줄", "2.개인정보 보호책임자 지정"), true)
    assert.equal(startsNewItem("앞 줄", "제3조(목적) 이 법은"), true)
  })

  it("소수·붙임표 뒤 글·줄 넘어온 문장 끝은 이어진 글", () => {
    assert.equal(startsNewItem("전년 대비", "9.8% 증가했다"), false)
    assert.equal(startsNewItem("관련 애로를 논의하기 위한 한", "-EU 간 상시 협의"), false)
    assert.equal(startsNewItem("관계기관과 협의하였", "다. 이에 따라"), false)
  })
})

/** 본문 줄: 오른끝 530·줄 간격 16pt(글자 10pt) */
const line = (text: string, left: number, right: number, y: number, fontSize = 10): WrapLine => ({ text, left, right, y, fontSize })

describe("bodyLineJoins — 본문 꺾임 기하", () => {
  it("앞 줄에서 연 괄호를 닫는 줄 머리는 항목 번호가 아니다 (한⏎다)의, 참⏎조), <개정 2008.⏎9. 8>)", () => {
    // 고속선 코드·용역 제안요청서 실측: 찬 줄 뒤 두세 글자 꼬리 줄이 "다)"·"조)"·"9." 꼴이라 새 항목으로 보고 문단을 갈랐다
    assert.equal(startsNewItem("정리절차 개시 신청, 파산신청, 부도, 금융기관 거래정지등(이하 “부도 등”이라 한", "다)의 상태에 있는 경우"), false)
    assert.equal(startsNewItem("구조적 방화 관련 요건을 만족하여야 한다. (2.2.2.2 참", "조)"), false)
    assert.equal(startsNewItem("항해 중 모든 조건에서 허용되어야 한다.<개정 2008.", "9. 8>"), false)
    assert.deepEqual(bodyLineJoins([
      line("수면 위에 있도록 배치되어야 하며 다음을 만족해야 한다.<개정 2008.", 72, 530, 700),
      line("9. 8>", 72, 100, 684),
    ]), [" "])
    assert.deepEqual(bodyLineJoins([
      line("파산신청, 부도, 금융기관 거래정지등(이하 “부도 등”이라 한", 72, 530, 700),
      line("다)의 상태에 있는 경우", 72, 250, 684),
    ]), [""])
    // 앞 줄 괄호가 닫혔거나 줄 머리가 괄호를 새로 여는 항목이면 종전대로 새 항목이다
    assert.equal(startsNewItem("다. 목표시스템 구성도(예시)", "1) 전체 구성도"), true)
    assert.equal(startsNewItem("다음 각 목의 어느 하나에 해당하는 경우(단서 조항을 포함한", "(가) 첫째 항목"), true)
    assert.equal(startsNewItem("값이 기준 < 3 인 경우", "1) 전체 구성도"), true)
    // 반괄호 번호는 뒤를 띄운다. 부등호 "<" 는 여는 괄호가 아니다. 줄 머리에서 멀리(12자 밖) 닫는 괄호는 보지 않는다
    assert.equal(startsNewItem("다음 각 목의 어느 하나에 해당하는 경우(단서 조항을 포함한", "가) 첫째 항목"), true)
    assert.equal(startsNewItem("가) pH < 5.8", "나) pH > 8.6"), true)
    assert.equal(startsNewItem("다음 각 목의 어느 하나에 해당하는 경우(단서 조항을 포함한", "1. 첫째 항목은 다음과 같이 정한다)"), true)
  })

  it("찬 줄 뒤 조문 인용으로 여는 줄은 조항 머리가 아니라 이어진 문장이다 (법⏎제8조제1항에 따른)", () => {
    assert.deepEqual(bodyLineJoins([
      line("혁신형 제약기업으로 인증을 받은 기업은 법", 72, 530, 700),
      line("제8조제1항에 따른 인증의 유효기간이 끝나기 전에", 72, 480, 684),
    ]), [" "])
    assert.deepEqual(bodyLineJoins([
      line("국가계약법 시행령 제47조 제1항 제2호,", 72, 530, 700),
      line("제3호에 따른 과업내용 변경 시", 72, 300, 684),
    ]), [" "])
    // 조 제목("제5조의2(과징금)")·안건 줄("제2호 의안")은 인용이 아니다
    assert.deepEqual(bodyLineJoins([line("필요한 사항은 대통령령으로 정한다 <개정 2020. 2. 4>", 72, 530, 700), line("제5조의2(과징금) ① 위원회는 다음 각 호의", 72, 400, 684)]), ["\n"])
    assert.deepEqual(bodyLineJoins([line("제1호 의안 제12기 재무제표 및 영업보고서 승인의 건", 72, 530, 700), line("제2호 의안 정관 변경의 건", 72, 300, 684)]), ["\n"])
    // 문장이 끝난 줄 뒤·조 제목 괄호·덜 찬 줄 뒤는 종전대로 새 조항이다
    assert.deepEqual(bodyLineJoins([line("일부를 다음과 같이 개정한다.", 72, 530, 700), line("제4조 중 “별표와”를 “별표 1과”로 한다.", 72, 400, 684)]), ["\n"])
    assert.deepEqual(bodyLineJoins([line("이 규칙에서 정하는 바에 따르며 그 밖의 사항은", 72, 530, 700), line("제3조(정의) 이 규칙에서 사용하는 용어", 72, 400, 684)]), ["\n"])
    assert.deepEqual(bodyLineJoins([line("혁신형 제약기업으로 인증을 받은 기업은 법", 72, 400, 700), line("제8조제1항에 따른 인증의 유효기간이 끝나기 전에 신청한다", 72, 530, 684)]), ["\n"])
  })

  it("오른끝까지 찬 넓은 줄 다음 줄은 잇는다 (어절 중간이면 붙임)", () => {
    const joins = bodyLineJoins([
      line("사망자 또는 행방불명자의 배우자 또", 72, 530, 700),
      line("는 자녀를 포함한다.", 72, 250, 684),
    ])
    assert.deepEqual(joins, [""])
  })

  it("여백 밖에 매단 줄 끝 구두점(LibreOffice 중문 \"，\")이 묶음 오른끝을 끌어올려도 나머지 찬 줄을 잇는다", () => {
    // kpipa 계약서 중문 각주 실측: 찬 줄 오른끝 522~523, "，" 로 끝난 줄만 533 — 줄 간격 22pt(10pt 글자)
    const joins = bodyLineJoins([
      line("该合同模式在韩国出版社或著作权代理商（代理中介商）和海外出版社或海外著作权代理商（代", 94, 522, 207, 10),
      line("理中介商）之间有用。 但是，著作作品在海外出版或公众发送的所有权利基本上归著作人（著作", 98, 523, 185, 10),
      line("的各项权利。 另外，在外国，为了翻译出版及排他性发行而签订的合同和韩国一样，有很多种类，", 98, 533, 163, 10),
      line("因此很难提出一个模式，对于出版及其他与发行相关的出版权及排他性发行权等权利内容，外国", 98, 522, 141, 10),
      line("合同对方国家的著作权相关法律中也有规定，因此需要注意。", 98, 368, 119, 10),
      // 쪽 번호 — 가장 좁은 줄 간격(14pt)이지만 줄 간격 근거가 아니다
      line("1", 296, 300, 105, 10),
    ])
    assert.deepEqual(joins, ["", "", "", "", "\n"])
  })

  it("안 찬 줄·좁은 줄·문단 간격·글자 크기 변화·새 항목 앞은 잇지 않는다", () => {
    const base = line("실태를 확인했다. 이어 생산 현장을 점검하고 관계자와 간담회를", 72, 530, 700)
    assert.deepEqual(bodyLineJoins([line("짧은 줄에서 끝난 문단", 72, 300, 700), line("다음 문단", 72, 530, 684)]), ["\n"])
    assert.deepEqual(bodyLineJoins([line("통계청공고", 200, 300, 700), line("제2025-11호", 210, 290, 684)]), ["\n"])
    assert.deepEqual(bodyLineJoins([base, line("열었다.", 72, 120, 660)]), ["\n"])
    assert.deepEqual(bodyLineJoins([base, line("열었다.", 72, 120, 684, 14)]), ["\n"])
    assert.deepEqual(bodyLineJoins([base, line("○ 둘째 항목", 72, 200, 684)]), ["\n"])
    // 문장이 끝난 찬 줄 뒤 다단계 번호 줄은 새 조항 (KS 표준안 "…참조할 수 있다." ⏎ "7.3.4 명명법")
    assert.deepEqual(bodyLineJoins([line("영어로 된 다양한 상표명 범주에 대한 자세한 내용은 C.2을 참조할 수 있다.", 72, 530, 700), line("7.3.4 명명법", 72, 140, 684)]), ["\n"])
    assert.deepEqual(bodyLineJoins([base, line("열었다.", 72, 120, 684)]), [" "])
  })

  it("왼쪽 정렬 묶음은 다음 줄 첫 어절이 남은 자리에 못 들어간 줄을 잇고 늘 띄운다", () => {
    // Chromium 인쇄 왼쪽 정렬 A4 실측 오른끝 — 11pt, 줄 간격 16.5pt, 문단 사이 24.5pt. 찬 줄은 가장 긴 1.1 첫 줄뿐
    const joins = bodyLineJoins([
      line("1.1 이 문서는 왼쪽 정렬 문단에서 자동 줄바꿈이 어떻게 처리되는지 확인하기 위해 작성한", 72, 517.3, 700, 11),
      line("예시 문서이며, 각 항목은 여러 줄에 걸쳐 이어집니다.", 90, 355, 683.5, 11),
      line("2.1 문서 담당자는 작성한 문서를 검토자에게 전달하고 검토 의견을 반영하여 최종본을", 72, 499.7, 659, 11),
      line("확정할 책임이 있으며, 확정된 문서는 지정된 보관 장소에 보관합니다.", 90, 435.2, 642.5, 11),
      line("2.2 검토자는 전달받은 문서의 내용이 관련 기준에 맞는지 확인하고 필요한 경우 수정", 72, 492, 618, 11),
      line("사항을 기록하여 담당자에게 돌려보내야 합니다.", 90, 330.8, 601.5, 11),
    ])
    assert.deepEqual(joins, [" ", "\n", " ", "\n", " "])
  })

  it("왼쪽 정렬 묶음에서 다단계 번호(\"5.1 \")로 여는 줄은 새 조항이라 잇지 않는다", () => {
    // SOP 실측: 짧은 줄만 모인 묶음이라 오른끝이 229 — "5 …기계장치"(223) 끝에 "5.1" 이 못 들어간다
    const joins = bodyLineJoins([
      line("5 사용 원자재 또는 기계장치", 70, 223, 700, 11),
      line("5.1 채취용기(1.5L 유리병)", 90, 229, 681, 11),
      line("5.2 배수용 물통", 90, 176, 662, 11),
    ])
    // 둘째 자리("5.1 …" → "5.2 …")는 묶음에서 가장 넓은 찬 줄이라 기존 full 판정이 잇는다 — 이 규칙의 몫이 아니다
    assert.equal(joins[0], "\n")
  })

  it("양쪽 정렬 본문과 한 묶음인 왼쪽 정렬 목록 — 번호 뒤 글 자리에 선 다음 줄의 첫 어절이 못 들어간 줄은 잇는다 (ODL 165)", () => {
    // 본문 오른끝 555.3(양쪽 정렬), 목록 "1." 61.2 · 글 74.7 · 9pt · 줄 간격 14pt
    const item = (text: string, right: number, y: number, hang?: number) => ({ ...line(text, hang ? 61.2 : 74.7, right, y, 9), hang })
    const joins = bodyLineJoins([
      line("Phenolphthalein changes from colorless to faint pink when the quantity of OH- ions added via the NaOH equals the", 56.7, 555.3, 460.7, 9),
      line("quantity of H+ ions in the solution (that is, when the pH is raised to 7). For this activity, assume the soil samples have", 56.7, 555.3, 446.7, 9),
      line("been extracted and the filtrates are now available for analysis.", 56.7, 314.3, 432.7, 9),
      item("1. Place 10 ml of each filtrate into separate 125 ml flasks. This 10 ml quantity is the amount of filtrate from 1.0 gram of", 550.9, 405.9, 74.7),
      item("soil.", 91.3, 391.9),
      item("2. Add 10 drops of the phenolphthalein indicator.", 268.3, 377.9, 74.7),
      item("3. Titrate the extract with the NaOH solution to a faint pink endpoint. The titration must be done very carefully to", 540.6, 363.9, 74.7),
      item("obtain meaningful results. If you put too much NaOH in the flask and get a bright pink color, discard the solution", 545.3, 349.9),
      item("and repeat the process. In the table below, record the milliliters of NaOH solution used to achieve the endpoint.", 540.5, 335.9),
    ])
    assert.deepEqual(joins, [" ", " ", "\n", " ", "\n", "\n", " ", " "])
  })

  it("양쪽 정렬 묶음의 덜 찬 줄은 문단 끝줄이라 잇지 않는다 (ODL 188 \"e.g., H6.\" ⏎ \"Model merging.\")", () => {
    const joins = bodyLineJoins([
      line("et al., 2021). We utilize these datasets as benchmarks for", 72, 290, 700),
      line("evaluation and also report the average scores for the", 72, 290, 688),
      line("six tasks in the table below and in the appendix, e.g., H6.", 72, 280, 676),
      line("Model merging. Model merging methods such as Yadav", 72, 290, 664),
      line("et al. (2023) can boost model performance without further", 72, 290, 652),
    ])
    assert.deepEqual(joins, [" ", " ", "\n", " "])
  })
})

function ti(text: string, x: number, y: number, w: number, fontSize = 10): TextItem {
  return { text, x, y, w, h: fontSize, fontSize, fontName: "Test" }
}

describe("softWrapPair — 어절 경계 꺾임으로 이어 볼 줄쌍", () => {
  it("새 항목 머리와 한글 뒤 \"다. \" 항목은 잇지 않는다", () => {
    assert.equal(softWrapPair("경우에는 그 중", "금액이 큰 부과기준을 적용한다."), true)
    assert.equal(softWrapPair("…산정한 물량", "다. 보조 시설의 채취능력"), false)
    assert.equal(softWrapPair("…산정한 물량", "2. 위 산식 중"), false)
    assert.equal(softWrapPair("…산정한 물량입니다", "ㆍ보조 시설"), false)
    assert.equal(softWrapPair("주요", "경력"), false)
    assert.equal(softWrapPair("'인구집단 건강' 중심 지역보건의료체계 구축", "▸지역보건의료기관 기능 개편과 확충"), false)
    assert.equal(softWrapPair("다음 각 목의 위반행위로서 법", "제31조제1항제2호에 해당하는"), true)
    assert.equal(softWrapPair("이 영은 공포한 날부터 시행한다.", "제2조(정의) 이 영에서"), false)
    assert.equal(softWrapPair("실시간 기상상황입니다", "+ 송전선로 상태"), false)
    assert.equal(softWrapPair("직선보간법을 적용한다", "2 $\\frac{1}{2}$"), false)
  })
})

describe("cellTextToString — 칸 상자가 있으면 꺾임을 기하·어휘로", () => {
  // 칸 x 58~301.6, 안쪽 여백 5.1 → 글 오른끝 296.5 (pair05 해외통계채용 가점 표 실측 기하)
  const box = { x1: 58, x2: 301.6 }
  it("오른끝까지 찬 줄의 어절 중간 꺾임은 붙이고, 어절 경계 꺾임은 줄바꿈으로 둔다", () => {
    const lex = lexOf("가 재일학도의용군인 나")
    const items = [
      ti("-", 63.1, 608, 5.6), ti("보국수훈자,", 224.8, 608, 55.7), ti("재", 285.7, 608, 10.8),
      ti("일학도의용군인,", 71.8, 594, 77.1), ti("특별공로자의", 231.7, 594, 64.8),
      ti("배우자", 71.8, 580, 32.4),
    ]
    items[1].hasSpaceBefore = true
    items[2].hasSpaceBefore = true
    items[4].hasSpaceBefore = true
    assert.equal(cellTextToString(items, { box, lex }), "- 보국수훈자, 재일학도의용군인, 특별공로자의\n배우자")
  })

  it("어절 경계 꺾임은 칸 글엔 줄바꿈으로 두고 soft 에 그 줄 번호를 담는다", () => {
    const lex = lexOf("가 재일학도의용군인 나")
    const items = [
      ti("-", 63.1, 608, 5.6), ti("보국수훈자,", 224.8, 608, 55.7), ti("재", 285.7, 608, 10.8),
      ti("일학도의용군인,", 71.8, 594, 77.1), ti("특별공로자의", 231.7, 594, 64.8),
      ti("배우자", 71.8, 580, 32.4),
    ]
    items[1].hasSpaceBefore = true
    items[2].hasSpaceBefore = true
    items[4].hasSpaceBefore = true
    const soft: number[] = []
    assert.equal(cellTextToString(items, { box, lex, soft }), "- 보국수훈자, 재일학도의용군인, 특별공로자의\n배우자")
    assert.deepEqual(soft, [0])
    // 칸 폭 한참 앞에서 끝난 줄(문단 끝)은 꺾임이 아니다
    const end: number[] = []
    cellTextToString([ti("기준이다.", 70, 100, 40), ti("다음", 70, 86, 20)], { box, soft: end })
    assert.deepEqual(end, [])
  })

  it("칸 안쪽에 다음 글자가 들어갈 자리가 있던 줄(문단 끝)은 잇지 않는다", () => {
    const items = [ti("기준", 70, 100, 20), ti("을", 70, 86, 10)]
    // 조사로 시작해도 앞 줄이 칸 폭의 한참 앞에서 끝났으면 원문 줄바꿈이다
    assert.equal(cellTextToString(items, { box }), "기준\n을")
    // 칸 상자 없는 호출(과소분할 재구성)은 종전 조각 규칙
    assert.equal(cellTextToString(items), "기준을")
  })

  it("줄 끝 아이템 뒤에 공백 글리프가 찍힌 꺾임은 어절 경계다 — 어휘 증거가 있어도 붙이지 않는다", () => {
    const lex = lexOf("가 재일학도의용군인 나")
    const items = [
      ti("-", 63.1, 608, 5.6), ti("보국수훈자,", 224.8, 608, 55.7), ti("재", 285.7, 608, 10.8),
      ti("일학도의용군인,", 71.8, 594, 77.1), ti("특별공로자의", 231.7, 594, 64.8),
      ti("배우자", 71.8, 580, 32.4),
    ]
    items[1].hasSpaceBefore = true
    items[2].hasSpaceBefore = true
    items[2].spaceAfter = true
    items[4].hasSpaceBefore = true
    assert.equal(cellTextToString(items, { box, lex }), "- 보국수훈자, 재\n일학도의용군인, 특별공로자의\n배우자")
  })
})

function ni(text: string, x: number, y: number, w: number, hasSpaceBefore = false): NormItem {
  return { text, x, y, w, h: 10, fontSize: 10, fontName: "Test", isHidden: false, hasSpaceBefore }
}

describe("extractPageBlocksFallback — 꺾인 본문 줄을 한 문단으로", () => {
  it("찬 줄로 꺾인 세 줄 → 문단 하나 (어절 중간은 붙이고 경계는 띄움)", () => {
    const items = [
      ni("○", 59, 700, 10), ni("가점을", 75, 700, 30, true), ni("받아", 110, 700, 20, true), ni("합격하는", 135, 700, 40, true),
      ni("사람의", 180, 700, 30, true), ni("수는", 215, 700, 20, true), ni("선발", 240, 700, 20, true), ni("인원을", 265, 700, 30, true),
      ni("산정", 300, 700, 20, true),
      ni("하는", 75, 684, 20), ni("경우", 100, 684, 20, true), ni("소수점", 125, 684, 30, true), ni("이하를", 160, 684, 30, true),
      ni("버리고", 195, 684, 30, true), ni("그", 230, 684, 10, true), ni("결과가", 245, 684, 30, true), ni("같거나", 280, 684, 40, true),
      ni("적은", 75, 668, 20), ni("경우에는", 100, 668, 40, true), ni("그러하지", 145, 668, 40, true), ni("아니하다.", 190, 668, 45, true),
    ]
    const blocks = extractPageBlocksFallback(items, 1, false, false)
    assert.equal(blocks.length, 1, JSON.stringify(blocks.map(b => b.text)))
    assert.equal(blocks[0].text, "○ 가점을 받아 합격하는 사람의 수는 선발 인원을 산정하는 경우 소수점 이하를 버리고 그 결과가 같거나 적은 경우에는 그러하지 아니하다.")
    // 줄 끝 "산정" 뒤에 공백 글리프가 찍혔으면 원문이 띄운 자리다 — "하는" 을 붙이는 형태 규칙보다 앞선다
    const spaced = items.map(it => (it.text === "산정" ? { ...it, spaceAfter: true } : it))
    assert.equal(extractPageBlocksFallback(spaced, 1, false, false)[0].text,
      "○ 가점을 받아 합격하는 사람의 수는 선발 인원을 산정 하는 경우 소수점 이하를 버리고 그 결과가 같거나 적은 경우에는 그러하지 아니하다.")
  })
})

describe("extractPageBlocksFallback — 줄 끝 공백 없음과 다음 줄 괄호 (공백을 찍는 쪽)", () => {
  const make = (end: boolean | undefined, fullFirst = true): NormItem[] => {
    const first = [ni("이번", 75, 700, 20), ni("협약은", 100, 700, 30, true), ni("국제", 135, 700, 20, true), ni("공적개발원조", 160, 700, fullFirst ? 60 : 40, true)]
    if (end !== undefined) first[3] = { ...first[3], spaceAfter: end }
    return [...first,
      ni("(ODA)", 75, 684, 25), ni("사업의", 105, 684, 30, true), ni("하나로", 140, 684, 30, true), ni("추진하며", 175, 684, 45, true),
      ni("올해", 75, 668, 20), ni("마무리한다.", 100, 668, 50, true)]
  }
  const text = (items: NormItem[]) => extractPageBlocksFallback(items, 1, false, false).map(b => b.text).join("\n")
  it("오른끝까지 찬 한글 줄이 공백 없이 끝나고 다음 줄이 괄호로 열면 붙인다 (\"공적개발원조⏎(ODA)\")", () => {
    assert.equal(text(make(false)), "이번 협약은 국제 공적개발원조(ODA) 사업의 하나로 추진하며 올해 마무리한다.")
  })
  it("공백을 찍는지 모르는 쪽(표시 없음)이나 덜 찬 줄은 종전대로 띄운다", () => {
    assert.ok(text(make(undefined)).includes("공적개발원조 (ODA)"))
    assert.ok(!text(make(false, false)).includes("공적개발원조(ODA)"))
  })
  it("한글·숫자로 여는 괄호는 원문도 띄운 곳이 섞여 붙이지 않는다 (\"강력탈취⏎(상쾌한향)\")", () => {
    const items = make(false).map(it => (it.text === "(ODA)" ? { ...it, text: "(상쾌한향)" } : it))
    assert.ok(text(items).includes("공적개발원조 (상쾌한향)"))
  })
})

describe("extractPageBlocksFallback: 줄 끝 공백을 찍는 쪽의 공백 없는 찬 줄은 어절 가운데 꺾임 (\"시장상⏎인회\")", () => {
  const make = (end: boolean | undefined, fullFirst = true): NormItem[] => {
    const first = [ni("제주도,", 75, 700, 35), ni("서귀포시,", 115, 700, 45, true), ni("관광객과", 165, 700, 40, true), ni("시장상", 210, 700, fullFirst ? 30 : 15, true)]
    if (end !== undefined) first[3] = { ...first[3], spaceAfter: end }
    return [...first,
      ni("인회", 75, 684, 20), ni("관계자들로부터", 100, 684, 70, true), ni("안전관리대책을", 175, 684, 65, true),
      ni("청취했다.", 75, 668, 45)]
  }
  const text = (items: NormItem[]) => extractPageBlocksFallback(items, 1, false, false).map(b => b.text).join("\n")
  it("공백 글리프 없이 한글로 끝난 찬 줄 뒤 한글은 붙인다", () => {
    assert.ok(text(make(false)).includes("시장상인회 관계자들로부터"), text(make(false)))
  })
  it("공백을 찍는지 모르는 쪽(표시 없음)·덜 찬 줄은 종전 판정 (근거 없으면 띄움)", () => {
    assert.ok(text(make(undefined)).includes("시장상 인회"), text(make(undefined)))
    assert.ok(!text(make(false, false)).includes("시장상인회"), text(make(false, false)))
  })
})

describe("클러스터 표 칸 글 — 같은 줄 아이템은 공백 아이템·갭으로 잇는다", () => {
  const ci = (text: string, x: number, y: number, w: number, hasSpaceBefore = false): ClusterItem =>
    ({ text, x, y, w, h: 10, fontSize: 10, fontName: "T", hasSpaceBefore })
  it("글꼴·위치 바뀜으로 쪼개진 아이템(지운+다+.)에 공백을 넣지 않는다 (hwp3-sample11 실측 꼴)", () => {
    const items = [
      ci("명령", 50, 700, 20), ci("설명", 250, 700, 20),
      ci("rm", 50, 680, 12), ci("단일", 250, 680, 20), ci("파일을", 275, 680, 30, true), ci("지운", 310, 680, 20, true), ci("다", 330, 680, 10), ci(".", 340, 680, 3),
      ci("cp", 50, 660, 12), ci("파일을", 250, 660, 30), ci("복사", 285, 660, 20, true), ci("한다", 305, 660, 20), ci(".", 325, 660, 3),
      ci("mv", 50, 640, 12), ci("파일", 250, 640, 20), ci("이름을", 275, 640, 30, true), ci("바꾼", 310, 640, 20, true), ci("다", 330, 640, 10), ci(".", 340, 640, 3),
    ]
    const [res] = detectClusterTables(items, 1)
    assert.deepEqual(res.table.cells.map(row => row.map(c => c.text)), [
      ["명령", "설명"], ["rm", "단일 파일을 지운다."], ["cp", "파일을 복사한다."], ["mv", "파일 이름을 바꾼다."],
    ])
  })
})

describe("클러스터 표 칸 글 — 이어지는 행이 어절 가운데서 꺾였으면 붙인다 (SO-SUEOP 틀 표 \"남⏎편이\")", () => {
  const ci = (text: string, x: number, y: number, w: number, hasSpaceBefore = false, spaceAfter?: boolean): ClusterItem =>
    ({ text, x, y, w, h: 10, fontSize: 10, fontName: "T", hasSpaceBefore, spaceAfter })
  const lex = lexOf("남편이 돌아왔다", "남편이 마루에 누웠다")
  // 괘선 없는 2열 표 — 내용 칸의 꺾인 줄은 행 하나로 잡혀 앞 행 칸에 붙는다(후처리 1). wide 면 다른 행이 열 오른끝을 더 밀어 "남" 줄이 덜 찬다
  const make = (sp?: boolean, wide = false) => [
    ci("명령", 50, 700, 20), ci("설명", 250, 700, 20),
    ci("rm", 50, 680, 12), ci("단일", 250, 680, 20), ci("파일을", 275, 680, 30, true), ci("지운", 310, 680, 20, true), ci("다", 330, 680, 10), ci(".", 340, 680, 3),
    ci("cp", 50, 660, 12), ci("새벽에", 250, 660, 30), ci("깨어보니", 285, 660, 40, true), ci("남", 330, 660, 13, true, sp),
    ci("편이", 250, 640, 20), ci("마루에", 275, 640, 30, true), ci("누워", 310, 640, 20, true),
    ci("mv", 50, 620, 12), ci("파일", 250, 620, 20), ci("이름을", 275, 620, 30, true), ci("바꾼다.", 310, 620, wide ? 60 : 33, true),
  ]
  const cell = (items: ClusterItem[]) => detectClusterTables(items, 1, undefined, lex)[0].table.cells[2][1].text
  it("열 오른끝까지 찬 줄이 공백 글리프 없이 끝나면 어절 판정으로 붙인다", () => {
    assert.equal(cell(make()), "새벽에 깨어보니 남편이 마루에 누워")
  })
  it("줄 끝 공백 글리프가 찍혔거나 열 오른끝에 못 미친 줄은 띄운다", () => {
    assert.equal(cell(make(true)), "새벽에 깨어보니 남 편이 마루에 누워")
    assert.equal(cell(make(undefined, true)), "새벽에 깨어보니 남 편이 마루에 누워")
  })
  it("열 왼끝에서 먼 줄(가운데 맞춘 \"부      칙\")은 오른끝에 닿아도 꺾임이 아니다", () => {
    const lines = [
      { text: "칙", left: 319, right: 333, fontSize: 14, firstCharW: 14 },
      { text: "이 규칙은 공포한 날부터 시행한다.", left: 71, right: 250, fontSize: 14, firstCharW: 14 },
    ]
    assert.equal(joinClusterCellLines(lines, { x1: 71, x2: 333 }, lexOf("부칙이 정한다")), "칙 이 규칙은 공포한 날부터 시행한다.")
  })
  it("밑줄이 줄 경계에서 끊기면 붙이지 않는다 (신구조문 대비표 \"…계약의 체\" 와 다른 글상자 \"결\")", () => {
    const line = (text: string, left: number, right: number) => ({ text, left, right, fontSize: 14, firstCharW: 14 })
    const lex = lexOf("계약의 체결을 약정한다")
    assert.equal(joinClusterCellLines([line("<u>라. 조건부지분전환계약의 체</u>", 331, 509), line("결", 349, 363)], { x1: 317, x2: 509 }, lex),
      "<u>라. 조건부지분전환계약의 체</u> 결")
    assert.equal(joinClusterCellLines([line("<u>라. 조건부지분전환계약의 체</u>", 331, 509), line("<u>결</u>", 349, 363)], { x1: 317, x2: 509 }, lex),
      "<u>라. 조건부지분전환계약의 체</u><u>결</u>")
  })
})

describe("joinPageBreakWraps — 쪽 끝 문단이 다음 쪽 첫 문단으로 꺾여 넘어감", () => {
  /** 쪽 끝 문단(끝줄 기하 기록)·다음 쪽 첫 문단 */
  function pages(lastLineRight: number, nextText: string): IRBlock[] {
    const a: IRBlock = { type: "paragraph", text: "모습을 보여준다. 아이", pageNumber: 1, bbox: { page: 1, x: 72, y: 80, width: 458, height: 30 }, style: { fontSize: 10 } }
    const other: IRBlock = { type: "paragraph", text: "앞 문단", pageNumber: 1, bbox: { page: 1, x: 72, y: 300, width: 458, height: 10 }, style: { fontSize: 10 } }
    PARA_LAST_LINE.set(a.bbox!, { right: lastLineRight, width: lastLineRight - 72, fontSize: 10 })
    const b: IRBlock = { type: "paragraph", text: nextText, pageNumber: 2, bbox: { page: 2, x: 72, y: 700, width: 300, height: 10 }, style: { fontSize: 10 } }
    return [other, a, b]
  }
  it("끝줄이 본문 오른끝까지 찼고 다음 쪽이 이어지는 글이면 한 문단 (어절 중간은 붙임)", () => {
    const blocks = pages(530, "들은 인공지능을 미래의 동반자로 그려냈다.")
    joinPageBreakWraps(blocks)
    assert.equal(blocks.length, 2)
    assert.equal(blocks[1].text, "모습을 보여준다. 아이들은 인공지능을 미래의 동반자로 그려냈다.")
  })
  it("앞 쪽 끝줄 끝에 공백 글리프가 찍혔으면 어휘·형태 규칙이 붙여도 띄운다 (markTrailingSpaceGlyphs)", () => {
    const blocks = pages(530, "들은 인공지능을 미래의 동반자로 그려냈다.")
    PARA_LAST_LINE.set(blocks[1].bbox!, { right: 530, width: 458, fontSize: 10, spaceAfter: true })
    joinPageBreakWraps(blocks)
    assert.equal(blocks.length, 2)
    assert.equal(blocks[1].text, "모습을 보여준다. 아이 들은 인공지능을 미래의 동반자로 그려냈다.")
  })
  it("끝줄이 안 찼거나 다음 쪽이 새 항목이면 두 문단 그대로", () => {
    const short = pages(300, "들은 인공지능을")
    joinPageBreakWraps(short)
    assert.equal(short.length, 3)
    const item = pages(530, "○ 다음 항목")
    joinPageBreakWraps(item)
    assert.equal(item.length, 3)
  })
  it("목차 줄·글자 크기가 다른 블록·항목 기호로 여는 블록은 잇지 않는다 (코퍼스 쪽 넘김 오결합)", () => {
    // 목차: 앞 쪽 끝줄이 쪽 번호로 끝남
    const toc = pages(530, "2.3.1. 회의록 작성대상 \t 8")
    toc[1].text = "2.3. 회의록의 구성 \t 7"
    joinPageBreakWraps(toc)
    assert.equal(toc.length, 3)
    const slide = pages(530, "벽#2·문서 장벽")
    slide[1].text = "PART 02·공무원업무의벽\t13/39"
    joinPageBreakWraps(slide)
    assert.equal(slide.length, 3)
    // 다음 쪽 첫 블록 글자 크기가 1pt 라도 다르고 짧은 제목꼴이면 제목·캡션 (15 → 16)
    const bigger = pages(530, "세부 행사 일정")
    bigger[2].style = { fontSize: 11 }
    joinPageBreakWraps(bigger)
    assert.equal(bigger.length, 3)
    // 항목 기호: 사용자 정의 영역 글머리(U+F000)·ㅇ·꺾쇠 제목·사각 기호 (eval-perf-2025 9쪽 "415건 최종 회신 ⏎  민생 안정과…")
    for (const head of ["\uF000 민생 안정과 경제 성장을 지원하는 법제 구축", "ㅇ 진출기업 세무안정", "< 2022년도 과제추진 계획 >", "[1] 공문서 작성 일반원칙", "〔서식 4-1〕가격입찰서", "▮ 2029년", "❐ 약 ․ 특용작물"]) {
      const bs = pages(530, head)
      joinPageBreakWraps(bs)
      assert.equal(bs.length, 3, head)
    }
  })
  it("크기가 1pt 달라도 긴 본문·문장으로 끝나는 블록은 잇는다 — 쪽마다 반올림 크기가 흔들리는 문서 (HWPX 원문 같은 문단)", () => {
    const long = pages(530, "들은 인공지능을 미래의 동반자로 그려냈으며 다음 세대의 일상을 바꾸어 나갈 것으로 기대를 모으고 있다는 평가가 이어졌다")
    long[2].style = { fontSize: 11 }
    joinPageBreakWraps(long)
    assert.equal(long.length, 2)
    const sentence = pages(530, "들은 발송되지 않습니다.")
    sentence[2].style = { fontSize: 11 }
    joinPageBreakWraps(sentence)
    assert.equal(sentence.length, 2)
  })
  it("앞 쪽 문단이 문장으로 끝나면 잇지 않는다 — HWPX 쌍 대조에서 이 이음 26곳 중 20곳이 원문 문단 경계", () => {
    for (const tail of ["상담사들을 격려했다.", "전했다.”", "요청할 예정입니까?"]) {
      const bs = pages(530, "현수엽 제1차관은 이어서 말했다")
      bs[1].text = "모습을 보여준다. " + tail
      joinPageBreakWraps(bs)
      assert.equal(bs.length, 3, tail)
    }
  })
  it("문장 끝이어도 다음 쪽 첫 줄이 왼끝에서 시작하면 잇고, 들여 시작하면 끊는다 (HWPX 쌍: 왼끝 4곳 중 같은 문단 3, 들여씀 20곳 중 경계 19)", () => {
    const flush = pages(530, "따라서 mkswap을 부주의하게 사용하면 중요한 파일을 잃는다")
    flush[1].text = "모습을 보여준다. 판별해 주지 않기 때문이다."
    PARA_FIRST_LEFT.set(flush[2].bbox!, 72)
    joinPageBreakWraps(flush)
    assert.equal(flush.length, 2)
    const indent = pages(530, "현수엽 제1차관은 이어서 말했다")
    indent[1].text = "모습을 보여준다. 상담사들을 격려했다."
    PARA_FIRST_LEFT.set(indent[2].bbox!, 82)
    joinPageBreakWraps(indent)
    assert.equal(indent.length, 3)
  })
  it("용어·설명 행(짧은 머리 + 탭)과 점 조항 번호(.13)는 새 항목, 앞 문단에 같은 사각 기호가 있으면 문장 속 나열로 잇는다", () => {
    for (const head of ["N\t- 앞쪽에서 입력했었던 문자의 다음 앞 단어를 검색", ".13 사용되는 무선주파수 및 유지되는 당직을 포함하여"]) {
      const bs = pages(530, head)
      joinPageBreakWraps(bs)
      assert.equal(bs.length, 3, head)
    }
    const inline = pages(530, "▲빈곤선 설정 및 연관 빈곤율 추정 ▲국가별 빈곤선 비교")
    inline[1].text = "금번 연수의 주요 내용은 ▲ 가계조사 자료를 활용한 복지지표 구축"
    joinPageBreakWraps(inline)
    assert.equal(inline.length, 2)
  })
  it("탭으로 칸을 나눈 행 다음 쪽 첫 줄이 짧은 제목꼴이면 끊고, 탭 뒤 문장이 이어지면 잇는다", () => {
    const row = pages(530, "반수체 수명 주기")
    row[1].text = "‘상록수’의 별도 정의\t일 년 내내 푸른 잎을 가짐"
    joinPageBreakWraps(row)
    assert.equal(row.length, 3)
    const prose = pages(530, "무엇인가?")
    prose[1].text = "Server 의 crash로 인해서\tclinet에 hang이 걸리지 않도록 지정하는 option은"
    joinPageBreakWraps(prose)
    assert.equal(prose.length, 2)
    const clause = pages(530, "가정한다;")
    clause[1].text = ".2.3\t손상을 입은 후 선박이 경사된 현측의 구명뗏목은 하강 준비로 스윙 아웃되었다 고"
    joinPageBreakWraps(clause)
    assert.equal(clause.length, 2)
  })
  it("쪽별 사영은 이은 문단을 쪽 경계에서 다시 가른다 — 뒤 쪽 글이 앞 쪽에 실리지 않게 (#136)", () => {
    const blocks = pages(530, "들은 인공지능을 미래의 동반자로 그려냈다.\n다음 문단도 같은 쪽이다.")
    joinPageBreakWraps(blocks)
    const split = splitPageBreakWraps(blocks)
    assert.deepEqual(split.map(b => [b.pageNumber, b.text]), [
      [1, "앞 문단"], [1, "모습을 보여준다. 아이"], [2, "들은 인공지능을 미래의 동반자로 그려냈다.\n다음 문단도 같은 쪽이다."],
    ])
    // 문서 블록은 이은 그대로
    assert.equal(blocks.length, 2)
  })
  it("세 쪽에 걸친 문단도 쪽마다 가른다", () => {
    const fs = { fontSize: 10 }
    const mk = (page: number, text: string, y: number): IRBlock => ({ type: "paragraph", text, pageNumber: page, bbox: { page, x: 72, y, width: 458, height: 10 }, style: fs })
    const a = mk(1, "첫 쪽 끝 문장이 이어", 80), b = mk(2, "지고 둘째 쪽을 다 채운 뒤 또", 80), c = mk(3, "셋째 쪽으로 넘어간다.", 700)
    PARA_LAST_LINE.set(a.bbox!, { right: 530, width: 458, fontSize: 10 })
    PARA_LAST_LINE.set(b.bbox!, { right: 530, width: 458, fontSize: 10 })
    const blocks = [a, b, c]
    joinPageBreakWraps(blocks)
    assert.equal(blocks.length, 1)
    assert.deepEqual(splitPageBreakWraps(blocks).map(x => [x.pageNumber, x.text]), [
      [1, "첫 쪽 끝 문장이 이어"], [2, "지고 둘째 쪽을 다 채운 뒤 또"], [3, "셋째 쪽으로 넘어간다."],
    ])
  })
  it("쪽별 사영은 부모와 다른 쪽의 하위 항목을 그 쪽에 싣는다 — 쪽 끝 목록 항목 아래로 중첩된 다음 쪽 항목이 앞 쪽에 실리지 않게", () => {
    const item = (text: string, pageNumber: number, children?: IRBlock[]): IRBlock => ({ type: "list", listType: "unordered", text, pageNumber, ...(children ? { children } : {}) })
    const same = item("같은 쪽 항목", 1, [item("같은 쪽 하위 항목", 1)])
    // "나. 이 중 한 명" 은 맨 위 목록 항목으로 내면 균등배분 접기에 걸려 띄어쓰기를 잃는다 — 꺼낸 뒤에도 하위 항목 꼴 그대로여야 한다
    const last = item("12. 앞 쪽 끝 항목", 1, [item("② 앞 쪽 하위 항목", 1), item("나. 이 중 한 명", 2), item("③ 다음 쪽 항목", 2), item("④ 셋째 쪽 항목", 3)])
    const blocks = [same, last, { type: "paragraph", text: "셋째 쪽 문단", pageNumber: 3 } as IRBlock]
    const split = splitPageBreakWraps(blocks)
    assert.deepEqual(split.map(b => [b.pageNumber, (b.children ?? []).map(c => c.text)]), [
      [1, ["같은 쪽 하위 항목"]], [1, ["② 앞 쪽 하위 항목"]], [2, ["나. 이 중 한 명", "③ 다음 쪽 항목"]], [3, ["④ 셋째 쪽 항목"]], [3, []],
    ])
    const pages = blocksToPages(split)!.map(p => p.markdown)
    assert.deepEqual(pages, ["- 같은 쪽 항목\n  - 같은 쪽 하위 항목\n- 12\\. 앞 쪽 끝 항목\n  - ② 앞 쪽 하위 항목", "- 나. 이 중 한 명\n- ③ 다음 쪽 항목", "- ④ 셋째 쪽 항목\n\n셋째 쪽 문단"])
    // 꺼낸 줄은 문서 마크다운의 그 줄에서 들여쓰기만 뺀 것이다
    const doc = blocksToMarkdown(blocks).split("\n").map(l => l.trimStart())
    for (const l of pages.slice(1).join("\n").split("\n")) assert.ok(doc.includes(l), l)
    // 꺼낼 것이 없는 블록은 그 객체 그대로, 문서 블록은 손대지 않는다
    assert.equal(split[0], same)
    assert.equal(last.children?.length, 4)
  })
  it("쪽 넘김으로 가른 목록 항목의 뒤 쪽 조각은 그 쪽 하위 항목보다 앞에 온다", () => {
    const mk = (page: number, text: string, y: number): IRBlock => ({ type: "paragraph", text, pageNumber: page, bbox: { page, x: 72, y, width: 458, height: 10 }, style: { fontSize: 10 } })
    const a = mk(1, "2. 첫 쪽 끝 항목의 글이 이어", 80), blocks = [a, mk(2, "지고 둘째 쪽에서 끝난다.", 700)]
    PARA_LAST_LINE.set(a.bbox!, { right: 530, width: 458, fontSize: 10 })
    joinPageBreakWraps(blocks)
    assert.equal(blocks.length, 1)
    const item: IRBlock = { ...blocks[0], type: "list", listType: "ordered", children: [{ type: "list", listType: "unordered", text: "③ 둘째 쪽 항목", pageNumber: 2 }] }
    assert.deepEqual(blocksToPages(splitPageBreakWraps([item]))!.map(p => p.markdown), ["2. 첫 쪽 끝 항목의 글이 이어", "지고 둘째 쪽에서 끝난다.\n\n- ③ 둘째 쪽 항목"])
  })
  it("뒤 쪽 글이 짧아도 그다음 쪽까지 이은 글이 길면 제목으로 보지 않는다", () => {
    const mk = (page: number, text: string, fontSize: number): IRBlock => {
      const b: IRBlock = { type: "paragraph", text, pageNumber: page, bbox: { page, x: 72, y: 80, width: 458, height: 10 }, style: { fontSize } }
      PARA_LAST_LINE.set(b.bbox!, { right: 530, width: 458, fontSize })
      return b
    }
    const third = "셋째 쪽에서도 같은 문단의 글이 마흔 자를 넘도록 길게 이어지고 여기에서 비로소 끝난다."
    const long = [mk(1, "첫 쪽 끝 문장이", 10), mk(2, "둘째 쪽으로 넘어가", 11), mk(3, third, 11)]
    joinPageBreakWraps(long)
    assert.deepEqual(long.map(b => b.text), [`첫 쪽 끝 문장이 둘째 쪽으로 넘어가 ${third}`])
    // 이어지는 쪽이 없으면 글자 크기가 다른 짧은 글은 제목이다
    const title = [mk(1, "첫 쪽 끝 문장이", 10), mk(2, "둘째 쪽으로 넘어가", 11)]
    joinPageBreakWraps(title)
    assert.equal(title.length, 2)
  })
  it("이음자가 바뀐 자리부터는 가르지 않는다", () => {
    const mk = (page: number, text: string): IRBlock => {
      const b: IRBlock = { type: "paragraph", text, pageNumber: page, bbox: { page, x: 72, y: 80, width: 458, height: 10 }, style: { fontSize: 10 } }
      PARA_LAST_LINE.set(b.bbox!, { right: 530, width: 458, fontSize: 10 })
      return b
    }
    const blocks = [mk(1, "첫 쪽 문장이"), mk(2, "둘째 쪽을 지나"), mk(3, "셋째 쪽에 닿는다")]
    joinPageBreakWraps(blocks)
    assert.equal(blocks[0].text, "첫 쪽 문장이 둘째 쪽을 지나 셋째 쪽에 닿는다")
    blocks[0].text = blocks[0].text!.replace("문장이 둘째", "문장이\n둘째")
    assert.deepEqual(splitPageBreakWraps(blocks).map(b => [b.pageNumber, b.text]), [[1, "첫 쪽 문장이"], [2, "둘째 쪽을 지나 셋째 쪽에 닿는다"]])
  })
  it("쪽 3,000개가 모두 이어져도 글이 쪽 수의 제곱으로 쌓이지 않는다", () => {
    const pages = Array.from({ length: 3000 }, (_, i): IRBlock => ({
      type: "paragraph", text: `${i} ${"본문이 쪽 끝까지 이어지는 글 ".repeat(50)}끝`, pageNumber: i + 1, bbox: { page: i + 1, x: 72, y: 80, width: 458, height: 600 }, style: { fontSize: 10 },
    }))
    for (const b of pages) PARA_LAST_LINE.set(b.bbox!, { right: 530, width: 458, fontSize: 10 })
    const texts = pages.map(b => b.text!), blocks = [...pages]
    const start = performance.now()
    joinPageBreakWraps(blocks)
    const split = splitPageBreakWraps(blocks)
    const ms = performance.now() - start
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0].text!.length, texts.reduce((n, t) => n + t.length, 0) + texts.length - 1)
    assert.deepEqual(split.map(b => [b.pageNumber, b.text]), texts.map((t, i) => [i + 1, t]))
    // 종전에는 쪽마다 앞뒤 글 전체를 복사해 두어 수 초와 수 GB 가 들었다
    assert.ok(ms < budget(700), `${Math.round(ms)}ms`)
  })
  it("이음 뒤 글이 앞부분에서 바뀌었으면 가르지 않는다 (잘못 가르느니 종전대로)", () => {
    const blocks = pages(530, "들은 인공지능을")
    joinPageBreakWraps(blocks)
    blocks[1] = { ...blocks[1], text: "(주) " + blocks[1].text }
    assert.deepEqual(splitPageBreakWraps(blocks).map(x => x.pageNumber), [1, 1])
  })
})

it("keeps an uncertain Latin line-end hyphen boundary unless the intact compound occurs in the document", () => {
  assert.equal(wrapJoiner("an inter-", "national agreement"), " ")
  assert.equal(wrapJoiner("a well-", "known example", lexOf("one well-known example")), "")
  assert.equal(wrapJoiner("생산-", "가공 단계"), "")
  assert.equal(wrapJoiner("ISO-", "9001 인증"), "")
})

it("preserves hyphenated terms embedded in Korean prose", () => {
  assert.equal(wrapJoiner("안전 규격의 fire-", "resistant 용어"), "")
  assert.equal(wrapJoiner("해상도 (high-", "definition television)"), "")
})

describe("bodyLineJoins — 줄 둘뿐인 묶음의 넓은 줄 간격", () => {
  // 11pt 본문, 줄 간격 28pt(255%) — 묶음 안에 견줄 다른 줄쌍이 없다
  const two = [
    { text: "可通过书面协议延长", left: 72, right: 516, y: 600, fontSize: 11 },
    { text: "合同期限。若无相关书面延长协议，", left: 72, right: 300, y: 572, fontSize: 11 },
  ]
  it("쪽 줄 흐름의 본문 간격이 같으면 꺾임으로 잇는다", () => {
    const lex = new WrapLexicon()
    for (let k = 0; k < 6; k++) lex.addPitch(11, 28)
    assert.notEqual(bodyLineJoins(two, lex)[0], "\n")
  })
  it("근거가 없으면 종전대로 2em 넘는 간격은 문단 경계", () => {
    assert.equal(bodyLineJoins(two)[0], "\n")
  })
})

describe("wrapJoiner — 조문 인용 꺾임 (행정업무운영 편람 부칙 칸)", () => {
  it("줄 끝 홀로 선 \"제\" 는 다음 줄 조문 번호와 한 어절이다", () => {
    assert.equal(wrapJoiner("협업 촉진에 관한 규정」 제", "41조제1항”을"), "")
  })
  it("인용 사이 꺾임은 문서가 줄 안에서 쓴 표기를 따른다", () => {
    const joined = lexOf("제9조제9항제6호 중 다음과 같이", "영 제13조제4항에 따른 사항")
    assert.equal(wrapJoiner("관한 규정」 제42조", "제1항”으로 한다.", joined), "")
    const spaced = lexOf("법 제3조 제1항에 따라 다음과", "같은 법 제5조 제2항 및 제3항")
    assert.equal(wrapJoiner("관한 규정」 제42조", "제1항”으로 한다.", spaced), " ")
    // 단위마다 따로 — 조·항은 붙이고 항·호는 띄운 문서(퇴직공직자 취업심사 보도자료 "제17조제2항 제8호")
    const mixed = lexOf("공직자윤리법 제17조제2항 제8호에 따른", "같은 법 제17조제2항 제7호 및")
    assert.equal(wrapJoiner("공직자윤리법 제17조제2항", "제5호, 제8호", mixed), " ")
    assert.equal(wrapJoiner("공직자윤리법 제17조", "제2항 제8호", mixed), "")
  })
  it("인용으로 끝난 줄 뒤 하위 단위는 새 항목이 아니다 — 새 조 머리는 그대로 항목", () => {
    assert.equal(startsNewItem("관한 규정」 제42조", "제1항”으로 한다."), false)
    assert.equal(startsNewItem("공포한 날부터 시행한다.", "제2조(다른 법령의 개정)"), true)
  })
})

describe("joinPageBreakWraps — 중·일문 매단 문장부호", () => {
  it("줄 끝 문장부호를 판 밖으로 매단 중문은 1em 짧은 끝줄도 꽉 찬 줄이다 (중문 계약서 \"…规定款项的银\" ⏎ \"行账号如下…\")", () => {
    const mk = (text: string, page: number, x: number, w: number): IRBlock => ({ type: "paragraph", text, pageNumber: page, bbox: { page, x, y: 100, width: w, height: 10 }, style: { fontSize: 11 } })
    const hung = mk("出版社应在发行前向著作权人发送译本的封面设计，", 1, 72, 462) // 매단 "，" 까지 534
    const a = mk("第五条（版税的支付方法）出版社向著作权人支付上述第二条、第三条、第四条规定款项的银", 1, 72, 451)
    PARA_LAST_LINE.set(a.bbox!, { right: 523, width: 451, fontSize: 11 })
    const b = mk("行账号如下，或日后向著作权人书面告知出版社的指定账号进行支付。", 2, 72, 300)
    const blocks = [hung, a, b]
    joinPageBreakWraps(blocks)
    assert.equal(blocks.length, 2)
    assert.ok(blocks[1].text!.includes("的银行账号如下"), blocks[1].text)
  })
})

describe("joinPageBreakWraps — 사이에 낀 쪽 바닥 각주", () => {
  it("앞 쪽 끝 문단과 다음 쪽 첫 문단 사이 각주(작은 글자·번호로 엶)는 건너뛰어 잇고 각주는 뒤에 남긴다 (일문 계약서)", () => {
    const a: IRBlock = { type: "paragraph", text: "なお、出版物の具体的な仕様については別途規定するものと", pageNumber: 1, bbox: { page: 1, x: 57, y: 217, width: 481, height: 132 }, style: { fontSize: 10 } }
    PARA_LAST_LINE.set(a.bbox!, { right: 538, width: 481, fontSize: 10 })
    const note: IRBlock = { type: "paragraph", text: "1 この契約書のモデルは、韓国出版社の間で有用である。", pageNumber: 1, bbox: { page: 1, x: 57, y: 65, width: 482, height: 129 }, style: { fontSize: 9 } }
    const b: IRBlock = { type: "paragraph", text: "する。", pageNumber: 2, bbox: { page: 2, x: 68, y: 757, width: 30, height: 10 }, style: { fontSize: 10 } }
    const blocks = [a, note, b]
    joinPageBreakWraps(blocks)
    assert.equal(blocks.length, 2)
    assert.ok(blocks[0].text!.endsWith("規定するものとする。"), blocks[0].text)
    assert.equal(blocks[1], note)
  })
  it("한글 문단은 한글 어절 가운데서 끊겼을 때만 각주를 건너뛰어 잇는다 (선박 안전 코드 \"…대하여 고속\" ⏎ [58) …] ⏎ \"선 운항지침서에 …\")", () => {
    const lex = lexOf("이 코드의 규정을 적용받는 고속선의 정상운전상태 및")
    const page = (head: string, tail: string): IRBlock[] => {
      const a: IRBlock = { type: "paragraph", text: head, pageNumber: 1, bbox: { page: 1, x: 57, y: 64, width: 481, height: 50 }, style: { fontSize: 12 } }
      PARA_LAST_LINE.set(a.bbox!, { right: 538, width: 481, fontSize: 12 })
      const note: IRBlock = { type: "paragraph", text: "58) 제19장 부속서 3의 2.3.2 참조", pageNumber: 1, bbox: { page: 1, x: 57, y: 29, width: 207, height: 11 }, style: { fontSize: 11 } }
      const b: IRBlock = { type: "paragraph", text: tail, pageNumber: 2, bbox: { page: 2, x: 57, y: 774, width: 339, height: 12 }, style: { fontSize: 12 } }
      return [a, note, b]
    }
    const joined = page("동 시험의 목적은 다음의 사항에 대하여 고속", "선 운항지침서에 포함되어야 하는 정보를 결정하기 위함이다.")
    joinPageBreakWraps(joined, lex)
    assert.equal(joined.length, 2)
    assert.ok(joined[0].text!.endsWith("고속선 운항지침서에 포함되어야 하는 정보를 결정하기 위함이다."), joined[0].text)
    // 다음 쪽이 항목 머리("(ⅲ) …")로 열면 각주를 건너뛰지 않는다 — 앞 쪽 끝 "…평가" 는 문장 끝 표지가 없어도 문단 끝이다
    const item = page("민관합동평가단을 통해 성장전략, 혁신역량 등 평가", "(ⅲ) 관련 분야 관계부처가 참여하여 공동 선정")
    joinPageBreakWraps(item, lex)
    assert.equal(item.length, 3)
  })
})

describe("wrapJoiner: 법령 붙여 쓰기 사전", () => {
  it("문서 안 증거가 없는 명사+명사 꺾임은 사전에 이은 어절이 있으면 붙인다 (\"행정⏎처분을\", \"방송⏎사업자는\")", () => {
    assert.equal(wrapJoiner("위반하면 행정", "처분을 받는다"), "")
    assert.equal(wrapJoiner("지상파 방송", "사업자는 이를"), "")
  })
  it("글자 쌍 띄움 증거(\"행정 처리\"의 \"정|처\")가 있어도 사전에 이은 어절이 있으면 붙인다", () => {
    const lex = lexOf("기관의 행정 처리를 맡는다", "담당 부서가 이를 검토한다")
    assert.equal(lex.evidence("행정", "처분을"), " ")
    assert.equal(wrapJoiner("위반하면 행정", "처분을 받는다", lex), "")
  })
  it("뒤 조각이 한글 덩이 바로 뒤에 괄호 덧말을 달아도 사전으로 붙인다 (\"행정⏎처분(제재)을\")", () => {
    assert.equal(wrapJoiner("위반하면 행정", "처분(제재)을 받는다"), "")
    assert.equal(wrapJoiner("위반하면 행정", "처분·제재를 받는다"), "")
    // 괄호 앞 한글 덩이 다음에 다른 글자가 오면("처분-제재") 종전대로 쓰지 않는다
    assert.equal(wrapJoiner("위반하면 행정", "처분-제재를 받는다"), " ")
  })
  it("앞 조각 끝 한글 덩이 앞이 가운뎃점·영숫자여도 사전으로 붙인다 (\"산업·행정⏎처분\", \"AI행정⏎처분\")", () => {
    assert.equal(wrapJoiner("산업·행정", "처분을 받는다"), "")
    assert.equal(wrapJoiner("이번 AI행정", "처분은"), "")
    // 끝 한글 덩이 앞이 다른 한글이 아닌 글자("~")면 종전대로 쓰지 않는다
    assert.equal(wrapJoiner("이번 ~행정", "처분은"), " ")
  })
  it("뒤 조각의 앞부분만 맞는 사전 낱말로는 붙이지 않는다 (사전의 \"증가가\"가 \"가계대출\" 머리를 먹지 않게)", () => {
    assert.equal(wrapJoiner("전년 대비 증가", "가계대출이 늘었다"), " ")
  })
  it("사전에 없는 꺾임과 칸 글(heads=false)은 종전대로 띄운다", () => {
    assert.equal(wrapJoiner("비만", "치료를 위해"), " ")
    assert.equal(wrapJoiner("행정", "처분", undefined, false), " ")
  })
})

describe("wrapJoiner: 줄 끝 용언 어간 꺾임", () => {
  it("하다·되다 어간 뒤로 넘어온 어미는 붙인다 (\"통과되⏎도록\", \"제시하⏎고\", \"걱정하⏎시지\")", () => {
    assert.equal(wrapJoiner("국회를 통과되", "도록 노력하겠다"), "")
    assert.equal(wrapJoiner("방안을 제시하", "고 있다"), "")
    assert.equal(wrapJoiner("너무 걱정하", "시지 않도록"), "")
  })
  it("-아/-어 뒤 보조 용언 지다는 붙인다 (\"높아⏎지고\", \"많아⏎졌다\")", () => {
    assert.equal(wrapJoiner("필요성도 높아", "지고 있다."), "")
    assert.equal(wrapJoiner("이용자가 많아", "졌다."), "")
  })
  it("어간 꼴이 아닌 줄 끝이나 어미가 아닌 다음 어절은 종전대로 띄운다", () => {
    assert.equal(wrapJoiner("100만원 이하", "기준으로"), " ")
    assert.equal(wrapJoiner("아시아", "지역의"), " ")
  })
})

describe("wrapJoiner: 연결 어미·조사로 끝난 줄 끝 어절", () => {
  it("-하고·-하여·-으로 로 끝난 어절 뒤 새 어절은 띄운다 (\"…마련하고⏎민간병원까지\", \"…기관으로⏎자리매김하도록\")", () => {
    const lex = lexOf("마련하고민간병원까지 함께 간다")
    assert.equal(wrapJoiner("대책을 마련하고", "민간병원까지 넓힌다", lex), " ")
    assert.equal(wrapJoiner("핵심 기관으로", "자리매김하도록 돕는다"), " ")
  })
  it("갈린 조사(\"으로⏎서\")와 -여 뒤 보조 용언 지다(\"취하여⏎진다면\")는 그대로 붙인다", () => {
    // 이 규칙이 막지 않으니 문서 어휘 증거대로 붙는다
    assert.equal(wrapJoiner("대표 기관으로", "서 역할을", lexOf("이 기관으로서 역할을 한다")), "")
    assert.equal(wrapJoiner("조치가 취하여", "진다면 좋겠다", lexOf("조치가 취하여진다면 좋겠다")), "")
  })
})

describe("wrapJoiner: 줄 끝 공백 없음(unspaced)은 근거 없는 자리에서만", () => {
  it("근거 없는 한글 꺾임은 붙인다 (\"시장상⏎인회\")", () => {
    assert.equal(wrapJoiner("서귀포시, 시장상", "인회 관계자들로부터", undefined, true, true), "")
    assert.equal(wrapJoiner("서귀포시, 시장상", "인회 관계자들로부터"), " ")
  })
  it("형태 근거·홀로 서는 음절·어절 끝 어미는 띄운다 (\"반성이⏎\", \"및⏎\", \"하도록⏎\", \"하면서도⏎\")", () => {
    assert.equal(wrapJoiner("검찰의 반성이", "선행되어야 한다", undefined, true, true), " ")
    assert.equal(wrapJoiner("홈페이지 및", "국가통계포털을", undefined, true, true), " ")
    assert.equal(wrapJoiner("자리매김하도록", "최선을 다하겠다", undefined, true, true), " ")
    assert.equal(wrapJoiner("생활하면서도", "본국의 가족을", undefined, true, true), " ")
  })
})
