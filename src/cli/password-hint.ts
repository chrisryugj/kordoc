/** kordoc CLI 암호 문서 안내: 라이브러리 안내를 명령에 맞게 바꾼다 (MCP withPasswordHints 와 같은 방식) */

import type { Command } from "commander"
import { PASSWORD_OPTION_HINT } from "../utils.js"

/**
 * 열기 암호를 받는 하위 명령: to-hwpx·unlock 은 자기 --password(루트 값으로도 받음), render 는 루트 --password(rootOpts.password),
 * __convert-worker 는 루트 변환 --jobs 의 작업 프로세스(암호는 IPC 로 받는다). 루트 변환 자신도 받는다
 */
const PASSWORD_COMMANDS = new Set(["to-hwpx", "unlock", "render", "__convert-worker"])
/** 바꾸지 않는 명령: MCP 서버는 도구마다 스스로 바꾸고, parse-worker 는 요청의 password 필드로 암호를 받는다 */
const KEEP_COMMANDS = new Set(["mcp", "parse-worker"])

/**
 * 라이브러리 안내("password 옵션에 열기 암호를 지정하세요")가 CLI 에 그대로 나와, 암호를 받지 않는 명령(memo·seal·fill·patch·redact 등)에도
 * 없는 옵션을 시켰다. 오류를 찍는 자리가 명령마다 여럿이라 stderr 쓰기 한 곳에서 실행할 명령에 맞는 안내로 바꾼다.
 * stdout 의 실패 JSON(#69)은 기계 계약이라 그대로 둔다
 */
export function installPasswordHint(program: Command, action: Command): void {
  if (KEEP_COMMANDS.has(action.name())) return
  const hint = action === program || PASSWORD_COMMANDS.has(action.name())
    ? "--password 옵션(또는 환경 변수 KORDOC_PASSWORD)에 열기 암호를 넣어 다시 실행하세요."
    : "이 명령은 열기 암호를 받지 않습니다. kordoc unlock <파일> --password <암호> 로 암호를 푼 사본을 만들어 다시 실행하세요(읽기만 하려면 kordoc <파일>·kordoc render 의 --password)."
  const write = process.stderr.write
  process.stderr.write = function (chunk: unknown, ...rest: unknown[]) {
    const text = typeof chunk === "string" && chunk.includes(PASSWORD_OPTION_HINT) ? chunk.replaceAll(PASSWORD_OPTION_HINT, hint) : chunk
    return Reflect.apply(write, process.stderr, [text, ...rest])
  } as typeof process.stderr.write
}
