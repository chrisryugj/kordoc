# KorDoc for Claude

Claude에서 HWP·HWPX를 읽고 Markdown 초안을 HWPX로 만듭니다. 서식의 빈칸을 채우고 기존 문서를 수정하며, 변경 내용과 파일 구조를 확인합니다. 사용자가 요청한 파일만 처리합니다.

- 읽는 형식: HWP 3.x·5.x, HWPX, HWPML, PDF, DOCX, XLS, XLSX
- 저장하는 형식: 새 문서와 채운 서식은 HWPX, 수정한 사본은 HWPX 또는 HWP 5.x(HWP의 문단 수가 바뀌면 HWPX), 읽은 내용은 Markdown 또는 JSON, 미리보기는 SVG 또는 PNG

## 설치와 실행

Claude Code 2.1.275 이상에서 이 저장소의 플러그인을 설치하려면 아래 명령을 사용하세요.

```text
/plugin install kordoc --marketplace chrisryugj/kordoc
```

명령 실행과 작업 파일 접근이 가능한 환경에 Node.js 20 이상과 npm이 필요합니다.

## 실행하고 내려받고 저장하는 것

- **실행**: `npx`로 스킬에 적힌 버전의 kordoc CLI를 사용자 컴퓨터에서 실행합니다. 승인하기 전에 명령과 파일 경로를 확인하세요.
- **npm 내려받기**: 처음 실행할 때 kordoc과 의존 패키지를 받습니다. 문자 인식용 선택 패키지 `onnxruntime-node`는 설치 스크립트를 실행합니다. Linux x64에서는 이 스크립트가 nuget.org에서 Microsoft의 CUDA 실행 파일을 더 받습니다. `ONNXRUNTIME_NODE_INSTALL=skip`을 설정하면 이 파일을 받지 않습니다.
- **모델 내려받기**: 이미지나 스캔 문서의 문자 인식을 처음 요청하면 Hugging Face에서 공개 인식 모델을 받습니다. 기본 모델은 PaddlePaddle 계정의 PP-OCRv5(약 18MB)이고, 손글씨 모델이 필요하면 Rebeccaaaaaaaa 계정의 korean-handwriting-rec(약 15MB)를 더 받습니다. 받은 파일은 SHA-256 값이 맞을 때만 씁니다. `KORDOC_OFFLINE=1`을 설정하면 모델을 받지 않습니다.
- **저장**: 결과는 새 파일로 저장하고 원본을 덮어쓰지 않습니다. 모델은 `~/.cache/kordoc`에 보관하며 폴더를 지우면 삭제됩니다.

## 개인정보

- 문서 변환과 문자 인식은 사용자 컴퓨터에서 실행됩니다. kordoc은 문서, 입력값, 사용 기록을 개발자에게 보내지 않고 분석 도구를 사용하지 않습니다.
- Claude가 변환 결과를 읽으면 그 내용은 Claude 대화에 포함됩니다. 민감한 문서는 필요한 부분만 요청하세요.
- npm, nuget.org, Hugging Face는 내려받기 요청에서 IP 주소 같은 접속 정보를 받습니다. 이 요청에 문서 내용은 들어가지 않습니다.
- CLI의 `watch --webhook`은 사용자가 지정한 주소로 처리 결과를 보내는 기능입니다. 이 플러그인은 사용하지 않습니다.

## 도장과 공문서 서식

- 도장이나 서명 이미지는 사용자가 배치를 요청하고 사용 권한이 있는 파일을 제공했을 때만 문서에 넣습니다. 이미지 배치이며 전자서명이 아닙니다.
- 공문서 서식은 초안 작성에 씁니다. 결재자, 문서번호, 발신 명의는 사용자가 확인한 값만 넣고 모르는 값은 `○○○`로 표시합니다.

## 사용 예시

