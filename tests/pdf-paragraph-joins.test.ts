import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { bodyLineJoins, startsNewItem, type WrapLine } from "../src/pdf/line-wrap.js"
import { extractPageBlocksFallback } from "../src/pdf/page-blocks.js"
import { lineSizes, type NormItem } from "../src/pdf/text-line.js"

const line = (text: string, left: number, right: number, y: number, fontSize = 10, more: Partial<WrapLine> = {}): WrapLine =>
  ({ text, left, right, y, fontSize, ...more })
/** 묶음 오른끝(530)까지 찬 앞 줄과 바로 아래 줄: 두 줄 사이 이음자 */
const pair = (a: string, b: string): string => bodyLineJoins([line(a, 72, 530, 700), line(b, 72, 400, 684)])[0]
const joined = (a: string, b: string) => assert.notEqual(pair(a, b), "\n", `${a} | ${b}`)
const apart = (a: string, b: string) => assert.equal(pair(a, b), "\n", `${a} | ${b}`)

describe("줄 머리 기호: 새 항목인가", () => {
  it("자모 ㅇ·별표·￭·◈·〇 로 여는 줄은 새 항목이다", () => {
    for (const head of ["ㅇ 이에 따라", "ㅇ(참여 확대) 공모", "ㅇ누리집 안내", "* 잠정치", "*잠정치 기준", "** 전년 같은 달", "**전년", "￭ 단위 과제", "◈ 현장 점검", "〇 이어"])
      assert.equal(startsNewItem("앞 문단의 끝", head), true, head)
  })

  it("괄호 친 한글 번호·마름모·세모와 뒤를 띄운 영문 o 로 여는 줄도 새 항목이다", () => {
    for (const head of ["㈎ 신청 자격", "㉮ 신청 자격", "❖ 사전 절차", "‣ 접수 방법", "▸접수 방법", "🙔 준비물", "o 접수 기간", "o AI 상담", "⇒ 누리집에서 접수", "⇨ 전화로 상담"])
      assert.equal(startsNewItem("앞 문단의 끝", head), true, head)
    for (const head of ["㈜가온산업과 함께", "o and x", "on site"])
      assert.equal(startsNewItem("협약을 맺은", head), false, head)
  })

  it("별표로 시작해도 변수 이름·확장자·식과 별표뿐인 줄은 항목이 아니다", () => {
    for (const head of ["*_filled 열은 채운 값", "*.hwpx 파일", "*12개월= 연간 금액", "***", "* "])
      assert.equal(startsNewItem("월 급여", head), false, head)
    assert.equal(startsNewItem("앞 문단의 끝", "*119신고: 전화·문자"), true)
  })

  it("겹쳐 쓴 기호와 길게 이어진 별표는 가린 이름이라 항목이 아니다", () => {
    for (const head of ["ㅇㅇ구청장은", "○○구청장은", "□□출판 회사는", "◇◇마을 주민", "〇〇〇 위원", "****** 번지"])
      assert.equal(startsNewItem("협약을 맺은", head), false, head)
  })

  it("두 글자 괄호는 뒤를 띄운 이름표만 항목이고 바로 이어 쓴 것은 앞 낱말의 덧말이다", () => {
    assert.equal(startsNewItem("지원 사업으로 분리", "(개선) 통합 사업으로 운영"), true)
    assert.equal(startsNewItem("줄거리를 읽는다", "(중략)"), true)
    assert.equal(startsNewItem("담당자는 상위 보조", "(보좌)기관의 검토를 받는다"), false)
    assert.equal(startsNewItem("접수 끝", "(10) 제출 서류"), true)
  })
})

