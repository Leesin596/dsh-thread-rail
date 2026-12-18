# dsh-thread-rail

A compact, searchable turn rail for DeepSeek Harness (DSH) conversations. It adds a quiet column of ticks beside the chat column and makes every turn easy to preview, search, and jump to.

## 功能

- **极简轮次刻度**：在聊天列右侧的槽位里，每个用户轮次对应一条短横线；悬停或键盘聚焦时显示预览卡片（问题、回答、轮次、时间、图片数）。
- **搜索全部轮次**：点击刻度条顶部的搜索图标，或在刻度条内按 `/`，打开搜索面板。支持对提问和回答做多关键词 AND 搜索、↑/↓ 选择、Enter 跳转、Esc 关闭，点击空白处也会关闭。
- **当前轮次跟随**：监听会话滚动容器的滚动；当会话位于末尾时高亮最新轮次，否则按可见区域约 30% 处的用户消息行计算。点击跳转后高亮固定在目标轮次，直到下一次主动滚动（滚轮、触摸、拖动或键盘）。
- **深历史跳转**：目标轮次尚未加载时，优先调用 `session.loadThrough(seq)`（使用用户消息事件的 seq），随后等待目标行出现；如果不可用或未命中，则回退到 `session.loadOlder()` 分页循环。跳转失败会恢复跟随。
- **保留原生滚动体验**：不修改滚动容器的滚动条，不注入全局滚动监听，不使用平滑滚动；跳转是瞬时的。
- **只在需要时隐藏官方导航**：当本导航条真正显示，或检测到官方 `turnOutline` 仍包含本插件已隐藏的轮次时，通过 `html.dsh-thread-rail-hide-native` 类隐藏官方 TurnNavigator；宽度不足、数据一致或卸载时自动恢复。
- 没有常驻药丸、悬浮展开、收藏或快捷填充；搜索是唯一的辅助入口，不修改用户输入框。

## 安装

### 从插件市场安装

在 DSH Desktop 的 dshmarket 中搜索 `dsh-thread-rail`（或 `Leesin596/dsh-thread-rail`）并安装。安装或更新后需要**完全退出并重新打开 DSH Desktop**，host 投影和客户端模块才能一起生效。

### 手动安装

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

## 数据与行为

Host 侧只注册一个会话投影 `threadRail`：

- 对每个轮次保存 `{ turn, seq, time, prompt, answer, images }`；
- prompt 最多 200 字符，answer 最多 420 字符，存储时先压平空白；
- `seq` 取用户消息事件的序号，用于 `loadThrough` 深跳转；
- 内部追踪 prompt/answer/draft 的事件序号（不通过 wire 暴露）：遇到 dsh-revert 的 `rewind-*` 标记时，按其 `replace` 范围和 `sourceEventSeqs` 移除被撤回提示的轮次、清空被撤回回答和当前草稿；
- 投影 `stateVersion` 为 2，版本提升会让旧投影缓存失效并从头重建；
- 客户端以这个投影为权威数据源；只有它尚未加载（`undefined`）时才回退到内置 `turnOutline`，已经加载的空数组不会回退。

普通的 `surfaceOp: replace`（例如 compaction）不会删除刻度：DSH 的 whole-log 用户转录会保留这些 append-origin 行，内置 `turnOutline` 的设计也是保留全部轮次，本插件保持一致。

本插件没有网络请求、没有额外端口、不读写文件，也不修改用户输入框内容。

## 开发与测试

```sh
npm install
npm test
npm run check
```

Client 测试使用 jsdom 与 React 18，覆盖几何定位、原生导航隐藏/恢复、搜索过滤与键盘操作、跳转与固定高亮、`loadThrough` 深跳转、`loadOlder` 回退、末尾跟随、`turnOutline` 回退，以及 rewind 替换与旧 outline 抑制。

## 主要文件

- `index.js` — host 侧 `threadRail` 会话投影
- `client.js` — 客户端导航条、预览、搜索面板与跳转逻辑
- `test/host.test.mjs` — 投影与预览处理测试
- `test/client.test.mjs` — jsdom 集成测试

## 许可

[MIT](./LICENSE)
