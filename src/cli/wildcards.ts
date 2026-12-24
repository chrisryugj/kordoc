/** 윈도우 명령 창의 * · ? 인자 */

import { readdirSync } from "node:fs"
import { basename, dirname, join } from "node:path"

/**
 * 윈도우 명령 창·PowerShell 은 와일드카드를 풀지 않고 글자 그대로 넘긴다(맥·리눅스는 셸이 푼다). 안내문의 "kordoc *.pdf -d 결과" 가 윈도우에서는
 * "*.pdf" 라는 파일을 찾다 실패했다. 마지막 이름에 * 나 ? 가 든 인자를 그 폴더의 파일로 바꾼다(이름순, 대소문자 무시).
 * 맞는 파일이 없으면 받은 그대로 두어 없는 파일로 알린다. 윈도우 파일 이름에는 * 와 ? 가 들 수 없어 다른 뜻과 섞이지 않는다
 */
export function expandWildcards(args: string[], platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== "win32") return args
  return args.flatMap(arg => {
    const name = basename(arg)
    if (!/[*?]/.test(name)) return [arg]
    const pattern = name.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")
    const matches = new RegExp(`^${pattern}$`, "i")
    try {
      const found = readdirSync(dirname(arg), { withFileTypes: true }).filter(e => e.isFile() && matches.test(e.name)).map(e => join(dirname(arg), e.name)).sort()
      return found.length ? found : [arg]
    } catch {
      return [arg] // 없는 폴더: 읽을 때 같은 이유로 알린다
    }
  })
}
