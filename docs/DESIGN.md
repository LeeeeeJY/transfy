# Transfy Design Document

## 1. 프로젝트 개요 (Overview)
**Transfy**는 음악 서비스(Spotify)에서 현재 재생 중인 음악의 가사를 실시간으로 가져와, 사용자가 선택한 언어로 번역하여 싱크(Sync)에 맞춰 보여주는 웹 애플리케이션입니다.

- **목표**: 언어 장벽 없이 음악을 즐길 수 있는 경험 제공
- **주요 기능**:
    - 실시간 재생 정보 연동 (Polling)
    - 실시간 싱크 가사 (Synced Lyrics) 표시 및 자동 스크롤
    - 구글 번역 API를 이용한 다국어 가사 번역
    - 반응형 웹 디자인 (Mobile/Desktop)

## 2. 기술 스택 (Tech Stack)
- **Frontend Framework**: Next.js 16 (App Router)
- **Language**: TypeScript
- **Styling**: Tailwind CSS
- **State Management**: Zustand (Global Player State)
- **Auth**: NextAuth.js (Spotify Provider)
- **Analytics**: Vercel Web Analytics (`@vercel/analytics`)
- **Cache**: Next.js 데이터 캐시 (배포 환경에서는 Vercel Data Cache) — 가사 원문 7일, 번역 결과 30일
- **External APIs**:
    - Spotify Web API (Playback State)
    - LRCLIB (Open Source Lyrics API)
    - Google Translate API (google-translate-api-x)

> 별도의 데이터베이스는 사용하지 않습니다. 예전에는 Supabase에 번역 캐시와
> 접속 로그를 저장했지만, 무료 플랜에서 프로젝트가 일정 기간 후 자동으로
> 일시 중지되어 서비스가 멈추는 문제가 있었습니다. 번역 캐시는 Next.js
> 데이터 캐시로, 접속 통계는 Vercel Web Analytics로 각각 옮겼습니다.

## 3. 시스템 아키텍처 (Architecture)

### 3.1 데이터 흐름 (Data Flow)
1. **인증 (Auth)**: 사용자가 `NextAuth`를 통해 Spotify 계정으로 로그인합니다.
2. **상태 동기화 (Sync)**:
    - **Spotify**: 클라이언트(`useSpotifyPoller`)가 주기적으로 API를 호출하여 재생 정보를 가져옵니다.
    - 폴링 사이의 재생 위치는 `src/lib/playback-clock.ts`의 시계가 이어 줍니다. 자세한
      규칙은 아래 3.1.3에 정리했습니다.
3. **가사 검색 (Lyrics Fetching)**:
    - 트랙이 변경되면 `LRCLIB` API에 `track_name`, `artist_name`, `duration`을 보내 싱크 가사를 요청합니다.
    - 조회한 가사 원문은 7일간 서버 캐시에 저장하므로, LRCLIB가 일시적으로 응답하지
      않아도 이미 조회한 곡은 가사를 계속 보여 줍니다. "가사 없음"은 캐시하지 않아서,
      나중에 가사가 등록되면 바로 반영됩니다.
    - 가사가 없으면 에러 메시지를 표시합니다.
4. **번역 (Translation)**:
    - 가져온 가사는 서버 액션(`translateLines`)을 통해 구글 번역 API로 전송됩니다.
    - 번역 결과는 `unstable_cache`로 감싸 30일간 서버 캐시에 저장하므로, 같은 곡과
      같은 언어 조합은 한 번만 번역합니다. 캐시 계층에 문제가 생기면 캐시를 건너뛰고
      번역을 다시 시도하여 기능 자체는 계속 동작합니다.
    - 번역된 텍스트는 원문 가사 객체에 병합되어 상태 관리 스토어(`usePlayerStore`)에 저장됩니다.
5. **렌더링 (Rendering)**:
    - `LyricsView` 컴포넌트는 `progress_ms`와 가사 타임스탬프를 비교하여 현재 활성 라인을 강조하고 자동으로 스크롤합니다.

### 3.1.1 곡 식별 (Track Identity)
검색 결과나 차트에서 곡을 선택하면 `/track/{artist}/{title}?id={트랙 ID}&src={spotify|itunes}`
형태로 이동합니다. 상세 페이지는 이 ID로 곡을 직접 조회하기 때문에, 제목으로 다시
검색하다가 동명이곡이나 리믹스가 열리는 일이 없습니다. ID가 없는 접속(검색 엔진 유입,
직접 입력)에서는 제목으로 검색한 뒤 `normalizeForMatch`로 표기를 정규화해 아티스트와
제목이 확실히 일치하는 후보만 채택하고, 없으면 URL의 값을 그대로 사용합니다.