describe("선이나 기입 자리로 된 줄", () => {
  it("한 가지 선 문자가 서른 자 이어진 줄은 앞뒤 줄과 한 문단이 아니다", () => {
    for (const mark of ["━", "=", "-", "#"]) {
      apart("명령은 아래 표에 적은 차례대로 하나씩 실행한다 그리고", mark.repeat(30))
      apart(mark.repeat(30), "실행이 끝나면 결과를 확인한다")
    }
    // 신구조문대비표의 짧은 줄표는 앞 줄에서 이어지는 글이다
    joined("2. 가온시민회관------------", "-".repeat(20))
    // 잘라 내는 선이 용지 폭을 넘어 다음 줄로 꺾인 것
    joined("-".repeat(59), "-".repeat(14))
  })

  it("점이나 밑줄뿐인 줄 밑의 괄호 글은 그 자리의 설명이다", () => {
    apart(".".repeat(60), "(발급 기관의 인장 또는 도장)")
    apart("_".repeat(40), "(신청인 서명)")
    joined("선박의 이름 ".concat(".".repeat(40)), ".".repeat(20))
    joined("발급 기관은 증서에 인장을 찍거나 도장을 찍는다", "(발급 기관의 인장 또는 도장)을 받는다")
  })
})

describe("찬 줄 뒤 번호 꼴로 여는 줄: 문장 가운데서 꺾인 것인가", () => {
  it("쉼표·화살표 뒤 동그라미 번호는 이어진 나열이고, 문장이 끝났거나 쉼표가 없으면 새 항목이다", () => {
    joined("신청은 ① 누리집 접수 또는 방문 접수,", "② 서류 검토, ③ 결과 통보 차례로 한다")
    joined("업무 관리 화면에서 새 문서 작성 및 등록 →", "⑤ 참조할 문서를 선택하여 연결한다")
    apart("① 신청서는 접수 기간 안에 담당 부서로 낸다.", "② 접수한 서류는 돌려주지 않는다")
    apart("① 주민등록등본과 자격을 증명하는 서류 각 한 부", "② 최근 석 달 안에 찍은 사진")
  })

  it("바로 이어 쓴 한 글자 괄호와 두 글자 이름표는 앞 문장에 이어진다", () => {
    joined("이번 행사는 가온시와 가온시 숲해설가 모임,", "(사)한여울숲학교가 함께 준비했다")
    apart("이번 행사에서 준비한 체험 활동은 다음과 같다", "(가) 숲길 걷기")
    joined("국제 해운사가 함께 쓰기로 한 친환경 연료 /", "(예시) 재생 합성 경유")
    apart("국제 해운사가 친환경 연료를 함께 쓰기로 했다.", "(예시) 재생 합성 경유")
  })

  it("묶음에 두 글자 이름표로 여는 줄이 이미 있으면 다음 이름표도 새 항목이다", () => {
    const at = (first: string) => bodyLineJoins([line(first, 72, 530, 700), line("(개선) 누리집에서 이체 한도를 바꾼다", 72, 400, 684)])[0]
    assert.equal(at("(현행) 지점을 찾아가 신청서를 내야 이체 한도를 바꾸는 방식"), "\n")
    assert.equal(at("- (현행) 지점을 찾아가 신청서를 내야 이체 한도를 바꾸는 방식"), "\n")
    assert.notEqual(at("현행은 지점을 찾아가 신청서를 내야 이체 한도를 바꾸는 방식 ➡"), "\n")
  })

  it("\"다.\" 로 여는 줄은 앞에 \"나.\" 항목이 있고 앞 글이 용언 줄기가 아닐 때만 새 항목이다", () => {
    const at = (above: string, a: string) => bodyLineJoins([line(above, 72, 300, 716), line(a, 72, 530, 700), line("다. 비상 방송 설비", 72, 300, 684)])[1]
    assert.equal(at("나. 대피로 표시", "승강기와 계단처럼 사람이 드나드는 모든 자리와 회의실"), "\n")
    assert.notEqual(at("나. 대피로 표시", "승강기와 계단처럼 사람이 드나드는 자리에 모두 설치한"), "\n")
    assert.notEqual(at("대피로 표시", "승강기와 계단처럼 사람이 드나드는 모든 자리와 회의실"), "\n")
  })

  it("조문 인용으로 여는 줄은 이어진 문장이고 조·장 제목은 새 항목이다", () => {
    joined("신청한 사람의 자격과 접수 방법은 이 규정", "제4조(적용 범위)에 따라 정한다")
    joined("보조금을 돌려받는 기준과 절차에는 같은 법", "제12조제2항 단서를 적용한다")
    joined("보조금 관리와 관련한 세부 사항은 이 지침", "제3장에서 따로 정한다")
    joined("위원의 임기와 제척 사유는 이 조례 제4조,", "제5조 및 제7조에 적은 바에 따른다")
    apart("보조금 관리와 관련한 세부 사항은 이 지침", "제3장 보조금의 교부")
    apart("보조금을 돌려받는 기준과 절차에는 같은 법", "제4조(적용 범위) 이 지침은")
  })
})

