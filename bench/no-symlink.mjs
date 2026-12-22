// 윈도우에서 관리자 권한·개발자 모드가 없을 때처럼 심볼릭 링크 만들기만 막는다
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
const deny = () => Object.assign(new Error("EPERM: operation not permitted, symlink"), { code: "EPERM", syscall: "symlink" })
fs.symlinkSync = () => { throw deny() }
fs.promises.symlink = async () => { throw deny() }
fs.symlink = (...a) => a.at(-1)(deny())
syncBuiltinESMExports()
