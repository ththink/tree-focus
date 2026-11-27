# 🌳 Focus Tree — 초집중 프로그램

| 구성 | 역할 |
|---|---|
| `extension/` 크롬 확장 | 차단 사이트 → 10문항 문턱 → 5/10/15분 통행권, 세션 중 허용 사이트 외 접속 시 전체화면 경고, 집중 시간 기록, 나무 표시 |
| `desktop/` Windows 앱 | 세션 중 허용 앱 외 프로그램 사용 시 전체화면 경고, 허용 앱 사용 시간 기록, 나무 표시 |
| `supabase/schema.sql` | 클라우드 DB (설정·목표·세션·기록), 사용자별 RLS |

나무는 집중 **10분마다 1단계** 성장 (가지·잎 추가 + 크기 증가). 목표의 "나무 완성 시간"(기본 50시간)을 채우면 열매가 맺힙니다.
확장과 데스크톱은 같은 분(minute)을 중복 기록하지 않습니다.

## 1. Supabase 준비 (5분)
1. https://supabase.com 가입 → **New project** (무료 플랜)
2. 좌측 **SQL Editor** → `supabase/schema.sql` 내용 붙여넣기 → **Run**
3. **Project Settings → API** 에서 `Project URL`, `anon public` 키 복사
4. (선택) **Authentication → Providers → Email** 에서 "Confirm email" 을 끄면 가입 즉시 로그인 가능

## 2. 크롬 확장 설치
1. 크롬 주소창 `chrome://extensions` → 우측 상단 **개발자 모드** 켜기
2. **압축해제된 확장 프로그램을 로드** → `extension` 폴더 선택
3. 확장 아이콘 → **설정** → Supabase URL/Key 저장 → 회원가입/로그인 → 목표 추가
4. 차단/허용 사이트, 허용 앱, 질문 10개 편집 후 저장

(Edge·Whale 도 같은 방법으로 설치 가능)

## 3. Windows 앱
1. Python 3.10+ 설치 (설치 시 "Add to PATH" 체크)
2. `desktop\build.bat` 더블클릭 → `desktop\dist\FocusTree.exe` 생성
3. 실행 → 같은 Supabase URL/Key/계정으로 로그인 → "Windows 시작 시 실행" 체크 권장

빌드 없이 실행: `pip install -r desktop\requirements.txt` 후 `python desktop\app.py`

## 판정 규칙
- **업무**: 허용 사이트(확장) / 허용 앱(데스크톱) → 1분 중 절반 이상이면 그 1분 기록
- **이탈**: 세션 중 그 외 사이트·앱 → 즉시 전체화면 경고 (업무 복귀 / 허용 목록 추가 / 세션 종료)
- **중립**: 새 탭, 탐색기·시작 메뉴, 통행권이 유효한 차단 사이트 → 경고도 기록도 없음
- 브라우저(Chrome/Edge/Whale) 안은 확장이, 그 밖은 데스크톱 앱이 판정

## 다른 사람에게 배포할 때
- `extension/lib/config.js`, `desktop/supa.py` 상단에 Supabase URL·anon key 를 넣으면 사용자는 가입/로그인만 하면 됨 (RLS로 사용자 간 데이터 격리)
- 확장: 크롬 웹스토어 등록 (개발자 등록비 $5), 데스크톱: `FocusTree.exe` 배포 (코드 서명 권장)
