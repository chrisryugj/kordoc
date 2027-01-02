# kordoc

한글 문서(HWPX)를 읽고, 서식을 채우고, 사본을 고치고, 두 문서를 비교하고, 공문서를 쓰는 방법을 Claude에게 알려 주는 안내입니다.

- "이 신청서에 내 정보를 채워서 새 파일로 저장해 줘."
- "보고서를 읽고 표까지 그대로 옮겨 줘."
- "지난번 보고서 서식 그대로 새 보고서를 써 줘."
- "두 문서에서 바뀐 부분을 표로 정리해 줘."

## 하는 일과 하지 않는 일

- 이 플러그인에는 글로 된 안내만 있습니다. 프로그램도 서버도 없고 계정이 필요하지 않습니다.
- Claude는 사용자가 부탁한 파일만 읽고, 결과는 새 파일로 저장합니다. 원본은 고치지 않습니다.
- 문서를 개발자에게 보내지 않습니다. Claude가 읽은 내용은 Claude 대화에 포함됩니다.
- 예전 HWP 파일은 바로 읽지 못합니다. 한글에서 HWPX로 다시 저장해 주세요.
- 공문서는 초안입니다. 이름, 문서번호, 금액은 사용자가 확인한 값만 넣습니다.

예전 판은 Claude가 kordoc 프로그램을 인터넷에서 받아 실행했습니다. 이 판은 그렇게 하지 않습니다.

## English

Written guidance that helps Claude read Korean Hangul documents (HWPX), fill in forms, edit a copy, compare two versions and write Korean official documents.

- The plugin holds written guidance only. It has no program and no server, and needs no account.
- Claude reads only the files you ask about and saves results as new files. The original stays as it is.
- Nothing is sent to the developer. What Claude reads becomes part of your Claude conversation.
- Older HWP files can't be read directly. Save them as HWPX in Hangul first.
- Official documents are drafts. Names, document numbers and amounts come from values you confirm.

Earlier versions had Claude get the kordoc program from the internet and run it. This version doesn't.

## License

MIT
