/**
 * 문서나 사용자가 적은 이름으로 찾는 표. 프로토타입 없는 객체라 "constructor"·"toString" 같은 이름을 자바스크립트 내장 함수로 읽지 않는다.
 * 보통 객체로 두면 글꼴 이름이 "constructor" 인 HWPX 는 렌더가, 번호 형식이 그런 DOCX 는 parse 가 오류로 끝났고 XLSX 셀에는 함수 소스가 글로 나왔다
 */
export function nameTable<T>(entries: Record<string, T>): Record<string, T> {
  return Object.assign(Object.create(null) as Record<string, T>, entries)
}
