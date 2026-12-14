/**
 * dsh-scroll-boost - browser half.
 *
 * 0.5.0 is built on four ideas:
 *
 *   1. Surfaces. DSH renders the chat transcript into a slot whose own box is
 *      `display: contents`, so a generic "find the row list" walk never sees
 *      it and the chat page stays unoptimized. The plugin now knows the stable
 *      `data-*` attributes DSH ships and applies a per-surface strategy
 *      instead of guessing.
 *   2. Height truth. A row is only skipped when its real height is known, so
 *      the placeholder always matches the layout and DSH's own scroll maths
 *      (row binary search, tail follow, spacer arithmetic) keeps working.
 *      Surfaces that rebuild their rows every frame cannot carry an attribute,
 *      so they are covered by a static stylesheet rule instead.
 *   3. Chunking. A single expanded reasoning block is one Markdown subtree
 *      that can be tens of thousands of pixels tall. It is always "relevant
 *      to the user", so row-level content-visibility can never skip it, and
 *      every layout pass pays for the whole subtree. Its direct block
 *      children are independent boxes though, so they are pinned to their
 *      real height and skipped one by one.
 *   4. Reversibility. Everything is attributes plus one style element; the
 *      plugin never touches React, the host, or another plugin.
 */
window.__ModuleLoader__.load({
	id: "dsh-scroll-boost",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		//#region constants
		const VERSION = "0.8.8";
		const STATE_KEY = "__scrollBoost";
		const STYLE_ID = "dsh-scroll-boost-style";
		const PANEL_STYLE_ID = "dsh-scroll-boost-panel-style";
		const ROW_ATTR = "data-scrollboost-row";
		const CHUNK_ATTR = "data-scrollboost-chunk";
		const CONTAINER_ATTR = "data-scrollboost-container";
		const ROW_HEIGHT_VAR = "--sb-h";
		const ROW_HEIGHT_PIN = "contain-intrinsic-block-size";
		const HEIGHT_CACHE_KEY = "dsh-scroll-boost.heights.v1";
		const HEIGHT_CACHE_LIMIT = 4000;
		const CHUNK_CACHE_KEY = "dsh-scroll-boost.chunks.v1";
		const CHUNK_CACHE_LIMIT = 2000;
		const EXCLUDE_KEY = "dsh-scroll-boost.excluded.v1";
		// Surfaces switched off *by kind*. Separate from the per-container list:
		// a kind has no container to key on, and it has to keep working on a page
		// the user has not opened yet.
		const EXCLUDE_KIND_KEY = "dsh-scroll-boost.excludedKinds.v1";
		const FORCED_KEY = "dsh-scroll-boost.forced.v1";
		const EXPERIMENTAL_KEY = "dsh-scroll-boost.experimental.v1";
		const ENABLED_KEY = "dsh-scroll-boost.enabled.v1";
		const PIXEL_SAFE_KEY = "dsh-scroll-boost.pixelSafe.v1";

		const SCROLL_IDLE_MS = 120;
		const MUTATION_DEBOUNCE_MS = 50;
		const WIDTH_RESET_DEBOUNCE_MS = 180;
		const IDLE_TIMEOUT_MS = 200;
		const SLICE_BUDGET_MS = 8;
		const MAX_ROWS_PER_SLICE = 60;
		const MAX_HINT_CONTAINERS = 8;
		const GENERIC_MIN_CHILDREN = 4;
		const GENERIC_MIN_WIDTH = 160;
		const GENERIC_MIN_HEIGHT = 120;
		const GENERIC_SCAN_LIMIT = 2000;
		const GENERIC_MAX_CONTAINERS = 8;
		const HIGHLIGHT_ID = "dsh-scroll-boost-highlight";
		// How far past its own client box a container must overflow before it
		// counts as scrollable.
		const SCROLL_OVERFLOW_SLACK = 4;
		const FAST_PASS_MAX_ROWS = 120;
		const FAST_PASS_MAX_READS = 300;
		const FAST_PASS_BAND_RATIO = 1.5;
		const PERSIST_DEBOUNCE_MS = 2000;
		const MAX_OBSERVED_ROWS = 200;
		const MAX_CHUNK_ROOTS = 24;
		const MAX_CHUNKS_PER_SLICE = 60;
		const MAX_CHUNK_BATCH = 24;
		const CHUNK_MIN_UNITS = 2;
		const CHUNK_MIN_HEIGHT_RATIO = 1.5;

		const SKIP_TAGS = new Set([
			"SCRIPT", "STYLE", "LINK", "META", "BR", "HR",
			"TEXTAREA", "INPUT", "SELECT", "OPTION",
			"SVG", "CANVAS", "VIDEO", "AUDIO", "IFRAME",
			"PRE", "CODE", "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TD", "TH"
		]);

		// Attributes that identify a stable row across re-renders. The first
		// one that exists is used as the height-cache key.
		const HEIGHT_KEY_ATTRS = [
			"data-chat-flow-key",
			"data-chat-anchor-key",
			"data-chat-node-key",
			"data-chat-group-key"
		];

		// Recognized surfaces (DSH native + finely adapted community plugins),
		// ordered by priority. Unrecognized third-party containers are left
		// untouched by default so their own layouts, grids and virtualizers are
		// never disturbed.
		//   rows   - direct children (optionally filtered by `rowSelector`) are
		//            skipped with real measured heights
		//   hint   - compositor layer hint + scroll tracking (no row pinning)
		//   pause  - scroll tracking only (pauses background scans; no hint, no
		//            row pinning — safe for dynamic auto-fill grids)
		//   static - static stylesheet rule + scroll tracking + compositor hint
		const SURFACE_DEFS = [
			{
				id: "chat-flow",
				group: "dsh",
				kind: "rows",
				selector: '[data-slot="conversation.chat.flow"]',
				widthReset: true,
				widthWatchSelector: "[data-chat-flow], [data-conversation-scroll]",
				priority: 100,
				label: { zh: "聊天记录", en: "Chat transcript" },
				note: {
					zh: "几百轮之后所有消息仍在页面里。插件让屏幕外的消息不参与布局和绘制，并在调宽对话列时自动重测高度。",
					en: "After hundreds of turns every message is still in the page. Offscreen ones stop being laid out and painted, and re-measure when the chat column width changes."
				}
			},
			{
				id: "conversation-scroll",
				group: "dsh",
				kind: "hint",
				selector: "[data-conversation-scroll]",
				priority: 90,
				label: { zh: "会话滚动区", en: "Conversation scroll port" },
				note: {
					zh: "真正的滚动容器。插件提示浏览器把它单独提升一层，滚动时少做一次合成。",
					en: "The real scroll container. The browser is told to promote it to its own layer, so a scroll costs one compositing pass less."
				}
			},
			{
				id: "trajectory",
				group: "dsh",
				kind: "static",
				selector: "[data-trajectory-scroll]",
				priority: 80,
				label: { zh: "轨迹面板", en: "Trajectory panel" },
				note: {
					zh: "长表格。插件跳过未虚拟化时屏幕外的内容单元格；DSH 0.3.0+ 已内置虚拟滚动时会自动让位。",
					en: "Long table. Offscreen content cells are skipped when unvirtualized; yields automatically to DSH 0.3.0+ native virtualization."
				}
			},
			{
				id: "summary-region",
				group: "dsh",
				kind: "hint",
				selector: "[data-summary-scroll-region]",
				priority: 70,
				label: { zh: "摘要预览", en: "Summary preview" },
				note: {
					zh: "短预览框。不做跳过，只用来在滚动它时让后台工作暂停。",
					en: "A short preview box. Nothing to skip; recognised so background work pauses while it is scrolled."
				}
			},
			{
				id: "composer-input",
				group: "dsh",
				kind: "hint",
				selector: "[data-input-scroll]",
				priority: 60,
				label: { zh: "输入框", en: "Composer" },
				note: {
					zh: "输入框内部的滚动口。没有行可跳，认出来是为了滚动它时暂停后台扫描。",
					en: "The composer's inner scroll port. No rows to skip; recognised so a scroll pauses background scanning."
				}
			},
			{
				id: "approval-panel",
				group: "dsh",
				kind: "hint",
				selector: "[data-approval-scroll]",
				priority: 55,
				label: { zh: "审批面板", en: "Approval panel" },
				note: {
					zh: "审批卡片内部滚动口。同上。",
					en: "The approval card's inner scroll port. Same as the composer."
				}
			},
			{
				id: "question-panel",
				group: "dsh",
				kind: "hint",
				selector: "[data-question-scroll]",
				priority: 50,
				label: { zh: "提问面板", en: "Question panel" },
				note: {
					zh: "向用户提问时的内部滚动口。同上。",
					en: "The question panel's inner scroll port. Same again."
				}
			},
			// Finely adapted community plugins: each entry uses the plugin's own
			// stable non-hashed hooks and picks the safest strategy for its layout.
			{
				id: "plugin-better-sidebar-sidechat",
				group: "plugin",
				plugin: "dsh-better-sidebar",
				kind: "rows",
				selector: '[data-genui-surface="dsh-better-sidebar/sidechat"]',
				rowSelector: "[data-sidechat-transcript-row]",
				priority: 45,
				label: { zh: "侧栏子聊天（Better Sidebar）", en: "Side chat (Better Sidebar)" },
				note: {
					zh: "仅对侧栏子聊天的消息行做屏幕外折叠，不触碰代码编辑器、虚拟文件树和终端。",
					en: "Skips offscreen side-chat transcript rows only; leaves the code editor, virtual file tree and terminal untouched."
				}
			},
			{
				id: "plugin-better-sidebar-panels",
				group: "plugin",
				plugin: "dsh-better-sidebar",
				kind: "rows",
				selector: "[data-dsh-better-sidebar], [data-dsh-panel-host]",
				listSelector: '[class*="_sessionList"], [class*="_tree"]',
				rowSelector: '[class*="_opRow"], [class*="_row"]',
				containerMode: "nearestScroll",
				priority: 44,
				label: { zh: "侧栏文件变更与操作流（Better Sidebar）", en: "Changes & session tree (Better Sidebar)" },
				note: {
					zh: "折叠变更列表与操作流中屏幕外的条目，自动避开虚拟化提交图、文件树、编辑器与终端。",
					en: "Skips offscreen change entries and session operations while keeping the virtualized git graph, file tree, editor and terminal untouched."
				}
			},
			{
				id: "plugin-archive-manager",
				group: "plugin",
				plugin: "@michengai/dsh-archive-manager",
				kind: "rows",
				selector: ".dsham_settingsList",
				containerSelector: ".dsham_mainPanel",
				priority: 42,
				label: { zh: "会话归档列表（Archive Manager）", en: "Archive session list (Archive Manager)" },
				note: {
					zh: "单列归档/收藏会话长列表，折叠屏幕外条目以降低滚动开销。",
					en: "Single-column archived session list; skips offscreen entries to keep scrolling light."
				}
			},
			{
				id: "plugin-skills-manager",
				group: "plugin",
				plugin: "@michengai/dsh-skills-manager",
				kind: "rows",
				selector: ".dssm-skill-list, .dssm-catalog-list",
				rowSelector: ".dssm-skill-row, .dssm-repo-row",
				containerSelector: ".dssm-main-panel",
				priority: 40,
				label: { zh: "技能目录列表（Skills Manager）", en: "Skills list (Skills Manager)" },
				note: {
					zh: "只折叠技能与仓库单列条目，避开懒加载哨兵节点与提示行。",
					en: "Skips offscreen skill and repository rows only, leaving lazy-load sentinels and banners untouched."
				}
			},
			{
				id: "plugin-dshmarket",
				group: "plugin",
				plugin: "dshmarket",
				kind: "rows",
				selector: "[data-dsh-market-root]",
				listSelector: '[class*="masonryCol"], [class*="themeGallery"]',
				rowSelector: '[class*="_card"], [class*="_irow"], [class*="_themeCard"], .irow, .card',
				containerMode: "dshmarket",
				widthReset: true,
				widthWatchSelector: '[class$="_masonry"], [class*="_masonry "], [class*="_masonryInstalled"], [class*="themeGallery"]',
				priority: 38,
				label: { zh: "插件市场（dshmarket）", en: "Plugin market (dshmarket)" },
				note: {
					zh: "折叠瀑布流与主题画廊中屏幕外的卡片，并在窗口宽度变化时自动解除钉高重测，避免分列与展开按钮错乱。",
					en: "Skips offscreen masonry and theme-gallery cards and automatically re-measures on width changes so column balancing and expand toggles stay accurate."
				}
			},
			{
				id: "plugin-dsh-context",
				group: "plugin",
				plugin: "dsh-context",
				kind: "rows",
				selector: ".lc-ov-pagescroll, .lc-root, [data-lc-surface]",
				listSelector: ".lc-ov-grid, .lc-ov-tallies, .lc-br-body, .lc-cmd-progs-list, .lc-pulse-work-list",
				rowSelector: ".lc-ov-session, .lc-ov-tally, .lc-br-elem, .lc-cmd-prog, li",
				containerMode: "nearestScroll",
				widthReset: true,
				widthWatchSelector: ".lc-ov-grid",
				priority: 36,
				label: { zh: "上下文洞察（dsh-context）", en: "Context dashboard (dsh-context)" },
				note: {
					zh: "折叠总览会话卡片、统计瓦片与非虚拟化明细行，列宽改变时自动重测；同时避开其自带虚拟滚动的 5 个事件/命令列表。",
					en: "Skips offscreen overview cards, tallies and non-virtualized detail rows with resize-safe re-measurement, while leaving its 5 virtualized lists untouched."
				}
			},
			{
				id: "plugin-mcp-manager-plus",
				group: "plugin",
				plugin: "dsh-mcp-manager-plus",
				kind: "rows",
				selector: ".mcpmp-root",
				listSelector: ".mcpmp-list",
				rowSelector: ".mcpmp-card",
				containerMode: "nearestScroll",
				priority: 34,
				label: { zh: "MCP 服务管理（MCP Manager Plus）", en: "MCP servers (MCP Manager Plus)" },
				note: {
					zh: "折叠屏幕外 MCP 服务配置卡片，降低设置页长列表渲染开销。",
					en: "Skips offscreen MCP server configuration cards to keep the settings list responsive."
				}
			},
			{
				id: "plugin-cost-meter",
				group: "plugin",
				plugin: "dsh-cost-meter",
				kind: "rows",
				selector: ".cm-section, .cm-fee-dialog-body, .cm-inspector-controls",
				listSelector: ".cm-stat-share-list, .cm-fee-popup-list, .cm-combo-list, .cm-magpie-list",
				rowSelector: "li, .cm-fee-popup-step, .cm-combo-option, .cm-budget",
				containerMode: "nearestScroll",
				priority: 32,
				label: { zh: "费用统计（Cost Meter）", en: "Cost meter (Cost Meter)" },
				note: {
					zh: "折叠费用占比与调用排行长列表，自动避开虚拟化步骤热力图。",
					en: "Skips offscreen cost share and call-ranking rows while keeping the virtualized step heatmap untouched."
				}
			},
			{
				id: "plugin-design-studio",
				group: "plugin",
				plugin: "dsh-design-studio",
				kind: "rows",
				selector: ".ddp-homebd",
				listSelector: ".ddp-recent, .ddp-tplstart .row, .ddp-styles",
				rowSelector: ".wk, .tp, button",
				containerMode: "nearestScroll",
				widthReset: true,
				priority: 28,
				label: { zh: "设计台画廊（Design Studio）", en: "Design gallery (Design Studio)" },
				note: {
					zh: "折叠首页与风格画廊卡片，绝不触碰预览画布与 iframe。",
					en: "Skips offscreen home and style gallery cards while leaving the preview stage and iframes untouched."
				}
			},
			{
				id: "plugin-pet",
				group: "plugin",
				plugin: "dsh-pet",
				kind: "rows",
				selector: ".dsh-pet-todo-list, .dsh-pet-mp__list, .dsh-pet-sel__list, .dsh-pet-cfg__menuList",
				containerMode: "nearestScroll",
				priority: 26,
				label: { zh: "桌面宠物面板（DSH Pet）", en: "Desktop pet lists (DSH Pet)" },
				note: {
					zh: "折叠桌宠待办与配置弹出列表中的屏幕外条目。",
					en: "Skips offscreen items in desktop pet todo and configuration lists."
				}
			},
			{
				id: "plugin-agency-agents",
				group: "plugin",
				plugin: "@michengai/dsh-agency-agents",
				kind: "hint",
				selector: ".aag-main-panel",
				priority: 25,
				label: { zh: "智能体目录（Agency Agents）", en: "Expert catalog (Agency Agents)" },
				note: {
					zh: "该插件已内置卡片虚拟滚动；仅在外层滚动区启用合成提示与滚动避让，不干扰其虚拟化。",
					en: "This plugin already virtualizes its cards; only scroll-port compositing and scan pausing are applied."
				}
			}
		];

		// Embedded interactive widgets (GenUI charts/maps/3D, canvases, iframes,
		// code editors, terminals) must never be put inside a skipped row:
		// content-visibility:auto can report 0x0 or force WebGL/canvas re-init.
		const PROTECTED_WIDGET_SELECTOR = [
			"[data-genui-chart]",
			"[data-genui-line]",
			"[data-genui-donut]",
			"[data-genui-svg]",
			"[data-genui-map]",
			"[data-genui-3d]",
			"[data-genui-canvas]",
			"[data-genui-skeleton]",
			"[data-genui-error]",
			".cm-editor",
			".cm-scroller",
			".xterm",
			"canvas",
			"iframe"
		].join(",");

		const PROTECTED_CONTAINER_SELECTOR = [
			".cm-editor",
			".cm-scroller",
			".xterm",
			".aag-expert-window",
			"[data-graph-scroll]",
			".lc-events",
			".lc-fa-list",
			".lc-cmd-list",
			".lc-br-flat",
			".lc-pulse-event-list",
			".cm-grid-viewport",
			".ddp-stage",
			".sbp-root"
		].join(",");

		// Surfaces that rebuild their rows on every frame cannot carry a JS
		// attribute: the node is replaced before the frame is painted. They are
		// optimized by a static stylesheet rule instead, which the browser
		// applies during its own style pass for zero main-thread cost.
		//
		// Only the content cell is targeted:
		//   * the event cell holds absolutely positioned rails and the request
		//     boundary control that overflow their box on purpose - paint
		//     containment would clip them;
		//   * turn-start rows paint a 1px separator above their own top edge,
		//     so they are left fully rendered;
		//   * rows with a non-standard height (9px request boundaries, 0px
		//     request-only rows, 24px collapsed summaries) are left alone as
		//     well: their intrinsic placeholder would be wrong until they have
		//     been rendered once, and the scrollbar would drift.
		const STATIC_ROW_SELECTOR = [
			"[data-trajectory-scroll] tbody tr[data-record-index]" +
			":not([data-turn-start])" +
			":not([data-terminal-request-boundary])" +
			":not([data-request-only])" +
			":not([data-collapsed-summary])" +
			" > td:last-child"
		].join(",");

		// The body of an expanded reasoning block. Scope `[data-markdown-variant="compact"]`
		// to chat flow / reasoning rows so DSH 0.3.0 compact markdown in Trajectory,
		// Forge review threads, or Stats tables is never affected.
		const CHUNK_ROOT_SELECTOR = '[data-slot="conversation.chat.flow"] [data-markdown-variant="compact"], [data-chat-flow] [data-markdown-variant="compact"], [data-variant="think"] [data-markdown-variant="compact"]';
		// An expanded process (PTC) group lays its steps straight into the chat
		// flow, one flow item per step. Those steps are the coarse boxes that
		// are worth skipping; see the note above the chunking region.
		const CHUNK_STEP_CONTAINER = '[data-step-process-content][data-chat-flow]';

		const BASE_STYLE_TEXT = [
			"[" + ROW_ATTR + "] {",
			"  content-visibility: auto;",
			"  contain-intrinsic-block-size: auto 200px;",
			"}",
			"[" + CONTAINER_ATTR + "] {",
			"  will-change: scroll-position;",
			"}",
			// A step of a long expanded reasoning process. The placeholder is a
			// literal written straight onto the element: resolving a var() for
			// every skipped box on every style recalculation costs about six
			// times more than reading a literal (measured, see README).
			"[" + CHUNK_ATTR + "] {",
			"  content-visibility: auto;",
			"  contain-intrinsic-block-size: auto 120px;",
			"}"
		].join("\n");

		// DSH's trajectory table replaces its rows on every scroll frame, so
		// an attribute written by JS is gone before the frame is painted.
		// A static rule is the only technique that survives: it lands with
		// the first style recalculation and costs no main-thread work.
		//
		// Only the content cell is skipped. The event cell carries
		// absolutely positioned rails and the request-boundary control that
		// deliberately overflow their box, and paint containment would clip
		// them. Turn-start rows are excluded for the same reason: they draw
		// a 1px separator above their own top edge.
		const TRAJECTORY_STATIC_STYLE = [
			STATIC_ROW_SELECTOR + " {",
			"  content-visibility: auto;",
			"  contain-intrinsic-block-size: auto 30px;",
			"}"
		].join("\n");

		// A reasoning body that is still receiving tokens must NOT be
		// pinned block by block: every token would tear down and rebuild
		// the containment of every skipped box, which measured 2.4x
		// slower than doing nothing (5.2ms vs 2.2ms per token on a 3000
		// block body). What does help is confining the layout of the body
		// to itself, so a token does not invalidate the transcript around
		// it: 1.6ms vs 2.2ms, and no pixels change.
		const CHUNK_CONTAIN_STYLE = [
			CHUNK_ROOT_SELECTOR + " {",
			"  contain: layout;",
			"}"
		].join("\n");
		//#endregion

		//#region state
		let state = null;

		function now() {
			return typeof performance !== "undefined" && typeof performance.now === "function"
				? performance.now()
				: Date.now();
		}

		function viewportHeight() {
			return window.innerHeight || document.documentElement.clientHeight || 800;
		}

		function isElement(node) {
			return !!node && node.nodeType === 1;
		}

		function isConnected(el) {
			if (!isElement(el)) return false;
			if (typeof el.isConnected === "boolean") return el.isConnected;
			return document.documentElement.contains(el);
		}

		function rectArea(el) {
			try {
				const rect = el.getBoundingClientRect();
				return Math.max(0, rect.width) * Math.max(0, rect.height);
			} catch (_) {
				return 0;
			}
		}

		function isUsable(el) {
			if (!isElement(el) || !isConnected(el)) return false;
			try {
				const rect = el.getBoundingClientRect();
				return rect.width > 0 && rect.height > 0;
			} catch (_) {
				return false;
			}
		}

		// Only scroll containers should own rows. A non-scrolling <main> or
		// <aside> is usually a layout region; marking its direct children would
		// apply content-visibility to layout boxes, which is not what we want.
		function isScrollContainer(el) {
			if (!isElement(el) || !isConnected(el)) return false;
			try {
				if (!(el.clientHeight > 0) || !(el.scrollHeight > el.clientHeight + SCROLL_OVERFLOW_SLACK)) return false;
			} catch (_) {
				return false;
			}

			if (el.hasAttribute("data-scroll") || el.hasAttribute("data-scrollable")) return true;

			let cs;
			try {
				cs = getComputedStyle(el);
			} catch (_) {
				return false;
			}
			if (!cs) return false;
			const oy = cs.overflowY;
			const ov = cs.overflow;
			return oy === "auto" || oy === "scroll" || oy === "overlay" ||
				ov === "auto" || ov === "scroll" || ov === "overlay";
		}

		// The row counters describe what is in the DOM right now. They are
		// reset whenever the DOM is restored, so report() never claims rows
		// that are no longer marked.
		function resetRowStats() {
			if (!state) return;
			state.stats.rows = 0;
			state.stats.skipped = 0;
			state.stats.cachedRows = 0;
			state.stats.chunks = 0;
			state.stats.chunkRoots = 0;
			state.stats.skipReasons = {};
		}

		function createState() {
			return {
				version: VERSION,
				enabled: true,
				disposed: false,
				styleEl: null,
				observer: null,
				mutationTimer: null,
				idleHandle: null,
				idleKind: null,
				scanScheduled: false,
				scanWork: null,
				containers: new Map(),
				surfaces: new Map(),
				forcedSurfaces: new Map(),
				heightCache: new Map(),
				chunkCache: new Map(),
				weakHeights: new WeakMap(),
				chunkRoots: new Map(),
				cacheLoaded: false,
				cacheDirty: false,
				persistTimer: null,
				resizeObserver: null,
				watchedWidths: new Map(),
				observedRows: new Set(),
				fastQueue: new Set(),
				fastHandle: null,
				fastKind: null,
				lastFastPassAt: 0,
				lastScrollAt: 0,
				pagehideHandler: null,
				pageshowHandler: null,
				pixelSafe: false,
				experimental: false,
				highlightEl: null,
				highlightTimer: null,
				unadaptedEls: new Map(),
				// Containers the user asked the plugin to leave alone, and the
				// live container -> key map used to resolve them. See the
				// exclusions region.
				excluded: new Set(),
				excludedKinds: new Set(),
				forced: new Set(),
				scopeKeys: new Map(),
				scopeListeners: new Set(),
				stats: {
					scans: 0,
					containers: 0,
					hinted: 0,
					rows: 0,
					skipped: 0,
					fastPasses: 0,
					fastRows: 0,
					cachedRows: 0,
					chunks: 0,
					chunkRoots: 0,
					lastScanMs: 0,
					lastScanAt: 0,
					surfaces: 0,
					skipReasons: {}
				}
			};
		}
		//#endregion

		//#region lifecycle
		function isTrajectoryVirtualized(el) {
			try {
				return !!el && el.querySelector("[data-virtual-spacer]") !== null;
			} catch (_) {
				return false;
			}
		}

		function isTrajectoryStaticDisabled() {
			if (!state) return false;
			if (state.excludedKinds.has("trajectory")) return true;
			let ports = [];
			try { ports = Array.from(document.querySelectorAll("[data-trajectory-scroll]")); } catch (_) { ports = []; }
			return ports.length > 0 && ports.every((el) => isExcluded(el) || isTrajectoryVirtualized(el));
		}

		function isChunkContainDisabled() {
			if (!state) return false;
			if (state.excludedKinds.has("chat-flow")) return true;
			if (state.excluded.size === 0) return false;
			let bodies = [];
			try { bodies = Array.from(document.querySelectorAll(CHUNK_ROOT_SELECTOR)); } catch (_) { bodies = []; }
			return bodies.length > 0 && bodies.every((el) => isExcluded(el));
		}

		function buildStyleText() {
			const parts = [BASE_STYLE_TEXT];
			if (!isTrajectoryStaticDisabled()) parts.push(TRAJECTORY_STATIC_STYLE);
			if (!isChunkContainDisabled()) parts.push(CHUNK_CONTAIN_STYLE);
			return parts.join("\n");
		}

		function syncStyle() {
			if (!state || !state.styleEl || !state.styleEl.isConnected) return;
			const next = buildStyleText();
			if (state.styleEl.textContent !== next) {
				state.styleEl.textContent = next;
			}
		}

		function injectStyle() {
			if (!state) return;
			if (state.styleEl && state.styleEl.isConnected) {
				syncStyle();
				return;
			}

			let el = document.getElementById(STYLE_ID);
			if (!el) {
				el = document.createElement("style");
				el.id = STYLE_ID;
				el.dataset.plugin = "dsh-scroll-boost";
				el.textContent = buildStyleText();
				(document.head || document.documentElement).appendChild(el);
			}
			state.styleEl = el;
			syncStyle();
		}

		function start() {
			if (!state || state.disposed) return;
			state.enabled = true;
			injectStyle();
			// stop() disconnects both observers, and enable() runs start() again.
			// Rebuilding them here is what lets a resumed instance keep correcting
			// pinned heights instead of silently drifting.
			setupResizeObserver();
			setupObserver();
			// First pass: walk the DOM synchronously but only the cheap parts
			// (surface discovery, candidate collection). Marking visible rows
			// immediately is what removes the first-screen delay; heavy overflow
			// detection and offscreen marking stay idle-sliced.
			scheduleScan("start");
			scheduleFastPass();
		}

		// A bfcache hide is not a teardown: the DOM, the marks and the height
		// cache all survive, and the page may be restored exactly as it was. Only
		// the scheduling has to stop, otherwise every idle callback would keep
		// running against a frozen page.
		function pause() {
			if (!state || !state.enabled) return;
			state.enabled = false;
			cancelScheduled();
			cancelFastPass();
		}

		function resume() {
			if (!state || state.disposed || state.enabled) return;
			state.enabled = true;
			state.scanWork = null;
			scheduleScan("resume");
			scheduleFastPass();
		}

		function stop() {
			if (!state) return;
			state.enabled = false;
			cancelScheduled();
			cancelFastPass();

			if (state.mutationTimer !== null) {
				clearTimeout(state.mutationTimer);
				state.mutationTimer = null;
			}
			if (state.persistTimer !== null) {
				clearTimeout(state.persistTimer);
				state.persistTimer = null;
			}
			flushHeightCache();
			if (state.observer) {
				state.observer.disconnect();
				state.observer = null;
			}
			if (state.resizeObserver) {
				try { state.resizeObserver.disconnect(); } catch (_) { /* ignore */ }
				state.resizeObserver = null;
			}
			for (const rec of state.watchedWidths.values()) {
				if (rec.timer !== null) clearTimeout(rec.timer);
			}
			state.watchedWidths.clear();
			state.observedRows.clear();
			clearHighlight();

			for (const [el, rec] of state.containers) {
				try {
					el.removeEventListener("scroll", rec.onScroll, { passive: true });
				} catch (_) { /* ignore */ }
				el.removeAttribute(CONTAINER_ATTR);
			}
			state.containers.clear();
			state.surfaces.clear();
			state.forcedSurfaces.clear();

			const marked = document.querySelectorAll("[" + ROW_ATTR + "]");
			for (const row of marked) {
				row.removeAttribute(ROW_ATTR);
				row.style.removeProperty(ROW_HEIGHT_VAR);
				row.style.removeProperty(ROW_HEIGHT_PIN);
				row.style.removeProperty("contain-intrinsic-size");
			}

			for (const entry of state.chunkRoots.values()) unpinChunks(entry);
			state.chunkRoots.clear();
			// Belt and braces: a chunk whose root entry was dropped (a React
			// rebuild between two scans) would otherwise keep its placeholder.
			const chunked = document.querySelectorAll("[" + CHUNK_ATTR + "]");
			for (const chunk of chunked) {
				chunk.removeAttribute(CHUNK_ATTR);
				chunk.style.removeProperty(ROW_HEIGHT_PIN);
				chunk.style.removeProperty("contain-intrinsic-size");
			}

			if (state.styleEl) {
				state.styleEl.remove();
				state.styleEl = null;
			}
			state.scanWork = null;
			// The row counters describe the current DOM, so they have to be
			// cleared together with the attributes. Leaving them behind would
			// make report() claim rows are still marked after a disable().
			resetRowStats();
			state.stats.containers = 0;
			state.stats.hinted = 0;
		}

		function destroy() {
			if (!state) return;
			const old = state;
			stop();
			old.disposed = true;
			if (old.pagehideHandler) {
				window.removeEventListener("pagehide", old.pagehideHandler);
			}
			if (old.pageshowHandler) {
				window.removeEventListener("pageshow", old.pageshowHandler);
			}
			try {
				const panelStyle = document.getElementById(PANEL_STYLE_ID);
				if (panelStyle) panelStyle.remove();
			} catch (_) { /* ignore */ }
			if (window[STATE_KEY] === api) {
				try { delete window[STATE_KEY]; } catch (_) { window[STATE_KEY] = undefined; }
			}
			if (state === old) state = null;
		}
		//#endregion

		//#region scroll detection
		function isScrolling() {
			return !!state && state.lastScrollAt > 0 &&
				(now() - state.lastScrollAt) < SCROLL_IDLE_MS;
		}

		function markScrolling() {
			if (!state) return;
			state.lastScrollAt = now();
		}

		function ensureContainer(el) {
			if (!state) return null;
			let rec = state.containers.get(el);
			if (rec) return rec;

			rec = {
				el,
				rows: new Set(),
				area: rectArea(el),
				hinted: false,
				onScroll: null
			};
			rec.onScroll = () => {
				if (!state || !state.enabled) return;
				markScrolling();
			};
			el.addEventListener("scroll", rec.onScroll, { passive: true });
			state.containers.set(el, rec);
			// Remember which exclusion key this live container answers to, so
			// isExcluded() can resolve a stored key back to a node without
			// walking the document on every write.
			const key = scopeKeyOf(el);
			if (key) state.scopeKeys.set(el, key);
			return rec;
		}

		function pruneContainers() {
			if (!state) return;
			for (const [el, rec] of state.containers) {
				if (isConnected(el)) continue;
				try {
					el.removeEventListener("scroll", rec.onScroll, { passive: true });
				} catch (_) { /* ignore */ }
				state.containers.delete(el);
				state.scopeKeys.delete(el);
			}
			pruneObservedRows();
		}

		function isHintExcluded(el) {
			if (!state || !isElement(el)) return false;
			if (isExcluded(el)) return true;
			if (state.excludedKinds.size === 0) return false;
			for (const def of SURFACE_DEFS) {
				if (!state.excludedKinds.has(def.id)) continue;
				if (def.kind !== "hint" && def.kind !== "static" && !def.listSelector) continue;
				try {
					if (el.matches(def.selector)) return true;
					if (def.containerMode === "dshmarket" && el.closest(def.selector) !== null) return true;
				} catch (_) { /* ignore */ }
			}
			return false;
		}

		// A container receives `will-change: scroll-position` only when at least
		// one live surface that wants compositing (rows/hint/static) owns it, or
		// the user forced it / enabled experimental mode.
		function canHintContainer(el) {
			if (!state || !isConnected(el) || isHintExcluded(el)) return false;
			for (const surface of state.surfaces.values()) {
				if (surface.container !== el) continue;
				if (surface.kind === "pause") continue;
				return true;
			}
			if (state.forcedSurfaces.has(el)) return true;
			const key = state.scopeKeys.get(el) || scopeKeyOf(el);
			if (key && (state.forced.has(key) || (state.experimental && !state.excluded.has(key)))) {
				return true;
			}
			return false;
		}

		// The compositor hint is the one part of the plugin that changes pixels:
		// promoting a scroll port to its own layer switches its text from LCD
		// subpixel antialiasing to grayscale (geometry, line heights and
		// scrollHeight are untouched - the diff is a few tens of thousands of
		// pixels at low amplitude). It is worth roughly a frame budget on a long
		// transcript, but a user who wants a byte-identical screenshot must be
		// able to turn it off, so it is a setting rather than a constant.
		//
		// An excluded container is skipped here too: an exclusion that still left
		// a compositor layer behind would not be "as if the plugin were absent".
		function applyHints() {
			if (!state) return;
			const live = Array.from(state.containers.values()).filter((rec) =>
				canHintContainer(rec.el));
			live.sort((a, b) => rectArea(b.el) - rectArea(a.el));
			const top = state.pixelSafe
				? new Set()
				: new Set(live.slice(0, MAX_HINT_CONTAINERS).map((rec) => rec.el));

			for (const [el, rec] of state.containers) {
				if (top.has(el) && isConnected(el)) {
					if (!el.hasAttribute(CONTAINER_ATTR)) {
						el.setAttribute(CONTAINER_ATTR, "");
					}
					rec.hinted = true;
				} else if (el.hasAttribute(CONTAINER_ATTR)) {
					el.removeAttribute(CONTAINER_ATTR);
					rec.hinted = false;
				}
			}
			state.stats.containers = live.length;
			state.stats.hinted = top.size;
		}
		//#endregion

		//#region height cache
		// The height of a skipped row has to be right, otherwise the scrollbar
		// drifts and DSH's own row lookup lands on the wrong line. Real heights
		// are expensive to read for offscreen rows, so they are remembered per
		// stable row key and reused in later passes and later sessions.
		function readStoredMap(key) {
			const out = new Map();
			try {
				const raw = window.localStorage.getItem(key);
				if (!raw) return out;
				const parsed = JSON.parse(raw);
				if (!parsed || typeof parsed !== "object") return out;
				for (const name of Object.keys(parsed)) {
					const value = parsed[name];
					if (typeof value === "number" && value > 0) out.set(name, value);
				}
			} catch (_) { /* ignore */ }
			return out;
		}

		function loadHeightCache() {
			if (!state || state.cacheLoaded) return;
			state.cacheLoaded = true;
			state.heightCache = readStoredMap(HEIGHT_CACHE_KEY);
			state.chunkCache = readStoredMap(CHUNK_CACHE_KEY);
		}

		function widthBucketOf(el) {
			if (!state || !isElement(el)) return "";
			let width = 0;
			let node = el;
			let steps = 0;
			while (node && node.nodeType === 1 && steps++ < 6) {
				const wRec = state.watchedWidths.get(node);
				if (wRec && wRec.width > 0) {
					width = wRec.width;
					break;
				}
				node = node.parentElement;
			}
			if (!(width > 0)) {
				try {
					const host = el.closest("[data-chat-flow], [data-conversation-scroll]") || el.parentElement;
					if (host && host.clientWidth > 0) width = host.clientWidth;
				} catch (_) { /* ignore */ }
			}
			if (!(width > 0)) return "";
			return "@w" + (Math.round(width / 16) * 16);
		}

		function heightKeyOf(row, includeWidth) {
			if (!isElement(row)) return null;
			for (const attr of HEIGHT_KEY_ATTRS) {
				const value = row.getAttribute(attr);
				if (value) {
					const bucket = includeWidth === false ? "" : widthBucketOf(row);
					return attr + ":" + value + bucket;
				}
			}
			return null;
		}

		function cachedHeight(row) {
			const key = heightKeyOf(row);
			if (key) {
				const hit = state.heightCache.get(key);
				if (hit > 0) return hit;
			}
			const weak = state.weakHeights.get(row);
			return weak > 0 ? weak : 0;
		}

		function rememberHeight(row, height) {
			if (!(height > 0)) return;
			state.weakHeights.set(row, height);
			const key = heightKeyOf(row);
			if (!key) return;
			if (Math.abs((state.heightCache.get(key) || 0) - height) < 0.5) return;
			state.heightCache.set(key, height);
			state.cacheDirty = true;
			schedulePersist();
		}

		function schedulePersist() {
			if (!state || state.persistTimer !== null) return;
			state.persistTimer = setTimeout(() => {
				state.persistTimer = null;
				flushHeightCache();
			}, PERSIST_DEBOUNCE_MS);
		}

		function trimCache(map, limit) {
			if (map.size <= limit) return;
			// Map preserves insertion order, so the oldest entries go first.
			const stale = Array.from(map.keys()).slice(0, map.size - limit);
			for (const key of stale) map.delete(key);
		}

		function writeStoredMap(key, map, limit) {
			try {
				trimCache(map, limit);
				window.localStorage.setItem(key, JSON.stringify(Object.fromEntries(map)));
			} catch (_) { /* ignore */ }
		}

		function flushHeightCache() {
			if (!state || !state.cacheDirty) return;
			state.cacheDirty = false;
			writeStoredMap(HEIGHT_CACHE_KEY, state.heightCache, HEIGHT_CACHE_LIMIT);
			writeStoredMap(CHUNK_CACHE_KEY, state.chunkCache, CHUNK_CACHE_LIMIT);
		}
		//#endregion

		//#region guards
		// A skipped row becomes a containment context, but only while it is
		// actually skipped: an on-screen row renders normally, so a sticky
		// header inside it still sticks (verified with a pixel-identical
		// screenshot and identical geometry). The real hazard is a *stale*
		// placeholder height, handled by refreshRowHeight below.
		function isInSkippedSurface(el) {
			try {
				return el.closest("[data-trajectory-scroll]") !== null;
			} catch (_) {
				return false;
			}
		}

		//#region exclusions
		// Opt-in escape hatch, added in 0.8.0.
		//
		// The plugin finds row lists by shape, and shape cannot tell a transcript
		// from a page of cards whose height depends on what is inside them. When
		// such a page turns out to scroll worse with the plugin than without it,
		// the user needs a way to say "not this page" without uninstalling.
		//
		// The exclusion is scoped to the scroll container. Inside it the plugin
		// writes nothing at all - no row marks, no pinned heights, no compositor
		// hint, no chunk pins - so a page that is excluded behaves exactly as if
		// the plugin were not installed.
		//
		// A container is identified by a stable path of tag names plus a short
		// class signature, not by a generated id: ids differ between renders and
		// would make the exclusion silently stop working after a reload.
		function classSignature(el) {
			const raw = typeof el.className === "string" ? el.className : "";
			const parts = raw.trim().split(/\s+/).filter(Boolean);
			if (!parts.length) return "";
			// Sorted, so a reordered class attribute still matches.
			parts.sort();
			const text = parts.join(".");
			return text.length > 80 ? text.slice(0, 80) : text;
		}

		function scopeKeyOf(el) {
			if (!isElement(el)) return null;
			const chain = [];
			let node = el;
			let depth = 0;
			while (node && node.nodeType === 1 && depth < 12) {
				let part = node.tagName.toLowerCase();
				const sig = classSignature(node);
				if (sig) part += "." + sig;
				chain.unshift(part);
				if (node === document.body) break;
				node = node.parentElement;
				depth++;
			}
			const key = chain.join(" > ");
			return key.length > 400 ? key.slice(-400) : key;
		}

		function loadStringSet(key) {
			const out = new Set();
			try {
				const raw = window.localStorage.getItem(key);
				if (!raw) return out;
				const parsed = JSON.parse(raw);
				if (Array.isArray(parsed)) {
					for (const item of parsed) {
						if (typeof item === "string" && item) out.add(item);
					}
				}
			} catch (_) { /* ignore */ }
			return out;
		}

		function saveStringSet(key, set) {
			try {
				window.localStorage.setItem(key, JSON.stringify(Array.from(set)));
			} catch (_) { /* ignore */ }
		}

		function loadExclusions() {
			return loadStringSet(EXCLUDE_KEY);
		}

		function saveExclusions() {
			if (!state) return;
			saveStringSet(EXCLUDE_KEY, state.excluded);
		}

		function loadForced() {
			return loadStringSet(FORCED_KEY);
		}

		function saveForced() {
			if (!state) return;
			saveStringSet(FORCED_KEY, state.forced);
		}

		function loadBoolPref(key, fallback) {
			try {
				const raw = window.localStorage.getItem(key);
				if (raw === "1" || raw === "true") return true;
				if (raw === "0" || raw === "false") return false;
			} catch (_) { /* ignore */ }
			return fallback;
		}

		function saveBoolPref(key, value) {
			try {
				window.localStorage.setItem(key, value ? "1" : "0");
			} catch (_) { /* ignore */ }
		}

		function loadExcludedKinds() {
			const out = new Set();
			try {
				const raw = window.localStorage.getItem(EXCLUDE_KIND_KEY);
				if (!raw) return out;
				const parsed = JSON.parse(raw);
				if (!Array.isArray(parsed)) return out;
				for (const item of parsed) {
					if (typeof item !== "string" || !item) continue;
					// Only ids this build knows: a surface removed in a later version
					// must not linger as a dead switch.
					if (SURFACE_DEFS.some((def) => def.id === item)) out.add(item);
				}
			} catch (_) { /* ignore */ }
			return out;
		}

		function saveExcludedKinds() {
			if (!state) return;
			try {
				window.localStorage.setItem(EXCLUDE_KIND_KEY, JSON.stringify(Array.from(state.excludedKinds)));
			} catch (_) { /* ignore */ }
		}

		// True when this element lives inside a container the user excluded.
		// Checked on every write path, so an exclusion takes effect on the next
		// pass instead of waiting for a reload.
		function isExcluded(el) {
			if (!state || state.excluded.size === 0) return false;
			if (!isElement(el)) return false;
			for (const [container, key] of state.scopeKeys) {
				if (!state.excluded.has(key)) continue;
				if (container === el) return true;
				try {
					if (container.contains(el)) return true;
				} catch (_) { /* ignore */ }
			}
			return false;
		}

		// The settings panel lives in React, the work lives out here. Rather than
		// have the panel poll, it subscribes: every scope change is pushed to the
		// listeners, which is also what makes two panels agree.
		function notifyScopeChange() {
			if (!state) return;
			for (const listener of Array.from(state.scopeListeners)) {
				try { listener(); } catch (_) { /* a broken panel must not stop the rest */ }
			}
		}

		function subscribeScopes(listener) {
			if (!state || typeof listener !== "function") return () => {};
			state.scopeListeners.add(listener);
			return () => { if (state) state.scopeListeners.delete(listener); };
		}
		//#endregion

		// True when this element sits inside a surface the user switched off by
		// kind. The container-level check below covers a page the user turned off;
		// this one covers a *feature* turned off, which may apply to a surface the
		// generic row path adopted without ever consulting SURFACE_DEFS.
		function insideExcludedKind(el) {
			if (!state || state.excludedKinds.size === 0) return false;
			if (!isElement(el)) return false;
			for (const def of SURFACE_DEFS) {
				if (!state.excludedKinds.has(def.id)) continue;
				// Hint-only and pause-only surfaces never own row skipping.
				if (def.kind === "hint" || def.kind === "pause") continue;
				try {
					if (el.closest(def.selector) !== null) return true;
				} catch (_) { /* ignore */ }
			}
			return false;
		}

		function isInProtectedContainer(el) {
			try {
				return el.closest(PROTECTED_CONTAINER_SELECTOR) !== null;
			} catch (_) {
				return false;
			}
		}

		function hasProtectedWidget(el) {
			try {
				if (el.matches(PROTECTED_WIDGET_SELECTOR)) return true;
				return el.querySelector(PROTECTED_WIDGET_SELECTOR) !== null;
			} catch (_) {
				return false;
			}
		}

		function guardReason(row) {
			if (!isElement(row)) return "invalid";
			if (row.hasAttribute("hidden")) return "hidden";
			try {
				if (row.closest("[hidden]") !== null) return "hidden";
			} catch (_) { /* ignore */ }
			const motion = row.getAttribute("data-chat-motion");
			if (motion === "collapse" || motion === "reveal") return "motion";
			try {
				if (row.querySelector('[data-chat-motion="collapse"],[data-chat-motion="reveal"]')) {
					return "motion";
				}
			} catch (_) { /* ignore */ }
			if (isInSkippedSurface(row)) return "virtualized";
			if (isInProtectedContainer(row)) return "protected-container";
			if (hasProtectedWidget(row)) return "embedded-widget";
			if (isExcluded(row)) return "excluded";
			if (insideExcludedKind(row)) return "excluded-kind";
			return null;
		}

		function getRowStyle(el) {
			if (!isElement(el)) return null;
			if (SKIP_TAGS.has(el.tagName)) return null;
			if (el.isContentEditable) return null;
			if (el.hasAttribute("aria-live")) return null;

			let cs;
			try {
				cs = getComputedStyle(el);
			} catch (_) {
				return null;
			}
			if (!cs) return null;
			if (cs.display === "none" || cs.visibility === "hidden") return null;
			if (cs.position === "sticky" || cs.position === "fixed") return null;
			if (cs.display === "contents" || cs.display.indexOf("table") === 0) return null;

			// A live region inside a row must stay rendered even while offscreen.
			try {
				if (el.querySelector("[aria-live]")) return null;
			} catch (_) { /* ignore */ }

			return cs;
		}
		//#endregion

		//#region marking
		function contentBoxHeight(height, cs) {
			if (!cs) return height;
			const px = (value) => {
				const n = parseFloat(value);
				return Number.isFinite(n) ? n : 0;
			};
			const inner = height
				- px(cs.paddingTop) - px(cs.paddingBottom)
				- px(cs.borderTopWidth) - px(cs.borderBottomWidth);
			return inner > 0 ? inner : height;
		}

		function measureRow(row, cs) {
			let height = 0;
			try {
				height = row.getBoundingClientRect().height;
			} catch (_) { /* ignore */ }
			if (!(height > 0)) height = row.offsetHeight || 0;
			if (!(height > 0)) return 0;

			// contain-intrinsic-size describes the content box ("inner size").
			// getBoundingClientRect() is the border box, so subtract padding and
			// borders; otherwise every skipped row would be a few pixels too tall
			// and the scrollbar would drift.
			try {
				return contentBoxHeight(height, cs || getComputedStyle(row));
			} catch (_) { /* ignore */ }
			return height;
		}

		function applyRowHeight(row, height) {
			// Keep sub-pixel precision. Rounding every row to whole pixels
			// loses up to 0.5px per row, which over a thousand rows is a visible
			// scrollbar drift and makes DSH's own row lookup land off by a line.
			const rounded = Math.round(height * 100) / 100;
			const value = "auto " + rounded + "px";
			// A literal on the element, not a var(): resolving a custom property
			// for every skipped box on every style recalculation costs about six
			// times more than reading a literal (the same mechanism measured on
			// the chunk path). The variable is still written so report() and a
			// human inspecting a row can read the height back.
			row.style.setProperty(ROW_HEIGHT_VAR, rounded + "px");
			if (row.style.getPropertyValue(ROW_HEIGHT_PIN) !== value) {
				row.style.setProperty(ROW_HEIGHT_PIN, value);
			}
		}

		/**
		 * Mark a batch of rows without interleaving reads and writes.
		 *
		 * Every height read forces a layout, and every attribute write
		 * invalidates it. Doing read/write/read/write per row makes the
		 * browser recompute the whole document for every single row, which is
		 * exactly the long task this plugin is supposed to remove. So the batch
		 * is measured first and written afterwards: one layout pass per batch.
		 */
		function applyBatch(items) {
			if (!state || !items.length) return 0;

			const prepared = [];
			for (const item of items) {
				const row = item.row;
				if (!isElement(row) || !isConnected(row)) continue;
				if (row.hasAttribute(ROW_ATTR)) {
					if (item.rec) item.rec.rows.add(row);
					continue;
				}

				const reason = guardReason(row);
				if (reason) {
					state.stats.skipped++;
					state.stats.skipReasons[reason] = (state.stats.skipReasons[reason] || 0) + 1;
					continue;
				}

				const cs = getRowStyle(row);
				if (!cs) {
					state.stats.skipped++;
					continue;
				}

				let height = 0;
				let fromCache = false;
				if (item.height > 0) {
					height = item.height;
				} else {
					const cached = cachedHeight(row);
					if (cached > 0) {
						height = cached;
						fromCache = true;
					} else {
						height = measureRow(row, cs);
					}
				}
				if (!(height > 0)) {
					state.stats.skipped++;
					continue;
				}
				prepared.push({ row, rec: item.rec, height, fromCache });
			}

			for (const item of prepared) {
				applyRowHeight(item.row, item.height);
				item.row.setAttribute(ROW_ATTR, "");
				if (item.fromCache) state.stats.cachedRows++;
				else rememberHeight(item.row, item.height);
				if (item.rec) item.rec.rows.add(item.row);
				observeRow(item.row);
			}
			return prepared.length;
		}

		function unobserveNode(node) {
			if (!state || !state.observedRows.has(node)) return;
			try {
				if (state.resizeObserver) state.resizeObserver.unobserve(node);
			} catch (_) { /* ignore */ }
			state.observedRows.delete(node);
		}

		function pruneObservedRows() {
			if (!state || state.observedRows.size === 0) return;
			for (const node of Array.from(state.observedRows)) {
				if (isConnected(node) && (node.hasAttribute(ROW_ATTR) || node.hasAttribute(CHUNK_ATTR))) continue;
				unobserveNode(node);
			}
		}

		function unmarkRow(row) {
			if (!isElement(row)) return;
			row.removeAttribute(ROW_ATTR);
			row.style.removeProperty(ROW_HEIGHT_VAR);
			row.style.removeProperty(ROW_HEIGHT_PIN);
			row.style.removeProperty("contain-intrinsic-size");
			unobserveNode(row);
		}

		function observeRow(row) {
			if (!state || !state.resizeObserver) return;
			if (state.observedRows.has(row)) return;
			if (state.observedRows.size >= MAX_OBSERVED_ROWS) {
				pruneObservedRows();
				if (state.observedRows.size >= MAX_OBSERVED_ROWS) return;
			}
			try {
				state.resizeObserver.observe(row);
				state.observedRows.add(row);
			} catch (_) { /* ignore */ }
		}

		function findWatchedWidthRecord(target) {
			if (!state || state.watchedWidths.size === 0) return null;
			const direct = state.watchedWidths.get(target);
			if (direct) return { watchEl: target, rec: direct, isSample: false };
			for (const [watchEl, rec] of state.watchedWidths) {
				if (rec.sampleEl === target) return { watchEl, rec, isSample: true };
			}
			return null;
		}

		function resetWatchedWidth(watchEl, rec) {
			if (!state || !rec) return;
			try {
				for (const row of watchEl.querySelectorAll("[" + ROW_ATTR + "]")) {
					state.weakHeights.delete(row);
				}
			} catch (_) { /* ignore */ }
			clearRowsAndChunks(watchEl, rec.container);
			for (const child of watchEl.children) {
				state.weakHeights.delete(child);
				if (child.children && child.children.length) {
					for (const sub of child.children) state.weakHeights.delete(sub);
				}
			}
			if (rec.timer !== null) clearTimeout(rec.timer);
			rec.timer = setTimeout(() => {
				if (!state || !state.enabled) return;
				rec.timer = null;
				state.scanWork = null;
				scheduleFastPass();
				scheduleScan("width-reset");
			}, WIDTH_RESET_DEBOUNCE_MS);
		}

		function setupResizeObserver() {
			if (!state || state.resizeObserver) return;
			if (typeof ResizeObserver !== "function") return;
			state.resizeObserver = new ResizeObserver((entries) => {
				if (!state || !state.enabled) return;
				const triggeredWidths = new Set();
				for (const entry of entries) {
					const target = entry.target;
					if (!isElement(target)) continue;

					if (state.watchedWidths.size > 0) {
						const hit = findWatchedWidthRecord(target);
						if (hit) {
							const nextWidth = entry.contentRect ? entry.contentRect.width : 0;
							if (nextWidth > 0) {
								const { watchEl, rec, isSample } = hit;
								const prev = isSample ? rec.sampleWidth : rec.width;
								if (prev === null) {
									if (isSample) rec.sampleWidth = nextWidth;
									else rec.width = nextWidth;
								} else if (Math.abs(nextWidth - prev) > 1) {
									if (isSample) rec.sampleWidth = nextWidth;
									else rec.width = nextWidth;
									if (!triggeredWidths.has(watchEl)) {
										triggeredWidths.add(watchEl);
										resetWatchedWidth(watchEl, rec);
									}
									continue;
								}
							}
						}
					}

					// Answer from the entry, never from the element. `contentRect` is
					// already the content box - the same box contain-intrinsic-size
					// describes - so nothing needs measuring.
					const inner = entry.contentRect ? entry.contentRect.height : 0;
					if (!(inner > 0)) continue;
					if (target.hasAttribute(CHUNK_ATTR)) {
						applyChunkHeight(target, inner);
						continue;
					}
					if (!target.hasAttribute(ROW_ATTR)) continue;
					const current = parseFloat(target.style.getPropertyValue(ROW_HEIGHT_VAR));
					if (Number.isFinite(current) && Math.abs(current - inner) < 0.5) continue;
					applyRowHeight(target, inner);
					rememberHeight(target, inner);
				}
			});
		}

		function watchWidthTarget(watchEl, container, sampleEl) {
			if (!state || !isElement(watchEl) || !isConnected(watchEl)) return;
			if (!state.resizeObserver) setupResizeObserver();
			let rec = state.watchedWidths.get(watchEl);
			if (!rec) {
				rec = {
					width: null,
					sampleEl: null,
					sampleWidth: null,
					container: container || null,
					timer: null
				};
				state.watchedWidths.set(watchEl, rec);
				try {
					if (state.resizeObserver) state.resizeObserver.observe(watchEl);
				} catch (_) { /* ignore */ }
			} else if (container) {
				rec.container = container;
			}
			const nextSample = isElement(sampleEl) && isConnected(sampleEl) && sampleEl !== watchEl ? sampleEl : null;
			if (nextSample && rec.sampleEl !== nextSample) {
				if (rec.sampleEl && !state.observedRows.has(rec.sampleEl) && state.resizeObserver) {
					try { state.resizeObserver.unobserve(rec.sampleEl); } catch (_) { /* ignore */ }
				}
				rec.sampleEl = nextSample;
				rec.sampleWidth = null;
				try {
					if (state.resizeObserver) state.resizeObserver.observe(nextSample);
				} catch (_) { /* ignore */ }
			}
		}
		//#endregion

		//#region chunking
		// A long expanded reasoning block is a single Markdown subtree that is
		// taller than the viewport, so it is always "relevant to the user" and
		// row-level content-visibility can never skip it. Every layout pass then
		// pays for thousands of nodes.
		//
		// The coarse boxes worth skipping are the steps of an expanded process
		// (PTC) group: the group lays its steps straight into the chat flow, so
		// every step is a plain box in the scroll container. Marking one box per
		// step is far cheaper than marking the dozens of Markdown blocks inside
		// it, because the browser pays per skipped box, not per skipped node
		// (measured on a 40-step group: 70 blocks per step costs 3.7ms per
		// layout pass, one box per step costs 0.2ms).
		//
		// A long reasoning body that is not part of a process group has no such
		// coarse box, so its Markdown blocks are the fallback.
		//
		// The placeholder is always a real measurement. `contain-intrinsic-size`
		// describes the content box, so padding and borders are subtracted; a
		// placeholder that is off by a few pixels per box would shift the rest
		// of the transcript. The height is written as a literal instead of going
		// through a custom property, because resolving a var() for every skipped
		// box on every style recalculation is about six times more expensive.
		function isHiddenBranch(el) {
			if (!isElement(el)) return true;
			if (el.hasAttribute("hidden")) return true;
			try {
				return el.closest("[hidden]") !== null;
			} catch (_) {
				return false;
			}
		}

		function isChunkable(el) {
			if (!isElement(el) || !isConnected(el)) return false;
			if (isHiddenBranch(el)) return false;
			if (SKIP_TAGS.has(el.tagName)) return false;
			if (el.isContentEditable) return false;
			if (el.hasAttribute(CHUNK_ATTR)) return false;
			if (isExcluded(el)) return false;
			if (insideExcludedKind(el)) return false;

			let cs;
			try {
				cs = getComputedStyle(el);
			} catch (_) {
				return false;
			}
			if (!cs) return false;
			if (cs.display === "none" || cs.display === "contents") return false;
			if (cs.display.indexOf("inline") === 0) return false;
			if (cs.display.indexOf("table") === 0) return false;
			if (cs.position === "sticky" || cs.position === "fixed") return false;
			try {
				if (el.querySelector("[aria-live]")) return false;
			} catch (_) { /* ignore */ }
			return cs;
		}

		function applyChunkHeight(chunk, height) {
			const rounded = Math.round(height * 100) / 100;
			const value = "auto " + rounded + "px";
			if (chunk.style.getPropertyValue(ROW_HEIGHT_PIN) !== value) {
				chunk.style.setProperty(ROW_HEIGHT_PIN, value);
			}
		}

		// A chunk has no stable key of its own - it is a Markdown block whose
		// identity lives in the outline of its root. The key is therefore "root
		// key + index of the child inside that root", which survives a React
		// rebuild of the body as long as the outline is the same. Nothing is
		// cached when the root has no key: an index alone would collide across
		// every reasoning body on the page.
		function childIndexWithin(parent, node) {
			let index = 0;
			for (const sibling of parent.children) {
				if (sibling === node) return index;
				index++;
			}
			return -1;
		}

		function chunkCacheKey(chunk) {
			const bucket = widthBucketOf(chunk);
			// The chunk itself often carries the key: a PTC group lays its steps
			// straight into the flow and every step is one.
			const own = heightKeyOf(chunk, false);
			if (own) return "c:" + own + bucket;
			// Otherwise anchor on the nearest ancestor that has a stable key and
			// append the index path down to the block. That survives a rebuild of
			// the body as long as its outline is unchanged, and two reasoning
			// bodies in the same turn cannot collide.
			let anchor = chunk.parentElement;
			let guard = 0;
			while (anchor && guard++ < 6) {
				const anchorKey = heightKeyOf(anchor, false);
				if (anchorKey) {
					const path = [];
					let node = chunk;
					while (node && node !== anchor && path.length < 6) {
						const index = childIndexWithin(node.parentElement, node);
						if (index < 0) return null;
						path.unshift(String(index));
						node = node.parentElement;
					}
					return "c:" + anchorKey + "/" + path.join(".") + bucket;
				}
				anchor = anchor.parentElement;
			}
			return null;
		}

		function measureChunk(chunk) {
			const cs = isChunkable(chunk);
			if (!cs) return 0;
			const key = chunkCacheKey(chunk);
			if (key) {
				const hit = state.chunkCache.get(key);
				if (hit > 0) {
					// The body was rendered at this height in an earlier pass or an
					// earlier session. Reuse it: reading layout for a box that is
					// already offscreen only returns its own placeholder anyway.
					return hit;
				}
			}
			let height = 0;
			try {
				height = chunk.getBoundingClientRect().height;
			} catch (_) { /* ignore */ }
			if (!(height > 0)) height = chunk.offsetHeight || 0;
			if (!(height > 0)) return 0;
			const inner = contentBoxHeight(height, cs);
			if (key && inner > 0) {
				state.chunkCache.set(key, inner);
				state.cacheDirty = true;
				schedulePersist();
			}
			return inner;
		}

		// True when the body is still receiving tokens. The running marker sits
		// on the reasoning row, which is an ancestor of the Markdown body, so
		// this is a climb rather than a match on the body itself.
		function isStreamingRoot(el) {
			try {
				return !!el.closest('[data-streaming],[data-state="running"]');
			} catch (_) {
				return false;
			}
		}

		// True when this single box is still growing. Only the box that
		// receives the new tokens is unstable; the blocks above it are final.
		// Testing the box itself - and not its ancestors - is what makes a
		// streaming transcript chunkable at all.
		function isGrowingBox(el) {
			if (!isElement(el)) return true;
			if (el.hasAttribute("data-streaming")) return true;
			if (el.getAttribute("data-state") === "running") return true;
			return false;
		}

		// True when any descendant is still receiving tokens. A process step is
		// such a box while its reasoning row runs: pinning it would freeze a
		// height that changes on the next token.
		function isGrowingSubtree(el) {
			try {
				if (el.matches('[data-streaming],[data-state="running"]')) return true;
				return !!el.querySelector('[data-streaming],[data-state="running"]');
			} catch (_) {
				return true;
			}
		}

		// Every direct child that can carry a placeholder.
		//
		// Only a settled body gets here. A body that is still streaming is
		// never pinned: each token would tear down and rebuild the
		// containment of every skipped box, which measured 2.4x slower than
		// leaving the body alone (5.2ms vs 2.2ms per token on a 3000 block
		// body). Its protection is `contain: layout` from the stylesheet,
		// which costs nothing per token and is applied from the first paint.
		function chunkUnitsOf(root, skipGrowingSubtrees) {
			const units = [];
			let kids;
			try {
				kids = Array.from(root.children);
			} catch (_) {
				return units;
			}
			for (const kid of kids) {
				if (!isChunkable(kid)) continue;
				if (isGrowingBox(kid)) continue;
				if (skipGrowingSubtrees && isGrowingSubtree(kid)) continue;
				units.push(kid);
			}
			return units;
		}

		// A box is worth chunking once it is taller than the viewport: below
		// that the row itself already handles the skipping.
		function isWorthChunking(el) {
			let height = 0;
			try {
				height = el.getBoundingClientRect().height;
			} catch (_) { /* ignore */ }
			return height > viewportHeight() * CHUNK_MIN_HEIGHT_RATIO;
		}

		// Distance from the viewport, so the boxes the user is looking at are
		// pinned first. A long transcript can hold far more reasoning bodies
		// than one slice can handle, and marking the ones at the top of the
		// document first would leave the visible ones unoptimised.
		function viewportDistance(el) {
			let rect;
			try {
				rect = el.getBoundingClientRect();
			} catch (_) {
				return Number.MAX_SAFE_INTEGER;
			}
			const vh = viewportHeight();
			if (rect.bottom < 0) return -rect.bottom;
			if (rect.top > vh) return rect.top - vh;
			return 0;
		}

		// Process groups first: one box per step covers the whole group in a
		// handful of pins. The Markdown bodies inside a group are then left
		// alone - an inner skip is wasted work when the outer box already
		// covers it.
		function collectChunkTargets() {
			const roots = [];
			const seen = new Set();

			const push = (root, skipGrowingSubtrees) => {
				if (seen.has(root)) return;
				seen.add(root);
				if (!isElement(root) || !isConnected(root)) return;
				if (isHiddenBranch(root)) return;
				if (isInSkippedSurface(root)) return;
				// A body that is still receiving tokens is protected by
				// `contain: layout` instead; pinning it is a net loss.
				if (isStreamingRoot(root)) return;
				if (!isWorthChunking(root)) return;
				const units = chunkUnitsOf(root, skipGrowingSubtrees);
				const tracked = state.chunkRoots.get(root);
				if (tracked) {
					const missing = units.filter((unit) => !tracked.chunks.has(unit));
					if (!missing.length) return;
					roots.push({ root, units: missing, existing: tracked, distance: viewportDistance(root) });
					return;
				}
				if (units.length < CHUNK_MIN_UNITS) return;
				roots.push({ root, units, distance: viewportDistance(root) });
			};

			let groups = [];
			try {
				groups = Array.from(document.querySelectorAll(CHUNK_STEP_CONTAINER));
			} catch (_) {
				groups = [];
			}
			for (const group of groups) push(group, true);

			let bodies = [];
			try {
				bodies = Array.from(document.querySelectorAll(CHUNK_ROOT_SELECTOR));
			} catch (_) {
				bodies = [];
			}
			for (const body of bodies) {
				try {
					if (body.closest(CHUNK_STEP_CONTAINER)) continue;
				} catch (_) { /* ignore */ }
				push(body, false);
			}

			roots.sort((a, b) => a.distance - b.distance);
			return roots.slice(0, MAX_CHUNK_ROOTS);
		}

		// A body that is still streaming is never pinned, so there is nothing
		// to top up: its protection is the static `contain: layout` rule. The
		// pass that pins it runs once the turn settles and the body stops
		// growing (see the data-state branch in setupObserver).
		function unpinChunks(entry) {
			if (!entry) return;
			for (const chunk of entry.chunks) {
				try {
					unobserveNode(chunk);
					chunk.removeAttribute(CHUNK_ATTR);
					const pinned = chunk.style.getPropertyValue(ROW_HEIGHT_PIN);
					if (pinned && pinned.indexOf("auto ") === 0) {
						chunk.style.removeProperty(ROW_HEIGHT_PIN);
					}
					const legacy = chunk.style.getPropertyValue("contain-intrinsic-size");
					if (legacy && legacy.indexOf("auto ") === 0) {
						chunk.style.removeProperty("contain-intrinsic-size");
					}
				} catch (_) { /* ignore */ }
			}
			entry.chunks.clear();
		}

		function releaseChunkRoot(root) {
			const entry = state.chunkRoots.get(root);
			if (!entry) return;
			unpinChunks(entry);
			state.chunkRoots.delete(root);
		}

		// Drop the pins of a root whose children changed under us. Re-pinning
		// from the new layout is the only way to keep the placeholders honest.
		function pruneChunkRoots() {
			for (const [root, entry] of state.chunkRoots) {
				if (!isConnected(root)) {
					unpinChunks(entry);
					state.chunkRoots.delete(root);
					continue;
				}
				if (entry.chunks.size === 0) {
					releaseChunkRoot(root);
					continue;
				}
				if (entry.children > root.children.length) {
					releaseChunkRoot(root);
					continue;
				}
				let lost = false;
				for (const chunk of entry.chunks) {
					if (!isConnected(chunk)) { lost = true; break; }
				}
				if (lost) releaseChunkRoot(root);
			}
		}

		function beginChunks(work) {
			pruneChunkRoots();
			const targets = collectChunkTargets();
			if (!targets.length) return false;
			work.chunkTargets = targets;
			work.chunkRootIndex = 0;
			work.chunkUnits = [];
			work.chunkUnitIndex = 0;
			work.chunkBatch = [];
			work.phase = "chunks";
			return true;
		}

		function flushChunkBatch(work) {
			if (!work.chunkBatch.length) return 0;
			for (const [chunk, height] of work.chunkBatch) {
				applyChunkHeight(chunk, height);
				chunk.setAttribute(CHUNK_ATTR, "");
				observeRow(chunk);
			}
			const written = work.chunkBatch.length;
			work.chunkBatch = [];
			return written;
		}

		// Returns true when every target has been processed. The work done per
		// call is capped so a very long process group cannot monopolise a slice.
		function chunkSlice(work) {
			let written = 0;
			while (written < MAX_CHUNKS_PER_SLICE) {
				if (work.chunkRootIndex >= work.chunkTargets.length) break;

				const target = work.chunkTargets[work.chunkRootIndex];
				const root = target.root;

				if (!work.chunkUnits.length) {
					// The DOM may have moved on between collection and now. A
					// body that started streaming again must not be pinned.
					if (!isConnected(root) || isStreamingRoot(root) || !isWorthChunking(root)) {
						work.chunkRootIndex++;
						continue;
					}
					work.chunkUnits = target.units;
					work.chunkUnitIndex = 0;
				}

				while (
					work.chunkUnitIndex < work.chunkUnits.length &&
					work.chunkBatch.length < MAX_CHUNK_BATCH
				) {
					const chunk = work.chunkUnits[work.chunkUnitIndex++];
					const height = measureChunk(chunk);
					if (height > 0) work.chunkBatch.push([chunk, height]);
				}

				written += flushChunkBatch(work);

				if (work.chunkUnitIndex < work.chunkUnits.length) continue;

				// All units measured and pinned: remember the root so later
				// scans can tell whether React rebuilt it.
				const entry = target.existing || { children: 0, chunks: new Set() };
				for (const chunk of work.chunkUnits) {
					if (chunk.hasAttribute(CHUNK_ATTR)) entry.chunks.add(chunk);
				}
				entry.children = root.children.length;
				if (entry.chunks.size) {
					state.chunkRoots.set(root, entry);
					state.stats.chunkRoots = state.chunkRoots.size;
				}

				work.chunkUnits = [];
				work.chunkUnitIndex = 0;
				work.chunkRootIndex++;
			}

			state.stats.chunks += written;
			return work.chunkRootIndex >= work.chunkTargets.length;
		}
		//#endregion

		//#region surfaces
		function surfaceContainer(el) {
			// DSH's conversation scroll port is stable across releases.
			try {
				const host = el.closest("[data-conversation-scroll]");
				if (host) return host;
			} catch (_) { /* ignore */ }
			return nearestScrollContainer(el);
		}

		function isSurfaceExcludedKind(el, def) {
			if (!state || !isElement(el)) return false;
			if (!state.excludedKinds.has(def.id)) return false;
			return true;
		}

		function looksVirtualized(listEl) {
			if (!isElement(listEl)) return false;
			try {
				if (listEl.hasAttribute("data-virtualized") || listEl.hasAttribute("data-virtual")) return true;
				if (listEl.querySelector(":scope > .lc-row-pad, :scope > [data-virtualized], :scope > [data-graph-spacer]")) return true;
				const rowCount = parseInt(listEl.getAttribute("aria-rowcount") || "", 10);
				if (Number.isFinite(rowCount) && rowCount > listEl.children.length * 2 + 4) return true;
				let positioned = 0;
				let checked = 0;
				for (const child of listEl.children) {
					if (SKIP_TAGS.has(child.tagName)) continue;
					checked++;
					const st = child.style;
					if (st) {
						if (st.position === "absolute" || (st.transform && /translate(?:Y|3d)/i.test(st.transform))) {
							positioned++;
						}
					}
					if (checked >= 8) break;
				}
				if (checked >= 4 && positioned * 2 >= checked) return true;
			} catch (_) { /* ignore */ }
			return false;
		}

		function resolveSurfaceContainer(el, def) {
			if (!isElement(el)) return null;
			if (def.containerMode === "dshmarket") {
				try {
					const body = el.querySelector('[class*="_body"]');
					if (body && isScrollContainer(body)) return body;
				} catch (_) { /* ignore */ }
				if (isScrollContainer(el)) return el;
				return nearestScrollContainer(el);
			}
			if (def.containerSelector) {
				try {
					const found = el.closest(def.containerSelector);
					if (found) return found;
				} catch (_) { /* ignore */ }
				return nearestScrollContainer(el) || (def.kind === "rows" ? null : el);
			}
			if (def.containerMode === "nearestScroll") {
				if (isScrollContainer(el)) return el;
				return nearestScrollContainer(el);
			}
			if (def.kind === "rows") {
				if (isScrollContainer(el)) return el;
				return surfaceContainer(el);
			}
			return el;
		}

		function collectRecognizedElements() {
			const recognizedContainers = new Set();
			const recognizedEls = new Set();
			if (state) {
				for (const [el, rec] of state.surfaces) {
					recognizedEls.add(el);
					if (rec.container) recognizedContainers.add(rec.container);
					if (rec.root) recognizedEls.add(rec.root);
				}
			}
			for (const def of SURFACE_DEFS) {
				let found = [];
				try { found = Array.from(document.querySelectorAll(def.selector)); } catch (_) { found = []; }
				for (const el of found) {
					recognizedEls.add(el);
					const c = resolveSurfaceContainer(el, def);
					if (c) recognizedContainers.add(c);
					if (def.listSelector) {
						try {
							for (const listEl of el.querySelectorAll(def.listSelector)) {
								recognizedEls.add(listEl);
								const lc = isScrollContainer(listEl) ? listEl : (nearestScrollContainer(listEl) || c);
								if (lc) recognizedContainers.add(lc);
							}
						} catch (_) { /* ignore */ }
					}
				}
			}
			return { recognizedContainers, recognizedEls };
		}

		function isOwnSettingsElement(el) {
			if (!isElement(el)) return false;
			try {
				if (el.closest(".sbp-root")) return true;
				const panelRoot = document.querySelector(".sbp-root");
				if (panelRoot && (el.contains(panelRoot) || panelRoot.contains(el))) return true;
			} catch (_) { /* ignore */ }
			return false;
		}

		function findGenericRowList(container) {
			if (!isElement(container) || !isConnected(container)) return null;
			const eligibleChildren = (node) => {
				const rows = [];
				for (const child of node.children) {
					if (SKIP_TAGS.has(child.tagName)) continue;
					if (isInProtectedContainer(child)) continue;
					rows.push(child);
				}
				return rows;
			};

			let best = null;
			const queue = [{ node: container, depth: 0 }];
			let visits = 0;
			while (queue.length > 0 && visits < 200) {
				const { node, depth } = queue.shift();
				visits++;
				if (!isElement(node)) continue;
				if (node !== container && isInProtectedContainer(node)) continue;
				if (looksVirtualized(node)) continue;
				const rows = eligibleChildren(node);
				if (rows.length >= GENERIC_MIN_CHILDREN) {
					const score = rows.length * (node === container ? 1.1 : 1);
					if (!best || score > best.score) {
						best = { listEl: node, rows, score };
					}
				}
				if (depth >= 4) continue;
				for (const child of node.children) {
					if (SKIP_TAGS.has(child.tagName)) continue;
					if (child.children && child.children.length > 0) {
						queue.push({ node: child, depth: depth + 1 });
					}
				}
			}
			return best ? { listEl: best.listEl, rows: best.rows } : null;
		}

		function isEligibleUnadapted(el, recognized) {
			if (!isElement(el) || !isConnected(el)) return false;
			if (el === document.documentElement || el === document.body) return false;
			if (isOwnSettingsElement(el)) return false;
			if (isInProtectedContainer(el)) return false;
			if (recognized) {
				if (recognized.recognizedContainers.has(el) || recognized.recognizedEls.has(el)) return false;
				for (const def of SURFACE_DEFS) {
					try {
						if (el.matches(def.selector) || (def.listSelector && el.matches(def.listSelector))) return false;
					} catch (_) { /* ignore */ }
				}
			}
			if (!isScrollContainer(el)) return false;
			let rect;
			try { rect = el.getBoundingClientRect(); } catch (_) { return false; }
			if (!rect || rect.width < GENERIC_MIN_WIDTH || rect.height < GENERIC_MIN_HEIGHT) return false;
			try {
				if (el.scrollHeight >= el.clientHeight * 1.35) return true;
			} catch (_) { /* ignore */ }
			const listInfo = findGenericRowList(el);
			return !!listInfo && listInfo.rows.length >= GENERIC_MIN_CHILDREN;
		}

		function clearSurfaceById(id) {
			if (!state) return;
			for (const [el, rec] of Array.from(state.surfaces)) {
				if (rec.id !== id) continue;
				if (rec.kind === "rows") {
					clearRowsAndChunks(el, rec.container);
				} else if (rec.container && rec.container.hasAttribute(CONTAINER_ATTR)) {
					rec.container.removeAttribute(CONTAINER_ATTR);
				}
				const wRec = state.watchedWidths.get(el);
				if (wRec) {
					if (wRec.timer !== null) clearTimeout(wRec.timer);
					if (state.resizeObserver) {
						try { state.resizeObserver.unobserve(el); } catch (_) { /* ignore */ }
						if (wRec.sampleEl && !state.observedRows.has(wRec.sampleEl)) {
							try { state.resizeObserver.unobserve(wRec.sampleEl); } catch (_) { /* ignore */ }
						}
					}
					state.watchedWidths.delete(el);
				}
				state.surfaces.delete(el);
			}
		}

		function discoverForcedAndExperimental(recognized) {
			if (!state) return;
			const activeForced = new Set();
			if (state.experimental || state.forced.size > 0) {
				const root = document.body || document.documentElement;
				if (root) {
					const all = root.querySelectorAll("*");
					const limit = Math.min(all.length, GENERIC_SCAN_LIMIT);
					for (let i = 0; i < limit; i++) {
						const el = all[i];
						if (!isEligibleUnadapted(el, recognized)) continue;
						const key = state.scopeKeys.get(el) || scopeKeyOf(el);
						if (!key) continue;
						state.scopeKeys.set(el, key);
						const isForced = state.forced.has(key);
						const isExp = state.experimental && !state.excluded.has(key);
						if (!isForced && !isExp) continue;
						if (isExcluded(el) && !isForced) continue;

						activeForced.add(el);
						ensureContainer(el);
						const listInfo = findGenericRowList(el);
						if (listInfo) {
							let rec = state.forcedSurfaces.get(el);
							if (!rec || rec.el !== listInfo.listEl) {
								rec = { id: "generic", kind: "rows", el: listInfo.listEl, container: el, rows: new Set() };
								state.forcedSurfaces.set(el, rec);
							}
							for (const row of listInfo.rows) rec.rows.add(row);
							watchWidthTarget(listInfo.listEl, el, listInfo.listEl.firstElementChild);
						}
					}
				}
			}

			for (const [containerEl, rec] of Array.from(state.forcedSurfaces)) {
				if (!activeForced.has(containerEl) || !isConnected(containerEl)) {
					clearScope(containerEl);
					state.forcedSurfaces.delete(containerEl);
				}
			}
		}

		function discoverSurfaces() {
			if (!state) return;
			for (const def of SURFACE_DEFS) {
				if (state.excludedKinds.has(def.id)) {
					clearSurfaceById(def.id);
					continue;
				}
				let found = [];
				try {
					found = Array.from(document.querySelectorAll(def.selector));
				} catch (_) { found = []; }

				for (const el of found) {
					if (!isConnected(el)) continue;
					if (isInProtectedContainer(el)) continue;
					const rootContainer = resolveSurfaceContainer(el, def);

					if (def.listSelector) {
						let lists = [];
						try {
							if (el.matches(def.listSelector)) lists.push(el);
							lists.push(...Array.from(el.querySelectorAll(def.listSelector)));
						} catch (_) { lists = []; }

						if (rootContainer && !isExcluded(rootContainer) && !lists.includes(el)) {
							let rootRec = state.surfaces.get(el);
							if (!rootRec) {
								rootRec = { id: def.id, kind: "hint", el, rows: new Set(), container: rootContainer };
								state.surfaces.set(el, rootRec);
							} else {
								rootRec.container = rootContainer;
							}
							ensureContainer(rootContainer);
						}

						for (const listEl of lists) {
							if (!isConnected(listEl) || isInProtectedContainer(listEl) || looksVirtualized(listEl)) continue;
							const listContainer = isScrollContainer(listEl)
								? listEl
								: (nearestScrollContainer(listEl) || rootContainer);
							if (!listContainer || isExcluded(listContainer)) continue;
							ensureContainer(listContainer);

							let rec = state.surfaces.get(listEl);
							if (!rec) {
								rec = { id: def.id, kind: "rows", el: listEl, root: el, rows: new Set(), container: listContainer };
								state.surfaces.set(listEl, rec);
							} else {
								rec.id = def.id;
								rec.kind = "rows";
								rec.root = el;
								rec.container = listContainer;
							}
							for (const child of listEl.children) {
								if (SKIP_TAGS.has(child.tagName)) continue;
								if (def.rowSelector) {
									try {
										if (!child.matches(def.rowSelector)) continue;
									} catch (_) { continue; }
								}
								rec.rows.add(child);
							}
							if (def.widthReset) {
								let watchEl = listEl;
								if (def.widthWatchSelector) {
									try { watchEl = listEl.closest(def.widthWatchSelector) || listEl; } catch (_) { watchEl = listEl; }
								}
								watchWidthTarget(watchEl, listContainer, listEl.firstElementChild);
							}
						}
						continue;
					}

					if (!rootContainer && def.kind !== "rows") continue;
					let rec = state.surfaces.get(el);
					if (!rec) {
						rec = { id: def.id, kind: def.kind, el, rows: new Set(), container: null };
						state.surfaces.set(el, rec);
					}
					rec.container = rootContainer;
					if (def.kind === "hint" || def.kind === "pause" || def.kind === "static") {
						if (rootContainer) ensureContainer(rootContainer);
					} else if (def.kind === "rows") {
						if (rootContainer) ensureContainer(rootContainer);
						for (const child of el.children) {
							if (SKIP_TAGS.has(child.tagName)) continue;
							if (def.rowSelector) {
								try {
									if (!child.matches(def.rowSelector)) continue;
								} catch (_) { continue; }
							}
							rec.rows.add(child);
						}
						if (def.widthReset) {
							let watchEl = el;
							if (def.widthWatchSelector) {
								try { watchEl = el.closest(def.widthWatchSelector) || el; } catch (_) { watchEl = el; }
							}
							watchWidthTarget(watchEl, rootContainer, el.firstElementChild);
						}
					}
				}
			}

			if (state.experimental || state.forced.size > 0) {
				discoverForcedAndExperimental(collectRecognizedElements());
			} else if (state.forcedSurfaces.size > 0) {
				for (const containerEl of Array.from(state.forcedSurfaces.keys())) {
					clearScope(containerEl);
					state.forcedSurfaces.delete(containerEl);
				}
			}

			pruneSurfaces();
			syncStyle();
			state.stats.surfaces = state.surfaces.size + state.forcedSurfaces.size;
		}

		// A surface outlives the view that mounted it: switching conversation,
		// opening the trace panel and coming back leaves the old element in the
		// map, holding its own row set. That pins a detached subtree and makes
		// report() count surfaces that no longer exist.
		function pruneSurfaces() {
			for (const [el, rec] of state.surfaces) {
				if (!isConnected(el)) {
					state.surfaces.delete(el);
					continue;
				}
				// React replaced a row (a turn re-rendered, a node was folded
				// away). Keeping the detached node inflates rows and makes a
				// marked count below rows look like a guard problem.
				if (rec.kind !== "rows" || rec.rows.size === 0) continue;
				for (const row of rec.rows) {
					if (!isConnected(row)) rec.rows.delete(row);
				}
			}
			for (const [containerEl, rec] of state.forcedSurfaces) {
				if (!isConnected(containerEl) || !isConnected(rec.el)) {
					state.forcedSurfaces.delete(containerEl);
					continue;
				}
				for (const row of rec.rows) {
					if (!isConnected(row)) rec.rows.delete(row);
				}
			}
			for (const [watchEl, rec] of state.watchedWidths) {
				if (isConnected(watchEl)) continue;
				if (rec.timer !== null) clearTimeout(rec.timer);
				if (state.resizeObserver) {
					try { state.resizeObserver.unobserve(watchEl); } catch (_) { /* ignore */ }
					if (rec.sampleEl && !state.observedRows.has(rec.sampleEl)) {
						try { state.resizeObserver.unobserve(rec.sampleEl); } catch (_) { /* ignore */ }
					}
				}
				state.watchedWidths.delete(watchEl);
			}
			pruneObservedRows();
		}

		function surfaceRowLists() {
			const out = [];
			if (!state) return out;
			for (const rec of state.surfaces.values()) {
				if (rec.kind !== "rows" || rec.rows.size === 0) continue;
				out.push(rec);
			}
			for (const rec of state.forcedSurfaces.values()) {
				if (rec.rows.size === 0) continue;
				out.push(rec);
			}
			out.sort((a, b) => b.rows.size - a.rows.size);
			return out;
		}
		//#endregion

		//#region discovery
		// One synchronous pass over the document that reports every place the
		// plugin could speed up, whether or not it is currently doing so.
		//
		// The idle scanner is incremental on purpose: it is background work and
		// must not block. The settings page needs the opposite - a snapshot of the
		// whole document, taken on demand, so a person can see everything at once.
		// This is that snapshot. It is bounded and it never marks anything.
		//
		// It reports three kinds of entry:
		//   * a known DSH surface (chat flow, a panel port, ...) - always found,
		//     even when it currently has no rows worth skipping;
		//   * a generic row list the plugin adopted by shape;
		//   * an excluded container, so a page that was switched off still shows
		//     up with a way back.
		function discoverAll() {
			const out = [];
			if (!state) return out;
			const seen = new Set();

			const push = (el, source, id) => {
				if (!isElement(el) || !isConnected(el)) return;
				const key = state.scopeKeys.get(el) || scopeKeyOf(el);
				if (!key) return;
				state.scopeKeys.set(el, key);
				const existing = out.find((item) => item.key === key);
				if (existing) {
					if (id && existing.surfaces.indexOf(id) === -1) existing.surfaces.push(id);
					return;
				}
				const excluded = state.excluded.has(key);
				const rec = state.containers.get(el);
				let rows = 0;
				if (rec && !excluded) {
					rows = Array.from(rec.rows).filter((row) => row.hasAttribute(ROW_ATTR)).length;
				}
				out.push({
					key,
					tag: el.tagName.toLowerCase(),
					className: typeof el.className === "string" ? el.className : "",
					rows,
					hinted: el.hasAttribute(CONTAINER_ATTR),
					excluded,
					surfaces: id ? [id] : [],
					source,
					area: Math.round(rectArea(el))
				});
				seen.add(el);
			};

			// 1. Known surfaces (DSH native + adapted community plugins).
			for (const def of SURFACE_DEFS) {
				let found = [];
				try { found = Array.from(document.querySelectorAll(def.selector)); } catch (_) { found = []; }
				for (const el of found) {
					if (isInProtectedContainer(el)) continue;
					const container = state.surfaces.get(el)?.container || resolveSurfaceContainer(el, def);
					if (!container) continue;
					push(container, "surface", def.id);
				}
			}

			// 2. Excluded containers, even if the scanner has since dropped them.
			for (const key of state.excluded) {
				if (out.some((item) => item.key === key)) continue;
				let foundEl = null;
				for (const [el, k] of state.scopeKeys) {
					if (k === key && isConnected(el)) { foundEl = el; break; }
				}
				if (foundEl) push(foundEl, "excluded", null);
				else {
					out.push({
						key, tag: "", className: "", rows: 0, hinted: false,
						excluded: true, surfaces: [], source: "stale", area: 0
					});
				}
			}

			// Adopted containers currently tracked by recognized surfaces.
			for (const [el] of state.containers) {
				if (seen.has(el) || !isConnected(el)) continue;
				push(el, "adopted", null);
			}

			// Enabled first, then by how much work there is. A disabled page sinks
			// to the bottom where it belongs, but never disappears.
			out.sort((a, b) => {
				if (a.excluded !== b.excluded) return a.excluded ? 1 : -1;
				if (a.rows !== b.rows) return b.rows - a.rows;
				return b.area - a.area;
			});
			return out;
		}

		// The catalogue: every surface this plugin knows how to help, with whether
		// it is on this page right now.
		//
		// This answers "what does this plugin actually do?" without making anyone
		// visit each page first. It costs one `querySelector` per surface - about a
		// dozen selector matches and no layout reads - so it can run on every panel
		// open.
		//
		// `present` separates the two things a reader cares about:
		//   true  - this surface exists here and the plugin is (or can be) on it;
		//   false - not on this page; the entry documents what the plugin would do
		//           if you went there.
		function surfaceCatalog() {
			const out = [];
			const working = state ? Array.from(state.surfaces.values()) : [];
			for (const def of SURFACE_DEFS) {
				let count = 0;
				let present = false;
				const excludedKeys = [];
				try {
					const found = Array.from(document.querySelectorAll(def.selector));
					count = found.length;
					present = count > 0;
					if (present && state) {
						for (const el of found) {
							const container = state.surfaces.get(el)?.container || resolveSurfaceContainer(el, def);
							if (!container) continue;
							const key = state.scopeKeys.get(container) || scopeKeyOf(container);
							if (key && state.excluded.has(key) && excludedKeys.indexOf(key) === -1) {
								excludedKeys.push(key);
							}
						}
					}
				} catch (_) { /* keep the defaults */ }
				const markedRows = working
					.filter((s) => s.id === def.id && s.kind === "rows")
					.reduce((sum, s) => sum + Array.from(s.rows).filter((row) => row.hasAttribute(ROW_ATTR)).length, 0);
				const kindOff = state ? state.excludedKinds.has(def.id) : false;
				const excluded = excludedKeys.length > 0;
				out.push({
					id: def.id,
					group: def.group || "dsh",
					plugin: def.plugin || null,
					kind: def.kind,
					label: def.label,
					note: def.note,
					present,
					count,
					excluded: excluded || kindOff,
					excludedByKind: kindOff,
					excludedKeys,
					rows: markedRows
				});
			}
			// What exists here comes first; the rest keep their priority order, so
			// the reader sees what is live before what is merely possible.
			out.sort((a, b) => (a.present === b.present ? 0 : a.present ? -1 : 1));
			return out;
		}

		function cleanSnippet(raw, maxLen) {
			if (typeof raw !== "string") return "";
			const text = raw.replace(/\s+/g, " ").trim();
			if (!text || text.length < 2) return "";
			return text.length > maxLen ? text.slice(0, maxLen) + "…" : text;
		}

		function describeUnadapted(el, listInfo) {
			let rect = { width: 0, height: 0, left: 0, top: 0 };
			try { rect = el.getBoundingClientRect(); } catch (_) { /* ignore */ }
			const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
			let regionKey = "main";
			try {
				if (el.closest('[role="dialog"], dialog')) regionKey = "dialog";
				else {
					const cx = rect.left + rect.width / 2;
					if (cx > 0 && cx < vw * 0.32) regionKey = "left";
					else if (cx > vw * 0.68) regionKey = "right";
				}
			} catch (_) { /* ignore */ }

			const regionNames = {
				dialog: { zh: "弹窗区域", en: "Dialog area" },
				left: { zh: "左侧栏区域", en: "Left sidebar" },
				right: { zh: "右侧栏区域", en: "Right sidebar" },
				main: { zh: "主内容区", en: "Main area" }
			}[regionKey];

			let heading = "";
			try {
				heading = cleanSnippet(el.getAttribute("aria-label") || "", 24);
				if (!heading) {
					const hEl = el.querySelector("h1, h2, h3, h4, [role='heading']");
					if (hEl) heading = cleanSnippet(hEl.textContent, 24);
				}
				if (!heading && el.previousElementSibling) {
					heading = cleanSnippet(el.previousElementSibling.textContent, 24);
				}
				if (!heading && el.parentElement) {
					const pHead = el.parentElement.querySelector(":scope > h1, :scope > h2, :scope > h3, :scope > header");
					if (pHead && pHead !== el) heading = cleanSnippet(pHead.textContent, 24);
				}
			} catch (_) { /* ignore */ }

			const previews = [];
			const samplePool = listInfo && listInfo.rows.length > 0 ? listInfo.rows : Array.from(el.children || []);
			for (const child of samplePool) {
				if (previews.length >= 2) break;
				let snippet = "";
				try {
					const label = child.querySelector("h1, h2, h3, h4, strong, b, button, [role='heading']");
					snippet = cleanSnippet((label || child).textContent, 16);
				} catch (_) { /* ignore */ }
				if (snippet && snippet !== heading && previews.indexOf(snippet) === -1) {
					previews.push(snippet);
				}
			}

			const itemCount = listInfo ? listInfo.rows.length : 0;
			let scrollPages = 1;
			try {
				const ch = Math.max(1, el.clientHeight || 1);
				scrollPages = Math.max(1, Math.round((el.scrollHeight / ch) * 10) / 10);
			} catch (_) { /* ignore */ }

			const title = {
				zh: heading ? regionNames.zh + " · 「" + heading + "」" : regionNames.zh,
				en: heading ? regionNames.en + ' · "' + heading + '"' : regionNames.en
			};
			const zhParts = [];
			const enParts = [];
			if (previews.length > 0) {
				zhParts.push("含：" + previews.join("、"));
				enParts.push("Contains: " + previews.join(", "));
			}
			if (itemCount > 0) {
				zhParts.push("约 " + itemCount + " 项");
				enParts.push("~" + itemCount + " items");
			}
			zhParts.push("可滚 " + scrollPages + " 屏");
			enParts.push(scrollPages + "x viewport");

			return {
				title,
				subtitle: {
					zh: zhParts.join(" · "),
					en: enParts.join(" · ")
				},
				itemCount,
				scrollPages,
				width: Math.round(rect.width || 0),
				height: Math.round(rect.height || 0),
				area: Math.round(Math.max(0, rect.width) * Math.max(0, rect.height))
			};
		}

		function discoverUnadapted() {
			if (!state) return [];
			const recognized = collectRecognizedElements();
			const root = document.body || document.documentElement;
			if (!root) return [];
			const rawCandidates = [];
			const all = root.querySelectorAll("*");
			const limit = Math.min(all.length, GENERIC_SCAN_LIMIT);
			for (let i = 0; i < limit; i++) {
				const el = all[i];
				if (!isEligibleUnadapted(el, recognized)) continue;
				const listInfo = findGenericRowList(el);
				rawCandidates.push({ el, listInfo, area: rectArea(el) });
			}

			// Filter out trivial outer wrappers that just wrap a single inner candidate
			// without owning their own row list.
			const filtered = rawCandidates.filter((cand) => {
				if (cand.listInfo) return true;
				for (const other of rawCandidates) {
					if (other === cand) continue;
					try {
						if (cand.el.contains(other.el) && other.listInfo && other.area >= cand.area * 0.55) {
							return false;
						}
					} catch (_) { /* ignore */ }
				}
				return true;
			});

			const out = [];
			const seenKeys = new Set();
			state.unadaptedEls.clear();
			for (const cand of filtered) {
				const key = state.scopeKeys.get(cand.el) || scopeKeyOf(cand.el);
				if (!key || seenKeys.has(key)) continue;
				seenKeys.add(key);
				state.scopeKeys.set(cand.el, key);
				state.unadaptedEls.set(key, cand.el);

				const forced = state.forced.has(key);
				const excluded = state.excluded.has(key);
				const active = forced || (state.experimental && !excluded);
				const rec = state.forcedSurfaces.get(cand.el);
				let rows = 0;
				if (active && rec) {
					rows = Array.from(rec.rows).filter((r) => r.hasAttribute(ROW_ATTR)).length;
				}
				const desc = describeUnadapted(cand.el, cand.listInfo);
				out.push({
					key,
					title: desc.title,
					subtitle: desc.subtitle,
					itemCount: desc.itemCount,
					scrollPages: desc.scrollPages,
					width: desc.width,
					height: desc.height,
					area: desc.area,
					forced,
					excluded,
					active,
					hinted: cand.el.hasAttribute(CONTAINER_ATTR),
					rows
				});
			}

			out.sort((a, b) => {
				if (a.forced !== b.forced) return a.forced ? -1 : 1;
				if (a.active !== b.active) return a.active ? -1 : 1;
				if ((a.itemCount > 0) !== (b.itemCount > 0)) return a.itemCount > 0 ? -1 : 1;
				return b.area - a.area;
			});

			const capped = [];
			for (const item of out) {
				if (capped.length < GENERIC_MAX_CONTAINERS || item.forced || item.active) {
					capped.push(item);
				}
			}
			return capped;
		}

		function clearHighlight() {
			if (!state) return;
			if (state.highlightTimer !== null) {
				clearTimeout(state.highlightTimer);
				state.highlightTimer = null;
			}
			if (state.highlightEl) {
				try { state.highlightEl.remove(); } catch (_) { /* ignore */ }
				state.highlightEl = null;
			}
			try {
				const stale = document.getElementById(HIGHLIGHT_ID);
				if (stale) stale.remove();
			} catch (_) { /* ignore */ }
		}

		function highlight(target) {
			if (!state) return { ok: false, reason: "disabled" };
			let el = null;
			let key = typeof target === "string" ? target : null;
			if (isElement(target)) {
				el = target;
				key = state.scopeKeys.get(el) || scopeKeyOf(el);
			} else if (key) {
				el = state.unadaptedEls.get(key) || null;
				if (!el || !isConnected(el)) {
					for (const [candidate, k] of state.scopeKeys) {
						if (k === key && isConnected(candidate)) { el = candidate; break; }
					}
				}
			}
			if (!el || !isConnected(el)) return { ok: false, reason: "not-found" };
			clearHighlight();
			try {
				if (typeof el.scrollIntoView === "function") {
					el.scrollIntoView({ block: "nearest", inline: "nearest" });
				}
			} catch (_) { /* ignore */ }
			let rect;
			try { rect = el.getBoundingClientRect(); } catch (_) { return { ok: false, reason: "no-rect" }; }
			const box = document.createElement("div");
			box.id = HIGHLIGHT_ID;
			box.setAttribute("aria-hidden", "true");
			box.style.cssText = [
				"position:fixed",
				"pointer-events:none",
				"z-index:2147483646",
				"box-sizing:border-box",
				"border:2px dashed var(--dsw-alias-brand-primary,#4f6ef7)",
				"background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4f6ef7) 14%,transparent)",
				"border-radius:10px",
				"left:" + Math.max(0, Math.round(rect.left)) + "px",
				"top:" + Math.max(0, Math.round(rect.top)) + "px",
				"width:" + Math.max(24, Math.round(rect.width)) + "px",
				"height:" + Math.max(24, Math.round(rect.height)) + "px"
			].join(";");
			(document.body || document.documentElement).appendChild(box);
			state.highlightEl = box;
			state.highlightTimer = setTimeout(() => {
				clearHighlight();
			}, 2200);
			return { ok: true, key };
		}
		//#endregion
		function createScanWork() {
			return {
				phase: "surfaces",
				seenRows: new Set(),
				rowQueue: [],
				rowOwner: new Map(),
				queuedRows: new Set(),
				rowIndex: 0,
				surfaceRows: 0,
				chunksStarted: false,
				chunkTargets: [],
				chunkRootIndex: 0,
				chunkUnits: [],
				chunkUnitIndex: 0,
				chunkBatch: [],
				startedAt: now()
			};
		}

		function queueSurfaceRows(work) {
			for (const rec of surfaceRowLists()) {
				const container = rec.container || null;
				if (container) ensureContainer(container);
				for (const row of rec.rows) {
					if (work.seenRows.has(row)) continue;
					work.seenRows.add(row);
					work.rowQueue.push(row);
					work.queuedRows.add(row);
					work.rowOwner.set(row, container);
				}
				work.surfaceRows += rec.rows.size;
			}
		}
		//#endregion

		//#region fast first pass
		// The idle scanner is deliberately gentle, which means the first useful
		// marks can arrive a few hundred milliseconds after a view mounts. This
		// pass runs on the next animation frame and only touches rows that are
		// already near the viewport, so the first painted frame is optimized
		// without doing a full scan on the main thread.
		function nearestScrollContainer(el) {
			let node = isElement(el) ? el : (el && el.parentElement);
			let depth = 0;
			while (node && depth < 8) {
				if (isScrollContainer(node)) return node;
				node = node.parentElement;
				depth++;
			}
			return null;
		}

		function cancelFastPass() {
			if (!state) return;
			if (state.fastHandle !== null) {
				if (state.fastKind === "raf" && typeof window.cancelAnimationFrame === "function") {
					window.cancelAnimationFrame(state.fastHandle);
				} else {
					clearTimeout(state.fastHandle);
				}
			}
			state.fastHandle = null;
			state.fastKind = null;
		}

		function scheduleFastPass(roots) {
			if (!state || !state.enabled || state.disposed) return;
			if (roots) {
				for (const root of roots) {
					if (isElement(root)) state.fastQueue.add(root);
				}
			}
			if (state.fastHandle !== null) return;

			const run = () => {
				if (!state) return;
				state.fastHandle = null;
				state.fastKind = null;
				runFastPass();
			};
			if (typeof window.requestAnimationFrame === "function") {
				state.fastKind = "raf";
				state.fastHandle = window.requestAnimationFrame(run);
			} else {
				state.fastKind = "timeout";
				state.fastHandle = setTimeout(run, 0);
			}
		}

		function inViewportBand(rect, bandTop, bandBottom) {
			return !(rect.bottom < bandBottom || rect.top > bandTop);
		}

		function runFastPass() {
			if (!state || !state.enabled || state.disposed) return;
			if (isScrolling()) {
				scheduleScan("fast-pass-scroll");
				return;
			}

			const vh = viewportHeight();
			state.fastQueue.clear();

			const items = [];
			let reads = 0;
			const bandTop = vh * FAST_PASS_BAND_RATIO;
			const bandBottom = -vh * 0.5;

			// Recognized surfaces only (DSH native + adapted community plugins).
			// Unknown third-party containers are never guessed or adopted.
			discoverSurfaces();
			for (const rec of surfaceRowLists()) {
				if (items.length >= FAST_PASS_MAX_ROWS || reads >= FAST_PASS_MAX_READS) break;
				const container = rec.container ? ensureContainer(rec.container) : null;
				for (const row of rec.rows) {
					if (items.length >= FAST_PASS_MAX_ROWS || reads >= FAST_PASS_MAX_READS) break;
					if (row.hasAttribute(ROW_ATTR)) {
						if (container) container.rows.add(row);
						continue;
					}
					let rect;
					try {
						rect = row.getBoundingClientRect();
					} catch (_) {
						continue;
					}
					reads++;
					if (!inViewportBand(rect, bandTop, bandBottom)) continue;
					items.push({ row, rec: container });
				}
			}

			// Measure everything first, write afterwards: one layout pass for the
			// whole batch instead of one per row.
			const marked = applyBatch(items);

			state.lastFastPassAt = now();
			if (marked > 0) {
				state.stats.fastPasses++;
				state.stats.fastRows += marked;
				applyHints();
				notifyScopeChange();
			}
			// The gentle pass still needs to run for offscreen rows, hints and
			// overflow-only containers that the fast pass intentionally skipped.
			scheduleScan("fast-pass");
		}
		//#endregion

		//#region idle scheduling
		function cancelScheduled() {
			if (!state) return;
			if (state.idleHandle !== null) {
				if (state.idleKind === "idle" && typeof window.cancelIdleCallback === "function") {
					window.cancelIdleCallback(state.idleHandle);
				} else {
					clearTimeout(state.idleHandle);
				}
			}
			state.idleHandle = null;
			state.idleKind = null;
			state.scanScheduled = false;
		}

		function scheduleScan(reason) {
			if (!state || !state.enabled || state.disposed || state.scanScheduled) return;
			state.scanScheduled = true;

			if (typeof window.requestIdleCallback === "function") {
				state.idleKind = "idle";
				state.idleHandle = window.requestIdleCallback(onIdle, { timeout: IDLE_TIMEOUT_MS });
			} else {
				state.idleKind = "timeout";
				state.idleHandle = setTimeout(() => onIdle(null), 8);
			}
		}

		function onIdle(deadline) {
			if (!state) return;
			state.idleHandle = null;
			state.idleKind = null;
			state.scanScheduled = false;

			if (!state.enabled || state.disposed) return;
			if (isScrolling()) {
				scheduleScan("scroll-pause");
				return;
			}

			try {
				const done = runSlice(deadline);
				if (!done) scheduleScan("continue");
			} catch (err) {
				state.scanWork = null;
				console.warn("[dsh-scroll-boost] scan failed", err);
			}
		}

		function runSlice(deadline) {
			if (!state) return true;
			if (!state.scanWork) state.scanWork = createScanWork();

			const work = state.scanWork;
			const startedAt = now();
			let budget = SLICE_BUDGET_MS;
			if (deadline && typeof deadline.timeRemaining === "function") {
				try {
					budget = Math.min(SLICE_BUDGET_MS, Math.max(1, deadline.timeRemaining()));
				} catch (_) { /* ignore */ }
			}

			while (now() - startedAt < budget && !isScrolling()) {
				if (work.phase === "surfaces") {
					discoverSurfaces();
					queueSurfaceRows(work);
					work.rowIndex = 0;
					work.phase = "rows";
					continue;
				}

				if (work.phase === "rows") {
					if (work.rowIndex < work.rowQueue.length) {
						// Collect a batch, then measure and write it in one go. Reading
						// and writing per row would recompute the document layout for
						// every single row.
						const batch = [];
						while (work.rowIndex < work.rowQueue.length && batch.length < MAX_ROWS_PER_SLICE) {
							const row = work.rowQueue[work.rowIndex++];
							const owner = work.rowOwner.get(row);
							const rec = owner ? ensureContainer(owner) : null;
							batch.push({ row, rec });
						}
						applyBatch(batch);
						continue;
					}

					pruneContainers();
					applyHints();

					// Long expanded reasoning bodies are chunked after the rows
					// are marked, so the two passes never fight over the same
					// layout read.
					if (!work.chunksStarted) {
						work.chunksStarted = true;
						if (beginChunks(work)) continue;
					}

					state.scanWork = null;
					state.stats.scans++;
					state.stats.rows = work.rowQueue.length;
					state.stats.lastScanMs = Math.round(now() - work.startedAt);
					state.stats.lastScanAt = Date.now();
					notifyScopeChange();
					return true;
				}

				if (work.phase === "chunks") {
					if (chunkSlice(work)) {
						state.scanWork = null;
						state.stats.scans++;
						state.stats.rows = work.rowQueue.length;
						state.stats.lastScanMs = Math.round(now() - work.startedAt);
						state.stats.lastScanAt = Date.now();
						notifyScopeChange();
						return true;
					}
					return false;
				}

				break;
			}

			return false;
		}
		//#endregion

		//#region mutation maintenance
		// A marked row whose height changed (a reasoning block expanded, a tool
		// group collapsed) keeps a stale placeholder. Re-measure it while it is
		// still on screen: once it scrolls away the placeholder is all the
		// browser has, and a wrong value shows up as a jump in the scrollbar.
		function refreshRowHeight(row) {
			if (!isElement(row) || !row.hasAttribute(ROW_ATTR)) return;
			let rect;
			try {
				rect = row.getBoundingClientRect();
			} catch (_) {
				return;
			}
			if (!rect || rect.height <= 0) return;
			// Only an on-screen row reports a real height; a skipped one would
			// report its own placeholder and we would freeze the wrong value.
			if (rect.bottom < 0 || rect.top > viewportHeight()) return;
			const cs = getRowStyle(row);
			if (!cs) return;
			const inner = measureRow(row, cs);
			if (!(inner > 0)) return;
			applyRowHeight(row, inner);
			rememberHeight(row, inner);
		}

		function revalidateRow(row) {
			if (!isElement(row) || !row.hasAttribute(ROW_ATTR)) return;
			const reason = guardReason(row);
			if (reason) {
				// The row became unsafe to skip (motion started, hidden).
				unmarkRow(row);
				return;
			}
			refreshRowHeight(row);
		}

		function setupObserver() {
			if (!state || state.observer) return;
			if (typeof MutationObserver !== "function") return;
			const root = document.body || document.documentElement;
			if (!root) return;

			state.observer = new MutationObserver((mutations) => {
				let elementAdded = false;
				let streamOnly = true;
				let chunkReady = false;
				let surfaceRemoved = false;
				const touchedRows = new Set();
				for (const mutation of mutations) {
					if (mutation.type === "attributes") {
						const target = mutation.target;
						if (!isElement(target)) continue;
						// A reasoning body is left alone while it streams, because
						// its text changes on every token and a pinned placeholder
						// would go stale. The moment the turn settles, its body
						// becomes stable and chunkable for the first time - that
						// transition is the only signal we get, so it has to
						// schedule a pass even though no node was added.
						if (mutation.attributeName === "data-state" || mutation.attributeName === "data-streaming") {
							if (!chunkReady) {
								let settled = null;
								try { settled = !target.closest('[data-streaming],[data-state="running"]'); } catch (_) { /* ignore */ }
								if (settled) {
									try {
										if (target.querySelector(CHUNK_ROOT_SELECTOR)) chunkReady = true;
									} catch (_) { /* ignore */ }
								}
							}
						}
						if (mutation.attributeName === "hidden") {
							try {
								const chunkHost = target.closest("[" + CHUNK_ATTR + "]");
								if (chunkHost && isHiddenBranch(chunkHost)) {
									unobserveNode(chunkHost);
									chunkHost.removeAttribute(CHUNK_ATTR);
									chunkHost.style.removeProperty(ROW_HEIGHT_PIN);
									chunkHost.style.removeProperty("contain-intrinsic-size");
								}
								for (const innerChunk of target.querySelectorAll("[" + CHUNK_ATTR + "]")) {
									if (isHiddenBranch(innerChunk)) {
										unobserveNode(innerChunk);
										innerChunk.removeAttribute(CHUNK_ATTR);
										innerChunk.style.removeProperty(ROW_HEIGHT_PIN);
										innerChunk.style.removeProperty("contain-intrinsic-size");
									}
								}
							} catch (_) { /* ignore */ }
						}
						// O(1): only the row that owns this element needs a look.
						// The old code swept every marked row on the page, which
						// turned one fold/unfold into an O(n) pass over the whole
						// transcript.
						let host = null;
						try { host = target.closest("[" + ROW_ATTR + "]"); } catch (_) { /* ignore */ }
						if (host) touchedRows.add(host);
						continue;
					}
					if (elementAdded && !streamOnly) continue;
					let mutationInStream = false;
					for (const node of mutation.addedNodes) {
						if (!isElement(node)) continue;
						// Yield immediately when DSH 0.3.0+ switches Trajectory to virtualized mode.
						try {
							if (
								node.hasAttribute("data-virtual-spacer") ||
								(typeof node.querySelector === "function" && node.querySelector("[data-virtual-spacer]") !== null)
							) {
								syncStyle();
							}
						} catch (_) { /* ignore */ }
						// The trajectory table rebuilds its rows every frame and
						// never keeps our attributes, so its churn must not
						// schedule a document scan.
						if (isInSkippedSurface(node)) continue;
						elementAdded = true;
						// Tokens landing in a reasoning body are the one kind of
						// churn a full scan must not answer: the transcript can
						// grow several times a second while the user scrolls.
						// A tail top-up on the roots we already track is enough.
						let inStream = false;
						try {
							const body = node.closest(CHUNK_ROOT_SELECTOR);
							inStream = !!body && isStreamingRoot(body);
						} catch (_) { /* ignore */ }
						if (inStream) mutationInStream = true;
						else streamOnly = false;
					}
					// Revalidate marked rows when non-streaming child nodes change
					// (e.g. expanding/collapsing a card description).
					if (!mutationInStream && isElement(mutation.target)) {
						try {
							const host = mutation.target.closest("[" + ROW_ATTR + "]");
							if (host) touchedRows.add(host);
						} catch (_) { /* ignore */ }
					}
					// A node leaving the document can be an entire surface (the chat
					// flow, a trajectory table). Nothing is added in that case, so
					// without this the stale entry would sit in the map for the rest
					// of the session.
					if (!surfaceRemoved && mutation.removedNodes.length > 0) {
						for (const node of mutation.removedNodes) {
							if (isElement(node)) { surfaceRemoved = true; break; }
						}
					}
				}

				for (const row of touchedRows) revalidateRow(row);

				if (surfaceRemoved && state.surfaces.size > 0) pruneSurfaces();

				if (!elementAdded && !chunkReady && !surfaceRemoved) return;

				// A body that is still streaming needs no work at all: its
				// protection is the static `contain: layout` rule, and pinning
				// blocks while tokens arrive measured 2.4x slower than doing
				// nothing. Wait for the settle signal instead - it is the only
				// moment a long reasoning body becomes pinnable.
				if (streamOnly && !chunkReady) return;

				// A freshly mounted view (for example the trace panel) should get
				// its visible rows marked on the next frame instead of waiting for
				// the gentle idle scan. The trailing edge keeps streaming updates
				// from re-running the pass on every mutation.
				if (state.mutationTimer !== null) clearTimeout(state.mutationTimer);
				state.mutationTimer = setTimeout(() => {
					state.mutationTimer = null;
					if (!state || !state.enabled) return;
					state.scanWork = null;
					scheduleFastPass();
					scheduleScan("mutation");
				}, MUTATION_DEBOUNCE_MS);
			});
			state.observer.observe(root, {
				childList: true,
				subtree: true,
				attributes: true,
				attributeFilter: ["data-expanded", "data-open", "data-chat-motion", "hidden", "data-state", "data-streaming"]
			});
		}
		//#endregion

		//#region public api
		function report() {
			if (!state) {
				return { version: VERSION, enabled: false, disposed: true };
			}
			let rows = 0;
			try { rows = document.querySelectorAll("[" + ROW_ATTR + "]").length; } catch (_) { /* ignore */ }
			let chunks = 0;
			try { chunks = document.querySelectorAll("[" + CHUNK_ATTR + "]").length; } catch (_) { /* ignore */ }
			const surfaces = [];
			for (const rec of state.surfaces.values()) {
				surfaces.push({
					id: rec.id,
					kind: rec.kind,
					rows: rec.rows.size,
					marked: Array.from(rec.rows).filter((row) => row.hasAttribute(ROW_ATTR)).length
				});
			}
			return {
				version: VERSION,
				enabled: state.enabled,
				containers: state.containers.size,
				hinted: state.stats.hinted,
				rows,
				marked: rows,
				pixelSafe: state.pixelSafe,
				skipped: state.stats.skipped,
				cachedRows: state.stats.cachedRows,
				scans: state.stats.scans,
				lastScanMs: state.stats.lastScanMs,
				lastScanAt: state.stats.lastScanAt,
				scrolling: isScrolling(),
				fastPasses: state.stats.fastPasses,
				fastRows: state.stats.fastRows,
				chunks,
				chunkRoots: state.chunkRoots.size,
				surfaces,
				cacheSize: state.heightCache.size,
				skipReasons: state.stats.skipReasons,
				excluded: Array.from(state.excluded),
				excludedKinds: Array.from(state.excludedKinds),
				forced: Array.from(state.forced),
				experimental: state.experimental,
				pending: !!state.scanWork || state.scanScheduled || state.fastHandle !== null
			};
		}

		// Every scroll container the plugin is currently working on, with the
		// key that `exclude()` accepts and how much it is doing there. This is
		// the escape hatch's whole interface: a user who finds a page that
		// scrolls worse with the plugin can read this list, spot the page by
		// area and row count, and switch it off without touching any code.
		//
		// An excluded container stays in this list on purpose, carrying
		// `excluded: true` with zero rows. That is what lets one panel both list
		// it as off and offer the way back, in a single place.
		function scopeList() {
			if (!state) return [];
			const out = [];
			for (const [el, rec] of state.containers) {
				if (!isConnected(el)) continue;
				const key = state.scopeKeys.get(el) || scopeKeyOf(el);
				if (!key) continue;
				state.scopeKeys.set(el, key);
				const isOff = state.excluded.has(key);
				const rows = isOff
					? 0
					: Array.from(rec.rows).filter((row) => row.hasAttribute(ROW_ATTR)).length;
				// Which known surface(s) point at this container. The settings page
				// turns these ids into a human name ("聊天记录") instead of showing
				// a CSS selector, which is the difference between a readable page
				// and a wall of class names.
				const surfaces = [];
				for (const surface of state.surfaces.values()) {
					if (surface.container === el) surfaces.push(surface.id);
				}
				out.push({
					key,
					tag: el.tagName.toLowerCase(),
					className: typeof el.className === "string" ? el.className : "",
					rows,
					hinted: el.hasAttribute(CONTAINER_ATTR),
					excluded: isOff,
					surfaces,
					area: Math.round(rectArea(el))
				});
			}
			out.sort((a, b) => b.area - a.area);
			return out;
		}

		// Turn the plugin off inside one scroll container and remember it across
		// reloads. Everything the plugin wrote there is removed on the spot, so
		// the page returns to how it looks without the plugin installed.
		function exclude(target) {
			if (!state) return { ok: false, reason: "disabled" };
			let el = null;
			if (typeof target === "string") {
				for (const [candidate, key] of state.scopeKeys) {
					if (key === target) { el = candidate; break; }
				}
				if (!el) {
					for (const [candidate] of state.containers) {
						const key = scopeKeyOf(candidate);
						if (key && key === target) { el = candidate; break; }
					}
				}
				if (!el) return { ok: false, reason: "unknown-key", key: target };
			} else if (isElement(target)) {
				el = target;
			} else {
				return { ok: false, reason: "bad-target" };
			}
			const key = state.scopeKeys.get(el) || scopeKeyOf(el);
			if (!key) return { ok: false, reason: "no-key" };
			state.scopeKeys.set(el, key);
			state.excluded.add(key);
			saveExclusions();
			if (state.forced.delete(key)) saveForced();
			state.forcedSurfaces.delete(el);
			clearScope(el);
			applyHints();
			syncStyle();
			notifyScopeChange();
			return { ok: true, key, excluded: Array.from(state.excluded) };
		}

		function resolveTarget(target) {
			let el = null;
			let key = null;
			if (typeof target === "string") {
				key = target;
				el = state.unadaptedEls.get(key) || null;
				if (!el || !isConnected(el)) {
					el = null;
					for (const [candidate, k] of state.scopeKeys) {
						if (k === target && isConnected(candidate)) { el = candidate; break; }
					}
				}
				if (!el) {
					for (const [candidate] of state.containers) {
						if (!isConnected(candidate)) continue;
						const k = scopeKeyOf(candidate);
						if (k && k === target) { el = candidate; break; }
					}
				}
			} else if (isElement(target)) {
				el = target;
				key = state.scopeKeys.get(el) || scopeKeyOf(el);
			}
			return { el, key };
		}

		function force(target) {
			if (!state) return { ok: false, reason: "disabled" };
			const { el, key } = resolveTarget(target);
			if (!key) return { ok: false, reason: el ? "no-key" : "bad-target" };
			if (el) state.scopeKeys.set(el, key);
			state.forced.add(key);
			saveForced();
			if (state.excluded.delete(key)) saveExclusions();
			state.scanWork = null;
			cancelScheduled();
			scheduleFastPass();
			scheduleScan("force");
			notifyScopeChange();
			return { ok: true, key, forced: Array.from(state.forced) };
		}

		function unforce(target) {
			if (!state) return { ok: false, reason: "disabled" };
			const keys = typeof target === "undefined"
				? Array.from(state.forced)
				: [resolveTarget(target).key].filter(Boolean);
			if (keys.length === 0) return { ok: false, reason: "bad-target" };
			let changed = false;
			for (const key of keys) {
				if (state.forced.delete(key)) changed = true;
				if (state.experimental && typeof target !== "undefined") {
					state.excluded.add(key);
					changed = true;
				}
				const { el } = resolveTarget(key);
				if (el) {
					clearScope(el);
					state.forcedSurfaces.delete(el);
					let owned = false;
					for (const surface of state.surfaces.values()) {
						if (surface.container === el) { owned = true; break; }
					}
					if (!owned) {
						const rec = state.containers.get(el);
						if (rec) {
							try { el.removeEventListener("scroll", rec.onScroll, { passive: true }); } catch (_) { /* ignore */ }
							state.containers.delete(el);
						}
					}
				}
			}
			saveForced();
			if (state.experimental) saveExclusions();
			applyHints();
			syncStyle();
			notifyScopeChange();
			return { ok: true, changed, forced: Array.from(state.forced) };
		}

		// Undo exclude(). The next scan re-adopts the container.
		function include(target) {
			if (!state) return { ok: false, reason: "disabled" };
			const keys = typeof target === "string" ? [target] : Array.from(state.excluded);
			let removed = 0;
			for (const key of keys) {
				if (state.excluded.delete(key)) removed++;
			}
			if (!removed) return { ok: false, reason: "not-excluded" };
			saveExclusions();
			syncStyle();
			state.scanWork = null;
			cancelScheduled();
			scheduleFastPass();
			scheduleScan("include");
			notifyScopeChange();
			return { ok: true, removed, excluded: Array.from(state.excluded) };
		}

		// Switch a whole surface kind off, or back on. This is the catalogue's
		// switch: it works for a surface that is not on the current page, because
		// it names the feature rather than a container.
		//
		// It removes what is already applied here (so the change is immediate) and
		// is remembered, so the surface stays off on the next page too.
		function excludeKind(id) {
			if (!state) return { ok: false, reason: "disabled" };
			if (typeof id !== "string" || !SURFACE_DEFS.some((def) => def.id === id)) {
				return { ok: false, reason: "unknown-kind", id };
			}
			if (state.excludedKinds.has(id)) return { ok: true, id, already: true };
			state.excludedKinds.add(id);
			saveExcludedKinds();
			// Undo it here and now, rather than waiting for the next scan.
			clearSurfaceById(id);
			// A container may still be tracked because a *different* surface also
			// pointed at it. Drop the ones that are now empty and have no surface
			// left, or `discoverAll()` keeps reporting work that is no longer done.
			for (const [container, rec] of Array.from(state.containers)) {
				let owned = false;
				for (const surface of state.surfaces.values()) {
					if (surface.container === container) { owned = true; break; }
				}
				if (owned) continue;
				if (rec.rows.size === 0) {
					try { container.removeEventListener("scroll", rec.onScroll, { passive: true }); } catch (_) { /* ignore */ }
					state.containers.delete(container);
					state.scopeKeys.delete(container);
					if (container.hasAttribute(CONTAINER_ATTR)) container.removeAttribute(CONTAINER_ATTR);
				}
			}
			applyHints();
			syncStyle();
			state.scanWork = null;
			cancelScheduled();
			scheduleFastPass();
			scheduleScan("exclude-kind");
			notifyScopeChange();
			return { ok: true, id, excludedKinds: Array.from(state.excludedKinds) };
		}

		function includeKind(id) {
			if (!state) return { ok: false, reason: "disabled" };
			const keys = typeof id === "string" ? [id] : Array.from(state.excludedKinds);
			let removed = 0;
			for (const key of keys) {
				if (state.excludedKinds.delete(key)) removed++;
			}
			if (!removed) return { ok: false, reason: "not-excluded" };
			saveExcludedKinds();
			syncStyle();
			state.scanWork = null;
			cancelScheduled();
			scheduleFastPass();
			scheduleScan("include-kind");
			notifyScopeChange();
			return { ok: true, removed, excludedKinds: Array.from(state.excludedKinds) };
		}

		function clearRowsAndChunks(root, container) {
			if (!state || !isElement(root)) return;
			const rec = container ? state.containers.get(container) : null;
			let rows = [];
			try { rows = Array.from(root.querySelectorAll("[" + ROW_ATTR + "]")); } catch (_) { rows = []; }
			if (root.hasAttribute(ROW_ATTR)) rows.push(root);
			for (const row of rows) {
				unmarkRow(row);
				if (rec) rec.rows.delete(row);
			}
			let chunks = [];
			try { chunks = Array.from(root.querySelectorAll("[" + CHUNK_ATTR + "]")); } catch (_) { chunks = []; }
			if (root.hasAttribute(CHUNK_ATTR)) chunks.push(root);
			for (const chunk of chunks) {
				unobserveNode(chunk);
				chunk.removeAttribute(CHUNK_ATTR);
				const pinned = chunk.style.getPropertyValue(ROW_HEIGHT_PIN);
				if (pinned && pinned.indexOf("auto ") === 0) chunk.style.removeProperty(ROW_HEIGHT_PIN);
				const legacy = chunk.style.getPropertyValue("contain-intrinsic-size");
				if (legacy && legacy.indexOf("auto ") === 0) chunk.style.removeProperty("contain-intrinsic-size");
			}
			for (const [chunkRoot, entry] of Array.from(state.chunkRoots)) {
				if (root === chunkRoot || root.contains(chunkRoot)) {
					unpinChunks(entry);
					state.chunkRoots.delete(chunkRoot);
				}
			}
			state.stats.chunkRoots = state.chunkRoots.size;
		}

		// Remove every mark the plugin put inside one container, without
		// disturbing any other page it is working on.
		function clearScope(root) {
			if (!state || !isElement(root)) return;
			clearRowsAndChunks(root, root);
			const rec = state.containers.get(root);
			if (rec) rec.rows.clear();
			if (root.hasAttribute(CONTAINER_ATTR)) root.removeAttribute(CONTAINER_ATTR);
		}

		const api = {
			version: VERSION,
			enable() {
				if (state && !state.enabled && !state.disposed) {
					saveBoolPref(ENABLED_KEY, true);
					start();
					notifyScopeChange();
				}
			},
			disable() {
				if (state && state.enabled) {
					saveBoolPref(ENABLED_KEY, false);
					stop();
					notifyScopeChange();
				}
			},
			scanNow() {
				if (!state || !state.enabled) return;
				state.scanWork = null;
				cancelScheduled();
				scheduleFastPass();
				scheduleScan("manual");
			},
			// Trade the compositor hint for byte-identical rendering. The hint is
			// the only part of the plugin that changes pixels (grayscale instead
			// of LCD text), so the two goals cannot both be maximal.
			setPixelSafe(flag) {
				if (!state) return;
				const next = flag === true;
				if (state.pixelSafe === next) return state.pixelSafe;
				state.pixelSafe = next;
				saveBoolPref(PIXEL_SAFE_KEY, next);
				applyHints();
				notifyScopeChange();
				return state.pixelSafe;
			},
			setExperimental(flag) {
				if (!state) return false;
				const next = flag === true;
				if (state.experimental === next) return state.experimental;
				state.experimental = next;
				saveBoolPref(EXPERIMENTAL_KEY, next);
				if (!next) {
					for (const [containerEl] of Array.from(state.forcedSurfaces)) {
						const key = state.scopeKeys.get(containerEl) || scopeKeyOf(containerEl);
						if (key && state.forced.has(key)) continue;
						clearScope(containerEl);
						state.forcedSurfaces.delete(containerEl);
						let owned = false;
						for (const surface of state.surfaces.values()) {
							if (surface.container === containerEl) { owned = true; break; }
						}
						if (!owned) {
							const rec = state.containers.get(containerEl);
							if (rec) {
								try { containerEl.removeEventListener("scroll", rec.onScroll, { passive: true }); } catch (_) { /* ignore */ }
								state.containers.delete(containerEl);
							}
						}
					}
					for (const [containerEl, rec] of Array.from(state.containers)) {
						const key = state.scopeKeys.get(containerEl) || scopeKeyOf(containerEl);
						if (key && state.forced.has(key)) continue;
						let owned = false;
						for (const surface of state.surfaces.values()) {
							if (surface.container === containerEl) { owned = true; break; }
						}
						if (!owned) {
							clearScope(containerEl);
							try { containerEl.removeEventListener("scroll", rec.onScroll, { passive: true }); } catch (_) { /* ignore */ }
							state.containers.delete(containerEl);
						}
					}
				}
				applyHints();
				state.scanWork = null;
				cancelScheduled();
				scheduleFastPass();
				scheduleScan(next ? "experimental-on" : "experimental-off");
				notifyScopeChange();
				return state.experimental;
			},
			// 0.8.0: the escape hatch. `scopes()` lists every scroll container the
			// plugin is working on; `exclude(key)` takes one out for good.
			scopes: scopeList,
			// The settings page's snapshot: everything optimizable on this page,
			// enabled first. `scopes()` stays the narrow, live view.
			discoverAll,
			discoverUnadapted,
			// The capability list: what the plugin can help with, page or no page.
			catalog: surfaceCatalog,
			// Switch a surface kind on or off. Works whether or not that surface is
			// on the current page.
			excludeKind,
			includeKind,
			exclude,
			include,
			force,
			unforce,
			highlight,
			clearHighlight,
			subscribeScopes,
			report,
			destroy() {
				destroy();
			}
		};

		//#region settings panel
		// A settings page under Settings → dsh-scroll-boost.
		//
		// The panel is React inside a slot; the measuring engine is plain DOM code
		// outside it. They meet at exactly three functions: scopes() to read,
		// exclude()/include() to write, and subscribeScopes() to stay in step.
		// Nothing in the panel touches the DOM of the page it is describing.
		//
		// Controls are written here rather than imported from the host's
		// primitives package on purpose: a Client plugin must not require another
		// Harness Client package as a module, and a throwing component blanks the
		// whole slot entry. Only `--dsw-alias-*` tokens are used, so light and
		// dark themes both apply without a single literal colour.
		const PANEL_CSS = [
			// Match DSH 0.3.0 settings modal and plugin manager inner widths:
			// fill narrow modal options cleanly and cap at 720px on wide pages.
			".sbp-root{display:flex;flex-direction:column;gap:14px;width:100%;min-width:0;max-width:720px;box-sizing:border-box;font-family:inherit;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-primary);}",

			".sbp-head{display:flex;align-items:flex-start;gap:16px;justify-content:space-between;flex-wrap:wrap;}",
			".sbp-head-text{min-width:0;flex:1;}",
			".sbp-h1{font-size:18px;font-weight:600;line-height:1.35;margin:0 0 4px;letter-spacing:0;}",
			".sbp-sub{margin:0;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font-size:13px;}",
			".sbp-head-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:none;}",
			".sbp-note{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6;}",

			".sbp-toolbar{display:flex;align-items:center;gap:12px;justify-content:space-between;flex-wrap:wrap;}",
			".sbp-lang-wrap{display:flex;align-items:center;gap:8px;margin-left:auto;}",
			".sbp-lang-label{font-size:12px;color:var(--dsw-alias-label-secondary);}",
			".sbp-seg{display:inline-flex;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;overflow:hidden;}",
			".sbp-seg-btn{font:inherit;font-size:12px;line-height:1.4;padding:3px 11px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:background-color .12s,color .12s;}",
			".sbp-seg-btn:hover{color:var(--dsw-alias-label-primary);}",
			".sbp-seg-btn+.sbp-seg-btn{border-left:1px solid var(--dsw-alias-border-l2);}",
			".sbp-seg-btn.on{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-weight:600;}",

			// Native DSH underline tabs (mirrors PluginsSettingsSection.module.css).
			".sbp-tabs{display:flex;align-items:flex-end;gap:22px;border-bottom:0.5px solid var(--dsw-alias-border-l2);margin-top:2px;flex-wrap:wrap;}",
			".sbp-tab{position:relative;border:0;padding:7px 1px 9px;background:transparent;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));font:inherit;font-size:13px;line-height:20px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:color .12s;}",
			".sbp-tab:hover{color:var(--dsw-alias-label-primary);}",
			".sbp-tab[data-active='true']{color:var(--dsw-alias-label-primary);font-weight:500;}",
			".sbp-tab[data-active='true']::after{position:absolute;right:0;bottom:-1px;left:0;height:2px;border-radius:2px 2px 0 0;background:var(--dsw-alias-label-primary);content:'';}",
			".sbp-tab-count{font-size:11px;line-height:1.4;padding:0 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);}",

			".sbp-card{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:14px 16px;}",
			".sbp-card-flush{padding:0;overflow:hidden;}",
			".sbp-tab-panel{display:flex;flex-direction:column;gap:14px;}",

			".sbp-row{display:flex;align-items:center;gap:16px;justify-content:space-between;padding:12px 16px;}",
			".sbp-row+.sbp-row{border-top:1px solid var(--dsw-alias-border-l2);}",
			".sbp-card-flush .sbp-row+.sbp-row{margin-top:0;}",
			".sbp-row-off{background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, transparent);}",
			".sbp-main{min-width:0;flex:1;display:flex;flex-direction:column;gap:3px;}",
			".sbp-name{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;font-weight:600;line-height:1.5;margin:0;}",
			".sbp-desc{font-size:12px;line-height:1.55;margin:0;color:var(--dsw-alias-label-secondary);}",
			".sbp-side{display:flex;align-items:center;gap:10px;flex:none;}",
			".sbp-chip{font-size:11px;line-height:1.6;padding:0 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);white-space:nowrap;font-weight:500;}",
			".sbp-chip.on{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);}",

			// Accessible toggle switch using host tokens only.
			".sbp-switch{position:relative;display:inline-flex;align-items:center;width:34px;height:20px;padding:2px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);cursor:pointer;flex:none;transition:background-color .14s,border-color .14s;}",
			".sbp-switch[aria-checked='true']{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);}",
			".sbp-switch:disabled{opacity:.45;cursor:not-allowed;}",
			".sbp-switch-thumb{display:block;width:14px;height:14px;border-radius:999px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 1px 2px rgba(0,0,0,.22);transform:translateX(0);transition:transform .14s;}",
			".sbp-switch[aria-checked='true'] .sbp-switch-thumb{transform:translateX(14px);}",

			".sbp-btn{font-family:inherit;font-size:12px;line-height:1.5;padding:5px 12px;border-radius:7px;cursor:pointer;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);white-space:nowrap;flex:none;transition:border-color .12s,background-color .12s;}",
			".sbp-btn:hover{border-color:var(--dsw-alias-label-secondary);}",
			".sbp-btn:active{transform:translateY(.5px);}",
			".sbp-btn:disabled{opacity:.5;cursor:default;}",
			".sbp-btn-primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);font-weight:600;}",
			".sbp-btn-primary:hover{background:color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent);}",

			".sbp-link{font-family:inherit;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary);background:none;border:0;padding:2px 0 0;cursor:pointer;text-decoration:underline;text-underline-offset:2px;align-self:flex-start;}",
			".sbp-link:hover{color:var(--dsw-alias-label-primary);}",
			".sbp-detail{margin-top:8px;padding:8px 10px;border-radius:7px;background:var(--dsw-alias-bg-layer-2);display:flex;flex-direction:column;gap:3px;}",
			".sbp-key-label{font-size:11px;color:var(--dsw-alias-label-secondary);margin:0;font-weight:600;}",
			".sbp-key{font-family:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:11px;line-height:1.55;color:var(--dsw-alias-label-secondary);word-break:break-all;margin:0;}",

			".sbp-empty{color:var(--dsw-alias-label-secondary);font-size:13px;margin:0 0 4px;padding:0;}",
			".sbp-title{font-weight:600;font-size:13px;line-height:1.5;margin:0 0 10px;}",
			".sbp-hint{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.6;margin:8px 0 0;}",
			".sbp-stat{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);}",

			".sbp-section-head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;padding:11px 16px;border-bottom:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);}",
			".sbp-section-head-toggle{width:100%;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 16px;border:0;background:var(--dsw-alias-bg-layer-2);color:inherit;font:inherit;text-align:left;cursor:pointer;}",
			".sbp-section-head-toggle[aria-expanded='true']{border-bottom:1px solid var(--dsw-alias-border-l2);}",
			".sbp-section-head-meta{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;min-width:0;}",
			".sbp-section-title{font-size:12px;font-weight:600;letter-spacing:.01em;}",
			".sbp-section-sub{font-size:11px;color:var(--dsw-alias-label-secondary);}",
			".sbp-btn-sm{padding:3px 9px;font-size:11px;}",
			".sbp-row-cat{padding:11px 16px;}",
			".sbp-row-muted .sbp-name{color:var(--dsw-alias-label-secondary);}",
			".sbp-row-muted .sbp-desc{color:color-mix(in srgb, var(--dsw-alias-label-secondary) 80%, transparent);}",
			".sbp-desc-quiet{padding-top:2px;}",

			// Keyboard focus indicators aligned with DSH's focus ring tokens.
			".sbp-btn:focus-visible,.sbp-seg-btn:focus-visible,.sbp-link:focus-visible,.sbp-tab:focus-visible,.sbp-switch:focus-visible,.sbp-section-head-toggle:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,var(--dsw-alias-brand-primary)));outline-offset:2px;border-radius:4px;}",
			".sbp-switch:focus-visible{border-radius:999px;}",
			"@media (prefers-reduced-motion:reduce){.sbp-btn,.sbp-seg-btn,.sbp-tab,.sbp-switch,.sbp-switch-thumb{transition:none !important;}.sbp-btn:active{transform:none;}}"
		].join("\n");

		function injectPanelStyle() {
			if (typeof document === "undefined") return null;
			let el = document.getElementById(PANEL_STYLE_ID);
			if (!el) {
				el = document.createElement("style");
				el.id = PANEL_STYLE_ID;
				el.dataset.plugin = "dsh-scroll-boost";
				el.textContent = PANEL_CSS;
				(document.head || document.documentElement).appendChild(el);
			}
			return el;
		}

		// Text lives here rather than in locale/<lang>.json because that file is
		// the plugin *catalogue* description; a settings page's copy is UI text
		// and has to follow the locale the page is rendering in.
		//
		// Written for someone who has never opened a browser console. Nothing on
		// the default view names a CSS class, an attribute, or a DOM concept.
		const PANEL_TEXT = {
			zh: {
				heading: "滚动加速",
				intro: "长会话滚起来更顺，是因为这个插件把屏幕外的内容先“折叠”起来，不让浏览器去算它。",
				globalEnableTitle: "启用滚动加速",
				globalEnableDesc: "关闭后立即移除所有标记、钉高与样式，页面恢复到未安装插件的状态。",
				pixelSafeTitle: "逐像素一致模式",
				pixelSafeDesc: "关闭滚动容器的合成层提示（will-change），文字保持 LCD 抗锯齿，适合对截图一致性有要求时开启。",
				experimentalTitle: "未适配页面实验性加速",
				experimentalDesc: "对尚未专门适配的第三方页面（含其他设置页）尝试通用列表折叠与滚动提示；自动避开编辑器、终端、画布与虚拟滚动，默认关闭。",
				unadaptedTitle: "未适配的滚动区域",
				unadaptedSub: (n) => "检测到 " + n + " 处可滚动区域，可点击定位后决定是否强制开启",
				unadaptedCount: (n) => n + " 个区域",
				locate: "定位",
				forcedOn: "强制加速中",
				expOn: "实验加速中",
				unadaptedOff: "未接管",
				actionForce: "强制开启",
				actionStopForce: "关闭加速",
				sizeLabel: (w, h) => "区域尺寸 " + w + " × " + h + " px",
				tabPage: "当前页面",
				tabDsh: "DSH 界面",
				tabPlugins: "社区插件",
				catalogTitle: "DSH 原生界面",
				catalogSub: "不需要打开对应页面也会列在这里",
				pluginCatalogTitle: "已适配的社区插件",
				pluginCatalogSub: "按各插件自身结构做了精细兼容；未列出的其他插件默认不会触碰",
				pageTitle: "当前页面",
				pageSub: "检测结果，已开启的排在前面",
				here: "本页",
				notHere: "不在此页",
				empty: "这个页面没有需要加速的界面。",
				emptyHint: "只有已适配的原生界面或社区插件长列表才会出现在这里；未适配的第三方页面默认不会触碰。",
				on: "加速中",
				off: "已关闭",
				rowsLabel: (n) => "已折叠 " + n + " 条内容",
				noRows: "目前没有可折叠的内容",
				pauseNote: "滚动时自动暂停后台扫描，不改写卡片高度与图层",
				actionTurnOff: "关掉加速",
				actionTurnOn: "恢复加速",
				rescan: "重新检测",
				resetAll: "全部恢复",
				unknownPage: "已离开的界面",
				detailsShow: "技术信息",
				keyLabel: "识别标识",
				keyNote: "用来记住这个界面。页面布局改版后它可能变，届时重新关一次即可。",
				offTitle: "不在当前页面的已关闭记录",
				offNote: "此界面目前不受插件影响。",
				offStale: "此界面已不在当前页面，设置仍会保留。",
				saved: "选择会自动保存，重启后依然有效。",
				lang: "语言",
				stats: (r, scopes) => {
					const on = scopes.filter((s) => !s.excluded).length;
					const off = scopes.length - on;
					const chunks = r && r.chunks > 0 ? r.chunks : 0;
					const widgets = r && r.skipReasons && r.skipReasons["embedded-widget"] > 0 ? r.skipReasons["embedded-widget"] : 0;
					return "本页 " + scopes.length + " 个界面 · " + on + " 个加速中" +
						(off > 0 ? " · " + off + " 个已关闭" : "") +
						" · 折叠 " + (r ? r.rows : 0) + " 条" +
						(chunks > 0 ? " · 思考分块 " + chunks + " 块" : "") +
						(widgets > 0 ? " · 保护 " + widgets + " 处交互组件" : "");
				},
				statsOff: "插件当前已停用。",
				surfaceChat: "聊天记录",
				pageKindSidebar: "侧栏",
				pageKindPanel: "其他插件的面板",
				pageKindOther: "其他界面"
			},
			en: {
				heading: "Scroll Boost",
				intro: "Long conversations scroll more smoothly because this plugin folds away what is off screen, so the browser does not have to work it out.",
				globalEnableTitle: "Enable Scroll Boost",
				globalEnableDesc: "Turning this off removes all marks, pinned heights and styles immediately, restoring the page as if uninstalled.",
				pixelSafeTitle: "Pixel-identical mode",
				pixelSafeDesc: "Disables scroll-port compositor hints (will-change) so text keeps LCD antialiasing.",
				experimentalTitle: "Experimental boost for unadapted pages",
				experimentalDesc: "Try generic list skipping and scroll hints on unadapted third-party pages (including other settings tabs); editors, terminals, canvases and virtualized lists stay shielded. Off by default.",
				unadaptedTitle: "Unadapted scroll areas",
				unadaptedSub: (n) => n + " scrollable areas found — locate to inspect and force-enable per area",
				unadaptedCount: (n) => n + (n === 1 ? " area" : " areas"),
				locate: "Locate",
				forcedOn: "Forced on",
				expOn: "Experimental on",
				unadaptedOff: "Untouched",
				actionForce: "Force enable",
				actionStopForce: "Turn off",
				sizeLabel: (w, h) => "Area size " + w + " × " + h + " px",
				tabPage: "This page",
				tabDsh: "DSH built-in",
				tabPlugins: "Community plugins",
				catalogTitle: "DSH built-in interfaces",
				catalogSub: "Listed whether or not that page is open",
				pluginCatalogTitle: "Adapted community plugins",
				pluginCatalogSub: "Finely tuned per plugin; unlisted plugins are left untouched by default",
				pageTitle: "This page",
				pageSub: "Detected here, enabled ones first",
				here: "Here",
				notHere: "Not here",
				empty: "Nothing on this page needs speeding up.",
				emptyHint: "Only recognised DSH views and adapted community plugins appear here; unlisted plugins are never touched.",
				on: "Speeding up",
				off: "Turned off",
				rowsLabel: (n) => n + " items folded away",
				noRows: "Nothing to fold away right now",
				pauseNote: "Pauses background scans while scrolling; card heights and layers untouched",
				actionTurnOff: "Turn off",
				actionTurnOn: "Turn on again",
				rescan: "Detect again",
				resetAll: "Turn all back on",
				unknownPage: "A page no longer open",
				detailsShow: "Technical details",
				keyLabel: "Identifier",
				keyNote: "Used to remember this interface. A layout change may alter it; turn it off again if so.",
				offTitle: "Turned off, no longer on this page",
				offNote: "This interface is not affected by the plugin.",
				offStale: "This page is gone; the setting is kept.",
				saved: "Your choice is saved automatically and survives a restart.",
				lang: "Language",
				stats: (r, scopes) => {
					const on = scopes.filter((s) => !s.excluded).length;
					const off = scopes.length - on;
					const chunks = r && r.chunks > 0 ? r.chunks : 0;
					const widgets = r && r.skipReasons && r.skipReasons["embedded-widget"] > 0 ? r.skipReasons["embedded-widget"] : 0;
					return scopes.length + " interfaces · " + on + " active" +
						(off > 0 ? " · " + off + " off" : "") +
						" · " + (r ? r.rows : 0) + " items folded" +
						(chunks > 0 ? " · " + chunks + " chunks" : "") +
						(widgets > 0 ? " · " + widgets + " widgets shielded" : "");
				},
				statsOff: "The plugin is currently disabled.",
				surfaceChat: "Chat transcript",
				pageKindSidebar: "Sidebar",
				pageKindPanel: "Another plugin's panel",
				pageKindOther: "Another interface"
			}
		};

		// A surface id -> the phrase a person would use for it. Unknown ids fall
		// back to null and the caller picks a generic name, so a future DSH
		// surface shows up as "another interface" instead of breaking the page.
		function surfaceLabel(t, id, lang) {
			const def = SURFACE_DEFS.find((d) => d.id === id);
			if (def && def.label) {
				return (lang && def.label[lang]) || def.label.zh || def.label.en || null;
			}
			return null;
		}

		// The readable name for one scope. Never a CSS selector: a person reads
		// "聊天记录", not "div.chat-scroll > div.column".
		function scopeTitle(t, scope, lang) {
			if (Array.isArray(scope.surfaces)) {
				for (const id of scope.surfaces) {
					const label = surfaceLabel(t, id, lang);
					if (label) return label;
				}
			}
			const cls = typeof scope.className === "string" ? scope.className : "";
			if (/conv|chat|flow|column|transcript/i.test(cls)) return t.surfaceChat;
			if (/sidebar|aside/i.test(cls)) return t.pageKindSidebar;
			if (scope.area >= 120000) return t.pageKindPanel;
			if (scope.rows > 0) return t.pageKindOther;
			return t.pageKindOther;
		}

		// Where the text comes from, in order: an explicit pick saved by the user,
		// then the host locale, then Chinese. The pick is stored so the choice
		// survives a restart, and it is deliberately per-user, not per-page.
		const LANG_KEY = "dsh-scroll-boost.panelLang.v1";

		function readLangPreference() {
			try {
				const raw = window.localStorage.getItem(LANG_KEY);
				if (raw === "zh" || raw === "en") return raw;
			} catch (_) { /* ignore */ }
			return null;
		}

		function writeLangPreference(value) {
			try {
				window.localStorage.setItem(LANG_KEY, value);
			} catch (_) { /* ignore */ }
		}

		function panelText(locale, picked) {
			const chosen = picked === "zh" || picked === "en" ? picked : null;
			if (chosen) return { lang: chosen, t: PANEL_TEXT[chosen] };
			// No explicit pick: follow the host, but default to Chinese when the
			// host gives us nothing usable (DSH ships a Chinese-first UI).
			if (typeof locale === "string" && /^en/i.test(locale)) return { lang: "en", t: PANEL_TEXT.en };
			return { lang: "zh", t: PANEL_TEXT.zh };
		}

		function createSettingsPanel(React) {
			const h = React.createElement;

			return function ScrollBoostSettings(props) {
				// A panel must never blank the slot: if the engine is not up yet
				// (immediately happens before the host mounts), show an explanation
				// instead of throwing.
				const api = typeof window !== "undefined" ? window[STATE_KEY] : undefined;
				const locale = props && props.locale !== undefined ? props.locale : undefined;
				// Language: a saved pick wins, then the host locale, then Chinese.
				const [picked, setPickedState] = React.useState(() => readLangPreference());
				const resolved = panelText(locale, picked);
				const lang = resolved.lang;
				const t = resolved.t;
				// Which rows have their technical block open. Keyed by scope so the
				// state survives a refresh of the list.
				const [detailsOpen, setDetailsOpen] = React.useState({});
				const [unadaptedOpen, setUnadaptedOpen] = React.useState(null);
				const [activeTab, setActiveTab] = React.useState("page");
				const [version, setVersion] = React.useState(0);
				// The catalogue is what the plugin *can* do; it is cheap (a dozen
				// selector matches) and is always shown, so the page answers "what
				// is this for?" even when nothing here is optimizable.
				const [catalog, setCatalog] = React.useState(() => {
					if (!api) return [];
					try { return api.catalog(); } catch (_) { return []; }
				});
				// The live list is a snapshot, refreshed only when asked, so rows do
				// not move under the pointer while the page is being read.
				const [scopes, setScopes] = React.useState(() => {
					if (!api) return [];
					try { return api.discoverAll(); } catch (_) { return api.scopes(); }
				});
				const [unadapted, setUnadapted] = React.useState(() => {
					if (!api || typeof api.discoverUnadapted !== "function") return [];
					try { return api.discoverUnadapted(); } catch (_) { return []; }
				});
				const [report, setReport] = React.useState(() => (api ? api.report() : null));
				const pendingRescanRef = React.useRef(false);

				const setPicked = (value) => {
					writeLangPreference(value);
					setPickedState(value);
				};

				// Only re-reads the counters and the cheap catalogue. The expensive
				// document sweep runs when the user asks for it, and once that
				// scan finishes we refresh the live snapshot once so the new row
				// counts show up without making the user click twice.
				function refresh() {
					if (!api) return;
					const nextReport = api.report();
					setReport(nextReport);
					try { setCatalog(api.catalog()); } catch (_) { /* keep the old one */ }
					if (pendingRescanRef.current) {
						try { setScopes(api.discoverAll()); } catch (_) { setScopes(api.scopes()); }
						if (typeof api.discoverUnadapted === "function") {
							try { setUnadapted(api.discoverUnadapted()); } catch (_) { /* keep the old one */ }
						}
						if (!nextReport || !nextReport.pending) {
							pendingRescanRef.current = false;
						}
					}
				}

				function rescan() {
					if (!api) return;
					pendingRescanRef.current = true;
					api.scanNow();
					try { setScopes(api.discoverAll()); } catch (_) { setScopes(api.scopes()); }
					if (typeof api.discoverUnadapted === "function") {
						try { setUnadapted(api.discoverUnadapted()); } catch (_) { /* ignore */ }
					}
					refresh();
				}

				React.useEffect(() => {
					if (!api) return undefined;
					refresh();
					const unsubscribe = api.subscribeScopes ? api.subscribeScopes(refresh) : null;
					return () => {
						if (typeof unsubscribe === "function") unsubscribe();
						if (typeof api.clearHighlight === "function") api.clearHighlight();
					};
				}, [api, version]);

				if (!api) {
					return h("div", { className: "sbp-root" },
						h("div", { className: "sbp-head" },
							h("div", { className: "sbp-head-text" },
								h("h2", { className: "sbp-h1" }, t.heading),
								h("p", { className: "sbp-sub" }, t.intro))));
				}

				const bump = () => setVersion((n) => n + 1);
				const pluginEnabled = !report || report.enabled !== false;
				const pixelSafe = !!(report && report.pixelSafe === true);
				const experimental = !!(report && report.experimental === true);
				const unadaptedKeys = new Set(unadapted.map((u) => u.key));
				const pageScopes = scopes.filter((s) => (Array.isArray(s.surfaces) && s.surfaces.length > 0) || !unadaptedKeys.has(s.key));
				const showUnadaptedBody = unadaptedOpen !== null
					? unadaptedOpen
					: (experimental || unadapted.some((u) => u.forced || u.active));

				const renderSwitch = (checked, label, onToggle, disabled) => h("button", {
					type: "button",
					role: "switch",
					className: "sbp-switch",
					"aria-checked": checked ? "true" : "false",
					"aria-label": label,
					disabled: disabled === true,
					onClick: onToggle
				}, h("span", { className: "sbp-switch-thumb", "aria-hidden": "true" }));

				const scopeRow = (scope) => {
					const open = detailsOpen[scope.key] === true;
					const on = !scope.excluded;
					const stateLabel = on ? t.on : t.off;
					const pauseOnly = Array.isArray(scope.surfaces) && scope.surfaces.length > 0 &&
						scope.surfaces.every((id) => {
							const def = SURFACE_DEFS.find((d) => d.id === id);
							return def && def.kind === "pause";
						});
					const detail = scope.excluded
						? t.offNote
						: scope.rows > 0
							? t.rowsLabel(scope.rows)
							: pauseOnly ? t.pauseNote : t.noRows;
					const title = scopeTitle(t, scope, lang);
					return h("div", {
						className: "sbp-row" + (scope.excluded ? " sbp-row-off" : ""),
						key: scope.key
					},
						h("div", { className: "sbp-main" },
							h("p", { className: "sbp-name" },
								title,
								h("span", { className: "sbp-chip" + (on ? " on" : "") }, stateLabel)),
							h("p", { className: "sbp-desc" }, detail),
							h("button", {
								type: "button",
								className: "sbp-link",
								"aria-expanded": open ? "true" : "false",
								onClick: () => setDetailsOpen((prev) => {
									const next = Object.assign({}, prev);
									next[scope.key] = !open;
									return next;
								})
							}, t.detailsShow + (open ? " ▾" : " ▸")),
							open ? h("div", { className: "sbp-detail" },
								h("p", { className: "sbp-key-label" }, t.keyLabel),
								h("p", { className: "sbp-key" }, scope.key),
								h("p", { className: "sbp-hint" }, t.keyNote)) : null),
						h("div", { className: "sbp-side" },
							renderSwitch(
								on,
								(on ? t.actionTurnOff : t.actionTurnOn) + " " + title,
								() => {
									if (scope.excluded) api.include(scope.key);
									else api.exclude(scope.key);
									rescan();
									bump();
								},
								!pluginEnabled
							)));
				};

				const excludedList = report && Array.isArray(report.excluded) ? report.excluded : [];
				const excludedKindsList = report && Array.isArray(report.excludedKinds) ? report.excludedKinds : [];
				const hasAnyExcluded = excludedList.length > 0 || excludedKindsList.length > 0;
				const activeKeys = new Set(scopes.map((s) => s.key));
				const orphanExcluded = excludedList.filter((key) => !activeKeys.has(key));

				const unadaptedRow = (item) => {
					const open = detailsOpen[item.key] === true;
					const on = item.active === true;
					const title = (item.title && (item.title[lang] || item.title.zh)) || t.pageKindOther;
					const subtitle = (item.subtitle && (item.subtitle[lang] || item.subtitle.zh)) || "";
					const chipText = item.forced ? t.forcedOn : on ? t.expOn : t.unadaptedOff;
					const detailText = on && item.rows > 0
						? t.rowsLabel(item.rows) + (subtitle ? " · " + subtitle : "")
						: subtitle;
					return h("div", {
						className: "sbp-row" + (!on ? " sbp-row-off" : ""),
						key: item.key
					},
						h("div", { className: "sbp-main" },
							h("p", { className: "sbp-name" },
								title,
								h("span", { className: "sbp-chip" + (on ? " on" : "") }, chipText)),
							detailText ? h("p", { className: "sbp-desc" }, detailText) : null,
							h("button", {
								type: "button",
								className: "sbp-link",
								"aria-expanded": open ? "true" : "false",
								onClick: () => setDetailsOpen((prev) => {
									const next = Object.assign({}, prev);
									next[item.key] = !open;
									return next;
								})
							}, t.detailsShow + (open ? " ▾" : " ▸")),
							open ? h("div", { className: "sbp-detail" },
								h("p", { className: "sbp-key-label" }, t.keyLabel),
								h("p", { className: "sbp-key" }, item.key),
								h("p", { className: "sbp-hint" }, t.sizeLabel(item.width, item.height))) : null),
						h("div", { className: "sbp-side" },
							h("button", {
								type: "button",
								className: "sbp-btn sbp-btn-sm",
								onClick: () => api.highlight && api.highlight(item.key)
							}, t.locate),
							renderSwitch(
								on,
								(on ? t.actionStopForce : t.actionForce) + " " + title,
								() => {
									if (on) api.unforce(item.key);
									else api.force(item.key);
									rescan();
									bump();
								},
								!pluginEnabled
							)));
				};

				const dshCatalog = catalog.filter((item) => item.group !== "plugin");
				const pluginCatalog = catalog.filter((item) => item.group === "plugin");
				const catalogRow = (item) => {
					const onThisPage = item.present === true;
					const off = item.excluded === true;
					const on = !off;
					const muted = off || !onThisPage;
					const name = item.label[lang] || item.label.zh;
					return h("div", {
						className: "sbp-row sbp-row-cat" + (muted ? " sbp-row-muted" : ""),
						key: item.id
					},
						h("div", { className: "sbp-main" },
							h("p", { className: "sbp-name" },
								name,
								off
									? h("span", { className: "sbp-chip" }, t.off)
									: onThisPage
										? h("span", { className: "sbp-chip on" }, t.here)
										: h("span", { className: "sbp-chip" }, t.notHere)),
							h("p", { className: "sbp-desc" }, item.note[lang] || item.note.zh),
							onThisPage && on && item.rows > 0
								? h("p", { className: "sbp-desc sbp-desc-quiet" }, t.rowsLabel(item.rows))
								: null),
						h("div", { className: "sbp-side" },
							renderSwitch(
								on,
								(on ? t.actionTurnOff : t.actionTurnOn) + " " + name,
								() => {
									if (off) {
										if (item.excludedByKind) api.includeKind(item.id);
										if (Array.isArray(item.excludedKeys)) {
											for (const k of item.excludedKeys) api.include(k);
										}
									} else {
										api.excludeKind(item.id);
									}
									rescan();
									bump();
								},
								!pluginEnabled
							)));
				};

				const tabs = [
					{ id: "page", label: t.tabPage, count: pageScopes.length },
					{ id: "dsh", label: t.tabDsh, count: dshCatalog.length },
					{ id: "plugins", label: t.tabPlugins, count: pluginCatalog.length }
				];

				return h("div", { className: "sbp-root" },
					h("div", { className: "sbp-head" },
						h("div", { className: "sbp-head-text" },
							h("h2", { className: "sbp-h1" }, t.heading),
							h("p", { className: "sbp-sub" }, t.intro)),
						h("div", { className: "sbp-head-actions" },
							h("button", {
								type: "button",
								className: "sbp-btn sbp-btn-primary",
								disabled: !pluginEnabled,
								onClick: rescan
							}, t.rescan),
							hasAnyExcluded ? h("button", {
								type: "button", className: "sbp-btn",
								onClick: () => { api.include(); api.includeKind(); rescan(); bump(); }
							}, t.resetAll) : null)),

					// Global controls: master toggle + pixel-identical mode.
					h("div", { className: "sbp-card sbp-card-flush" },
						h("div", { className: "sbp-row" },
							h("div", { className: "sbp-main" },
								h("p", { className: "sbp-name" }, t.globalEnableTitle),
								h("p", { className: "sbp-desc" }, t.globalEnableDesc)),
							h("div", { className: "sbp-side" },
								renderSwitch(
									pluginEnabled,
									t.globalEnableTitle,
									() => {
										if (pluginEnabled) api.disable();
										else api.enable();
										if (!pluginEnabled) rescan();
										else refresh();
										bump();
									},
									false
								))),
						h("div", { className: "sbp-row" },
							h("div", { className: "sbp-main" },
								h("p", { className: "sbp-name" }, t.pixelSafeTitle),
								h("p", { className: "sbp-desc" }, t.pixelSafeDesc)),
							h("div", { className: "sbp-side" },
								renderSwitch(
									pixelSafe,
									t.pixelSafeTitle,
									() => {
										api.setPixelSafe(!pixelSafe);
										refresh();
										bump();
									},
									!pluginEnabled
								))),
						h("div", { className: "sbp-row" },
							h("div", { className: "sbp-main" },
								h("p", { className: "sbp-name" }, t.experimentalTitle),
								h("p", { className: "sbp-desc" }, t.experimentalDesc)),
							h("div", { className: "sbp-side" },
								renderSwitch(
									experimental,
									t.experimentalTitle,
									() => {
										if (typeof api.setExperimental === "function") {
											api.setExperimental(!experimental);
										}
										rescan();
										bump();
									},
									!pluginEnabled
								)))),

					// Tabs + language switch on one compact row.
					h("div", { className: "sbp-toolbar" },
						h("div", { className: "sbp-tabs", role: "tablist" },
							tabs.map((tab) => h("button", {
								key: tab.id,
								type: "button",
								role: "tab",
								className: "sbp-tab",
								"aria-selected": activeTab === tab.id ? "true" : "false",
								"data-active": activeTab === tab.id ? "true" : "false",
								onClick: () => setActiveTab(tab.id)
							}, tab.label, h("span", { className: "sbp-tab-count" }, String(tab.count))))),
						h("div", { className: "sbp-lang-wrap" },
							h("span", { className: "sbp-lang-label" }, t.lang),
							h("div", { className: "sbp-seg", role: "group", "aria-label": t.lang },
								h("button", {
									type: "button",
									className: "sbp-seg-btn" + (lang === "zh" ? " on" : ""),
									"aria-pressed": lang === "zh" ? "true" : "false",
									onClick: () => setPicked("zh")
								}, "中文"),
								h("button", {
									type: "button",
									className: "sbp-seg-btn" + (lang === "en" ? " on" : ""),
									"aria-pressed": lang === "en" ? "true" : "false",
									onClick: () => setPicked("en")
								}, "English")))),

					activeTab === "page" ? h("div", { className: "sbp-tab-panel", role: "tabpanel" },
						pageScopes.length === 0
							? h("div", { className: "sbp-card" },
								h("p", { className: "sbp-empty" }, t.empty),
								h("p", { className: "sbp-hint" }, t.emptyHint))
							: h("div", { className: "sbp-card sbp-card-flush" },
								pageScopes.map(scopeRow)),
						unadapted.length > 0 ? h("div", { className: "sbp-card sbp-card-flush" },
							h("button", {
								type: "button",
								className: "sbp-section-head-toggle",
								"aria-expanded": showUnadaptedBody ? "true" : "false",
								onClick: () => setUnadaptedOpen(!showUnadaptedBody)
							},
								h("div", { className: "sbp-section-head-meta" },
									h("span", { className: "sbp-section-title" }, t.unadaptedTitle),
									h("span", { className: "sbp-section-sub" }, t.unadaptedSub(unadapted.length))),
								h("span", { className: "sbp-chip" },
									t.unadaptedCount(unadapted.length) + (showUnadaptedBody ? " ▾" : " ▸"))),
							showUnadaptedBody ? unadapted.map(unadaptedRow) : null) : null,
						orphanExcluded.length > 0 ? h("div", { className: "sbp-card" },
							h("p", { className: "sbp-title" }, t.offTitle),
							orphanExcluded.map((key) => h("div", { className: "sbp-row", key },
								h("div", { className: "sbp-main" },
									h("p", { className: "sbp-name" }, t.unknownPage),
									h("p", { className: "sbp-desc" }, t.offStale)),
								h("button", {
									type: "button",
									className: "sbp-btn",
									onClick: () => { api.include(key); rescan(); bump(); }
								}, t.actionTurnOn))),
							h("p", { className: "sbp-hint" }, t.saved)) : null
					) : null,

					activeTab === "dsh" ? h("div", { className: "sbp-tab-panel", role: "tabpanel" },
						h("div", { className: "sbp-card sbp-card-flush" },
							h("div", { className: "sbp-section-head" },
								h("span", { className: "sbp-section-title" }, t.catalogTitle),
								h("span", { className: "sbp-section-sub" }, t.catalogSub)),
							dshCatalog.map(catalogRow))) : null,

					activeTab === "plugins" ? h("div", { className: "sbp-tab-panel", role: "tabpanel" },
						h("div", { className: "sbp-card sbp-card-flush" },
							h("div", { className: "sbp-section-head" },
								h("span", { className: "sbp-section-title" }, t.pluginCatalogTitle),
								h("span", { className: "sbp-section-sub" }, t.pluginCatalogSub)),
							pluginCatalog.map(catalogRow))) : null,

					report
						? h("div", { className: "sbp-stat" },
							report.enabled === false ? t.statsOff : t.stats(report, scopes))
						: null);
			};
		}

		function createSectionIcon(React) {
			const h = React.createElement;
			return function ScrollBoostIcon(owner) {
				const size = owner && typeof owner.size === "number" ? owner.size : 16;
				return h("svg", {
					xmlns: "http://www.w3.org/2000/svg",
					viewBox: "0 0 16 16",
					width: size,
					height: size,
					fill: "none",
					stroke: "currentColor",
					strokeWidth: "1.5",
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true"
				},
					h("path", { d: "M2.5 4.5h4.5" }),
					h("path", { d: "M2.5 7.5h3" }),
					h("path", { d: "M2.5 10.5h4.5" }),
					h("path", { d: "M10.8 2.2 7.2 8.4h2.5L8.6 13.8l4.9-6.6h-2.6z" }));
			};
		}

		// Register the page. `slots` is declared in `exports.inject`, so it is
		// present here by the time apply() runs; the guards below only cover a
		// composition that mounts a partial stand-in.
		function registerSettingsPanel(ctx, React) {
			if (!ctx || !ctx.slots) return false;
			const slots = ctx.slots;
			if (typeof slots.register !== "function" || typeof slots.inject !== "function") return false;

			injectPanelStyle();
			const Panel = createSettingsPanel(React);
			try {
				const Icon = createSectionIcon(React);
				slots.inject("settings.section.icon", () => slots.register({
					name: "settings.section.icon",
					id: "dsh-scroll-boost"
				}, Icon));
			} catch (_) { /* older hosts without settings.section.icon stay unaffected */ }
			return slots.inject("settings.section", () => slots.register({
				name: "settings.section",
				id: "dsh-scroll-boost",
				order: 60,
				label: "Scroll Boost"
			}, Panel));
		}
		//#endregion

		function apply(ctx) {
			const existing = window[STATE_KEY];
			if (existing && typeof existing.destroy === "function") {
				try { existing.destroy(); } catch (_) { /* ignore */ }
			}

			state = createState();
			const ownedState = state;
			window[STATE_KEY] = api;
			// `pagehide` used to register `destroy` with `{ once: true }` and nothing
			// else, so leaving the page and coming back through the back/forward
			// cache left the plugin torn down for the rest of the session: no
			// marks, no observer, and `window.__scrollBoost` already deleted. A
			// persisted `pagehide` keeps the document alive, so it only has to
			// pause; a real unload still tears everything down.
			state.pagehideHandler = (event) => {
				// A persisted hide means the document will be restored as-is, so
				// the marks stay and only the scheduling has to stop.
				if (event && event.persisted) {
					pause();
					return;
				}
				destroy();
			};
			window.addEventListener("pagehide", state.pagehideHandler);
			state.pageshowHandler = (event) => {
				if (!event || !event.persisted) return;
				resume();
			};
			window.addEventListener("pageshow", state.pageshowHandler);

			loadHeightCache();
			state.excluded = loadExclusions();
			state.excludedKinds = loadExcludedKinds();
			state.forced = loadForced();
			state.pixelSafe = loadBoolPref(PIXEL_SAFE_KEY, false);
			state.experimental = loadBoolPref(EXPERIMENTAL_KEY, false);
			if (loadBoolPref(ENABLED_KEY, true)) {
				setupResizeObserver();
				start();
			} else {
				state.enabled = false;
			}

			// The settings page. React comes from the browser module table, which
			// the host always seeds; the only way this is absent is a non-UI
			// composition, and then the page is legitimately not mounted.
			if (ctx !== undefined && ctx !== null) {
				let React = null;
				try {
					React = require("react");
				} catch (err) {
					React = null;
					console.warn("[dsh-scroll-boost] settings page skipped: react unavailable", err);
				}
				if (React !== null && typeof React.createElement === "function") {
					let registered = false;
					try {
						registered = registerSettingsPanel(ctx, React);
					} catch (err) {
						console.warn("[dsh-scroll-boost] settings page failed to register", err);
					}
					if (!registered) {
						console.warn(
							"[dsh-scroll-boost] settings page not registered:",
							ctx.slots === undefined
								? "ctx.slots is missing (is `slots` in inject?)"
								: "slots service lacks register/inject"
						);
					}
				}
			}

			if (ctx !== undefined && typeof ctx.effect === "function") {
				// Only tear down the instance this apply() created. If the plugin
				// is applied twice (HMR, reload), the old cleanup must not destroy
				// the newer instance.
				ctx.effect(() => {
					return () => {
						if (state === ownedState) destroy();
					};
				}, "dsh-scroll-boost: scroll optimization");
			}
		}
		//#endregion

		// `slots` is what the settings page registers into. Declaring it is the
		// whole mechanism: Cordis only projects a service onto `ctx` when the
		// plugin asks for it, so an empty `inject` left `ctx.slots` undefined and
		// the settings page was skipped in silence.
		//
		// The scroll engine itself needs nothing from the client context, so this
		// is the only dependency. A host without the slots service (a headless
		// composition) simply keeps the plugin inactive at the UI layer.
		exports.inject = ["slots"];
		exports.apply = apply;
		return module.exports;
	}
});