또한 사용자가 직접 선택한 곡은 `pinnedTrackId`로 고정해 두므로, 스포티파이에서
다른 곡이 재생 중이어도 폴러가 화면의 곡 정보를 덮어쓰지 않습니다.

가사 화면의 주소에는 처음 연 곡이 남아 있습니다. 재생을 따라가며 곡이 바뀐 뒤에
화면이 새로고침되면(휴대폰 브라우저가 백그라운드의 탭을 메모리에서 내렸다가 다시
불러오는 경우 포함) 주소의 곡으로 다시 고정되는데, 이 곡은 사용자가 고른 곡이
아닙니다. `src/lib/follow-memory.ts`가 "이 주소에서 재생을 따라가고 있었다"는 사실을
sessionStorage에 남겨 두었다가, 같은 주소가 새로고침으로 다시 열렸을 때만
`pinIsProvisional`(임시 고정)로 표시합니다. 폴러는 임시 고정을 재생 중인 곡이 확인되는
대로 풀고 재생을 따라갑니다. 화면을 한 번이라도 이동한 뒤에 같은 주소로 들어오는 것은
사용자가 그 곡을 고른 것이므로 임시 고정으로 보지 않습니다.

### 3.1.2 표시 이름 (Display Names)
스포티파이와 아이튠즈 미국 스토어는 국내 발매곡도 로마자 표기로 돌려줍니다("IU",
"BTS"). `src/lib/itunes-locale.ts`는 아이튠즈 lookup을 사용자의 표시 언어에 해당하는
스토어프론트(한국어면 `country=KR&lang=ko_kr`)로 호출해 발매 당시의 표기("아이유",
"방탄소년단", "라일락")를 가져옵니다. 한국 스토어프론트는 검색이 항상 0건이므로,
검색은 미국 스토어로 하고 이름만 다시 조회합니다.

여기서 얻은 이름은 화면에 보여 줄 때만 씁니다. LRCLIB 가사 조회, 재생 중인 곡 판정,
주소 생성에는 원래 표기를 그대로 써야 하므로, 스토어에서도 `localizedTitle`과
`localizedArtist`로 분리해 보관하고 목록에서는 `displayTitle`, `displayArtist`로
전달합니다. 결과가 로마자 표기 그대로라면 다른 발매본의 이름을 잘못 붙이지 않도록
바꾸지 않고, 조회 결과는 30일간 캐시합니다.

### 3.1.3 재생 위치 동기화 (Playback Position)
스포티파이의 재생 위치는 3초에 한 번만 확인할 수 있으므로, 그 사이에는 마지막으로
확인한 위치에 흐른 시간을 더해 화면을 움직입니다. 이때 지켜야 하는 원칙은
**화면의 위치가 시간이 지나면 반드시 실제 재생 위치로 돌아와야 한다**는 것입니다.
다른 앱을 보는 사이에 재생이 잠깐 끊기거나 응답이 늦어 위치가 어긋나더라도, 곡이
끝날 때까지 어긋난 채로 남으면 안 됩니다.

- **측정 범위**: 스포티파이는 요청을 받은 뒤 응답을 보내기 전의 어느 순간에 위치를
  잽니다. 따라서 응답을 받은 시점의 실제 위치는 "알려 준 위치"와 "알려 준 위치 + 왕복
  시간" 사이에 있습니다. 화면의 위치가 이 범위 안이면 그대로 두고, 벗어났을 때만
  고칩니다. 화면을 다시 켠 직후처럼 응답이 느릴 때는 범위가 넓어져서, 느린 응답
  하나가 멀쩡한 위치를 흔들지 못합니다.
- **뒤처졌을 때**: 바로 앞으로 옮깁니다.
- **조금 앞섰을 때(1.5초 이내)**: 위치를 뒤로 옮기면 가사 줄이 되돌아가며 화면이
  튀므로, 절반 속도로 흘려서 실제 위치가 따라오게 합니다.
- **많이 앞섰을 때**: 사용자가 되감은 것이므로 바로 옮깁니다.