describe("찬 줄 뒤 소제목", () => {
  it("줄 전체가 괄호 한 쌍에 든 줄은 잇지 않고, 개정 연혁과 배점은 잇는다", () => {
    for (const title of ["< 발주자별 건설 계약액 >", "[공사 실적 부문]", "【 단계별 주요 내용 】", "〈지역별 승인 현황〉"])
      apart("지난해 같은 기간보다 부동산업 등에서 증가", title)
    joined("위원은 한 차례만 연임할 수 있으며 그 임기는 두 해로 한다", "<개정 2008. 9. 8>")
    joined("위원은 한 차례만 연임할 수 있으며 그 임기는 두 해로 한다.", "<변경 2012. 12. 7., 2017. 10. 24.>")
    joined("제63조(가온기금 보증 운용 특례) 삭제", "<2000. 3. 2.>")
    apart("지난해 같은 기간보다 부동산업 등에서 증가", "<2024년 발주자별 계약액>")
    apart("지난해 같은 기간보다 부동산업 등에서 증가", "<2024. 1분기 실적>")
    for (const title of ["<변경 전>", "<변경 후>", "<변경 사항>", "<변경 1안>", "<변경 1차>", "<변경 2024년 지원 기준>", "<2024. 12. 31.>", "<2024.>", "<2024. 3.>"])
      apart("지난해 같은 기간보다 부동산업 등에서 증가", title)
    for (const title of ["<변경 2> 지원 한도", "<변경 2024. 3. 5.> 지원 한도", "<2024. 3. 5.> 가온시 보도자료", "<2024. 12. 31.>"])
      apart("마지막 글자에서 한 글자 띄우고 끝 표시를 한다.", title)
    apart("보관 기간이 지난 자료는 별도 통지 없이 자동으로 삭제", "<2024. 12. 31.>")
    apart("제3조(보관 기간)에 따라 보관 기간이 지난 신청 서류(사본 포함) 삭제", "<2024. 12. 31.>")
    joined("제5조(보증(특례 포함) 운용에 관한 사항과 그 밖의 특례) 삭제", "<2000. 3. 2.>")
    joined("다음 가운데 두 함수의 그래프가 만나는 점의 수를 구하면", "[3점]")
    joined("전시는 가온문화재단이 지난해 새로 마련한 전시관", "<한여울>과 별관에서 함께 열린다")
  })

  it("문장이 끝난 줄 뒤에서는 뒤에 글이 더 있어도 괄호 이름표가 새 문단이다", () => {
    apart("마지막 글자에서 한 글자 띄우고 끝 표시를 한다.", "<예시> 붙임 1. 신청서 한 부")
    joined("마지막 글자에서 한 글자 띄우고 끝 표시를 한다.", "<개정 2008. 9. 8>")
    joined("해마다 지원한 금액은 아래 표에 나누어 정리하였다.", "<표 3>은 마을마다 받은 금액이고 <표 4>는 받은 달이다")
    joined("해마다 지원한 금액은 아래 표에 나누어 정리하였다.", "[사례 2] 를 보면 마을마다 받은 금액이 다르다")
  })

  it("\"1-2. \"·\".1 \" 로 여는 줄은 새 항목이고 나열의 뒷수는 이어진 글이다", () => {
    apart("기관마다 한 곳씩 담당 부서를 정하여 운영하는 기술 자문", "1-2. 기술 자문 신청")
    apart("이 절에서 정하지 않은 사항은 발주자와 협의하여 정하도록", ".1 적용 범위")
    joined("시험 방법과 허용 기준은 이 표준의 표 2.1과 표 2.2 및 부속서 표 2", ".2 및 표 2.3을 함께 따른다")
  })
})

