# 개발

| 부분 | 폴더 | 하는 일 |
| --- | --- | --- |
| 서버 | `server/` | 목록 저장, 기기 연결, 알림 보내기 (Cloudflare Workers, Durable Object) |
| 화면 | `web/` | 프로젝트와 대화 목록. PC와 휴대폰이 같은 것을 씁니다 |
| Chrome 확장 | `extension/` | PC에 열려 있는 AI 화면에서 시작과 끝을 읽어 서버에 알립니다 |
| 휴대폰 앱 | `android/` | 화면을 열고 알림을 받는 안드로이드 앱 |

확장을 고쳐 볼 때는 `chrome://extensions`에서 개발자 모드를 켜고 `extension` 폴더를 넣습니다. 고친 뒤에는 그 화면의 새로고침을 누릅니다.

```
npm install
npm test
npx wrangler dev
```

| 파일 | 맡은 일 |
| --- | --- |
| `server/state.mjs` | 대화 상태를 바꾸는 판단. 저장소를 건드리지 않아 `tests/test_state.mjs` 가 무작위로 시험합니다 |
| `server/office.js` | 저장과 요청 처리. 받는 요청은 맨 위 `ROUTES` 표에 있는 것이 전부입니다 |
| `extension/tools.js` | 기다림의 한도(`tell`, `within`)와 차례대로 하기(`serial`) |
| `extension/office.js` | 사무소와의 통신, 권한, 열쇠, 감지 규칙 받기 |
| `extension/tabs.js` | 탭마다의 상태와 보고, 놓친 소식 다시 확인하기(`recheck`) |
| `extension/open.js` | 대화를 열린 탭에서 열기 |
| `extension/keeper.js` | 다른 기기에서 시킨 일 지켜보기 (지금은 서버에서 꺼 둠) |
| `extension/quota.js`, `extension/usage.js` | 남은 사용량. quota 가 때를 정해 열린 탭에 usage 를 넣고, usage 가 읽는다 |
| `extension/background.js` | 일어난 일을 받아 위의 파일에 넘기기만 합니다 |

고칠 때 지키는 것:
- 탭에는 `tell` 로만 묻습니다. 멈춘 탭은 영영 답하지 않습니다.
- 탭 기록은 `serial` 안에서만 고칩니다.
- 상태를 바꾸는 조건은 `server/state.mjs` 에만 둡니다.
- 확장이 전하지 못한 끝남과 삭제는 `office.js` 의 `owe` 가 간직했다가 다시 전합니다. 보고는 `post` 로만 보냅니다. 미전송 기록과 연결 주소를 바꾸는 일은 `reportSerial` 안에서 처리합니다. 재전송은 보낼 때마다 현재 기록을 다시 읽습니다.
- 화면이 목록 전체를 보내는 요청(순서, 태그)은 화면이 낡았을 수 있습니다. 사용자가 바꾼 것만 반영하고 나머지는 건드리지 않습니다.
- 버그를 고치면 고치기 전 코드에서 실패하는 시험을 함께 넣습니다.

앱은 `android/` 에서 `SAMUSO_KEY`, `SAMUSO_KEY_PASS` 에 서명 키 파일과 암호를 주고 `gradle assembleRelease` 로 만든 뒤 `web/ai-samuso.apk` 로 복사합니다. 화면은 서버에서 받아 오므로 앱을 다시 만들 일은 드뭅니다.