폴링 자체도 스스로 회복하도록 되어 있습니다. 타이머는 멈추지 않고 돌되 화면이 가려진
동안에는 조회만 건너뛰므로, 화면이 다시 보인다는 이벤트를 놓쳐도 다음 주기에 조회를
재개합니다. 조회 실패는 "재생 중인 곡 없음"과 구분하여 지금 상태를 유지하고(15초 넘게
확인하지 못하면 재생 중 표시만 내립니다), 토큰이 만료되어 401이 오면
`useSessionRefresh`로 세션을 갱신합니다. 화면이 멈춰 있던 동안 묵은 응답과, 순서가
뒤바뀌어 늦게 도착한 응답은 버립니다.

NextAuth의 `refetchOnWindowFocus`는 꺼 두었습니다. 창으로 돌아올 때의 세션 조회가
실패하면 세션을 비워 버리는데, 휴대폰에서는 다른 앱에서 돌아온 직후에 첫 요청이
실패하는 일이 흔해서 화면이 로그아웃된 것처럼 바뀌었습니다. 같은 갱신을 실패해도
세션을 지우지 않는 `update()`로 `useSessionRefresh`가 대신 합니다.

### 3.2 상태 관리 (Zustand Store)
`usePlayerStore`는 애플리케이션의 전역 상태를 관리합니다.
- **Playback**: `isPlaying`, `trackId`, `pinnedTrackId`, `pinIsProvisional`, `title`, `artist`, `progressMs`
- **Display**: `localizedTitle`, `localizedArtist` (발매 지역 표기. 조회에는 쓰지 않습니다)
- **Lyrics**: `lyrics` (Array of time, text, translation), `isLoadingLyrics`, `isTranslating`
- **Settings**: `showTranslation`, `targetLanguage`

## 4. 디렉토리 구조 (Directory Structure)
```
src/
├── app/
│   ├── api/auth/       # NextAuth 핸들러
│   ├── actions/        # Server Actions (번역 로직)
│   ├── layout.tsx      # 전역 레이아웃 (Providers)
│   └── page.tsx        # 메인 페이지 (로그인/플레이어)
├── components/
│   ├── LyricsView.tsx  # 가사 뷰어 (자동 스크롤)
│   ├── PlayerControls.tsx # 하단 컨트롤바 (언어 설정 등)
├── hooks/
│   ├── useLyricsFetcher.ts # 가사 검색 및 번역 로직
│   ├── useSessionRefresh.ts # 세션(액세스 토큰) 갱신
│   └── useSpotifyPoller.ts # 스포티파이 폴링 훅
├── lib/
│   ├── auth.ts         # NextAuth 설정
│   ├── follow-memory.ts # 새로고침 뒤에도 재생 따라가기를 이어 가기 위한 기록
│   ├── lrclib.ts       # 가사 API 헬퍼
│   ├── playback-clock.ts # 폴링 사이의 재생 위치 계산
│   └── spotify.ts      # 스포티파이 API 헬퍼
└── store/
    └── usePlayerStore.ts # Zustand 스토어
```

## 5. 트러블슈팅 및 제약사항 (Known Issues)

### 5.1 스포티파이 신규 앱 생성 제한
- **현상**: 2024년 5월 기준(추정), 스포티파이 개발자 대시보드에서 신규 앱 생성이 "시스템 점검" 사유로 일시 중단됨.
- **영향**: 신규 `Client ID` 발급이 불가능하여, 로컬 개발 환경에서 스포티파이 로그인 기능을 테스트하기 어려울 수 있음.
- **대응 방안**:
    1. 제한이 풀릴 때까지 대기
    2. 기존에 발급받은 키가 있다면 재사용
    3. 스포티파이 연동 없이 '수동 검색 모드' 추가 개발 고려

### 5.2 번역 API 제한
- `google-translate-api-x`는 비공식 무료 라이브러리로, 과도한 요청 시 차단될 수 있습니다. 상용화 단계에서는 Google Cloud Translation API(유료)로 교체하는 것을 권장합니다.

## 6. 향후 계획 (Roadmap)
- [ ] 수동 검색 기능 추가 (스포티파이 계정 없는 사용자용)
- [ ] Musixmatch API 연동 검토 (가사 정확도 향상 시)
- [ ] PWA (Progressive Web App) 적용으로 모바일 앱 경험 제공
