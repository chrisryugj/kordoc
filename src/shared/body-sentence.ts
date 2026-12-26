/** 글자가 조금 크거나 굵다는 이유로 제목이 된 줄 가운데 본문 문장 가려내기 (PDF·HWP·HWPX 가 함께 쓴다) */

/** 서술어와 마침표로 끝난 문장("…작성한다."·"…바랍니다.") */
export const SENTENCE = /[가-힣](?:다|(?<!개)요|오|[함음됨임])\.\s*[)」』”"]?$/

/** 문장이어도 제목일 수 있는 번호 ("제3조 (하도급) …"·"3.4.1 컴파일은 다음과 같이 한다."·"성과목표 Ⅰ-2 스마트농업을 확산한다.") */
const SECTION_NUMBER = /^(?:제\s*\d|\d+[.-]|[Ⅰ-Ⅻ]|[가-힣]{2,6}\s*(?:[Ⅰ-Ⅻ]|\d+(?:-\d+)*[.\s]))/

/** 제목 뒤에 안내를 단 줄 ("■ 학력사항 ※ 최종학력까지 기재하시기 바랍니다.") */
const TITLE_NOTE = /^[^※]{2,30}※/

/**
 * 제목이 아니라 본문인 문장인가. ratio 는 본문 글자에 대한 크기 비율이고, 1.35배를 넘으면 표어나 책의 장 제목("글은 누적되고 연결된다.")으로 본다.
 * 한글 원본이 있는 PDF 에서 "다."로 끝난 제목 190개 가운데 172개가 원본에서는 문단이었다
 */
export function isBodySentence(text: string, ratio: number): boolean {
  const plain = text.replace(/(?<!\\)<\/?(?:u|sup|sub)>/g, "").trim()
  return ratio <= 1.35 && SENTENCE.test(plain) && !SECTION_NUMBER.test(plain) && !TITLE_NOTE.test(plain)
}
