// review61-mcp-write-abort.test.ts 의 자식: node --import tsx 이파일 대상경로
// 큰 쓰기를 시작하고, 같은 폴더에 임시 파일이 보이면 자기에게 SIGTERM 을 보낸다
import { readdirSync } from "node:fs"
import { dirname } from "node:path"
import { writeOutputFile } from "../src/mcp/shared.js"

const target = process.argv[2]
let sent = false
const poll = (): void => {
  if (sent) return
  if (readdirSync(dirname(target)).some(n => n.endsWith(".tmp"))) {
    sent = true
    process.stdout.write("saw-temp\n", () => process.kill(process.pid, "SIGTERM"))
    return
  }
  setImmediate(poll)
}
setImmediate(poll)
await writeOutputFile(target, new Uint8Array(96 * 1024 * 1024).fill(67))
process.stdout.write("finished\n")