describe("찬 줄 뒤 이름표·차례·받는 사람 줄", () => {
  it("\"이름표 : 값\" 줄은 새 문단이고, 괄호·따옴표 속이나 서술어 뒤 쌍점은 이어진 문장이다", () => {
    apart("주관 기관(수요 기업)의 책임자 명칭 : 총괄 책임자", "참여 기관 책임자 : 과제 책임자")
    apart("자료는 가온시 통계 누리집에서 받은 2020년 기준 값", "주: 괄호 안은 전년 같은 달보다 늘어난 비율")
    joined("현장에서 함께 확인할 것을 정한다(예시로는 담당 부서,", "접수 기관: 가온시, 처리 기한)")
    joined("가온시는 오늘 마을 사람이 함께 만드는 ‘모두의", "창업: 이웃을 돕는 가게’ 참가자를 뽑았다")
    joined("프로그램이 운영 체제에 일을 맡기는 것은 호출을 통해서", "이루어진다: 자세한 내용은 설명서에 적었다")
    joined("이 설정은 편집기에서 우리가 가장 자주 쓰는", "명령 중 :set 으로 바꾼다")
    joined("올해 새로 만든 농사 기술을 마을마다 빨리 알리기 위한", "새 기술 보급 확대 : 327억 원")
    joined("마을에서 함께 농사짓는 사람의 삶을 돌보고 폭우와 가뭄의 피해를", "줄이기 위한 재해 대응 : 222억 원")
    joined("신청서의 본문은 가온체 가운데 굵은 글꼴을 쓰고 글자 크기 10pt/", "줄 간격 : 160%")
  })

  it("차례 줄(탭 뒤 쪽 번호나 짧은 괄호)의 다음 줄은 새 문단이다", () => {
    apart("마을 도서관 운영 시간 연장 사업의 배경과 목적\t13", "추진 계획과 해마다 드는 예산\t27")
    apart("마을 도서관 운영 시간 연장 사업의 배경과 목적\t(쪽 표기)", "추진 계획과 해마다 드는 예산\t27")
    joined("접수 기간\t이번 달 말까지 누리집과 방문으로 함께 받으며", "늦게 낸 신청서는 다음 차례에 본다")
  })

  it("받는 사람 줄은 앞 줄이 차 있어도 새 문단이다", () => {
    apart("이 신청서에 적은 내용은 사실과 다르지 않습니다 신청인 성명과 도장", "가온문화유산연구소장 귀하")
    joined("접수한 신청서는 가온문화유산연구소장", "귀하께서 정한 방법으로 처리한다")
  })
})

