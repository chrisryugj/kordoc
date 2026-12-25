# KorDoc for Claude

Claude에서 HWP·HWPX를 읽고 Markdown 초안을 HWPX로 만듭니다. 서식의 빈칸을 채우고 기존 문서를 수정하며, 변경 내용과 파일 구조를 확인합니다. 사용자가 요청한 파일만 처리합니다.

- 읽는 형식: HWP 3.x·5.x, HWPX, HWPML, PDF, DOCX, XLS, XLSX
- 저장하는 형식: 새 문서와 채운 서식은 HWPX, 수정한 사본은 HWPX 또는 HWP 5.x(HWP의 문단 수가 바뀌면 HWPX), 읽은 내용은 Markdown 또는 JSON, 미리보기는 SVG 또는 PNG, 기관 문서로 만든 서식 묶음은 KPACK

## 실행하고 내려받고 저장하는 것

- **실행**: 이 저장소에서 개발해 npm에 공개하는 kordoc 프로그램을 사용자 컴퓨터에서 실행합니다. 스킬에 적힌 버전 하나만 쓰므로 권한 요청에는 `npx kordoc@`와 그 버전으로 시작하는 명령이 표시됩니다. 명령과 파일 경로를 확인하고 승인하세요. Node.js 20 이상이 필요합니다.
- **GPU 사용(Mac)**: Apple Silicon Mac에서 글이 많은 스캔 문서나 이미지를 인식할 때는 같은 Node.js로 보조 프로세스를 실행해 GPU를 씁니다. 더 내려받는 파일은 없고 작업이 끝나면 종료합니다. 환경 변수 `KORDOC_ORT_PROVIDERS`를 `cpu`로 설정하면 실행하지 않습니다.
- **한컴오피스 사용(Windows)**: Windows에서 암호화된 HWPX나 kordoc이 직접 읽지 못하는 배포용 HWP를 읽을 때는 컴퓨터에 설치된 한컴오피스 한글을 PowerShell로 실행해 글을 가져옵니다. 이때 만든 임시 사본은 작업이 끝나면 지웁니다. 환경 변수 `KORDOC_NO_HANCOM`을 `1`로 설정하면 실행하지 않습니다.
- **내려받기**: 처음 실행할 때 kordoc과 의존 패키지를 npm에서 받습니다. Linux x64에서는 문자 인식용 패키지 onnxruntime-node가 설치되면서 Microsoft의 CUDA 실행 파일을 NuGet에서 더 받습니다.
- **인식 모델**: 이미지나 스캔 문서의 문자 인식을 처음 요청하면 공개 모델을 Hugging Face에서 받습니다. 기본 모델은 PaddlePaddle 계정의 PP-OCRv5(약 18MB)이고, 손글씨가 있으면 Rebeccaaaaaaaa 계정의 korean-handwriting-rec(약 15MB)를 더 받습니다. 받은 파일은 SHA-256 값이 맞을 때만 씁니다. 환경 변수 `KORDOC_OFFLINE`을 `1`로 설정하면 모델을 내려받지 않습니다.
- **저장**: 결과는 새 파일로 저장하고 원본을 덮어쓰지 않습니다. 인식 모델은 홈 폴더의 `.cache/kordoc`에 보관하며 이 폴더를 지우면 삭제됩니다.

## 개인정보

- 문서 변환과 문자 인식은 사용자 컴퓨터에서 실행됩니다. kordoc은 문서, 입력값, 사용 기록을 개발자에게 보내지 않고 분석 도구를 사용하지 않습니다.
- Windows에서 문자 인식을 하면 Microsoft의 ONNX Runtime이 실행 정보를 운영체제에 기록합니다. Windows는 진단 데이터 설정에 따라 이 기록을 Microsoft로 보낼 수 있습니다. macOS와 Linux에서는 kordoc이 이 기록을 끕니다.
- Claude가 변환 결과를 읽으면 그 내용은 Claude 대화에 포함됩니다. 민감한 문서는 필요한 부분만 요청하세요.
- npm, NuGet, Hugging Face는 내려받기 요청에서 IP 주소 같은 접속 정보를 받습니다. 이 요청에 문서 내용은 들어가지 않습니다.
- kordoc에는 폴더를 감시하다가 처리 결과를 사용자가 정한 주소로 보내는 기능이 따로 있습니다. 이 플러그인은 그 기능을 쓰지 않습니다.

## 도장과 공문서 서식

- 도장이나 서명 이미지는 사용자가 배치를 요청하고 사용 권한이 있는 파일을 제공했을 때만 문서에 넣습니다. 이미지 배치이며 전자서명이 아닙니다.
- 공문서 서식은 초안 작성에 씁니다. 결재자, 문서번호, 발신 명의는 사용자가 확인한 값만 넣고 모르는 값은 `○○○`로 표시합니다.

