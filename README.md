# claude-mods

Claude Code에 붙여 쓰는 mod(플러그인) 모음입니다. 공개 저장소라 로그인 없이 설치할 수 있습니다.

| mod | 하는 일 |
| --- | --- |
| [haword-board](haword-board/README.md) | 오른쪽 패널에 Claude 작업 진행(진행 중 · 할 일 · 한 일), 한도 소진 예측, 요일별 · 모델별 사용량(API 환산), 하위 에이전트 · 백그라운드 작업을 보여 주고, 입력창 위에 모델 · 브랜치 · 컨텍스트 · 한도를 모은 HUD 한 줄을 붙입니다 |

## 설치

한 번 설치하면, 그 뒤로 새로 여는 Claude Code 세션마다 자동으로 붙습니다.

### Claude 데스크톱 앱 (Code 탭)

1. 입력창 옆 **+** → **Plugins** → **Add marketplace**를 누릅니다.
2. `jong9181-cloud/claude-mods`를 넣습니다.
3. 목록에서 **haword-board**를 고르고 **Add plugin**을 누릅니다.
4. 새 세션을 엽니다. 패널이 안 보이면 입력창에 `/board`를 입력합니다.

### 터미널

Claude Code 프롬프트에서:

```
/plugin install haword-board --marketplace jong9181-cloud/claude-mods
```

셸에서:

```
claude plugin install haword-board --marketplace jong9181-cloud/claude-mods
```

`Add marketplace?`가 나오면 `y`, 설치 범위는 기본값(user)을 고릅니다.

## 업데이트 · 삭제

> 예전 이름 **work-board**로 설치했다면 0.9.0부터 이름이 **haword-board**로 바뀌었습니다. 예전 것을 지우고(`claude plugin uninstall work-board`) 위 방법으로 새로 설치하세요. 새 이름으로 처음 켤 때 사용량 기록을 몇 분 동안 다시 읽고, HUD·보기 설정은 기본값으로 돌아갑니다.

```
claude plugin update haword-board
claude plugin uninstall haword-board
```

데스크톱 앱에서는 **+** → **Plugins**에서 같은 일을 할 수 있습니다.

## 프로젝트에 등록하기 (선택)

특정 프로젝트를 여는 모든 세션(클라우드 세션 포함)에 자동으로 붙이려면, 그 프로젝트의 `.claude/settings.json`에 아래를 넣습니다.

```json
{
  "extraKnownMarketplaces": {
    "claude-mods": { "source": { "source": "github", "repo": "jong9181-cloud/claude-mods" } }
  },
  "enabledPlugins": { "haword-board@claude-mods": true }
}
```