describe("오른끝에 못 미친 줄", () => {
  const wide = line("넓은 본문 문단의 줄은 묶음의 오른쪽 끝까지 글자를 가득 채워 찍는다", 72, 530, 700)
  it("반 글자 안으로 모자란 줄은 한 어절이 갈렸을 때만 잇는다", () => {
    const at = (gap: number, a: string, b: string) => bodyLineJoins([wide, line(a, 72, 530 - gap, 684), line(b, 72, 300, 668)])[1]
    assert.equal(at(4, "현장에서 확인한 결과는 관계 기관과 협의하", "고 다음 달까지 알린다"), "")
    assert.equal(at(4, "현장에서 확인한 결과는 다음 달까지 알림", "담당 부서에서 준비"), "\n")
    assert.equal(at(8, "현장에서 확인한 결과는 관계 기관과 협의하", "고 다음 달까지 알린다"), "\n")
  })

  /** 넓은 줄 아래 같은 오른끝(right)에서 끝나는 줄들과 짧은 끝줄: 줄 사이마다 이었는가 */
  const narrow = (right: number, texts: string[]) => bodyLineJoins([
    wide,
    ...texts.map((t, i) => line(t, i ? 90 : 100, right, 684 - 16 * i)),
    line("찾아 주는 직원을 두었다.", 90, 250, 684 - 16 * texts.length),
  ]).slice(1).map(j => j !== "\n")
  const texts = ["가온시는 올해 처음으로 마을 도서관의", "운영 시간을 저녁 아홉 시까지 늘리고 책을", "빌리러 오는 사람이 편하게 쓰도록 자리와", "불빛을 바꾸고 찾는 책이 있는 곳까지"]

  it("넓은 묶음에 든 좁은 문단은 양 끝이 같은 줄이 넷이거나 오른끝이 가까우면 잇는다", () => {
    assert.deepEqual(narrow(330, texts), [true, true, true, true])
    assert.deepEqual(narrow(330, texts.slice(0, 3)), [false, false, false])
    assert.deepEqual(narrow(480, texts.slice(0, 2)), [true, true])
  })

  it("오른끝이 같은 줄은 앞뒤 서른 줄 안에서만 근거로 본다", () => {
    const apartBy = (n: number) => bodyLineJoins([
      wide,
      ...texts.slice(0, 3).map((t, i) => line(t, i ? 90 : 100, 330, 684 - 16 * i)),
      ...Array.from({ length: n }, (_, i) => line("짧은 줄", 90, 130 + i, 636 - 16 * i)),
      line(texts[3], 90, 330, 636 - 16 * n),
    ])[1] !== "\n"
    assert.equal(apartBy(20), true)
    assert.equal(apartBy(40), false)
  })

  it("양 끝이 같은 줄이 둘뿐이어도 한 어절이 갈렸으면 잇는다", () => {
    const at = (a: string, b: string) => bodyLineJoins([wide, line(a, 90, 330, 684), line(b, 90, 330, 668)])[1]
    assert.equal(at("날이 더워지면서 채소와 과일을 신선하게 지키", "는 일이 가게마다 큰 걱정이 되었다"), "")
    assert.equal(at("날이 더워지면서 채소와 과일 값이", "가게마다 다르고 날마다 자주 바뀌는 일이"), "\n")
  })

  it("양 끝이 같아도 왼끝이 많이 다르거나 숫자로 끝나거나 조문 번호로 여는 줄이면 잇지 않는다", () => {
    const at = (a: string, b: string, left = 90) => bodyLineJoins([wide, line(a, 90, 480, 684), line(b, left, 480, 668)])[1]
    assert.notEqual(at("가온시는 올해 처음으로 마을 도서관의", "운영 시간을 저녁 아홉 시까지 늘리고 책을"), "\n")
    assert.equal(at("가온시는 올해 처음으로 마을 도서관의", "운영 시간을 저녁 아홉 시까지 늘리고 책을", 120), "\n")
    assert.equal(at("지난해 접수한 민원 건수 1,204", "그 가운데 처리를 마친 건수 980"), "\n")
    assert.equal(at("신청한 사람의 자격과 접수 방법은 이 규정", "제4조(적용 범위)에 따라 정한다고 적었다"), "\n")
  })

  it("글자 수와 어절 수가 같은 시구·명단은 폭이 같아도 잇지 않는다", () => {
    const joins = bodyLineJoins([
      wide,
      line("산 너머 저쪽 하늘 멀리 별 하나가 뜨고", 90, 480, 684),
      line("강 건너 이쪽 언덕 위에 꽃 하나가 피고", 90, 480, 668),
      line("길 떠난 사람 발자국 따라 달 하나가 간다", 90, 490, 652),
    ])
    assert.deepEqual(joins.slice(1), ["\n", "\n"])
  })
})

