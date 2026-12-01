// serve 가 업로드 받을 파일을 열 때 EMFILE(열린 파일 수 한도)을 던진다. 데이터 폴더에 emfile 파일이 있을 때만
import { existsSync } from "node:fs"
import fsp from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { dirname, join } from "node:path"

if (process.argv[2] === "serve") {
  const realOpen = fsp.open
  fsp.open = async (path, flags, mode) => {
    if (flags === "wx" && existsSync(join(dirname(dirname(String(path))), "emfile"))) {
      throw Object.assign(new Error("EMFILE: too many open files, open"), { code: "EMFILE" })
    }
    return realOpen(path, flags, mode)
  }
  syncBuiltinESMExports()
}
