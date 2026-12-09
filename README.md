# claude-mods

Claude Code에서 쓰는 개인 mod 모음입니다.

## 들어 있는 mod

| 이름 | 하는 일 |
| --- | --- |
| `work-board` | 오른쪽 패널에 업무판(할 일 · 진행 중 · 한 일)과 토큰 사용량 그래프를 보여 줍니다. `/board`로 열 수 있습니다. |

## 설치

터미널의 Claude Code 프롬프트에서:

```
/plugin install work-board --marketplace jong9181-cloud/claude-mods
```

셸에서:

```
claude plugin install work-board --marketplace jong9181-cloud/claude-mods
```

데스크톱 앱에서는 입력창 옆 **+** → **Plugins** → **Add marketplace**에 `jong9181-cloud/claude-mods`를 넣은 뒤 **Add plugin**을 누릅니다.

공개 저장소라서 로그인 없이 설치할 수 있습니다. 다른 세션이나 다른 PC에는 이 저장소 링크만 주면 됩니다.

## 프로젝트에 등록하기 (클라우드 세션 포함)

프로젝트의 `.claude/settings.json`에 아래를 넣으면, 그 프로젝트를 여는 세션이 업무판을 불러옵니다.

```json
{
  "extraKnownMarketplaces": {
    "claude-mods": { "source": { "source": "github", "repo": "jong9181-cloud/claude-mods" } }
  },
  "enabledPlugins": { "work-board@claude-mods": true }
}
```
