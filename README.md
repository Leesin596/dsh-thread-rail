# dsh-thread-rail

[![GitHub release](https://img.shields.io/github/v/release/Leesin596/dsh-thread-rail?style=flat-square)](https://github.com/Leesin596/dsh-thread-rail/releases/latest)
[![GitHub stars](https://img.shields.io/github/stars/Leesin596/dsh-thread-rail?style=flat-square&label=stars)](https://github.com/Leesin596/dsh-thread-rail/stargazers)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)

[简体中文](README.md) | [English](README.en.md)

![dsh-thread-rail](assets/hero.png)

**给 DeepSeek Harness 的长对话，加一条安静、可预览、可搜索的右侧轮次导航轨。** 一轮一条短横线，悬停看摘要，点击直接抵达；打开的会话再长，也不容易迷路。

> 如果它帮你少翻了几屏，欢迎点个 **Star ⭐**，或者把它分享给一起使用 DSH 的朋友。每一个 Star 都能让更多人在 GitHub 和插件目录里发现这个项目。

## 为什么做这个

DSH 的会话可以很长。回头找某一轮的回答时，往往要在滚动条和漫长的消息流里反复翻找。`dsh-thread-rail` 不改变输入方式和阅读习惯，只在聊天列右侧放一条轻盈的刻度轨：**谁在什么时间问了什么、回答了什么，一眼就能扫到；想去哪一轮，点一下就跳过去。**

## 功能

- **极简轮次刻度**：每个用户轮次对应一条短横线。悬停或键盘聚焦时显示预览卡片：提问、回答摘要、轮次、时间、图片数。
- **搜索全部轮次**：点击刻度条顶部的搜索图标，或在刻度条内按 `/`，打开搜索面板。对提问和回答做多关键词 AND 搜索，支持 `↑` / `↓` 选择、`Enter` 跳转、`Esc` 关闭，点击空白处也会关闭。
- **当前轮次跟随**：会话位于末尾时高亮最新轮次；否则按可见区域约 30% 处的用户消息行计算。点击跳转后高亮固定在目标轮次，直到下一次主动滚动（滚轮、触摸、拖动或键盘）。
- **深历史跳转**：目标轮次尚未加载时，优先调用 `session.loadThrough(seq)`（使用用户消息事件的 seq），随后等待目标行出现；如果不可用或未命中，则回退到 `session.loadOlder()` 分页循环。跳转失败会恢复跟随。
- **保留原生滚动体验**：不修改滚动条，不注入全局滚动监听，不使用平滑滚动；跳转是瞬时的。
- **只在需要时隐藏官方导航**：当本导航条真正显示，或检测到官方 `turnOutline` 仍包含本插件已隐藏的轮次时，通过 `html.dsh-thread-rail-hide-native` 类隐藏官方 TurnNavigator；宽度不足、数据一致或卸载时自动恢复。
- **适应撤销与压缩**：识别 `rewind-*` 替换标记，已撤回的轮次不再占用刻度；普通 `surfaceOp: replace`（例如 compaction）保留历史轮次。
- 没有常驻药丸、悬浮展开、收藏或快捷填充；搜索是唯一的辅助入口，不修改用户输入框。

### 悬停预览

![悬停预览示意](assets/rail-preview.png)

*界面示意，使用虚构演示数据：悬停刻度查看问题、回答摘要、轮次与时间，点击跳到对应轮次。*

### 搜索轮次

![搜索轮次示意](assets/rail-search.png)

*界面示意，使用虚构演示数据：一次搜索提问与回答；支持多个关键词、键盘选择和回车跳转。*

## 安装

### 从插件市场安装

在 DSH Desktop 的 dshmarket 中搜索 `dsh-thread-rail`（或 `Leesin596/dsh-thread-rail`）并安装。插件已提交到 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 目录（[PR #24311](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/24311)）；目录刷新后即可在市场中找到。如果暂时没搜到，请直接使用下面的 Release 安装。

安装或更新后需要**完全退出并重新打开 DSH Desktop**，host 投影和客户端模块才会一起生效。

### 从 GitHub Release 安装

下载 [最新 Release](https://github.com/Leesin596/dsh-thread-rail/releases/latest) 的 `dsh-thread-rail.tgz`，然后在支持的 profile 中安装：

```sh
dsh plugin --profile web add /absolute/path/to/dsh-thread-rail.tgz
```

开发时也可以直接指向本地目录：

```sh
dsh plugin --profile web add /absolute/path/to/dsh-thread-rail
```

DSH Desktop 的 `desktop` profile 由桌面端的插件管理入口维护，通常应通过 dshmarket 或桌面端内置命令安装，而不是从外部 npm CLI 直接管理。

## 兼容性

- DSH `>=0.2.0-rc.1 <0.3.0`
- Profile：`desktop`、`web`
- 已在 DSH Desktop 0.2.3-alpha.4 上验证
- 需要 `@deepseek-ai/dsh-client-ui-conversation` 提供的 `conversation.input.dock` 槽位

## 数据、隐私与行为

- Host 侧只注册一个会话投影 `threadRail`，每轮保存 `{ turn, seq, time, prompt, answer, images }`。
- prompt 最多 200 字符，answer 最多 420 字符，存储时先压平空白。
- `seq` 取用户消息事件的序号，用于深跳转；内部追踪 prompt/answer/draft 事件序号（不通过 wire 暴露）。
- 投影 `stateVersion` 为 2，版本提升会让旧缓存失效并从头重建。
- 客户端以 `threadRail` 为权威数据源；只有它尚未加载（`undefined`）时才回退到内置 `turnOutline`，已加载的空数组不会回退。
- **本插件没有网络请求、没有额外端口、不读写文件，也不修改用户输入框内容。**
- 本 README 中的界面图均为使用虚构演示数据制作的示意 mockup，不包含真实用户会话。

## 开发与测试

```sh
npm ci
npm test
npm run check
```

Client 测试使用 jsdom 与 React 18，覆盖几何定位、原生导航隐藏/恢复、搜索过滤与键盘操作、跳转与固定高亮、`loadThrough` 深跳转、`loadOlder` 回退、末尾跟随、`turnOutline` 回退，以及 rewind 替换与旧 outline 抑制。当前共 27 个测试。

## 反馈与参与

- 发现问题或有功能想法：欢迎提交 [Issue](https://github.com/Leesin596/dsh-thread-rail/issues)。
- 觉得好用：点一个 **Star ⭐**，让更多 DSH 用户看到它；也欢迎在 [Show Your Plugins!](https://github.com/deepseek-ai/deepseek-harness/discussions) 或你常用的 DSH 社区里分享。
- 如果你愿意帮忙推广，可以直接引用仓库链接和上面的展示图。

`dsh-thread-rail` 是独立社区插件，与 DeepSeek 官方无关。

## 许可

[MIT](./LICENSE)