- "초안.md를 보고서 양식으로 작성해 보고서.hwpx로 저장하고 구조를 검증해 줘."
- "보고서.hwpx를 읽고 표와 제목을 유지해 검토용.md로 변환해 줘."
- "보고서.hwpx에서 '접수 마감'을 '신청 마감'으로 바꿔 수정본.hwpx로 저장해 줘. 원본과 비교해서 바뀐 부분을 알려 줘."

## 문제가 생기면

명령이 실행되지 않으면 Node.js 버전과 npm 접근 권한을 확인하세요. 읽기에 실패하면 암호나 문서 보호 설정을 확인하세요. 구조 검사 후에도 공유 전에 글꼴·표·쪽 나눔과 개인정보를 확인하세요. [오류를 신고할 때](https://github.com/chrisryugj/kordoc/issues)는 원본과 개인정보를 제외하고 버전과 재현 절차를 적어 주세요. 보안 취약점은 공개 이슈 대신 [SECURITY.md](https://github.com/chrisryugj/kordoc/blob/main/SECURITY.md)에 있는 이메일로 알려 주세요.

## English

KorDoc reads Korean HWP and HWPX documents, creates HWPX from Markdown, fills form fields, edits a copy of a document and compares versions. It processes only the files you ask for.

- Reads: HWP 3.x and 5.x, HWPX, HWPML, PDF, DOCX, XLS and XLSX
- Writes: HWPX for new documents and filled forms, HWPX or HWP 5.x for edited copies (HWPX when the number of paragraphs in an HWP file changes), Markdown or JSON for text it reads, and SVG or PNG for previews

Use the install command above in Claude Code 2.1.275 or later. You need Node.js 20 or later, npm and permission to run commands and access the selected files.

### What it runs, downloads and stores

- **Runs**: the kordoc CLI on your computer through `npx`, at the exact version written in the skill. Review the command and file paths before approving.
- **Downloads from npm**: kordoc and its dependencies on the first run. The optional text recognition package `onnxruntime-node` runs an install script. On Linux x64 that script also downloads Microsoft's CUDA binaries from nuget.org. Set `ONNXRUNTIME_NODE_INSTALL=skip` to block that download.
- **Downloads from Hugging Face**: a public text recognition model the first time you ask for text in an image or scanned document. The default is PP-OCRv5 from the PaddlePaddle account (about 18 MB). When handwriting needs it, korean-handwriting-rec from the Rebeccaaaaaaaa account adds about 15 MB. A downloaded file is used only if its SHA-256 matches. Set `KORDOC_OFFLINE=1` to block model downloads.
- **Stores**: results in a new file, without overwriting the original. Models stay in `~/.cache/kordoc` until you delete the folder.

### Privacy

- Conversion and text recognition run on your computer. KorDoc does not send documents, field values or usage records to the developer and has no analytics.
- When Claude reads a converted file, its content becomes part of your Claude conversation. For sensitive documents, ask only for the part you need.
- npm, nuget.org and Hugging Face receive connection details such as your IP address when files are downloaded. Those requests contain no document content.
- The CLI has a `watch --webhook` option that sends results to an address the user chooses. This plugin does not use it.

### Seals and official document formats

- A seal or signature image is placed only when you ask for it and supply a file you are authorized to use. This is image placement, not an electronic signature.
- Official document formats are for drafts. Approver names, document numbers and sender names come from values you confirm. Unknown values stay as `○○○`.

### Examples

- "Create a report from draft.md, save it as report.hwpx and validate its structure."
- "Read report.hwpx and export it to review.md with its headings and tables."
- "Change the closing date label in a copy of report.hwpx and show me what changed."

### Troubleshooting

If a command fails, check the Node.js version, npm access and document protection. Review layout and sensitive fields before sharing. Report problems on [GitHub](https://github.com/chrisryugj/kordoc/issues) with the version and steps, without the original document or personal data. For a security vulnerability, use the email address in [SECURITY.md](https://github.com/chrisryugj/kordoc/blob/main/SECURITY.md) instead of a public issue.
