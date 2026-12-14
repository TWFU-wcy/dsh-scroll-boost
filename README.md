# dsh-scroll-boost

一个**纯客户端**的 DeepSeek Harness Web GUI 滚动优化插件。

它不卸载插件、不改 React 组件、不改主题，也不降低画面质量：只在空闲时给「真正可滚动容器里的
长列表直接子行」加上 `content-visibility: auto`，让浏览器跳过屏幕外行的布局与绘制，从而减少
滚动时的合成和重排压力。

[![GitHub](https://img.shields.io/badge/GitHub-TWFU--wcy%2Fdsh--scroll--boost-181717?logo=github)](https://github.com/TWFU-wcy/dsh-scroll-boost)
[![Release](https://img.shields.io/github/v/release/TWFU-wcy/dsh-scroll-boost?label=release)](https://github.com/TWFU-wcy/dsh-scroll-boost/releases)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

## 解决什么问题

安装 `@changfenhuang/dsh-genui` 等会在 DOM 中生成大量围栏内容的插件后，长会话滚动可能出现掉帧。
根因通常是浏览器仍在对整页 DOM 做布局/绘制，而滚动帧预算只有约 16.7ms。

`dsh-scroll-boost` 的做法是：**只让屏幕外的「行」不参与渲染**，屏幕内的画面完全不变。

## 认表面，而不是猜列表

通用做法是「在页面里找一个看起来可滚动的容器，再把它的直接子节点当成行」。这在 DSH 里失效，
因为 **聊天记录被渲染进一个 `display: contents` 的槽位**——槽位自己没有盒子，那套「向下走直到
找到行列表」的搜索永远看不到它。

所以插件直接认 DSH 自己的稳定 `data-*` 表面，并按表面类型决定策略：

| 表面 | 选择器 | 策略 | 原因 |
| --- | --- | --- | --- |
| `chat-flow` | `[data-slot="conversation.chat.flow"]` | 标记其直接子行 + 宽度重测 | 聊天记录没有虚拟化，行数随会话增长；DSH 0.3.0+ 调宽对话列或开关侧栏时自动解除钉高并按宽度桶缓存重测 |
| `conversation-scroll` | `[data-conversation-scroll]` | 只加 `will-change` 提示 | 这是真正的滚动口 |
| `trajectory` | `[data-trajectory-scroll]` | 静态规则只跳内容单元格（虚拟化时自动让位） | 0.2.x 每帧重建行，JS 写的属性活不到绘制；0.3.0+ 检测到 `[data-virtual-spacer]` 原生虚拟化时自动撤下静态规则 |
| `summary-region` | `[data-summary-scroll-region]` | 只加提示 | 摘要区是短列表，不需要跳行 |
| `composer-input` | `[data-input-scroll]` | 只加提示 | 输入框内部滚动口，没有行可跳；认出来是为了滚动时暂停扫描 |
| `approval-panel` | `[data-approval-scroll]` | 只加提示 | 审批卡片内部滚动口，同上 |
| `question-panel` | `[data-question-scroll]` | 只加提示 | 提问面板内部滚动口，同上 |

### 已适配的社区插件

通用「猜列表」扫描很容易误伤使用多列瀑布流、自适应 CSS 网格、容器查询（`@container`）、代码编辑器或自带虚拟滚动的第三方插件。因此插件**默认关闭对未知容器的盲猜接管**：只对下列已核实过真实 DOM 结构的社区插件做分级适配，**未列出的其他插件默认完全不触碰**。

| 插件 | 表面 ID | 策略 | 原因 |
| --- | --- | --- | --- |
| `dsh-better-sidebar` | `plugin-better-sidebar-sidechat` | 仅跳侧栏子聊天消息行（`[data-sidechat-transcript-row]`） | 避开 spacer / 提示条，且绝不触碰其 CodeMirror 编辑器、虚拟文件树与终端 |
| `dsh-better-sidebar` | `plugin-better-sidebar-panels` | 折叠变更列表与操作流屏幕外条目 | 避开 `[data-graph-scroll]` 虚拟提交图、虚拟文件树、编辑器与终端 |
| `@michengai/dsh-archive-manager` | `plugin-archive-manager` | 跳单列归档会话行（`.dsham_settingsList`） | 单列长列表，行高稳定 |
| `@michengai/dsh-skills-manager` | `plugin-skills-manager` | 仅跳技能与仓库行（`.dssm-skill-row` / `.dssm-repo-row`） | 避开懒加载哨兵 `.dssm-catalog-sentinel` 与提示行 |
| `dshmarket` | `plugin-dshmarket` | 折叠瀑布流与主题画廊屏幕外卡片 + 宽度变更自动解除钉高重测 | 兼容独立页与设置弹窗滚动口；宽度变化时解除钉高，确保 `Masonry` 分列与简介展开判断准确 |
| `dsh-context` | `plugin-dsh-context` | 折叠总览会话卡片、统计瓦片与非虚拟化明细行 + 宽度变更重测 | 避开 `.lc-events`、`.lc-fa-list`、`.lc-cmd-list`、`.lc-br-flat`、`.lc-pulse-event-list` 五个自带虚拟滚动列表 |
| `dsh-mcp-manager-plus` | `plugin-mcp-manager-plus` | 折叠 `.mcpmp-list` 内屏幕外 `.mcpmp-card` | 单列长列表，无重排冲突 |
| `dsh-cost-meter` | `plugin-cost-meter` | 折叠费用占比与调用排行列表 | 避开 `.cm-grid-viewport` 虚拟化步骤热力图 |
| `dsh-design-studio` | `plugin-design-studio` | 折叠首页与风格画廊卡片 + 宽度变更重测 | 绝不触碰 `.ddp-stage` 预览画布与 iframe |
| `dsh-pet` | `plugin-pet` | 折叠待办与配置弹出列表屏幕外条目 | 独立弹层单列列表 |
| `@michengai/dsh-agency-agents` | `plugin-agency-agents` | 只给外层面板（`.aag-main-panel`）加提示与滚动避让 | 插件已内置 72px 卡片虚拟滚动，不干扰其虚拟化 |

此外，文档缩放视口 `[data-document-zoom-scrollport]` **有意不认**：它是缩放变换的目标，加合成提示会改变文档的栅格化方式。

## 优化分层

| 层 | 做什么 | 关键点 |
| --- | --- | --- |
| A. 离屏跳过（核心） | 给长列表的直接子行加 `content-visibility: auto` + `contain-intrinsic-block-size` | 先把真实行高写成块轴字面量，不锁定宽度，不改变可见区域 |
| B. 容器提示 | 给面积最大的最多 8 个滚动容器加 `will-change: scroll-position` | 只加属性，不每帧写 DOM；这是唯一会改像素的一层，可用 `setPixelSafe(true)` 关掉 |
| C. 空闲调度 | `requestIdleCallback` 分片扫描，每片约 8ms | 滚动期间暂停扫描/测量，滚动结束后继续 |
| D. 增量维护 | `MutationObserver` 监听 `childList` + 少量关键属性，50ms 去抖 | 新消息到达后只补新增行，不重扫全页 |
| E. 首屏快扫 | 视图挂载后下一帧只标记视口上下 1.5 屏内的行 | 上限 120 行 / 300 次 rect 读，剩下的交给空闲分片 |
| F. 块级跳过 | 长思考正文按直接块子元素加 `content-visibility`，高度先实测再钉 | 仅作用于聊天流 / `[data-variant="think"]` 内的 `[data-markdown-variant="compact"]`，避开 `[hidden]`（含 `hidden="until-found"`），只在正文落定后打标记 |
| G. 步级跳过 | PTC 过程组按 step 跳过：一组一个盒子，而不是几十个段落 | 认 `[data-step-process-content][data-chat-flow]` 的直接子节点；组外仍走 F 层兜底 |
| H. 流式 containment | 正文还在流式增长时只加 `contain: layout` | 不打跳过标记、不钉高，等正文落定再交给 F / G |
| I. 生命周期与缓存 | bfcache 暂停/恢复、失联表面剪枝、resize 从观察条目取值 | 这些都只在「缓存已经错了」时触发；稳态下不增加每帧成本 |

扫描顺序是：表面发现 → 逐行测量/标记 → 合成提示 → 块级/步级分块（不做全页通用猜测扫描）。每一步都按空闲时间分片，避免启动时
产生长任务。首屏快扫是例外：它只跑一帧、只碰近端行，用来把「第一次可见帧就已经被优化」从几百
毫秒提前到十几毫秒。分片内部采用**批量读写**：一个分片里的行先全部读完、再全部写入，把每行一次
布局重算压成每批一次。

## 行高必须是真值

DSH 自己的「当前读到第几行」是拿 `getBoundingClientRect()` 做二分的。一旦占位高度和真实高度对不上，
**跳转、跟随尾巴就会落到错误的行**——画面不对，比掉帧更严重。所以行高在这里是一等公民：

- 离屏行不读布局，直接用**按 `data-chat-flow-key` + 容器宽度桶记住的历史高度**（WeakMap + localStorage）；
- 可见带才实测一次，且减去 padding / border（`contain-intrinsic-block-size` 描述的是块轴内容盒尺寸，不影响行内宽度）；
- 高度以 0.01px 精度直接写成 `contain-intrinsic-block-size: auto <N>px` 字面量。不走 `var()`——每个被跳过的
  盒子在每次样式重算时都要解析一次自定义属性，实测比字面量慢约 **6 倍**（18.1 ms vs 2.8 ms）；
  `--sb-h` 仍然写，只作为 `report()` 和人工排查的读数；
- `ResizeObserver` 盯着近端行，行高变化时立即纠正；校正时**只读观察回调自带的 `contentRect`**，
  绝不在回调里调 `getBoundingClientRect()`（原因见「宽度变化」一节）。

实测（600 行聊天记录，headless Edge）：标记后 `scrollHeight` **完全不变**，行位置最大偏差 **9px**，
DSH 的二分定位依然命中正确的行。

## 轨迹表：为什么要一条静态规则

轨迹面板确实做了虚拟化，但它在**滚动时每帧重建 `<tr>`**（`tbody.replaceChildren`）。插件原本的
打标记方式是「读一次高度 → 写一个 `data-*` 属性」，属性写上去的下一帧就被新节点换掉了，等于什么
都没做——轨迹页的手感反而回到没装插件时。

所以换成一条**静态 CSS 规则**：规则随样式表一次性生效，浏览器在它自己的样式计算里应用，不需要
主线程逐行写 DOM，也就不会被重建冲掉。

```css
[data-trajectory-scroll] tbody tr[data-record-index]:not([data-turn-start]):not([data-terminal-request-boundary]):not([data-request-only]):not([data-collapsed-summary]) > td:last-child {
  content-visibility: auto;
  contain-intrinsic-block-size: auto 30px;
}
```

三个约束来自对真实轨迹表的像素级验证：

- **只标内容单元格**（`td:last-child`）。事件列里有绝对定位、故意越界的 `turnRail` 与
  `requestBoundaryControl`，`content-visibility` 的 paint containment 会把它们裁掉。
- **排除 `data-turn-start` 行**。这类行用 `td:before` 在自己上边缘画 1px 分隔线，同样会被裁。
- **排除非标准高度行**（9px 边界行、0px 请求行、24px 折叠摘要行）。它们的占位高度和真实高度
  不一致，会让滚动条漂移。

实测（2000 行虚拟化轨迹表，每帧重建 46 行，富文本内容）：每帧脚本+布局耗时中位数 **6.3 → 5.0 ms**
（−21%），p95 **11.6 → 8.3 ms**（−28%）；行高集合与 `scrollHeight` 完全不变；同位置截图与未安装
插件时 **diff = 0 像素**。

## 长思考正文：按块跳过

展开一条很长的思考过程（尤其 PTC 模式下多轮 `reasoning` 叠加）后滚动会卡，原因和轨迹页完全不同：
整段思考正文是**一个** Markdown 子树，高度远超视口，所以「按行跳过」永远没有可跳的行——
它在视口里，`content-visibility` 就不生效，每帧都要对整棵子树做一次 style + layout。

把跳过粒度从「行」下沉到「块」：只在**思考正文的根**上工作，给它高度超过 1.5 屏的直接块子元素
（段落、代码块、列表、表格）逐个打标记。

```css
[data-scrollboost-chunk] {
  content-visibility: auto;
  contain-intrinsic-block-size: auto 120px;   /* 真实高度由脚本逐个写回 */
}
```

命中根限定在聊天流或 `[data-variant="think"]` 内的 `[data-markdown-variant="compact"]`：不误伤 DSH 0.3.0 在轨迹、Forge 评审与统计表格中的 compact Markdown，同时避开 `hidden="until-found"` 折叠块，不依赖任何哈希类名。

关键约束是**必须先钉真实高度**。块在离屏时读不到布局，`contain-intrinsic-block-size` 若给一个估算值，
整段正文的 `scrollHeight` 会塌掉（实测 480 块时漂移 −23444px），页面顶部那个 sticky 的思考头也会
被顶出屏幕。所以每个块都是「先量、再钉、后打标」，并且：

- 流式输出中的正文一律不动（`data-state` 还在 running）——它的文字每个 token 都在变，钉住的高度
  立刻过期；
- 流结束时 `data-state` 翻转、但没有任何节点新增，这条属性变化本身会触发一次分块；
- 块数量变化时（React 重建了正文）整组解钉重来，不会留下过期的占位；
- `disable()` 会把所有钉高与标记清干净，`scrollHeight` 完全还原。

实测（12 个思考块组 × 42 块、真实类名、headless Edge）：每帧脚本+布局耗时中位数 **3.3 → 0.2 ms**，
p95 **6.3 → 0.3 ms**；`scrollHeight` 前后一致（48512），每个正文根的高度不变（4016），sticky 思考头
位置不变；离屏块 `checkVisibility` 确认被跳过；`disable()` 后块标记清零、`scrollHeight` 还原。

> 像素核对：把「插件整体」与「插件但块规则不生效」两组截图对比，**diff = 0**——块级跳过本身不改变
> 任何像素。整体与未安装时仍有少量差异，来自 B 层的 `will-change: scroll-position`（见「代价」一节），
> 与这一层无关。

## PTC 过程组：按步跳过

PTC 模式下的「思考过程」不是一个 Markdown 子树，而是一个**过程组**：DSH 把每一轮子调用渲染成组里
的一个 step，展开后整组直接铺在会话滚动流里。

```html
<div data-step-process data-group-expanded-mode>
  <div data-step-process-body>            <!-- 展开时 max-height:none，没有内层滚动口 -->
    <div data-step-process-content data-chat-flow>
      <div data-chat-flow-key>…</div>     <!-- 一个 step，往往就有好几千像素 -->
      …
```

块级跳过在这里会失效，而且失效得很隐蔽：它要求「正文根」高过 1.5 屏、且至少有 6 个直接块子元素，
可一个 step 的正文常常两条都不满足，于是整组一块都没跳。即使跳上了，**粒度也不对**——真正该跳的
盒子是 step，不是 step 里那几十个段落。

所以过程组按**步级**处理：先认 `[data-step-process-content][data-chat-flow]`，给它的每个直接子 step
打标记；组外的长思考正文仍按块跳过作为兜底。

两个数字决定了这个设计（40 步 × 70 块，每帧 style recalc + layout）：

| 方案 | 中位数 | p95 |
| --- | --- | --- |
| 不优化 | 9.6 ms | 14.6 ms |
| 块级（每步 70 块） | 3.7 ms | 5.8 ms |
| **步级（每步 1 盒）** | **0.2 ms** | **0.5 ms** |

被跳过的**盒子数量**才是成本主因，节点数不是。

流式期间仍然不动：step 里只要还有 `[data-state="running"]`，它就不参与；流结束时 `data-state` 翻转
会单独触发一次分块。一轮 PTC 是**一个个 step 陆续结束**的，所以组会边跑边长：新落定的 step 由一次
增量补齐（只测新增的那几个盒子，已钉的盒子不重新测量、不重新布局），只有 React 重建了整组
（已钉的盒子脱离文档）才整组解钉重来。

实测（PTC 40 步 × 70 块，真实类名，headless Edge）：每帧耗时中位数 **9.6 → 0.2 ms**，p95
**14.6 → 0.5 ms**；`scrollHeight` 前后一致（134759），40 个 step 全部打上标记、内部的 Markdown 块
一个都没碰；`disable()` 后标记清零、`scrollHeight` 还原。增量补齐也单独验过：往已钉好的组里再追加
一个刚结束流式的 step，它会在一秒内被钉上，`scrollHeight` 变化 **0px**。

## 流式增长的正文：只加 containment

长思考正文在**流式期间**滚动最卡，流结束后反而不卡了。第一直觉是「既然离屏块跳过有效，那就给
流式中的块也打上标记」——实测这个方向**更慢**：

| 每帧 style recalc + layout（单条 3000 块正文，每帧追加 1 个 token） | 中位数 | p95 |
| --- | --- | --- |
| 不加任何东西 | 2.2 ms | 4.8 ms |
| **给每个块打 `content-visibility`** | **5.2 ms** | **9.9 ms** |
| 只加 `contain: layout` | **1.6 ms** | **4.5 ms** |
| 两者都加 | 3.7 ms | 8.1 ms |

**为什么**：正在增长的正文每来一个 token，整条正文都要重排一次。`content-visibility: auto` 在
**流式中**会不断判断「这个块离屏了吗」，这个判断本身就变成每帧的额外开销；而且块的钉高会随流式
不断过期、不断重写。它只在**内容已经落定、块不再变**的时候才是净收益。

`contain: layout` 不做跳过、不钉高度、不改像素，它只告诉浏览器「这个盒子的布局不会影响外面」。
于是正文内部的重排被限制在这个盒子里，不再扩散到整页。实测正好是这个杠杆：

- 流式期间每帧中位数 **2.2 → 1.6 ms**，p95 **4.8 → 4.5 ms**；
- 单 token 追加延迟 **2.1 → 1.1 ms**（约 2×）；
- 帧级探针（3000 块正文 + 每帧 1 token + 每帧滚动跳变）：逐块钉高产生 **133 个长帧（29.6%）**，
  新策略 **0 个**；
- 截图对比 `plain` vs `contain`：**diffpix = 0，bbox = None**——一个像素都没变；
- `scrollHeight` 前后完全一致，行位置无漂移。

所以现在的分工是：

| 状态 | 策略 |
| --- | --- |
| 正文还在流式增长（`[data-state="running"]` / 有 `[data-streaming]` 祖先） | 只给正文根加 `contain: layout`，**不打跳过标记** |
| 正文已落定 | 走 F / G 层的块级 / 步级跳过（这才是收益区） |
| 整行已离屏 | 走 A 层的行级跳过 |

## 宽度变化与生命周期

**宽度变化由 `ResizeObserver` 自己回答。** 拖动会话宽度手柄时，被观察的行（最多 200 行）在同一帧
全部改变宽度，回调随即收到 200 个条目。回调里**什么也不测**：`ResizeObserverEntry.contentRect`
本身就是内容盒，正好是 `contain-intrinsic-size` 描述的那个盒子。再加一条「与当前值相差不到 0.5px
就不写」，纯宽度变化就不必把每行样式都标脏一次。

这条不只是性能问题。早先的写法在回调里对每个条目做「读 `getBoundingClientRect` → 读
`getComputedStyle` → 写样式」，读写交替，每次读都会把刚标脏的样式重新布局一遍——也就是 200 次
强制同步布局，而且正好发生在你拖动的过程中：

| 600 行 / 观察 200 行 / 拖拽 120 帧 | 旧写法 | 现在 |
| --- | --- | --- |
| 每帧 `getBoundingClientRect` 次数 | **390** | **0** |
| 拖拽期间总 rect 读 | **46800** | **0** |
| 长帧（>25ms） | 0 | 0 |

长帧数看不出差别——帧间隔被 vsync 钉在 16.7ms，工作量再大，只要还在预算内就只是「刚好赶上」。
所以判据是 rect 读次数，不是帧时间。

**表面表会自己收敛。** 切会话、开关轨迹面板之后，旧元素原本永远留在内部表里，连同它的行集合一起
钉住一棵已经脱离文档的子树。现在每次发现都做一次剪枝，`MutationObserver` 也看 `removedNodes`。

**bfcache 回退不会让插件失效。** `pagehide` 只在真正进 bfcache 时暂停调度（保留标记与缓存），
`pageshow` 再恢复；真正的卸载仍走 `destroy()`。

**块高会持久化。** 键是「最近的稳定祖先 key + 子节点索引路径」，没有稳定 key 的正文不缓存
（纯索引会跨正文撞车）。长会话重开后，展开过的思考正文不必重新测量每个块。

## 护栏：宁可不动，也不能动错

以下行会被主动跳过，并在 `report().skipReasons` 里说明原因：

| 原因 | 场景 |
| --- | --- |
| `motion` | 行正在折叠 / 展开动画中（`data-chat-motion`）——此时行高在变 |
| `virtualized` | 位于 DSH 已经虚拟化的表面内（轨迹页行不逐个打标记，改用静态规则） |
| `embedded-widget` | 行内包含 `@changfenhuang/dsh-genui` 图表/3D/地图、`<canvas>`、`<iframe>`、CodeMirror 或 `.xterm` 终端，避免离屏跳过破坏画布或交互状态 |
| `protected-container` | 位于受保护的编辑器、终端或自建虚拟化窗口容器内 |
| `hidden` | 行处于 `hidden` 状态 |

> 思考正文还在流式输出时并不计入 `skipReasons`：它根本不进打标记的流程，改由静态的
> `contain: layout` 规则保护。`report().chunks` 为 0 才是这个状态的信号。

`content-visibility` 只在行**离屏**时生效；行在视口内时没有任何 containment，所以行内的 sticky
折叠头、代码块横幅都能正常工作（实测两种模式的截图与几何完全一致）。真正的风险是**占位高度过期**：
行内容变高（展开思考过程、展开工具输出）后，占位高度必须跟着更新，否则这行滚出视野再滚回来时，
滚动条会跳一下。带 `data-expanded` / `data-open` / `data-chat-motion` / `hidden` 的元素发生变化时，
只重新测量**它所在的那一行**，而不是扫描整个对话。

另外 `contenteditable`、`aria-live` 区域、`display: table-*` 的行也一律不标记。

## 安装

> 安装后必须**完全退出并重启 DSH**（不是只刷新页面）。插件通过 `package.json` 的
> `dsh.bundle.patch` 和 `dsh.client` 自动挂载；host 端入口是空实现，实际逻辑在 `lib/client.js`。

### 从 npm 安装

```powershell
dsh plugin --profile desktop add dsh-scroll-boost
```

### 从 GitHub 安装

```powershell
dsh plugin --profile desktop add "github:TWFU-wcy/dsh-scroll-boost"
```

### 本地目录（开发时）

```powershell
git clone https://github.com/TWFU-wcy/dsh-scroll-boost.git
dsh plugin --profile desktop add ".\dsh-scroll-boost"
```

### 打包后安装

```powershell
npm pack
dsh plugin --profile desktop add ".\dsh-scroll-boost-*.tgz"
```

每个版本在 [Releases](https://github.com/TWFU-wcy/dsh-scroll-boost/releases) 都有更新说明，
安装包也附在那里。

### 安装后确认

重启后打开任意长会话，在开发者工具 Console 执行：

```js
window.__scrollBoost.report()
```

> 如果 `window.__scrollBoost` 是 `undefined`：先确认已**完全退出并重启 DSH**，而不是只刷新页面。
> 如果 `report().rows` 为 `0`：欢迎页、空会话或很短的消息列表没有可标记的行，这是正常的；
> 打开一个有较长消息列表的会话后再看。

正常应看到类似：

```js
{
  version: "<你安装的版本>",
  enabled: true,
  containers: 1,
  hinted: 1,
  rows: 599,
  marked: 599,
  pixelSafe: false,
  skipped: 2,
  scans: 1,
  lastScanMs: 103,
  scrolling: false,
  fastPasses: 1,
  fastRows: 27,
  chunks: 42,
  chunkRoots: 1,
  surfaces: [
    { id: "chat-flow", kind: "rows", rows: 600, marked: 599 },
    { id: "conversation-scroll", kind: "hint", rows: 0, marked: 0 }
  ],
  skipReasons: { motion: 2 },
  pending: false
}
```

几个字段的含义：

- `surfaces`：插件当前认出了哪些界面、认错了多少行（`marked` 小于 `rows` 的部分通常是被护栏跳过的）。
  离开文档的表面会被剪掉，所以这个数组只反映当前存活的界面；
- `chunks` / `chunkRoots`：展开一条长思考过程后应当大于 0，说明跳过已经生效（PTC 过程的每个 step
  也计入 `chunks`）。如果一直是 0，多半是正文还在流式输出；
- `pixelSafe`：为 `true` 时 `hinted` 恒为 0，画面逐像素一致。

## 手动控制

```js
window.__scrollBoost.report();   // 查看统计
window.__scrollBoost.catalog();  // 能力清单：7 项原生界面 + 11 项已适配社区插件，含是否在当前页
window.__scrollBoost.scopes();   // 当前在管的滚动容器（含 key 与行数）
window.__scrollBoost.discoverAll();  // 当前页面全部可加速项，已开启的在前
window.__scrollBoost.discoverUnadapted(); // 当前页面未适配的可滚动区域（含语义标题与摘要）
window.__scrollBoost.highlight(key);  // 在页面上高亮定位指定未适配区域
window.__scrollBoost.clearHighlight();
window.__scrollBoost.force(key);      // 强制对指定未适配容器开启加速
window.__scrollBoost.unforce(key);    // 取消强制开启
window.__scrollBoost.setExperimental(true); // 对未适配第三方页面启用实验性通用加速
window.__scrollBoost.excludeKind(id); // 按界面类型关掉（对没打开的页面也有效）
window.__scrollBoost.includeKind(id); // 按界面类型恢复
window.__scrollBoost.exclude(key);    // 按容器关掉，永久生效
window.__scrollBoost.include();       // 恢复被排除的容器（可传单个 key）
window.__scrollBoost.disable();  // 立即恢复 DOM（移除所有标记与样式）
window.__scrollBoost.enable();   // 重新启用
window.__scrollBoost.scanNow();  // 手动触发一次空闲扫描
window.__scrollBoost.setPixelSafe(true);  // 关掉 will-change 提示，换取逐像素一致的画面
window.__scrollBoost.destroy();  // 彻底卸载当前实例
```

## 插件简介与图标

DSH 的插件列表从 `locale/<语言>.json` 读取显示文案（`meta.title` / `meta.description`），
缺失时回退到 `package.json` 的 `name` / `description`；图标取自 `package.json` 的 `icon` 字段。

本插件提供 `locale/en.json` 与 `locale/zh.json`，中文界面下显示为「滚动加速」及对应说明；
`icon.svg` 为 873 B 的矢量图标，位于包内。修改文案后需要**完全重启 DSH** 才会重新读取。

## 验收建议

在同一个会话、同一滚动位置做 A/B（各 3 次取中位数）：

- 滚动 p95 帧耗时 ≤ 16.7ms，或相对基线改善 ≥ 30%
- Long Task 数量为 0
- CLS = 0（标记前后布局不跳动）
- 同位置截图 diff = 0（画面不变）
- 1000 行列表内存增长 < 50MB

## 已知边界

- **只管 CSS 能管的瓶颈**：如果掉帧来自 React 重渲染、genui 的全文档扫描、轨迹面板全量 `map`，
  本插件不会直接消除；它减少的是浏览器布局/绘制压力。
- **PTC 过程按 step 跳过**：一个 step 就是一个几千像素的盒子，滚到它中间时它必须渲染，所以
  「单步内部」的滚动仍会整块布局。步内再切块收益为负，实测更慢，所以不做。
- **流式正文只加 `contain: layout`**：正在增长的正文不做跳过，所以流式期间的滚动只有 containment
  的收益，没有离屏跳过的收益；正文落定后才会交给块级 / 步级跳过。这是实测后的取舍
  （流式期间逐块打标记反而慢约 2 倍，见上文数据表）。
- **首屏「优化生效」有延迟**：不是首屏渲染变慢，而是标记要等分片跑完。首屏快扫会在视图挂载后的
  下一帧就标记近端行，实测首次可见行标记约 14ms；离屏行仍然由空闲分片慢慢补齐，所以「整页都标记
  完」仍需要一点时间。
- **依赖 DSH 与已适配插件的内部结构**：认的是 `[data-slot="conversation.chat.flow"]`、
  `[data-conversation-scroll]`、`[data-trajectory-scroll]` 及已适配社区插件的稳定属性/类名。
  采用白名单策略，未适配的第三方插件默认不触碰；若上游改版导致某表面不再命中，`report().surfaces`
  能直接看出当前认出了什么，也可在设置页随时关闭对应项。
- **不降低内存和加载时间**：DOM 节点仍在，只是离屏行不参与渲染。
- **动态高度或特殊交互表面**：嵌套行列表、绝对定位虚拟列表、`display: table-*`、sticky/fixed 行以及
  含 Canvas / iframe / GenUI / CodeMirror / xterm 的行会被护栏自动跳过。如仍有页面表现不佳，
  **可在设置页按界面类型或按容器单独关掉**，见下一节。
- **Ctrl+F / 无障碍**：`content-visibility: auto` 的离屏内容仍可被浏览器查找；但极端情况下屏幕阅读器
  对「尚未渲染」的内容行为可能不同，遇到问题可 `disable()`。
- **GPU 内存**：`will-change` 只在最多 8 个最大容器上使用；现代 Chromium 对 `scroll-position` 通常
  不直接建整层，实测净增通常 0–50MB，远低于 8GB 显卡压力。

## 设置页：看清它在做什么，并按需关掉

侧栏进入 **设置** → **Scroll Boost**。这一页有两个用途：告诉你插件擅长优化什么，以及让你单独
关掉某一处。

### 顶部全局开关与 3 个标签页

侧栏进入 **设置** → **Scroll Boost**（DSH 0.2.2+ 会同时显示侧栏导航图标）。页面采用与 DSH 原生设置页一致的 720px 版式与下划线 Tab：

- **顶部全局开关**：可直接开关「启用滚动加速」「逐像素一致模式（关闭 `will-change` 合成提示，保持 LCD 文字抗锯齿）」与「未适配页面实验性加速（默认关闭）」，三者自动持久化。
- **当前页面**（默认标签）：直接展示当前页面正在生效或已关闭的已适配界面，带原生 Switch 开关与「重新检测」「全部恢复」操作；若页面存在未适配的可滚动区域，下方会提供折叠式「未适配的滚动区域」卡片，带语义标题、首屏内容摘要、**「定位」** 高亮预览按钮与逐容器强制开启开关。
- **DSH 界面 (7)**：常驻列出全部 7 项原生界面（聊天记录、会话滚动区、轨迹面板、摘要预览、输入框、审批面板、提问面板），即使当前未打开也可预先开关。
- **社区插件 (11)**：常驻列出 11 项精细适配的社区插件表面（Better Sidebar、Archive Manager、Skills Manager、dshmarket、dsh-context、MCP Manager Plus、Cost Meter、Design Studio、DSH Pet、Agency Agents）；未列出的其他社区插件默认不会被触碰。

底部状态栏实时汇总本页界面数、折叠行数、思考分块数与已保护的交互组件数。

> 两种开关控制的层级不同：**「DSH 界面 / 社区插件」标签**开关的是「这一类界面」，**「当前页面」标签**开关的是「这一个容器」。打开任意关闭项的 Switch 都会一并清除对应排除。

### 可读性

| 显示 | 说明 |
| --- | --- |
| 「聊天记录」「输入框」 | 人话名称，**不是 `div.lc-root` 这种类名** |
| 「已折叠 42 条内容」 | 实际在做多少事 |
| 「加速中 / 已关闭」 | 状态 |
| **技术信息 ▸** | 识别标识（key）藏在这里，默认不显示 |

界面语言在页面内切换：**中文 / English**，**默认中文**，选过会记住。设置列表里的条目名固定为
**Scroll Boost**，不随页面语言变化——这样切语言后你还找得到它。

### 命令行等价操作

面板只是这组 API 的图形外壳，两者完全等价：

```js
// 能力清单（7 项原生界面 + 11 项已适配社区插件，含是否在当前页）
window.__scrollBoost.catalog()

// 按「界面类型」开关 —— 对没打开的页面也有效
window.__scrollBoost.excludeKind("trajectory")
window.__scrollBoost.includeKind("trajectory")

// 按「具体容器」开关
window.__scrollBoost.discoverAll()          // 当前页面全部可加速项，已开启的在前
window.__scrollBoost.exclude(key)
window.__scrollBoost.include(key)
```

`discoverAll()` 每一项长这样：

```js
{
  key: "div.chat-scroll > div.column > #flow",
  tag: "div", rows: 599, hinted: true, excluded: false,
  surfaces: ["chat-flow", "conversation-scroll"], area: 921600
}
```

`rows` 大于 0 就是「插件在这个页面里钉了多少行」。`surfaces` 告诉你它对应清单里的哪一项。

### 关掉之后会发生什么

立刻、彻底：该范围内的行标记、钉死高度、`--sb-h` 读数、合成提示、思考正文分块标记全部移除——
**和没装插件一模一样**，而其它界面照常优化。

选择写在 `localStorage`：

| 键 | 存什么 |
| --- | --- |
| `dsh-scroll-boost.enabled.v1` | 全局启用开关（`1` / `0`） |
| `dsh-scroll-boost.pixelSafe.v1` | 逐像素一致模式（`1` / `0`） |
| `dsh-scroll-boost.experimental.v1` | 未适配页面实验性通用加速（`1` / `0`，默认关闭） |
| `dsh-scroll-boost.forced.v1` | 手动强制开启加速的未适配容器 key 列表 |
| `dsh-scroll-boost.excluded.v1` | 按容器关掉的 key |
| `dsh-scroll-boost.excludedKinds.v1` | 按界面类型关掉的 id |
| `dsh-scroll-boost.panelLang.v1` | 设置页语言选择（`zh` / `en`） |

重启 DSH 仍然有效。

### key 是怎么算的

`key` 是「从 `<body>` 到该滚动容器」的一串标签名 + 排序后的 class 特征，例如
`div.market-scroll > div.grid`。它不用自动生成的 id，因为 id 每次渲染都可能变，那样你的排除会在
重载后悄悄失效。

如果 DSH 或那个插件改了页面的层级，`key` 会变，旧的排除记录就匹配不上了——这时候重新跑一次
`discoverAll()` 拿新的 `key` 即可。`report().excluded` 里能看到当前生效的所有 key。

注意「按界面类型」的开关不受这个影响：它记的是 `trajectory`、`chat-flow` 这样的表面 id，与页面
层级无关，所以布局改版也不会失效。这也是为什么清单区的开关更耐用。

### 什么时候该用它

- 某个页面**装插件后**明显更卡（注意是「装后 vs 装前」的对比，不是「一直就卡」）；
- 某个页面的卡片高度由内容决定、并且会随筛选/展开而变；
- 你只想保住聊天页的收益，不想承担其它页面的不确定性。

## 代价：`will-change` 会改变文字抗锯齿

B 层给滚动口加 `will-change: scroll-position`，会把该容器提升为独立合成层。层内的文字因此从
LCD 子像素抗锯齿切换到灰度抗锯齿——几何位置、行高、`scrollHeight` 全都不变，但**同一位置的截图会差
几万个像素**（实测 73926 个，幅度集中在 17–64，无任何位移）。

A / B 两层共同导致这个现象；块级跳过（F 层）本身经隔离对照验证是 **diff = 0**。如果更看重「逐像素
一致」而不是滚动帧率，执行 `window.__scrollBoost.setPixelSafe(true)`——它会让 B 层整体停用（容器不再
加 `will-change`），A / F / G 三层照常工作。这是一个运行时开关，不需要改代码，也不需要重启 DSH。

## 开发与测试

```powershell
cd "D:\Project\dsh-scroll-boost"
npm install
npm test
```

`npm test` 会做语法检查、插件元信息检查（`locale` 字典与 `icon` 约束）、回归测试、冒烟测试、
排除机制测试、设置面板测试和社区插件精细兼容测试（`test/compat-plugins.cjs`）。

设置面板测试（`test/panel.cjs`）用一个最小的 React 替身，验证：注册形状符合
`settings.section` 的声明、设置项显示名是 **Scroll Boost** 且不以 `dsh-` 开头、**引擎不在时渲染
不抛异常**（抛异常会让整个插槽条目变空白，这是宿主文档点名的失败模式）、默认视图里**不含任何
CSS 选择器或属性名**、语言切换（默认中文 → 跟随宿主 → 记住手动选择）、能力清单里**未挂载的
界面也会列出**（轨迹面板是兜底例子）、按界面类型开关的完整往返（含持久化与未知 id 拒绝）、
以及「关掉 → 恢复」后标记确实清空且重扫不再标回。

浏览器侧的真实回归（需要本机装有 Edge）：

```powershell
npm run test:browser
```

- `harness-chat.html`：复刻 DSH 聊天页 DOM（`display: contents` 槽位 + 600 行），
  检查首屏标记时机、粘性横幅行是否被跳过、滚动口是否被提示；
- `probe-drift.html`：对比标记前后的每行位置与 `scrollHeight`，
  确认占位高度没有让 DSH 的行定位落到错误的行；
- `probe-height.html`：核对每一行真正写进 `contain-intrinsic-size` 的数值（内容盒，已扣除
  padding / border）与 `--sb-h` 是否一致，确认字面量钉高没有引入累积漂移；
- `probe-resize-plugin.html`：模拟拖动会话宽度（每帧改一次宽度 + 强制布局），
  统计被标记行上 `getBoundingClientRect` 的调用次数——这是拖拽是否卡顿的直接判据；
- `probe-traj-plugin.html`：复刻 DSH 轨迹表（2000 行、每帧重建 46 行），
  对比安装前后的每帧耗时、行高与 `scrollHeight`，并核对静态规则是否命中普通行、是否避开
  turn-start / 边界行 / 请求行 / 折叠行；
- `probe-chunk-plugin.html`：复刻 12 组展开的长思考正文（每组 42 个块），
  对比分块前后的每帧耗时、正文根高度、`scrollHeight`、sticky 头位置，
  并用 `checkVisibility` 确认离屏块真的被跳过、`disable()` 后完全还原；
- `probe-ptc.html`：复刻 PTC 展开态的过程组（默认 4 步，可用 `?steps=40&blocks=70` 放大），
  核对 step 是否逐个打标、内部块是否被放过、`scrollHeight` 与各正文根高度是否零漂移；
- `probe-stream-plugin.html`：复刻正在流式增长的长思考正文（3000 块 / 每帧 1 token），
  对比四种策略（不动 / 逐块 `content-visibility` / 只加 `contain: layout` / 两者都加）的
  每帧耗时与长帧数量，并核对最终截图是否逐像素一致。

## 卸载

```powershell
dsh plugin --profile desktop remove dsh-scroll-boost
```

或先执行 `window.__scrollBoost.destroy()`，再移除插件并重启。

## License

MIT
