/** kordoc CLI 화면 출력: 문서의 글이나 파일 이름에 든 제어 문자를 터미널에 보내지 않는다 */

/** 줄바꿈·탭을 뺀 제어 문자(C0·DEL·C1). 터미널은 ESC 나 U+009B 로 시작하는 글을 명령으로 읽어 화면을 지우거나 글을 덮어쓴다.
 *  글 맨 앞의 CR 은 남긴다: 진행 표시가 한 줄을 고쳐 쓰는 데 쓴다 */
const CONTROL_RE = /(?!^\r)[\x00-\x08\x0b-\x1f\x7f-\x9f]/g

/** 출력이 터미널일 때만 글에서 제어 문자를 뺀다. 파일·파이프로 가는 글은 바이트 그대로다 */
export function plainTerminal(streams: NodeJS.WriteStream[] = [process.stdout, process.stderr]): void {
  for (const stream of streams) {
    if (!stream.isTTY) continue
    const write = stream.write
    stream.write = function (chunk: unknown, ...rest: unknown[]) {
      return Reflect.apply(write, stream, [typeof chunk === "string" ? chunk.replace(CONTROL_RE, "") : chunk, ...rest])
    } as typeof stream.write
  }
}