describe("줄 간격과 글자 크기", () => {
  it("분수가 든 줄 아래처럼 간격이 2em 을 조금 넘어도 문장 가운데서 끝난 찬 줄은 잇는다", () => {
    const at = (a: string, pitch: number, left = 72, b = "정하고 남은 값을 견준다") => bodyLineJoins([line(a, 72, 530, 700), line(b, left, 400, 700 - pitch)])[0]
    assert.notEqual(at("두 값의 비율이 가장 작아지는 자리를 기준으로", 23), "\n")
    assert.equal(at("두 값의 비율이 가장 작아지는 자리를 기준으로", 25), "\n")
    assert.equal(at("두 값의 비율이 가장 작아지는 자리를 기준으로 한다.", 23), "\n")
    assert.equal(at("두 값의 비율이 가장 작아지는 자리를 기준으로", 23, 90), "\n")
    assert.equal(at("두 값의 비율이 가장 작아지는 자리를 기준으로", 23, 72, "“도움말” 남은 값을 견준다"), "\n")
  })

  it("간격이 조금 넓은 줄은 글머리로 연 줄의 글 자리나 들여 쓴 첫 줄의 왼끝에서 시작해도 잇는다", () => {
    const at = (a: string, left: number) => bodyLineJoins([line(a, 90, 530, 700), line("운영 시간을 저녁 아홉 시까지 늘린다", left, 400, 677)])[0]
    const plain = "가온시는 올해 처음으로 마을 도서관의", item = "○ 가온시는 올해 처음으로 마을 도서관의"
    assert.notEqual(at(plain, 75), "\n")
    assert.equal(at(plain, 105), "\n")
    assert.equal(at(plain, 60), "\n")
    assert.notEqual(at(item, 105), "\n")
    assert.equal(at(item, 75), "\n")
    assert.equal(at(item, 120), "\n")
  })

  it("줄 크기가 달라도 다음 줄 첫 글과 같은 크기의 글이 든 줄은 잇는다", () => {
    // 괄호 글(12pt)이 본문(14pt)보다 많아 줄 크기가 12 로 잡힌 줄
    // 줄 간격 26pt 는 12pt 글의 두 배(24)를 넘고 14pt 글의 두 배(28) 안이다
    const next = line("순이며 유럽 투자는 지난해보다 늘었다", 72, 400, 674, 14, { startSize: 14, sizes: [14] })
    const a = (sizes?: number[]) => line("지역별로는 북미(00.0억 달러), 아시아(00.0억 달러)", 72, 530, 700, 12, { startSize: 14, sizes })
    assert.equal(bodyLineJoins([a([14, 12]), next])[0], " ")
    assert.equal(bodyLineJoins([a([12]), next])[0], "\n")
    assert.equal(bodyLineJoins([a(), next])[0], "\n")
    assert.equal(bodyLineJoins([a([14, 12]), { ...next, fontSize: 18, startSize: 18, sizes: [18] }])[0], "\n")
  })

  it("큰 제목 끝의 작은 꼬리표와 크기가 같은 다음 소제목은 잇지 않는다", () => {
    const small = (text: string, more: Partial<WrapLine> = {}) => line(text, 72, 400, 678, 12, { startSize: 12, sizes: [12], ...more })
    const title = (text: string) => line(text, 72, 530, 700, 16, { startSize: 16, sizes: [16, 12] })
    const at = (a: string, b: string) => bodyLineJoins([title(a), small(b)])[0]
    assert.equal(at("마을 도서관 운영 시간 연장과 안내 직원 배치 신규", "추진 배경과 필요성"), "\n")
    // 괄호가 닫히지 않았거나 다음 줄이 괄호로 열면 작은 괄호 글의 가운데다
    assert.notEqual(at("마을 도서관 운영 시간 연장(저녁 아홉 시까지 늘리고", "주말에도 문을 연다)과 안내 직원 배치"), "\n")
    assert.notEqual(at("마을 도서관 운영 시간 연장(평일(월~금), 주말과", "공휴일 포함)과 안내 직원 배치"), "\n")
    assert.notEqual(at("마을 도서관 운영 시간 연장과 안내 직원 배치", "(평일 저녁과 주말)을 함께 추진한다"), "\n")
  })

  it("크기가 섞인 줄이라도 쌍점으로 끝나거나 두 줄에 모두 탭이 있거나 화살표로 열면 잇지 않는다", () => {
    const at = (a: string, b: string) => bodyLineJoins([
      line(a, 72, 530, 700, 12, { startSize: 14, sizes: [14, 12] }), line(b, 72, 400, 674, 14, { startSize: 14, sizes: [14] })])[0]
    assert.notEqual(at("배가 다음 식으로 구한 값 이상으로 달릴 때(작은 배는 빼고)", "속력을 줄여 항해한다"), "\n")
    assert.equal(at("배가 다음 식으로 구한 값 이상으로 달릴 때(작은 배는 빼고):", "속력을 줄여 항해한다"), "\n")
    assert.equal(at("시험 범위\t한 과목(두 과목을 고른 사람은 빼고)", "시험 시간\t팔십 분"), "\n")
    for (const mark of ["⇒ ", "⇨ ", "▴ ", "→ "]) assert.equal(at("신고서를 종이로 내야 해서 기업이 부담을 느꼈음(큰 기업)", `${mark}누리집에서 바로 낸다`), "\n", mark)
    assert.notEqual(at("변호사 가온시 김가온(국제 거래), 한여울 이나래(분쟁 조정),", "▴정다온이 발표를 맡았다"), "\n")
  })

  it("lineSizes: 첫 글의 크기와 글자가 든 조각들의 크기, 끝 조각은 기호여도 넣는다", () => {
    const it14 = (text: string, x: number, fontSize: number): NormItem => ({ text, x, y: 700, w: 20, h: fontSize, fontSize, fontName: "F", isHidden: false })
    assert.deepEqual(lineSizes([it14("달러", 60, 12), it14("북미", 20, 14), it14("(", 45, 9), it14(" ", 90, 30)]), { startSize: 14, sizes: [14, 12] })
    assert.deepEqual(lineSizes([it14("북미", 20, 14), it14(")", 45, 9)]).sizes, [14, 9])
  })

  it("쪽 글에서도 괄호 글만 작은 줄과 다음 줄이 한 문단이 된다", () => {
    const at = (text: string, x: number, y: number, w: number, fontSize: number, hasSpaceBefore = true): NormItem =>
      ({ text, x, y, w, h: fontSize, fontSize, fontName: "F", isHidden: false, hasSpaceBefore })
    const blocks = extractPageBlocksFallback([
      at("지역별로는", 72, 700, 70, 14, false), at("북미", 150, 700, 28, 14), at("(00.0억 달러, 전년보다 증가),", 180, 700, 160, 12), at("아시아", 350, 700, 42, 14), at("(00.0억 달러, 전년보다 감소)", 394, 700, 136, 12),
      at("순이며", 72, 677, 42, 14, false), at("유럽은", 120, 677, 42, 14), at("지난해보다", 170, 677, 70, 14), at("늘었다.", 246, 677, 46, 14),
    ], 1, false, false)
    assert.deepEqual(blocks.map(b => b.text), ["지역별로는 북미 (00.0억 달러, 전년보다 증가), 아시아 (00.0억 달러, 전년보다 감소) 순이며 유럽은 지난해보다 늘었다."])
  })
})
