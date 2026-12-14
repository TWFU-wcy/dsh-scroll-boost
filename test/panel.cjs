'use strict'
/**
 * Settings panel test (0.8.0).
 *
 * The panel is React inside a slot. This test supplies a minimal React stand-in
 * so the component's *logic* can be exercised without a renderer: what it reads,
 * what it writes, and above all that it never throws when the engine is absent
 * (a throwing component blanks the whole slot entry, which is the one failure
 * mode the host documentation calls out).
 *
 * It asserts:
 *
 *   1. the slot registration shape is what `settings.section` declares;
 *   2. the panel registers under the id "dsh-scroll-boost";
 *   3. a render with no engine does not throw;
 *   4. a render with a live engine lists the scopes, and the button writes
 *      through to exclude()/include();
 *   5. an excluded page is still listed (from report().excluded) so it can be
 *      turned back on - it has no marks left, so scopes() cannot see it.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { JSDOM } = require('jsdom')

const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'lib', 'client.js'), 'utf8')

const HTML = `<!doctype html><html><head></head><body>
  <div data-conversation-scroll id="scroller" style="overflow-y:auto">
    <div data-slot="conversation.chat.flow" id="flow">
      ${Array.from({ length: 12 }, (_, i) => `<div class="turn" data-chat-flow-key="p-${i}">turn ${i}</div>`).join('')}
    </div>
  </div>
  <!-- A third-party dashboard: a large scroll area full of cards. The idle
       scanner was never pointed at it, but discoverAll() must still list it,
       because the page is supposed to show everything at once. -->
  <div class="lc-root">
    <div class="lc-ov-pagescroll" id="dash" style="overflow-y:auto">
      <div id="dashInner">
        ${Array.from({ length: 20 }, (_, i) => `<div class="lc-ov-session">card ${i}</div>`).join('')}
      </div>
    </div>
  </div>
  <div id="thirdParty" style="overflow-y:auto">
    <h3>模型列表</h3>
    <div id="thirdPartyList">
      ${Array.from({ length: 8 }, (_, i) => `<div class="tp-item">模型项 ${i}</div>`).join('')}
    </div>
  </div>
</body></html>`

// A very small React stand-in: enough for createElement + hooks as the panel
// uses them. `render()` collects the element tree so assertions can inspect it
// without a DOM renderer.
function makeReact() {
  const states = []
  let cursor = 0
  return {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat() }
    },
    Fragment: 'fragment',
    useState(initial) {
      const i = cursor++
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      const set = (next) => {
        states[i] = typeof next === 'function' ? next(states[i]) : next
        states.__dirty = true
      }
      return [states[i], set]
    },
    useEffect(fn) {
      states.__effects = states.__effects || []
      states.__effects.push(fn)
    },
    useRef(initial) { return { current: initial } },
    useMemo(fn) { return fn() },
    useCallback(fn) { return fn },
    __reset() { cursor = 0; states.length = 0; states.__dirty = false; states.__effects = [] },
    __rerender() { cursor = 0; states.__dirty = false },
    __state: states
  }
}

function boot() {
  const dom = new JSDOM(HTML, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' })
  const { window } = dom
  const { document } = window
  window.innerHeight = 768

  const heights = new WeakMap()
  const setHeight = (el, h) => heights.set(el, h)
  setHeight(document.getElementById('scroller'), 600)
  setHeight(document.getElementById('flow'), 1400)
  for (const t of document.querySelectorAll('.turn')) setHeight(t, 100)
  setHeight(document.getElementById('dash'), 600)
  setHeight(document.getElementById('dashInner'), 2600)
  for (const c of document.querySelectorAll('.lc-ov-session')) setHeight(c, 130)

  window.Element.prototype.getBoundingClientRect = function () {
    const h = heights.get(this) || 0
    return { width: h > 0 ? 800 : 0, height: h, top: 0, left: 0, right: h > 0 ? 800 : 0, bottom: h, x: 0, y: 0, toJSON() {} }
  }
  const scroller = document.getElementById('scroller')
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 600 })
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1400 })
  const dash = document.getElementById('dash')
  Object.defineProperty(dash, 'clientHeight', { configurable: true, value: 600 })
  Object.defineProperty(dash, 'scrollHeight', { configurable: true, value: 2600 })
  setHeight(document.getElementById('thirdParty'), 500)
  setHeight(document.getElementById('thirdPartyList'), 1200)
  for (const c of document.querySelectorAll('.tp-item')) setHeight(c, 150)
  const thirdParty = document.getElementById('thirdParty')
  Object.defineProperty(thirdParty, 'clientHeight', { configurable: true, value: 500 })
  Object.defineProperty(thirdParty, 'scrollHeight', { configurable: true, value: 1200 })

  const storage = {}
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v) },
      removeItem: (k) => { delete storage[k] }
    }
  })

  window.ResizeObserver = class { constructor() {} observe() {} unobserve() {} disconnect() {} }

  const registrations = []
  const React = makeReact()
  const slots = {
    inject(owner, cb) { cb(); return () => {} },
    register(options, component) { registrations.push({ options, component }); return () => {} }
  }

  window.__ModuleLoader__ = {
    load({ factory }) {
      // The panel asks for React through the browser module table.
      window.__x = factory((spec) => {
        if (spec === 'react') return React
        throw new Error('unexpected require: ' + spec)
      })
    }
  }
  window.eval(source)

  // Cordis projects a service onto `ctx` only for names listed in the plugin's
  // own `inject`. Model that here instead of handing `ctx.slots` over directly:
  // handing it over is exactly what hid the shipped bug, because a plugin with
  // `inject: []` really does get `ctx.slots === undefined` in the browser.
  const services = { slots }
  const ctx = {
    effect(fn) { const d = fn(); window.__cleanup = typeof d === 'function' ? d : () => {}; return window.__cleanup }
  }
  for (const name of (window.__x.inject || [])) {
    if (services[name] !== undefined) ctx[name] = services[name]
  }
  ctx.get = (name) => (ctx[name] !== undefined ? ctx[name] : undefined)

  window.__x.apply(ctx)
  return { dom, window, document, registrations, React, storage, ctx }
}

function textOf(node) {
  if (node == null || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  return (node.children || []).map(textOf).join(' ')
}

function findAll(node, predicate, out = []) {
  if (node == null || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) findAll(child, predicate, out)
  return out
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const { dom, window, document, registrations, React, storage: bootStorage } = boot()
  await sleep(700)

  // 0: the declaration that makes the page reachable at all. Cordis only
  //    projects a service onto `ctx` when the plugin lists it in `inject`, so a
  //    plugin with `inject: []` gets `ctx.slots === undefined` and the settings
  //    page is skipped in silence. That was the shipped bug.
  assert.ok(
    Array.isArray(window.__x.inject) && window.__x.inject.includes('slots'),
    "the client export must declare 'slots' in inject, or ctx.slots is undefined"
  )
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const manifestInject = manifest.dsh && manifest.dsh.client && manifest.dsh.client.inject
  assert.ok(
    Array.isArray(manifestInject) &&
    !manifestInject.includes('slots') &&
    manifestInject.every((entry) => typeof entry === 'string' && entry.startsWith('@deepseek-ai/')),
    "package.json dsh.client.inject lists client package names (or []), never Cordis service names like 'slots'"
  )

  // 1 + 2: the registration is the shape settings.section declares, plus
  //        the optional 0.2.2+ settings.section.icon sidebar icon.
  const sectionRegs = registrations.filter((r) => r.options.name === 'settings.section')
  const iconRegs = registrations.filter((r) => r.options.name === 'settings.section.icon')
  assert.equal(sectionRegs.length, 1, 'the plugin must register exactly one settings section')
  assert.equal(iconRegs.length, 1, 'the plugin must register its settings.section.icon')
  assert.equal(iconRegs[0].options.id, 'dsh-scroll-boost')
  const iconNode = iconRegs[0].component({ size: 16 })
  assert.equal(iconNode.type, 'svg', 'section icon must render an svg')

  const reg = sectionRegs[0]
  assert.equal(reg.options.name, 'settings.section')
  assert.equal(reg.options.id, 'dsh-scroll-boost', 'the slot id must stay stable')
  assert.equal(typeof reg.component, 'function')
  const labelValue = typeof reg.options.label === 'function' ? reg.options.label() : reg.options.label
  assert.equal(labelValue, 'Scroll Boost', 'the settings entry must read "Scroll Boost"')
  assert.equal(/^dsh-/.test(labelValue), false, 'the settings label must not start with "dsh-"')

  const Panel = reg.component

  // 2b: panel stylesheet includes focus-visible ring, reduced-motion, and 720px max-width.
  const panelCss = (document.getElementById('dsh-scroll-boost-panel-style') || {}).textContent || ''
  assert.ok(panelCss.includes(':focus-visible'), 'panel CSS must define focus-visible indicators')
  assert.ok(panelCss.includes('prefers-reduced-motion'), 'panel CSS must respect prefers-reduced-motion')
  assert.ok(panelCss.includes('max-width:720px'), 'panel CSS must align with DSH 720px width')
  assert.ok(panelCss.includes('width:100%') && panelCss.includes('min-width:0'), 'panel CSS must fill modal width safely')

  // 3: no engine -> no throw, and an explanatory line instead.
  const savedApi = window.__scrollBoost
  delete window.__scrollBoost
  React.__reset()
  let noEngine = null
  assert.doesNotThrow(() => { noEngine = Panel({}) }, 'a panel without the engine must not throw')
  assert.ok(textOf(noEngine).length > 0, 'it must still explain itself')
  window.__scrollBoost = savedApi

  // 4: default view renders global switches, 3 native tabs, and current-page scopes.
  React.__reset()
  const tree = Panel({})
  const treeText = textOf(tree)

  const cat = window.__scrollBoost.catalog()
  assert.ok(cat.length >= 13, `the catalogue must list DSH + adapted plugin surfaces (got ${cat.length})`)
  const traj = cat.find((c) => c.id === 'trajectory')
  assert.ok(traj, 'the trajectory surface must be catalogued')
  assert.equal(traj.present, false, 'the fixture has no trajectory panel, so it is not present')
  assert.ok(traj.label.zh && traj.label.en, 'every catalogue entry needs both languages')
  assert.ok(traj.note.zh && traj.note.en, 'every catalogue entry needs an explanation in both languages')
  const chatCat = cat.find((c) => c.id === 'chat-flow')
  assert.ok(chatCat && chatCat.present === true, 'the chat surface is on this page')
  assert.equal(cat[0].present, true, 'surfaces present here must sort first')

  // Tabs exist: page (active by default), dsh, plugins.
  const tabBtns = findAll(tree, (n) => n.type === 'button' && n.props.role === 'tab')
  assert.equal(tabBtns.length, 3, 'panel must render 3 tabs (page, DSH, plugins)')
  assert.equal(tabBtns[0].props['aria-selected'], 'true')

  // Switch to DSH tab and verify unmounted surfaces (e.g. trajectory) are shown.
  tabBtns[1].props.onClick()
  React.__rerender()
  const dshTree = Panel({})
  const dshText = textOf(dshTree)
  assert.ok(/轨迹面板/.test(dshText), 'the trajectory panel must be named in DSH tab even when not open')
  assert.ok(/不在此页/.test(dshText), 'a surface that is not here must say so')

  // Switch to Community plugins tab and verify adapted plugins are shown.
  const dshTabBtns = findAll(dshTree, (n) => n.type === 'button' && n.props.role === 'tab')
  dshTabBtns[2].props.onClick()
  React.__rerender()
  const pluginTree = Panel({})
  const pluginText = textOf(pluginTree)
  assert.ok(/dshmarket/.test(pluginText) && /dsh-context/.test(pluginText), 'community plugins tab must list adapted plugins')

  // Back to default page tab.
  React.__reset()
  const pageTree = Panel({})
  const pageText = textOf(pageTree)
  assert.ok(/聊天记录/.test(pageText), `the scope must be named in plain words (got "${pageText.slice(0, 160)}")`)
  assert.ok(/已折叠 12 条内容/.test(pageText), 'the row must say how much work it is doing')
  assert.ok(/加速中/.test(pageText), 'the row must show its state')
  assert.ok(/语言/.test(pageText) && /中文/.test(pageText) && /English/.test(pageText),
    'a language switch must be present')
  assert.equal(
    /div\.|data-chat-flow-key|lc-ov/.test(pageText),
    false,
    'the default view must not leak CSS selectors or attribute names'
  )

  // 4a-global: global switches (enable/disable, pixelSafe, experimental) toggle and persist.
  const pageSwitches = findAll(pageTree, (n) => n.type === 'button' && n.props.role === 'switch')
  assert.ok(pageSwitches.length >= 4, 'global switches (3) + live scope switches must render as role=switch')
  const masterSwitch = pageSwitches[0]
  const pixelSafeSwitch = pageSwitches[1]
  const experimentalSwitch = pageSwitches[2]
  assert.equal(masterSwitch.props['aria-checked'], 'true')
  assert.equal(pixelSafeSwitch.props['aria-checked'], 'false')
  assert.equal(experimentalSwitch.props['aria-checked'], 'false')

  pixelSafeSwitch.props.onClick()
  assert.equal(window.__scrollBoost.report().pixelSafe, true, 'pixelSafe switch must enable pixelSafe')
  assert.equal(bootStorage['dsh-scroll-boost.pixelSafe.v1'], '1', 'pixelSafe preference must persist')
  window.__scrollBoost.setPixelSafe(false)
  assert.equal(bootStorage['dsh-scroll-boost.pixelSafe.v1'], '0')

  experimentalSwitch.props.onClick()
  assert.equal(window.__scrollBoost.report().experimental, true, 'experimental switch must enable experimental mode')
  assert.equal(bootStorage['dsh-scroll-boost.experimental.v1'], '1', 'experimental preference must persist')
  window.__scrollBoost.setExperimental(false)
  assert.equal(bootStorage['dsh-scroll-boost.experimental.v1'], '0')
  await sleep(300)

  masterSwitch.props.onClick()
  assert.equal(window.__scrollBoost.report().enabled, false, 'master switch must disable the engine')
  assert.equal(bootStorage['dsh-scroll-boost.enabled.v1'], '0', 'disabled preference must persist')
  window.__scrollBoost.enable()
  assert.equal(bootStorage['dsh-scroll-boost.enabled.v1'], '1')
  await sleep(500)

  // 4b: the catalogue switch works on a *kind*, even when not on this page.
  const beforeKind = window.__scrollBoost.catalog().find((c) => c.id === 'trajectory')
  assert.equal(beforeKind.excluded, false)
  const kindOff = window.__scrollBoost.excludeKind('trajectory')
  assert.equal(kindOff.ok, true, 'switching a catalogued kind off must succeed')
  const afterKind = window.__scrollBoost.catalog().find((c) => c.id === 'trajectory')
  assert.equal(afterKind.excluded, true)
  assert.equal(afterKind.excludedByKind, true, 'the reason must be recorded as a kind switch')
  assert.ok(bootStorage['dsh-scroll-boost.excludedKinds.v1'], 'the kind switch must be persisted')
  assert.ok(
    bootStorage['dsh-scroll-boost.excludedKinds.v1'].indexOf('trajectory') !== -1,
    'the stored value must name the surface id'
  )
  assert.equal(window.__scrollBoost.excludeKind('not-a-surface').ok, false)
  window.__scrollBoost.includeKind('trajectory')
  assert.equal(window.__scrollBoost.catalog().find((c) => c.id === 'trajectory').excluded, false)

  // 4c: switching off the chat kind must actually remove the marks, and keep them off.
  const chatMarked = () => document.querySelectorAll('[data-chat-flow-key][data-scrollboost-row]').length
  assert.ok(chatMarked() > 0, 'the chat rows start marked')
  window.__scrollBoost.excludeKind('chat-flow')
  await sleep(400)
  assert.equal(chatMarked(), 0, 'a kind switch must clear the marks, and keep them cleared after a rescan')
  window.__scrollBoost.includeKind('chat-flow')
  await sleep(400)

  // 4d: discoverAll() lists adapted surfaces on this page (chat + dsh-context).
  const listed = window.__scrollBoost.discoverAll()
  assert.ok(listed.length >= 2, `discoverAll must list every adapted area (got ${listed.length})`)
  assert.ok(
    listed.some((s) => /market|lc-ov/.test(s.className)),
    'dsh-context scroll area must appear as an adapted surface'
  )

  // 4e: enabled entries are pinned above disabled ones.
  const pinTarget = listed[listed.length - 1]
  window.__scrollBoost.exclude(pinTarget.key)
  const afterPin = window.__scrollBoost.discoverAll()
  const firstOff = afterPin.findIndex((s) => s.excluded)
  const lastOn = afterPin.map((s) => s.excluded).lastIndexOf(false)
  assert.ok(firstOff !== -1 && firstOff > lastOn, 'every enabled entry must sort above every disabled one')
  window.__scrollBoost.include(pinTarget.key)

  // 4f: toggling the first live scope switch on the page tab excludes and restores it,
  //     and does NOT render an empty orphan-exclusions card when the excluded container is on-page.
  const firstListed = window.__scrollBoost.discoverAll()[0]
  const target = { key: firstListed.key }
  React.__reset()
  const freshPageTree = Panel({})
  const freshSwitches = findAll(freshPageTree, (n) => n.type === 'button' && n.props.role === 'switch')
  const firstScopeSwitch = freshSwitches[3]
  assert.ok(firstScopeSwitch, 'first live scope switch must exist after the 3 global switches')

  firstScopeSwitch.props.onClick()
  await sleep(200)

  const afterExclude = window.__scrollBoost.scopes()
  const stillThere = afterExclude.find((s) => s.key === target.key)
  assert.ok(stillThere, 'an excluded scope stays listed, carrying its own way back')
  assert.equal(stillThere.excluded, true, 'it is reported as off')
  assert.equal(stillThere.rows, 0, 'nothing is marked inside it any more')
  assert.equal(stillThere.hinted, false, 'its compositor hint is gone too')
  assert.ok(
    (window.__scrollBoost.report().excluded || []).includes(target.key),
    'the excluded key is also reported in report().excluded'
  )

  // 5: re-render offers the way back via switch, and hides the orphan-exclusions card when no orphans exist.
  React.__reset()
  const tree2 = Panel({})
  assert.equal(
    /不在当前页面的已关闭记录/.test(textOf(tree2)),
    false,
    'must not render an empty orphan-exclusions card when excluded containers are on the current page'
  )
  const offScopeSwitches = findAll(
    tree2,
    (n) => n.type === 'button' && n.props.role === 'switch' && n.props['aria-checked'] === 'false'
  ).slice(2) // skip pixelSafe and experimental switches
  assert.ok(offScopeSwitches.length >= 1, 'an excluded page must offer an unchecked switch to turn it back on')

  offScopeSwitches[0].props.onClick()
  await sleep(400)
  const restored = window.__scrollBoost.scopes().find((s) => s.key === target.key)
  assert.ok(restored, 'restoring keeps the scope listed')
  assert.equal(restored.excluded, false, 'it is no longer off')

  // 6: language. Chinese by default with no host locale, English when the host
  //    says so, and an explicit pick outranks the host and is remembered.
  const storageRef = bootStorage
  delete storageRef['dsh-scroll-boost.panelLang.v1']
  React.__reset()
  const zhDefault = textOf(Panel({}))
  assert.ok(/滚动加速/.test(zhDefault), 'Chinese must be the default when the host gives no locale')
  assert.equal(/Scroll Boost/.test(zhDefault), false)

  React.__reset()
  const enFromHost = textOf(Panel({ locale: 'en' }))
  assert.ok(/Scroll Boost/.test(enFromHost), 'an English host locale must render English')

  React.__reset()
  const zhFromHost = textOf(Panel({ locale: 'zh-CN' }))
  assert.ok(/滚动加速/.test(zhFromHost), 'a Chinese host locale must render Chinese')

  React.__reset()
  const switchTree = Panel({ locale: 'zh-CN' })
  const enBtn = findAll(switchTree, (n) => n.type === 'button' && textOf(n) === 'English')[0]
  assert.ok(enBtn, 'the language switch must offer English')
  enBtn.props.onClick()
  assert.equal(
    storageRef['dsh-scroll-boost.panelLang.v1'],
    'en',
    'the pick must be stored so it survives a restart'
  )

  React.__reset()
  const afterPick = textOf(Panel({ locale: 'zh-CN' }))
  assert.ok(
    /Scroll Boost/.test(afterPick),
    'a saved pick must outrank the host locale'
  )
  assert.equal(/滚动加速/.test(afterPick), false)

  // 7: excluding the chat container via container-level exclude() makes the
  //    catalogue switch read as off in DSH tab, and toggling it restores the container.
  delete storageRef['dsh-scroll-boost.panelLang.v1']
  const chatScope = window.__scrollBoost.discoverAll().find((s) => s.surfaces.includes('chat-flow'))
  assert.ok(chatScope, 'chat container must be present in discoverAll()')
  window.__scrollBoost.exclude(chatScope.key)
  React.__reset()
  const t0 = Panel({})
  findAll(t0, (n) => n.type === 'button' && n.props.role === 'tab')[1].props.onClick()
  React.__rerender()
  const treeExcludedChat = Panel({})
  const catRestoreSwitches = findAll(
    treeExcludedChat,
    (n) => n.type === 'button' && n.props.role === 'switch' && n.props['aria-checked'] === 'false' &&
      /恢复加速 聊天记录/.test(n.props['aria-label'] || '')
  )
  assert.ok(catRestoreSwitches.length === 1, 'DSH tab must offer unchecked restore switch for container-excluded chat')
  catRestoreSwitches[0].props.onClick()
  await sleep(400)
  assert.equal(
    window.__scrollBoost.scopes().find((s) => s.key === chatScope.key).excluded,
    false,
    'toggling restore switch in the catalogue must clear a container-level exclusion too'
  )

  // 8: resetAll ("全部恢复") must appear for kind-only exclusions and clear them.
  window.__scrollBoost.excludeKind('trajectory')
  React.__reset()
  const treeKindOff = Panel({})
  const resetAllBtn = findAll(treeKindOff, (n) => n.type === 'button' && textOf(n) === '全部恢复')[0]
  assert.ok(resetAllBtn, 'resetAll button must appear when a kind is excluded')
  resetAllBtn.props.onClick()
  assert.equal(
    window.__scrollBoost.catalog().find((c) => c.id === 'trajectory').excluded,
    false,
    'resetAll must restore excludedKinds as well'
  )

  // 8b: unadapted section lists readable descriptors, locate highlights, and force switch persists.
  const unadaptedList = window.__scrollBoost.discoverUnadapted()
  assert.equal(unadaptedList.length, 1, 'third-party scrollable area must appear in discoverUnadapted()')
  assert.ok(unadaptedList[0].title.zh.includes('模型列表'), 'unadapted title must use readable heading')
  assert.equal(/div\.|tp-item/.test(unadaptedList[0].title.zh + unadaptedList[0].subtitle.zh), false, 'unadapted descriptor must not leak selectors')
  React.__reset()
  const unadaptedCollapsedTree = Panel({})
  const unadaptedToggleBtn = findAll(unadaptedCollapsedTree, (n) => n.type === 'button' && n.props.className === 'sbp-section-head-toggle')[0]
  assert.ok(unadaptedToggleBtn, 'unadapted section header toggle must render')
  unadaptedToggleBtn.props.onClick()
  React.__rerender()
  const unadaptedOpenTree = Panel({})
  const locateBtn = findAll(unadaptedOpenTree, (n) => n.type === 'button' && textOf(n) === '定位')[0]
  assert.ok(locateBtn, 'locate button must appear inside expanded unadapted card')
  locateBtn.props.onClick()
  assert.ok(document.getElementById('dsh-scroll-boost-highlight'), 'clicking locate must show highlight overlay')
  window.__scrollBoost.clearHighlight()
  assert.equal(document.getElementById('dsh-scroll-boost-highlight'), null)

  const forceSwitch = findAll(unadaptedOpenTree, (n) => n.type === 'button' && n.props.role === 'switch' && /强制开启/.test(n.props['aria-label'] || ''))[0]
  assert.ok(forceSwitch, 'force-enable switch must exist for unadapted area')
  forceSwitch.props.onClick()
  await sleep(400)
  assert.ok(bootStorage['dsh-scroll-boost.forced.v1'].includes(unadaptedList[0].key), 'forced key must persist')
  assert.equal(document.querySelectorAll('.tp-item[data-scrollboost-row]').length, 8, 'forcing must mark third-party items')
  assert.equal(document.getElementById('thirdParty').hasAttribute('data-scrollboost-container'), true, 'forcing must hint container')
  window.__scrollBoost.unforce(unadaptedList[0].key)
  assert.equal(document.querySelectorAll('.tp-item[data-scrollboost-row]').length, 0, 'unforcing must clear marks')

  // 9: destroy() cleans up the panel stylesheet too.
  assert.ok(document.getElementById('dsh-scroll-boost-panel-style'), 'panel style exists before cleanup')
  window.__cleanup && window.__cleanup()
  assert.equal(
    document.getElementById('dsh-scroll-boost-panel-style'),
    null,
    'destroy() must remove the panel stylesheet'
  )
  dom.window.close()
  console.log('settings panel test passed — registration, icon, global switches, tabs, switch controls, language, exclude/restore')
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
