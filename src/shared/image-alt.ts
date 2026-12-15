/**
 * 그림 설명(대체 텍스트) 거르기 — `imageAlt` 옵션. 문서의 설명 칸은 사람이 쓴 설명보다
 * 원본 파일 경로·파일 이름·프로그램이 매긴 개체 이름·뜻 없는 숫자가 훨씬 많다(PPTX 말뭉치 실측). 경로는 만든 사람의
 * 컴퓨터 사용자 이름과 폴더 구조를 드러내므로 내지 않는다. 형식(PPTX·DOCX 등)에 매이지 않는다.
 */

/** PowerPoint·Word 가 자동으로 만든 설명의 끝 문구 — 사람이 쓴 글이 아니다 */
const AUTO_GENERATED_RE = /(?:자동 생성된 설명|Description automatically generated|AI 생성 콘텐츠는 정확하지 않을 수 있습니다|AI-generated content may be incorrect)[.\s]*$/i
/** 경로 — 드라이브 문자(C:\ · C:/), UNC(\\server), 절대 경로(/) 로 시작 */
const PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/
/** 그림 파일 이름 — 그림 확장자로 끝남 */
const IMAGE_FILE_RE = /\.(?:png|jpe?g|jfif|gif|bmp|dib|emf|wmf|tiff?|svg|webp|heic|ico)$/i
/** 프로그램이 매긴 개체 이름 — 한컴 변환 그림 id(EMB·DRW + 16진수), 기본 이름(그림1·Picture 2·Untitled-4) */
const GENERATED_NAME_RE = /^(?:(?:EMB|DRW)[0-9A-F]{4,}|(?:그림|사진|이미지|Picture|Image|Untitled)[ _-]*\d*)$/i
/** 그래픽 도구 사본 이름 끝(레이어 복제 "… copy", "… copy2") */
const TOOL_COPY_RE = /\scopy\s*\d*$/i
/** 홑자모만(ㅁㄴ·ㄷㄱ) — 완성되지 않은 한글은 설명이 아니다 */
const JAMO_ONLY_RE = /^[\u3131-\u318E\s]+$/
/** 문장 부호만(빈 따옴표 "" 등): PowerPoint 가 .ppt 로 저장하며 그림으로 바꾼 도형에 "" 를 적는다(실측).
 *  기호(★·→·©·이모지)는 별점·방향처럼 뜻이 있어 남긴다 */
const PUNCT_ONLY_RE = /^[\p{P}\s]+$/u

/** 글이 아닌 것: 공백 밖의 제어 문자(C0·DEL·C1)와 짝 잃은 서러게이트. HWP 개체 설명문은 UTF-16 을 그대로 읽어 깨진 파일에서 섞여 든다.
 *  NUL 은 마크다운 이스케이프의 가림 표지와 겹쳐 설명 "가␀0␀나" 가 "가undefined나" 로 나왔다 */
const NON_TEXT_RE = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/** 원문 설명 → 낼 설명(공백을 하나로 줄인 글). 사람이 쓴 설명이 아니면 null */
export function cleanImageAlt(raw: string | null | undefined): string | null {
  const text = (raw ?? "").replace(NON_TEXT_RE, "").replace(/\s+/g, " ").trim()
  if (!text) return null
  if (AUTO_GENERATED_RE.test(text) || PATH_RE.test(text) || IMAGE_FILE_RE.test(text)) return null
  if (GENERATED_NAME_RE.test(text) || TOOL_COPY_RE.test(text) || JAMO_ONLY_RE.test(text) || PUNCT_ONLY_RE.test(text)) return null
  if (/^\d+$/.test(text.replace(/\s/g, ""))) return null
  return text
}
