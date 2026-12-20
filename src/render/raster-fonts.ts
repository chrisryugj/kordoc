/**
 * PNG·JPEG 래스터 글꼴 환경. 쪽 SVG 는 한컴 글꼴 이름(HY헤드라인M·HY견고딕·함초롬돋움 …)으로 글을 쓰는데, sharp 의 librsvg 는
 * 시스템에 설치된 글꼴만 찾는다. 맥은 한컴오피스를 깔아도 그 글꼴이 앱 안(Resources/Hnc/Shared/TTF)에만 있어 래스터가 대체 글꼴로
 * 그렸다(제목이 얇아지고, 글 폭 맞춤 자리 사이로 글자가 벌어지고, □가 작아졌다). 앱 안 글꼴 폴더와 KORDOC_FONT_DIRS 를 fontconfig
 * 설정 파일에 넣고, 맥은 pango 를 fontconfig 백엔드로 돌린다(기본 CoreText 는 설치 글꼴만 본다). 글꼴 파일은 옮기거나 설치하지 않는다.
 * 사용자가 PANGOCAIRO_BACKEND·FONTCONFIG_FILE 을 이미 정했거나 KORDOC_RASTER_FONTS=system 이면 건드리지 않는다
 */

import { createHash } from "crypto"
import { existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from "fs"
import { homedir, tmpdir } from "os"
import { delimiter, isAbsolute, join } from "path"

/** 맥 한컴오피스 한글의 번들 글꼴 폴더 */
export const HANCOM_MAC_FONT_ROOT = "/Applications/Hancom Office HWP.app/Contents/Resources/Hnc/Shared/TTF"

/** 한컴 번들 글꼴 폴더 가운데 있는 것(Install: 함초롬·한컴돋움, All: HY헤드라인M·한컴바탕, Hwp: HY견고딕·휴먼명조) */
export function hancomFontDirs(root = HANCOM_MAC_FONT_ROOT): string[] {
  return ["Install", "All", "Hwp"].map(d => join(root, d)).filter(d => existsSync(d))
}

const xmlText = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/**
 * fontconfig 설정. 시스템 글꼴 폴더 뒤에 더할 폴더를 두고, 일반 이름(sans-serif·serif)은 한컴 기본 글꼴로 먼저 찾는다
 * (맥은 /etc/fonts 설정이 없어 일반 이름이 아무 글꼴로나 풀린다)
 */
export function fontConfigXml(systemDirs: string[], extraDirs: string[], cacheDir: string, include?: string): string {
  const dirs = [...systemDirs, ...extraDirs].map(d => `<dir>${xmlText(d)}</dir>`).join("")
  const alias = (generic: string, faces: string[]): string =>
    `<alias><family>${generic}</family><prefer>${faces.map(f => `<family>${f}</family>`).join("")}</prefer></alias>`
  return `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig>` +
    (include ? `<include ignore_missing="yes">${xmlText(include)}</include>` : "") + dirs +
    `<cachedir>${xmlText(cacheDir)}</cachedir>` +
    alias("sans-serif", ["HCR Dotum", "Haansoft Dotum", "Apple SD Gothic Neo", "Noto Sans KR"]) +
    alias("serif", ["HCR Batang", "Haansoft Batang", "AppleMyungjo", "Noto Serif KR"]) +
    SYNTHETIC + `</fontconfig>`
}

/**
 * 굵은·기울인 글꼴 파일이 없는 글꼴(한컴돋움·HY견고딕 …)의 진하게·기울임을 획 두께·기울기로 만든다. 한컴도 그렇게 그린다(한컴 PDF 의
 * 진하게 한컴돋움). 맥은 /etc/fonts 의 같은 규칙(90-synthetic)이 없어, 빼면 진하게가 보통 굵기로 그려졌다
 */
const SYNTHETIC =
  `<match target="font"><test name="weight" compare="less_eq"><const>medium</const></test>` +
  `<test target="pattern" name="weight" compare="more_eq"><const>bold</const></test>` +
  `<edit name="embolden" mode="assign"><bool>true</bool></edit><edit name="weight" mode="assign"><const>bold</const></edit></match>` +
  `<match target="font"><test name="slant"><const>roman</const></test>` +
  `<test target="pattern" name="slant" compare="not_eq"><const>roman</const></test>` +
  `<edit name="matrix" mode="assign"><times><name>matrix</name><matrix><double>1</double><double>0.2</double><double>0</double><double>1</double></matrix></times></edit>` +
  `<edit name="slant" mode="assign"><const>oblique</const></edit></match>`

let prepared = false

/**
 * 래스터 전에 한 번 부른다. pango 는 첫 글을 그릴 때 글꼴 지도를 만들므로 그 전에 환경 변수를 정한다.
 * 더할 글꼴 폴더가 없거나 윈도우(설치 글꼴을 GDI 로 찾는다)면 아무것도 하지 않는다. 정했으면 true
 */
export function prepareRasterFonts(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, cacheRoot?: string): boolean {
  if (prepared) return false
  prepared = true
  if (platform === "win32" || env.KORDOC_RASTER_FONTS === "system" || env.PANGOCAIRO_BACKEND || env.FONTCONFIG_FILE) return false
  const extra = [
    ...(env.KORDOC_FONT_DIRS ?? "").split(delimiter).filter(d => d && existsSync(d)),
    ...(platform === "darwin" ? hancomFontDirs() : []),
  ]
  if (!extra.length) return false
  const home = homedir()
  const systemDirs = platform === "darwin"
    ? ["/System/Library/Fonts", "/Library/Fonts", join(home, "Library/Fonts")]
    : []
  // 리눅스는 시스템 설정(/etc/fonts)을 그대로 들이고 폴더만 더한다
  const xmlFor = (dir: string) => fontConfigXml(systemDirs, extra, join(dir, "cache"), platform === "darwin" ? undefined : "/etc/fonts/fonts.conf")
  let file: string
  try {
    // 설정·글꼴 캐시는 사용자 캐시 폴더(0700)에 둔다. 모두가 쓰는 임시 폴더의 고정 이름은 다른 사용자가 먼저 만든 폴더·링크로
    // 설정을 바꾸거나 캐시를 더럽히거나 남의 파일을 덮어쓰게 할 수 있다. XDG_CACHE_HOME 이 상대 경로면 규약대로 쓰지 않는다
    const xdg = env.XDG_CACHE_HOME
    const dir = join(cacheRoot ?? (platform === "darwin" ? join(home, "Library/Caches") : xdg && isAbsolute(xdg) ? xdg : join(home, ".cache")), "kordoc", "raster-fonts")
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const xml = xmlFor(dir)
    // 더할 폴더가 다른 프로세스와 겹쳐 쓰지 않게 내용마다 다른 이름으로, 읽는 쪽이 반쯤 쓴 파일을 보지 않게 다 쓴 뒤 옮긴다
    file = join(dir, `fonts-${createHash("sha256").update(xml).digest("hex").slice(0, 16)}.conf`)
    if (!existsSync(file)) {
      const part = `${file}.${process.pid}.tmp`
      writeFileSync(part, xml, { mode: 0o600 })
      renameSync(part, file)
    }
  } catch {
    // 캐시 폴더에 못 쓰면(읽기 전용 홈·컨테이너) 이 프로세스만 쓰는 새 임시 폴더(0700, 이름을 남이 미리 잡을 수 없다)에 둔다
    try {
      const dir = mkdtempSync(join(tmpdir(), "kordoc-raster-fonts-"))
      file = join(dir, "fonts.conf")
      writeFileSync(file, xmlFor(dir), { mode: 0o600 })
    } catch {
      return false
    }
  }
  env.FONTCONFIG_FILE = file
  if (platform === "darwin") env.PANGOCAIRO_BACKEND = "fc"
  return true
}

/** 시험용: 한 번만 정하는 표시를 지운다 */
export function resetRasterFontsForTest(): void {
  prepared = false
}
