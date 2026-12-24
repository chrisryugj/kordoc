# KorDoc for Claude

Claude에서 HWP·HWPX를 읽고 Markdown 초안을 HWPX로 만듭니다. 기존 문서를 수정하고 변경 내용과 파일 구조를 확인할 수 있습니다.

## 설치와 실행

Claude Code 2.1.275 이상에서 이 저장소의 플러그인을 설치하려면 아래 명령을 사용하세요.

```text
/plugin install kordoc --marketplace chrisryugj/kordoc
```

명령 실행과 작업 파일 접근이 가능한 환경에 Node.js 20 이상과 npm이 필요합니다. 처음 실행할 때 npm에서 스킬에 명시된 버전을 내려받을 수 있습니다. 승인하기 전에 명령과 파일 경로를 확인하세요. 문서는 로컬에서 처리합니다.

## 사용 예시

- 「초안.md를 보고서 양식으로 작성해 보고서.hwpx로 저장하고 구조를 검증해 줘.」
- 「보고서.hwpx를 읽고 표와 제목을 유지해 검토용.md로 변환해 줘.」
- 「보고서.hwpx에서 ‘접수 마감’을 ‘신청 마감’으로 바꿔 수정본.hwpx로 저장해 줘. 원본과 비교해서 바뀐 부분을 알려 줘.」

## 문제가 생기면

명령이 실행되지 않으면 Node.js 버전과 npm 접근 권한을 확인하세요. 읽기에 실패하면 암호나 문서 보호 설정을 확인하세요. 구조 검사 후에도 공유 전에 글꼴·표·쪽 나눔과 개인정보를 확인하세요. [오류를 신고할 때](https://github.com/chrisryugj/kordoc/issues)는 원본과 개인정보를 제외하고 버전과 재현 절차를 적어 주세요.

## English

KorDoc uses a version-pinned npm CLI to process files locally. Use the install command above in Claude Code 2.1.275 or later. You need Node.js 20 or later, npm and permission to run commands and access the selected files. The first run may download the CLI. Review the command and file paths before approving.

Try creating and validating an HWPX report from a Markdown draft, exporting the report to Markdown, or changing a heading in a copy and comparing it with the original. If a command fails, check npm access and document protection. Review layout and sensitive fields before sharing.
