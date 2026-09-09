# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

SpellingBee (구 SnapQuiz) — 초등학생용 영단어 퀴즈 모바일 웹앱. 단어책을 사진으로 찍으면 OpenRouter 비전 모델이 단어를 추출해 단어장에 저장하고, 4지선다 퀴즈를 출제한다. UI 텍스트는 모두 한국어. 제품 요구사항은 `spellingbee prd.md` 참고.

## Commands

```bash
python build.py            # index.html 빌드 (로컬용 — .env의 API 키 + 실제 Supabase 인라인)
python build.py --qa       # index.qa.html 빌드 (테스트용 — Supabase 설정 없음)
node build_vercel.mjs      # dist/index.html 빌드 (Vercel용 — 키 미포함, /api/extract 사용)

node engine.test.mjs       # 엔진 단위 테스트 + 라이브 추출 1회
node qa.test.mjs           # Playwright 전체 QA (먼저 python build.py --qa 실행)
python main.py             # OpenRouter 연결 스모크 테스트
```

- 로컬 확인: 빌드된 `index.html`은 file:// 로도 열리고, `python -m http.server`로 서빙해도 된다.
- `engine.test.mjs`의 마지막 라이브 추출 테스트는 무료 비전 모델 스로틀링(429/504)으로 실패할 수 있다 — 유닛 테스트가 전부 통과하면 코드 문제가 아니다.

**⚠️ 테스트는 절대 `index.html`로 돌리지 말 것.** `qa.test.mjs`는 테스트 격리를 위해 `SnapEngine.clearAll()`을 열 번 가까이 호출하는데, `index.html`에는 실제 Supabase 프로젝트가 인라인되어 있어서 그대로 돌리면 **공유 단어장 전체가 삭제된다** (2026-09-04에 실제로 이렇게 날아갔다. 무료 플랜이라 백업 복구도 불가). 방어선이 세 겹 있다:

1. `python build.py --qa` → `index.qa.html`은 Supabase 설정이 비어 있어 엔진이 IndexedDB로 폴백한다. `qa.test.mjs`/`shot.mjs`는 이 파일만 연다.
2. `qa.test.mjs`는 시작 시 `index.qa.html` 존재를 확인하고, 페이지 로드 후 `SnapEngine.storageBackend()`가 `'supabase'`면 즉시 중단하며, 브라우저 컨텍스트에서 `*.supabase.co` 요청을 차단한다.
3. `SnapEngine.clearAll()`은 Supabase 백엔드일 때 `{ confirmRemoteWipe: true }` 없이는 예외를 던진다. 이 플래그를 넘기는 곳은 설정 화면의 '전체 삭제'(사용자 confirm 뒤) 하나뿐이다.

## Architecture

프레임워크/번들러 없는 단일 페이지 앱. 소스는 두 파일이고 빌드가 하나로 합친다:

- **`index.template.html`** — 전체 UI: CSS(디자인 토큰), 화면별 `<section class="screen">` 마크업, 화면 전환·이벤트 처리 컨트롤러 JS(파일 하단 인라인 `<script>`).
- **`engine.js`** — `window.SnapEngine` 전역 하나를 노출. 저장소, 퀴즈 생성(`buildQuiz`), 채점, 이미지 추출(`extractWordsFromImage`)·검증. 브라우저/Node 겸용: 퀴즈 로직은 순수 함수이고 영속 계층은 `init()`에서 감지해 교체된다 (Supabase → IndexedDB → localStorage → Node에서는 인메모리).

빌드는 템플릿의 `<script src="engine.js">`를 인라인으로 치환하고 플레이스홀더 4개를 주입한다: `__OPENROUTER_API_KEY__`, `__SUPABASE_URL__`, `__SUPABASE_ANON_KEY__`, `__POLY_PROBLEMS__`(← `poly_problems.json`, 폴리 스펠링비 고정 문제집).

**빌드가 두 갈래인 이유 (API 키 취급 차이):**

| | `build.py` → `index.html` | `build_vercel.mjs` → `dist/` |
|---|---|---|
| OpenRouter 키 | `.env`에서 읽어 클라이언트에 인라인 → 브라우저가 OpenRouter 직접 호출 | 빈 값 주입 → engine이 `/api/extract`·`/api/verify` 서버리스 함수로 폴백 (키는 Vercel 환경변수에만 존재) |
| 커밋 여부 | gitignore (키 포함) | gitignore (빌드 산출물) |

