# Apple 로그인: 탈퇴 해지와 서버 알림

2026-12-31 기준. **코드만 있고 실제 Apple 계정으로는 확인하지 않았다.** 아래 값이 하나라도 없으면 두 주소는 `503 apple_not_configured`를 돌려주고, 탈퇴는 지금처럼 동작한다.

## 켜는 순서
1. 운영 Supabase에 `database/011_apple_signin.sql`을 적용한다. 로컬 검사는 `scripts/test-apple-sql.cjs`로 한다.
2. Vercel `pinmap-backend`(Production)에 아래 환경변수를 넣는다. 채팅과 Git에 적지 않는다.
3. 백엔드를 배포한다.
4. Apple Developer의 Sign in with Apple 설정에 알림 주소 `https://pinmap-backend.vercel.app/api/apple-notifications`를 등록한다.
5. 웹 저장소 `docs/ios-apple-login.md`의 순서대로 `APPLE_LOGIN`을 켠다.
6. 시험 계정으로 가입 → 탈퇴한 뒤 기기의 "Apple로 로그인" 목록에서 핀맵이 사라졌는지 확인한다.

| 환경변수 | 값 |
|---|---|
| `APPLE_SERVICES_ID` | 웹 로그인용 Services ID. Supabase Client IDs의 맨 앞 값과 같아야 한다 |
| `APPLE_BUNDLE_ID` | 앱 ID. 알림의 수신자가 앱 ID로 올 때를 위한 값이며 비워도 된다 |
| `APPLE_TEAM_ID` | 10자리 Team ID |
| `APPLE_KEY_ID` | Sign in with Apple 키의 10자리 Key ID |
| `APPLE_PRIVATE_KEY` | `.p8` 파일 내용 전체. 줄바꿈은 그대로 또는 `\n` |
| `APPLE_TOKEN_ENCRYPTION_KEY` | 새로 만든 64자리 16진수(32바이트). 바꾸면 이미 저장한 토큰은 읽지 못한다 |

해지용 client secret은 요청마다 새로 만들므로 갱신할 필요가 없다. Supabase에 넣는 client secret은 별개이며 6개월마다 바꿔야 한다.

## 동작
- `POST /api/apple-token`: 로그인 직후 웹이 Apple refresh token을 한 번 보낸다. 로그인한 Apple 계정인지 확인하고 AES-256-GCM으로 암호화해 저장한다.
- `DELETE /api/account-delete`: 계정을 지운 뒤 Apple에 해지를 요청한다. 해지에 실패하거나 토큰이 없어도 탈퇴는 끝나며 `appleRevoked: false`를 돌려준다. 이때 웹이 기기 설정에서 직접 해제하는 방법을 안내한다.
- `POST /api/apple-notifications`: Apple 서명, 발급자, 수신자를 확인한다. `consent-revoked`와 `account-deleted`가 오면 저장한 토큰을 지우고 모든 기기에서 로그아웃한다. 이메일 전달 알림은 받기만 한다.

## 정해야 할 것
알림만으로는 핀맵 계정과 저장 콘텐츠를 지우지 않는다. Apple 기술 문서 TN3194는 이 알림을 받으면 사용자 데이터 삭제까지 마치라고 안내한다. 하지만 사용자가 Apple 설정에서 연결만 끊어도 같은 알림이 오고, 지운 데이터는 되돌릴 수 없으며, 웹 구독이나 다른 로그인 방법이 있을 수 있다. 자동 삭제할지는 운영자가 정한다.

Vercel 함수 수를 늘리지 않으려고 세 주소를 `api/account-delete.js` 하나로 처리한다.

## 근거
- https://developer.apple.com/documentation/signinwithapplerestapi/revoke-tokens
- https://developer.apple.com/documentation/signinwithapple/processing-changes-for-sign-in-with-apple-accounts
- https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple
