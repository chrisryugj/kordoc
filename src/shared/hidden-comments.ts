/** 한글 숨은 설명(HWPX hp:hiddenComment·HWP5 'tcmt') 글을 받는 내부 옵션. 문서 비교(diff/compare.ts)만 준다: parse 결과와 마크다운에는 내지 않는다 */
export const hiddenComments = Symbol("hiddenComments")
/** 파서가 문서 순서로 채운다 */
export interface HiddenComments { texts: string[] }
export interface HiddenCommentOptions { [hiddenComments]?: HiddenComments }