## 사용 예시

- "초안.md를 보고서 양식으로 작성해 보고서.hwpx로 저장하고 구조를 검증해 줘."
- "보고서.hwpx를 읽고 표와 제목을 유지해 검토용.md로 변환해 줘."
- "보고서.hwpx에서 '접수 마감'을 '신청 마감'으로 바꿔 수정본.hwpx로 저장해 줘. 원본과 비교해서 바뀐 부분을 알려 줘."

## 문제가 생기면

실행되지 않으면 Node.js 버전과 npm 접근 권한을 확인하세요. 읽기에 실패하면 암호나 문서 보호 설정을 확인하세요. 구조 검사 후에도 공유 전에 글꼴·표·쪽 나눔과 개인정보를 확인하세요. [오류를 신고할 때](https://github.com/chrisryugj/kordoc/issues)는 원본과 개인정보를 제외하고 버전과 재현 절차를 적어 주세요. 보안 취약점은 공개 이슈에 적지 말고 GitHub 저장소의 Security 탭에 있는 이메일로 알려 주세요.

## English

KorDoc reads Korean HWP and HWPX documents, creates HWPX from Markdown, fills form fields, edits a copy of a document and compares versions. It processes only the files you ask for.

- Reads: HWP 3.x and 5.x, HWPX, HWPML, PDF, DOCX, XLS and XLSX
- Writes: HWPX for new documents and filled forms, HWPX or HWP 5.x for edited copies (HWPX when the number of paragraphs in an HWP file changes), Markdown or JSON for text it reads, SVG or PNG for previews, and KPACK for a style pack made from your organization's documents

### What it runs, downloads and stores

- **Runs**: the kordoc program on your computer. It is developed in this repository and published on npm. The skill names the one exact version it uses, so permission prompts show a command that starts with `npx kordoc@` and that version. Check the command and file paths before approving. Node.js 20 or later is required.
- **GPU on Mac**: on Apple silicon Macs, recognizing a scan or image with many lines of text starts a helper process with the same Node.js to use the GPU. It downloads nothing more and ends when the work is done. Set the environment variable `KORDOC_ORT_PROVIDERS` to `cpu` to keep it from starting.
- **Hancom Office on Windows**: to read an encrypted HWPX file, or a distribution-only HWP file it cannot read by itself, kordoc uses PowerShell to start the Hancom Office Hangul installed on your computer. It deletes the temporary copy it makes when the work is done. Set the environment variable `KORDOC_NO_HANCOM` to `1` to keep it from starting.
- **Downloads**: kordoc and its dependencies from npm on the first run. On Linux x64, installing the text recognition package onnxruntime-node also downloads Microsoft's CUDA binaries from NuGet.
- **Recognition models**: a public model from Hugging Face the first time you ask for text in an image or scanned document. The default is PP-OCRv5 from the PaddlePaddle account (about 18 MB). Handwriting adds korean-handwriting-rec from the Rebeccaaaaaaaa account (about 15 MB). A downloaded file is used only if its SHA-256 matches. Set the environment variable `KORDOC_OFFLINE` to `1` to block these downloads.
- **Stores**: results in a new file, without overwriting the original. Recognition models stay in `.cache/kordoc` in your home folder until you delete it.

### Privacy

- Conversion and text recognition run on your computer. KorDoc does not send documents, field values or usage records to the developer and has no analytics.
- On Windows, text recognition uses Microsoft's ONNX Runtime, which records run events in the operating system. Windows may send them to Microsoft, depending on your diagnostic data settings. On macOS and Linux, KorDoc turns these records off.
- When Claude reads a converted file, its content becomes part of your Claude conversation. For sensitive documents, ask only for the part you need.
- npm, NuGet and Hugging Face receive connection details such as your IP address when files are downloaded. Those requests contain no document content.
- KorDoc has a separate feature that watches a folder and sends results to an address the user sets. This plugin does not use it.

### Seals and official document formats

- A seal or signature image is placed only when you ask for it and supply a file you are authorized to use. This is image placement, not an electronic signature.
- Official document formats are for drafts. Approver names, document numbers and sender names come from values you confirm. Unknown values stay as `○○○`.

### Examples

- "Create a report from draft.md, save it as report.hwpx and validate its structure."
- "Read report.hwpx and export it to review.md with its headings and tables."
- "Change the closing date label in a copy of report.hwpx and show me what changed."

### Troubleshooting

If it does not run, check the Node.js version and npm access. If a file cannot be read, check for a password or document protection. Review layout and sensitive fields before sharing. Report problems on [GitHub](https://github.com/chrisryugj/kordoc/issues) with the version and steps, without the original document or personal data. For a security vulnerability, use the email address in the repository's Security tab instead of a public issue.
