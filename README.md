# Gre-sprint
Gre sprint 

## 기기 간 학습 기록 동기화

- Firebase Console에서 웹 앱을 등록하고 공개 웹 앱 설정을 저장소 루트의 `firebase-config.json`에 JSON으로 저장하세요. Authentication의 Google 로그인과 Cloud Firestore를 활성화하고, Authentication의 승인된 도메인에 `chaerinlee-dev.github.io`를 추가하세요.
- Firestore Rules의 기존 `match /databases/{database}/documents` 안에 아래 블록을 추가하고 `OWNER_EMAIL`을 학습에 사용할 본인 Google 계정 이메일로 바꾸세요. 이메일은 Firebase Console에서만 입력하세요. 이 경로를 더 넓게 허용하는 규칙이 없어야 합니다. 기존 프로젝트의 다른 경로 규칙은 유지하세요.
- 웹에 배포한 뒤 최신 학습 기록이 있는 브라우저에서 먼저 Google로 로그인하세요. 계정에 기록이 처음 만들어지면 그 브라우저의 표시와 회독 위치를 업로드합니다. 계정에 기록이 이미 있으면 그 기록으로 시작합니다. 다른 기기에서도 같은 계정으로 로그인하세요.

```text
match /studyProgress/{userId} {
  function isOwner() {
    return request.auth != null &&
      request.auth.uid == userId &&
      request.auth.token.email_verified == true &&
      request.auth.token.email == 'OWNER_EMAIL';
  }
  allow get: if isOwner();
  allow create, update: if isOwner()
    && request.resource.data.keys().hasOnly(['marks', 'rounds'])
    && request.resource.data.marks is map
    && request.resource.data.rounds is map;
}
```
