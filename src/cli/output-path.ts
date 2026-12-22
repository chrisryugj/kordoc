import { statSync } from "node:fs"
import { basename, extname, resolve } from "node:path"
import { KordocError } from "../utils.js"

/**
 * -o 확장자가 결과 형식과 다르면 만들기 전에 거부한다(MCP output_path 와 같은 규칙). 종전엔 "-o 결과.docx" 에 HWPX 를 써서 열리지 않는 파일을
 * 만들고 exit 0 이었다. 확장자 없는 이름은 받는다. inputs 를 주면 입력과 같은 파일인지를 먼저 보고 그 이유로 거부한다
 */
export function assertOutputExt(output: string | undefined, allowed: string[], hint: string, inputs: string[] = []): void {
  if (!output) return
  createOutputGuard(inputs)([output])
  const ext = extname(output)
  if (ext && !allowed.includes(ext.toLowerCase())) throw new KordocError(`-o 확장자(${ext})로는 저장하지 못합니다. ${hint}`)
}

/** Protect every batch input, including symlink and hardlink aliases, before writing output. */
export function createOutputGuard(inputs: string[]): (outputs: string[]) => void {
  const paths = new Map(inputs.map(input => [resolve(input), basename(input)]))
  const identities = new Map<string, string>()
  for (const [input, name] of paths) {
    try {
      const stat = statSync(input, { bigint: true })
      identities.set(`${stat.dev}:${stat.ino}`, name)
    } catch { /* Missing or unreadable inputs are reported by the normal conversion path. */ }
  }
  return outputs => {
    for (const output of outputs) {
      let input = paths.get(resolve(output))
      if (!input) {
        try {
          const stat = statSync(output, { bigint: true })
          input = identities.get(`${stat.dev}:${stat.ino}`)
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "ENOENT" && (err as NodeJS.ErrnoException).code !== "ENOTDIR") throw err
        }
      }
      // 사용자에게 보이는 문구라 KordocError 로 (sanitizeError 가 일반 오류 문구로 덮지 않게)
      if (input) throw new KordocError(`출력 경로가 입력 파일과 같습니다: ${input}`)
    }
  }
}