따라서 **추출 프롬프트나 비전 모델 목록(`VISION_MODELS`)을 바꿀 때는 `engine.js`와 `api/extract.js` 두 곳을 함께 수정**해야 한다 (검증은 `api/verify.js`). 무료 비전 모델은 심하게 스로틀링되므로 양쪽 모두 다중 패스 + 지수 백오프 재시도 체인을 갖고 있다.

**퀴즈 문제 유형과 답 입력 방식**: 유형은 A(뜻→단어) B(단어→뜻) C(빈칸 채우기) D(유의어/반의어) 네 가지이고, 여기에 직교하는 축으로 `buildQuiz({ input })`가 있다 — `'choice'`(기본, 4지선다)와 `'text'`(주관식 직접 입력). `'text'`는 답이 영어 단어인 유형만 낼 수 있어서 B를 자동으로 걸러낸다(`TEXT_TYPES`), 지문 말끝을 "고르세요"→"쓰세요"로 바꾸고, 오답 보기를 만들지 않으므로 단어가 적은 단어장에서도 실패하지 않는다. 채점은 `checkTextAnswer(question, typed)` — 대소문자·공백·양끝 문장부호를 무시하고, 4~7자는 오타 1개, 8자 이상은 2개까지 정답으로 인정하되 `exact:false`로 표시해 UI가 바른 철자를 보여준다(3자 이하는 관용 없음 — 한 글자가 다른 단어가 되므로). C유형은 예문에서 변형형이 빈칸이 되므로 원형과 변형형 둘 다 `acceptable`에 담는다. 설정 화면에서 '직접 입력'을 고르면 B 칩이 비활성화되고, 되돌리면 자동으로 꺼졌던 유형만 복원된다(사용자가 직접 끈 건 그대로 둔다).

**데이터**: 단어장은 Supabase `english_words` 테이블 (컬럼: id, word, pos, meaning, example, syn, ant, group_name, added_at, stats jsonb). anon 키에 전체 읽기/쓰기를 허용하는 RLS — 로그인 없는 신뢰 모델. Supabase 미설정 시 IndexedDB/localStorage 폴백.

**로컬 백업 스냅샷**: Supabase는 Free 플랜이라 백업이 없다. 그래서 엔진이 단어장 변경 시마다 기기에 전체 사본을 남긴다 — 별도 IndexedDB `SnapQuizBackups`(스토어 `snapshots`), 없으면 localStorage, Node에서는 인메모리. 단어 저장소와 **다른 DB**라서 테이블을 통째로 비워도 사본은 남는다. 추가·수정·가져오기 후에, 그리고 삭제·전체삭제·그룹병합 **직전에** 찍는다. 최근 10개를 굴리되 가장 큰 스냅샷은 절대 밀려나지 않는다(전체 삭제 후 잔변경 몇 번으로 유실되는 걸 막기 위함). API는 `snapshotNow(reason)` / `listBackups()` / `restoreBackup(id)`이고, 복원은 id 기준 upsert라 **합쳐질 뿐 지우지 않는다**. UI는 설정 → 🛟 백업에서 되살리기. 스냅샷 실패는 로그만 남기고 삼킨다 — 백업 때문에 저장이 깨지면 안 된다.

## Deployment

GitHub `Scottie84/spelling-bee-app` ↔ Vercel 프로젝트 `spelling-bee-app-egu1` 연동:
- `main` 푸시 → 프로덕션 자동 배포 (https://spelling-bee-app-egu1.vercel.app)
- 다른 브랜치 푸시 → 프리뷰 배포

작업 흐름: 기능 브랜치에서 작업·검증 → 사용자 확인 후 main에 병합·푸시. Vercel 빌드는 `vercel.json`의 `node build_vercel.mjs`가 수행하므로 로컬 `dist/`나 `index.html`을 배포에 쓸 일은 없다.

## Editing rules

- UI/컨트롤러 수정은 `index.template.html`, 엔진 로직은 `engine.js`. 수정 후 `python build.py`로 재빌드해야 로컬 `index.html`에 반영된다. `index.html`을 직접 고치지 말 것.
- `engine.js`에 리터럴 `</script>`를 넣으면 인라인 빌드가 거부된다.
- `build_vercel.mjs`의 치환은 함수 치환을 쓴다 — engine.js 안의 `$&` 같은 시퀀스가 String.replace 특수 패턴으로 해석되는 사고를 막기 위함이니 유지할 것.
