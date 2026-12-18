# dsh-thread-rail

[![GitHub release](https://img.shields.io/github/v/release/Leesin596/dsh-thread-rail?style=flat-square)](https://github.com/Leesin596/dsh-thread-rail/releases/latest)
[![GitHub stars](https://img.shields.io/github/stars/Leesin596/dsh-thread-rail?style=flat-square&label=stars)](https://github.com/Leesin596/dsh-thread-rail/stargazers)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

[English](README.en.md) | [简体中文](README.md)

![dsh-thread-rail](assets/hero.png)

**A quiet, previewable, searchable turn rail for long DeepSeek Harness conversations.** One tick per user turn: hover for a preview, click to jump. However long the session gets, it is easy to find your way back.

> If this saves you some scrolling, please consider giving the project a **Star ⭐** or sharing it with other DSH users. Every star helps more people discover it on GitHub and in plugin directories.

## Why this exists

DSH conversations can get very long. Digging back through one answer often means hunting through a long message stream and a scrollbar. `dsh-thread-rail` leaves your composer and reading flow alone and adds a light rail beside the chat column: **see at a glance who asked what and how it was answered, then jump straight to any turn.**

## Features

- **Minimal turn ticks** — one short line per user turn. Hover or keyboard-focus a tick to preview the prompt, an answer excerpt, turn number, time, and image count.
- **Search every turn** — click the search icon at the top of the rail or press `/` inside the rail to open the search panel. Multi-keyword AND search across prompts and answers, with `↑` / `↓` navigation, `Enter` to jump, and `Esc` to close. Clicking outside also closes it.
- **Active-turn tracking** — highlights the newest turn when the conversation is at the tail; otherwise it tracks the user-message row at roughly 30% of the visible area. A jump pins the target highlight until the next intentional scroll (wheel, touch, drag, or keyboard).
- **Deep-history jumps** — if the target turn is not loaded, it uses `session.loadThrough(seq)` (the user-message event seq) and waits for the row. If that path is unavailable or misses, it falls back to a `session.loadOlder()` paging loop. A failed jump restores normal tracking.
- **Native scrolling, preserved** — no scrollbar changes, no global scroll listeners, no smooth scrolling; jumps are instant.
- **Hides the native navigator only when needed** — while the rail is actually shown, or when the built-in `turnOutline` still contains a turn this plugin has hidden, `html.dsh-thread-rail-hide-native` hides the native TurnNavigator. It comes back automatically when the gutter is too narrow, the data agrees, or the plugin unmounts.
- **Works with rewinds and compaction** — recognizes `rewind-*` replacement markers so reverted turns do not leave ticks behind, while ordinary `surfaceOp: replace` events (such as compaction) keep their whole-log turns.
- No persistent pill, hover expansion, favorites, or quick-fill controls. Search is the only auxiliary entry point, and the composer is never modified.

### Hover preview

![Hover preview illustration](assets/rail-preview.png)

*Illustrative mockup with fictional demo data: hover a tick to preview the prompt, answer excerpt, turn, and time, then click to jump.*

### Turn search

![Turn search illustration](assets/rail-search.png)

*Illustrative mockup with fictional demo data: search prompts and answers, combine keywords, and navigate with the keyboard.*

## Install

### From the plugin market

In DSH Desktop, open dshmarket and search for `dsh-thread-rail` (or `Leesin596/dsh-thread-rail`). The plugin has been submitted to the [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) catalog ([PR #24311](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/24311)); it will appear in the market after the catalog updates. If it is not searchable yet, install it from the GitHub Release below.

**Fully quit and reopen DSH Desktop** after installing or updating so both the host projection and the client module load.

### From the GitHub Release

Download `dsh-thread-rail.tgz` from the [latest release](https://github.com/Leesin596/dsh-thread-rail/releases/latest), then install it into a supported profile:

```sh
dsh plugin --profile web add /absolute/path/to/dsh-thread-rail.tgz
```

For development you can also point at a local checkout:

```sh
dsh plugin --profile web add /absolute/path/to/dsh-thread-rail
```

The DSH Desktop `desktop` profile is managed by the desktop plugin manager. Prefer dshmarket or the desktop's built-in command for that profile rather than managing it from an external npm CLI.

## Compatibility

- DSH `>=0.2.0-rc.1 <0.3.0`
- Profiles: `desktop`, `web`
- Verified on DSH Desktop 0.2.3-alpha.4
- Needs the `conversation.input.dock` slot provided by `@deepseek-ai/dsh-client-ui-conversation`

## Data, privacy, and behavior

- The host registers one session projection, `threadRail`, saving `{ turn, seq, time, prompt, answer, images }` per turn.
- Prompts are capped at 200 characters and answers at 420; whitespace is collapsed before storage.
- `seq` is the user-message event sequence used for deep jumps. The projection tracks prompt/answer/draft event sequences internally and does not expose them on the wire.
- Projection `stateVersion` is 2; a version bump invalidates old cached state and rebuilds it from scratch.
- On the client, `threadRail` is the authoritative source. It falls back to the built-in `turnOutline` only while `threadRail` is not loaded (`undefined`); a loaded empty array is never replaced by fallback data.
- **The plugin makes no network requests, opens no extra ports, reads and writes no files, and does not modify the composer.**
- The screenshots in this README are illustrative mockups rendered with fictional demo data. They contain no real user conversation.

## Development and tests

```sh
npm ci
npm test
npm run check
```

Client tests use jsdom and React 18 and cover geometry, native-navigator hiding/restoration, search filtering and keyboard controls, jump pinning, `loadThrough` deep jumps, `loadOlder` fallback, tail tracking, `turnOutline` fallback, and rewind replacements with stale-outline suppression. There are currently 27 tests.

## Feedback and contributing

- Found a bug or have an idea? Open an [issue](https://github.com/Leesin596/dsh-thread-rail/issues).
- Enjoying the plugin? Give it a **Star ⭐** so more DSH users can find it, and share it in the [Show Your Plugins!](https://github.com/deepseek-ai/deepseek-harness/discussions) community space or your favorite DSH community.
- If you would like to help spread the word, link to the repository and use the preview images above.

`dsh-thread-rail` is an independent community plugin and is not affiliated with DeepSeek.

## License

[MIT](./LICENSE)
