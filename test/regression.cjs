'use strict'
/**
 * Regression test: surfaces, guards and height truth.
 *
 * 0.2.x only ever found rows by walking the DOM for a "list that looks
 * scrollable". DSH renders the chat transcript into a slot whose own box is
 * `display: contents`, so that walk never saw the transcript and the chat
 * page stayed unoptimized. 0.3.0 started addressing the DSH surfaces directly:
 *
 *   - `chat-flow`   rows   - `[data-slot="conversation.chat.flow"]` children
 *   - `conversation-scroll` hint - the scroll port
 *   - `trajectory`  static - rows are rebuilt every frame, so the surface is
 *                     covered by a static stylesheet rule instead of an
 *                     attribute the re-render would wipe
 *
 * The test builds that exact DOM shape and asserts the plugin does the right
 * thing with it, including the cases where it must stay out of the way.
 */

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { JSDOM } = require('jsdom')

const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'lib', 'client.js'), 'utf8')

const chatRows = Array.from({ length: 12 }, (_, i) => {
  // The inline style stands in for DSH's stylesheet: jsdom resolves inline
  // styles through getComputedStyle, which is what the guard reads.
  const sticky = i === 4
    ? '<div class="banner" data-code-block-banner style="position: sticky; top: 0">sticky banner</div>'
    : ''
  const motion = i === 7 ? ' data-chat-motion="collapse"' : ''
  return `<div class="turn" data-chat-flow-key="node-${i}"${motion}>
    <div class="body">turn ${i}</div>${sticky}
  </div>`
}).join('')

// A long expanded reasoning body: one Markdown subtree whose direct block
// children are the chunkable units. `data-markdown-variant="compact"` is the
// hook DSH itself emits for reasoning content only.
const chunkChildren = Array.from({ length: 8 }, (_, i) => `<p>paragraph ${i}</p>`).join('')

// An expanded process group: each step is one flow item, and the step boxes are
// the coarse units the chunker should pin (not the Markdown blocks inside them).
const ptcSteps = Array.from({ length: 6 }, (_, i) => `<div class="step" data-chat-flow-key="step-${i}">
      <div class="VJlF5q_root" data-state="ok" data-expanded>
        <div class="VJlF5q_thinkBody"><div data-markdown-variant="compact">
          <p>step ${i} paragraph 0</p><p>step ${i} paragraph 1</p>
        </div></div>
      </div>
    </div>`).join('')

const dom = new JSDOM(
  `<!doctype html><html><head></head><body>
    <div id="column" data-conversation-content data-conversation-region="chat">
      <div data-conversation-scroll id="scroller">
        <div id="chatColumn" data-chat-flow="">
          <div data-slot="conversation.chat.flow" id="flow">${chatRows}</div>
        </div>
      </div>
    </div>
    <div data-trajectory-scroll id="traj">
      <table><tbody>
        <tr data-trajectory-row-key="r0"><td>trajectory row 0</td></tr>
        <tr data-trajectory-row-key="r1"><td>trajectory row 1</td></tr>
      </tbody></table>
    </div>
    <div id="think" data-variant="think" data-state="ok" data-expanded>
      <div data-markdown-variant="compact" id="thinkBody">${chunkChildren}</div>
    </div>
    <div id="streaming" data-variant="think" data-state="running">
      <div data-markdown-variant="compact" id="streamBody">${chunkChildren}</div>
    </div>
    <div id="forgeReview" class="forge-activity">
      <div data-markdown-variant="compact" id="forgeCompact">${chunkChildren}</div>
    </div>
    <div id="ptc" data-step-process data-group-expanded-mode>
      <div data-step-process-body>
        <div data-step-process-content data-chat-flow id="ptcContent">${ptcSteps}</div>
      </div>
    </div>
  </body></html>`,
  { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' }
)

const { window } = dom
const { document } = window
window.innerHeight = 768

// jsdom has no layout engine, so the plugin's height reads are stubbed here.
const heights = new WeakMap()
const setHeight = (el, height) => heights.set(el, height)

setHeight(document.getElementById('column'), 900)
setHeight(document.getElementById('scroller'), 600)
setHeight(document.getElementById('chatColumn'), 1400)
setHeight(document.getElementById('flow'), 1400)
setHeight(document.getElementById('traj'), 600)
for (const row of document.querySelectorAll('.turn')) setHeight(row, 100)

// The reasoning bodies are taller than the viewport, which is what makes them
// worth chunking; each block child is a real box.
const thinkBody = document.getElementById('thinkBody')
const streamBody = document.getElementById('streamBody')
const forgeCompact = document.getElementById('forgeCompact')
setHeight(thinkBody, 4000)
setHeight(streamBody, 4000)
setHeight(forgeCompact, 4000)
for (const body of [thinkBody, streamBody, forgeCompact]) {
  for (const child of body.children) setHeight(child, 500)
}

// The process group is much taller than the viewport; each step is 900px.
const ptcContent = document.getElementById('ptcContent')
setHeight(document.getElementById('ptc'), 5400)
setHeight(ptcContent, 5400)
for (const step of ptcContent.children) setHeight(step, 900)

window.Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
  const height = heights.get(this) || 0
  const width = height > 0 ? 800 : 0
  return {
    width, height, top: 0, left: 0, right: width, bottom: height,
    x: 0, y: 0, toJSON() {}
  }
}

const scroller = document.getElementById('scroller')
Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 600 })
Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1400 })

// jsdom has no ResizeObserver. The plugin uses it to keep a pinned height in
// step with the real box, and the fix under test is that it answers from the
// observer entry instead of forcing layout. Install a controllable stand-in
// so a resize can be delivered exactly the way a browser delivers one.
let resizeCallback = null
const observedSet = new Set()
let unobserveCalls = 0
window.ResizeObserver = class {
  constructor(cb) { resizeCallback = cb }
  observe(el) { observedSet.add(el) }
  unobserve(el) { observedSet.delete(el); unobserveCalls++ }
  disconnect() { observedSet.clear() }
}

// Deliver one resize the way a browser does: the entry carries contentRect,
// and reading getBoundingClientRect from inside the callback would be a
// forced layout. Any rect read during delivery is recorded as a violation.
let rectReadsDuringDispatch = 0
function dispatchResize(el, contentHeight) {
  if (!resizeCallback) return
  const realRect = window.Element.prototype.getBoundingClientRect
  window.Element.prototype.getBoundingClientRect = function () {
    rectReadsDuringDispatch++
    return realRect.apply(this, arguments)
  }
  try {
    resizeCallback([{ target: el, contentRect: { height: contentHeight, width: 800 } }], {})
  } finally {
    window.Element.prototype.getBoundingClientRect = realRect
  }
}

window.__ModuleLoader__ = {
  load({ id, factory }) {
    assert.equal(id, 'dsh-scroll-boost')
    // A minimal React stand-in keeps the settings-page path quiet: this test is
    // about surfaces and guards, and a warning from here would mask a real one.
    window.__testExports = factory((spec) => {
      if (spec === 'react') {
        return {
          createElement: () => null,
          useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
          useEffect: () => {},
          useRef: (initial) => ({ current: initial })
        }
      }
      throw new Error('unexpected require: ' + spec)
    })
  }
}

window.eval(source)
const plugin = window.__testExports
assert.equal(typeof plugin.apply, 'function')

let cleanup = null
plugin.apply({
  slots: {
    inject(owner, cb) { cb(); return () => {} },
    register() { return () => {} }
  },
  effect(fn) { cleanup = fn() }
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

;(async () => {
  await sleep(500)

  const report = window.__scrollBoost.report()
  const surfaces = new Map(report.surfaces.map((s) => [s.id, s]))

  // 1. The chat transcript is recognized as a surface - this is the case that
  //    0.2.x could not see at all.
  assert.ok(surfaces.has('chat-flow'), 'the chat flow surface must be discovered')
  assert.equal(surfaces.get('chat-flow').kind, 'rows')
  assert.equal(surfaces.get('chat-flow').rows, 12, 'every chat row belongs to the surface')

  // 2. Rows are marked, and the scroll port is hinted instead of marked.
  const turns = Array.from(document.querySelectorAll('.turn'))
  const marked = turns.filter((t) => t.hasAttribute('data-scrollboost-row'))
  assert.ok(marked.length >= 10, `chat rows must be marked (got ${marked.length})`)
  assert.equal(scroller.hasAttribute('data-scrollboost-container'), true, 'the scroll port must be hinted')
  assert.equal(document.getElementById('flow').hasAttribute('data-scrollboost-row'), false)

  // 3. A row containing a sticky banner is marked like any other: containment
  //    only applies while the row is skipped, and a skipped row is off screen,
  //    so the banner is never clipped. (Verified against a real browser: the
  //    placeholder height is what matters, not the sticky descendant.)
  const bannerRow = document.querySelector('.turn:has(.banner)')
  assert.ok(bannerRow, 'the fixture must contain a sticky banner row')
  assert.equal(bannerRow.hasAttribute('data-scrollboost-row'), true, 'a row with a sticky descendant is marked')

  // 3b. When a marked row changes height (a reasoning block expands), the
  //     placeholder is refreshed while the row is still on screen.
  const expandedRow = turns[0]
  setHeight(expandedRow, 240)
  expandedRow.querySelector('.body').setAttribute('data-expanded', '')
  await sleep(80)
  assert.equal(expandedRow.style.getPropertyValue('--sb-h'), '240px', 'an expanded row must re-measure its height')
  assert.equal(
    expandedRow.style.getPropertyValue('contain-intrinsic-block-size'),
    'auto 240px',
    'the placeholder must lock block-size only, not width'
  )
  assert.equal(
    expandedRow.style.getPropertyValue('contain-intrinsic-size'),
    '',
    'must not set contain-intrinsic-size shorthand (which locks inline width)'
  )

  // 3d. A resize must be answered from the observer entry, not by measuring.
  //     Reading geometry inside the callback is a forced synchronous layout,
  //     and a width drag delivers one entry per observed row in the same
  //     frame - so this is the difference between a smooth drag and a stutter.
  rectReadsDuringDispatch = 0
  dispatchResize(expandedRow, 260)
  assert.equal(
    rectReadsDuringDispatch,
    0,
    'a resize entry must be answered without reading layout'
  )
  assert.equal(
    expandedRow.style.getPropertyValue('--sb-h'),
    '260px',
    'the entry contentRect is the new pinned height'
  )
  assert.equal(
    expandedRow.style.getPropertyValue('contain-intrinsic-block-size'),
    'auto 260px',
    'the literal placeholder must follow the entry'
  )
  // The same entry delivered twice must not rewrite the placeholder.
  const pinnedBefore = expandedRow.style.getPropertyValue('contain-intrinsic-block-size')
  dispatchResize(expandedRow, 260)
  assert.equal(
    expandedRow.style.getPropertyValue('contain-intrinsic-block-size'),
    pinnedBefore,
    'an unchanged resize writes nothing'
  )

  // 4. A row that is mid-animation is left alone too.
  const motionRow = turns.find((t) => t.getAttribute('data-chat-motion') === 'collapse')
  assert.ok(motionRow)
  assert.equal(motionRow.hasAttribute('data-scrollboost-row'), false, 'a collapsing row must be skipped')

  // 5. The trajectory surface rebuilds its rows every frame, so no row may
  //    carry an attribute - it would be gone before the frame paints. The
  //    optimization ships as a static stylesheet rule instead.
  const trajRows = Array.from(document.querySelectorAll('#traj tr'))
  assert.equal(trajRows.length, 2)
  for (const row of trajRows) {
    assert.equal(row.hasAttribute('data-scrollboost-row'), false, 'trajectory rows must not carry an attribute')
  }
  assert.ok(surfaces.has('trajectory'), 'the trajectory surface must be recognized')
  assert.equal(surfaces.get('trajectory').kind, 'static')

  const style = document.getElementById('dsh-scroll-boost-style')
  assert.ok(style, 'the plugin must inject its stylesheet')
  const css = style.textContent
  assert.ok(
    css.indexOf('contain-intrinsic-block-size:') !== -1 && css.indexOf('contain-intrinsic-size:') === -1,
    'stylesheet must use contain-intrinsic-block-size instead of contain-intrinsic-size'
  )
  assert.ok(
    css.indexOf('[data-trajectory-scroll] tbody tr[data-record-index]') !== -1,
    'the static trajectory rule must be shipped'
  )
  // The content cell is the only safe target: the event cell paints rails and
  // a boundary control that overflow their box, and turn-start rows paint a
  // separator above their own top edge.
  assert.ok(css.indexOf('> td:last-child') !== -1, 'only the content cell may be skipped')
  for (const excluded of ['data-turn-start', 'data-terminal-request-boundary', 'data-request-only', 'data-collapsed-summary']) {
    assert.ok(css.indexOf(':not([' + excluded + '])') !== -1, `${excluded} rows must be excluded`)
  }

  // 6. The height written to --sb-h is the real content box height.
  const first = marked.find((row) => row !== expandedRow)
  assert.equal(first.style.getPropertyValue('--sb-h'), '100px')

  // 6b. A long expanded process group is chunked step by step: every step gets
  //     the skipping attribute and a literal pinned height. Pinning per step is
  //     far cheaper than per Markdown block, and the placeholder must carry the
  //     measured height or the scrollbar drifts as the user scrolls.
  const ptcStepsEls = Array.from(document.getElementById('ptcContent').children)
  assert.equal(ptcStepsEls.length, 6)
  for (const step of ptcStepsEls) {
    assert.equal(step.hasAttribute('data-scrollboost-chunk'), true, 'every step of the group is chunked')
    assert.equal(
      step.style.getPropertyValue('contain-intrinsic-block-size'),
      'auto 900px',
      'the pinned height is the measured one, as a literal'
    )
  }
  // The Markdown blocks inside the group must stay untouched: the outer step
  // box already covers them.
  for (const md of document.querySelectorAll('#ptcContent [data-markdown-variant="compact"] > *')) {
    assert.equal(md.hasAttribute('data-scrollboost-chunk'), false, 'inner blocks are covered by the step box')
  }
  assert.ok(report.chunks >= 6, `report must count the chunks (got ${report.chunks})`)
  assert.ok(report.chunkRoots >= 1, 'report must count the chunk roots')

  // 6b2. A long reasoning body outside a process group is still chunked, block
  //      by block - that is the only coarse box available there.
  const chunks = Array.from(thinkBody.children)
  assert.equal(chunks.length, 8)
  for (const chunk of chunks) {
    assert.equal(chunk.hasAttribute('data-scrollboost-chunk'), true, 'every block child is chunked')
    assert.equal(
      chunk.style.getPropertyValue('contain-intrinsic-block-size'),
      'auto 500px',
      'the pinned height is the measured one, as a literal'
    )
  }

  // 6b2b. Non-chat compact markdown (e.g. Forge review / Stats / Trajectory) must
  //       never be chunked or styled with contain: layout.
  for (const kid of forgeCompact.children) {
    assert.equal(kid.hasAttribute('data-scrollboost-chunk'), false, 'non-chat compact markdown must stay untouched')
  }

  // 6b2c. hidden="until-found" elements must never keep chunk marks/pins.
  const hiddenPara = document.createElement('p')
  hiddenPara.setAttribute('hidden', 'until-found')
  hiddenPara.textContent = 'hidden until found'
  setHeight(hiddenPara, 500)
  thinkBody.appendChild(hiddenPara)
  await sleep(300)
  assert.equal(hiddenPara.hasAttribute('data-scrollboost-chunk'), false, 'hidden="until-found" child must not be chunked')
  const chunkToHide = chunks[1]
  chunkToHide.setAttribute('hidden', 'until-found')
  await sleep(100)
  assert.equal(chunkToHide.hasAttribute('data-scrollboost-chunk'), false, 'setting hidden="until-found" must clear chunk mark')
  assert.equal(chunkToHide.style.getPropertyValue('contain-intrinsic-block-size'), '', 'setting hidden="until-found" must clear pinned height')
  chunkToHide.removeAttribute('hidden')

  // 6b3. A process group keeps growing while the turn runs: each step settles
  //      one at a time. A settled step appended later must be pinned too, or
  //      the group would keep one unpinned step for the rest of the session.
  const lateStep = document.createElement('div')
  lateStep.className = 'step'
  lateStep.setAttribute('data-chat-flow-key', 'step-late')
  const lateRoot = document.createElement('div')
  lateRoot.className = 'VJlF5q_root'
  lateRoot.setAttribute('data-state', 'running')
  lateRoot.setAttribute('data-expanded', '')
  const lateBody = document.createElement('div')
  lateBody.className = 'VJlF5q_thinkBody'
  const lateMd = document.createElement('div')
  lateMd.setAttribute('data-markdown-variant', 'compact')
  lateMd.innerHTML = chunkChildren
  lateBody.appendChild(lateMd)
  lateRoot.appendChild(lateBody)
  lateStep.appendChild(lateRoot)
  document.getElementById('ptcContent').appendChild(lateStep)
  setHeight(lateStep, 700)
  await sleep(300)
  assert.equal(
    lateStep.hasAttribute('data-scrollboost-chunk'),
    false,
    'a step that is still streaming must not be pinned'
  )
  lateRoot.setAttribute('data-state', 'ok')
  await sleep(600)
  assert.equal(
    lateStep.hasAttribute('data-scrollboost-chunk'),
    true,
    'a step that settles later must be pinned without a full re-scan'
  )
  assert.equal(
    lateStep.style.getPropertyValue('contain-intrinsic-block-size'),
    'auto 700px',
    'the late step is pinned to its own measured height'
  )

  // 6c. A body that is still streaming must not be pinned at all. Pinning
  //     every settled block above the live one looks tempting, but each new
  //     token then tears down and rebuilds the containment of every skipped
  //     box: measured 2.4x slower than leaving the body alone. The protection
  //     while a body streams is `contain: layout` from the stylesheet, which
  //     costs nothing per token.
  const streamKids = Array.from(streamBody.children)
  for (const kid of streamKids) {
    assert.equal(
      kid.hasAttribute('data-scrollboost-chunk'),
      false,
      'a body that is still streaming must not be pinned'
    )
  }
  const styleText = document.getElementById('dsh-scroll-boost-style').textContent
  assert.ok(
    styleText.indexOf('[data-markdown-variant="compact"]') >= 0,
    'the streaming body must be covered by a static contain rule'
  )
  assert.ok(
    /\[data-markdown-variant="compact"\]\s*\{\s*contain:\s*layout;/.test(styleText),
    'the static rule must use contain: layout'
  )

  // 6d. When the stream finishes, data-state flips to "ok" without any node
  //     being added. That transition has to schedule a pass on its own, and
  //     the previously live block must then be pinned too.
  document.getElementById('streaming').setAttribute('data-state', 'ok')
  await sleep(600)
  const streamChunks = Array.from(streamBody.children)
  assert.ok(
    streamChunks.every((chunk) => chunk.hasAttribute('data-scrollboost-chunk')),
    'a settled body must be chunked after the stream ends'
  )

  // 6e. The compositor hint is opt-out: it is the only change the plugin makes
  //     that is visible in a screenshot (grayscale instead of LCD text), so a
  //     user who needs a byte-identical frame can turn it off.
  assert.equal(window.__scrollBoost.report().pixelSafe, false)
  assert.equal(scroller.hasAttribute('data-scrollboost-container'), true)
  window.__scrollBoost.setPixelSafe(true)
  assert.equal(scroller.hasAttribute('data-scrollboost-container'), false, 'pixel-safe mode must drop the hint')
  assert.equal(window.__scrollBoost.report().hinted, 0)
  window.__scrollBoost.setPixelSafe(false)
  assert.equal(scroller.hasAttribute('data-scrollboost-container'), true, 'turning it back on restores the hint')

  // 6f. A surface whose element left the document must not stay in the map:
  //     otherwise switching views pins a detached subtree and inflates the
  //     counters that report() shows.
  const orphan = document.createElement('div')
  orphan.setAttribute('data-summary-scroll-region', '')
  document.body.appendChild(orphan)
  await sleep(400)
  const withOrphan = window.__scrollBoost.report()
  assert.equal(withOrphan.surfaces.some((s) => s.id === 'summary-region'), true)
  orphan.remove()
  await sleep(400)
  const withoutOrphan = window.__scrollBoost.report()
  assert.equal(
    withoutOrphan.surfaces.some((s) => s.id === 'summary-region'),
    false,
    'a surface that left the document must be pruned'
  )

  // 7. Heights survive a restart of the plugin: the second pass reuses the
  //    remembered height instead of measuring again.
  window.__scrollBoost.disable()
  const afterDisable = window.__scrollBoost.report()
  assert.equal(afterDisable.marked, 0)
  window.__scrollBoost.enable()
  await sleep(500)
  const second = window.__scrollBoost.report()
  assert.ok(second.cachedRows > 0, 'the second pass must reuse remembered heights')
  assert.equal(
    document.querySelectorAll('[data-scrollboost-row]').length >= 10,
    true
  )

  // 7b. Chunks are observed by ResizeObserver too, and respond without rect reads.
  const firstChunk = thinkBody.children[0]
  assert.equal(observedSet.has(firstChunk), true, 'a pinned chunk must be observed by ResizeObserver')
  rectReadsDuringDispatch = 0
  dispatchResize(firstChunk, 540)
  assert.equal(rectReadsDuringDispatch, 0, 'chunk resize must not force layout')
  assert.equal(
    firstChunk.style.getPropertyValue('contain-intrinsic-block-size'),
    'auto 540px',
    'chunk placeholder must follow ResizeObserver contentRect'
  )

  // 7c. Detached rows are pruned and unobserved so MAX_OBSERVED_ROWS (200)
  //     cannot permanently fill up across conversation switches.
  const flow = document.getElementById('flow')
  const batchOne = []
  for (let i = 0; i < 205; i++) {
    const el = document.createElement('div')
    el.className = 'turn ephemeral'
    el.setAttribute('data-chat-flow-key', 'ephemeral-' + i)
    setHeight(el, 100)
    flow.appendChild(el)
    batchOne.push(el)
  }
  window.__scrollBoost.scanNow()
  await sleep(600)
  for (const el of batchOne) el.remove()

  const freshRow = document.createElement('div')
  freshRow.className = 'turn'
  freshRow.setAttribute('data-chat-flow-key', 'fresh-after-switch')
  setHeight(freshRow, 120)
  flow.appendChild(freshRow)
  const unobserveBefore = unobserveCalls
  window.__scrollBoost.scanNow()
  await sleep(600)
  assert.equal(freshRow.hasAttribute('data-scrollboost-row'), true, 'new row after switch must be marked')
  assert.ok(unobserveCalls > unobserveBefore, 'detached rows must be unobserved when pruned')
  assert.equal(observedSet.has(freshRow), true, 'new row must be observed after stale rows are pruned')

  // 7d. Chat column width change (DSH 0.3.0 width drag / right sidebar) clears
  //     row marks and re-measures at the new width instead of reusing stale heights.
  const col = document.getElementById('chatColumn')
  const widthRow = turns[1]
  setHeight(widthRow, 100)
  if (resizeCallback) {
    resizeCallback([{ target: col, contentRect: { width: 800, height: 1400 } }], {})
    setHeight(widthRow, 165)
    resizeCallback([{ target: col, contentRect: { width: 620, height: 1400 } }], {})
    assert.equal(widthRow.hasAttribute('data-scrollboost-row'), false, 'chat width change must immediately unmark rows')
    await sleep(600)
    assert.equal(widthRow.hasAttribute('data-scrollboost-row'), true, 'chat row must re-mark after width settle')
    assert.equal(widthRow.style.getPropertyValue('--sb-h'), '165px', 'chat row must re-measure height at the new width')
  }

  // 7e. DSH 0.3.0+ natively virtualized Trajectory (with [data-virtual-spacer])
  //     yields static cell skipping automatically while keeping scroll-port hint.
  const trajTbody = document.querySelector('#traj tbody')
  const spacerTr = document.createElement('tr')
  spacerTr.setAttribute('data-virtual-spacer', 'top')
  spacerTr.innerHTML = '<td></td>'
  trajTbody.prepend(spacerTr)
  await sleep(100)
  const trajYieldCss = document.getElementById('dsh-scroll-boost-style').textContent
  assert.equal(
    trajYieldCss.indexOf('[data-trajectory-scroll] tbody tr[data-record-index]'),
    -1,
    'virtualized trajectory table must drop static cell skipping rule'
  )
  assert.equal(
    document.getElementById('traj').hasAttribute('data-scrollboost-container'),
    true,
    'virtualized trajectory scroll port keeps its compositor hint'
  )

  assert.equal(typeof cleanup, 'function')
  cleanup()
  assert.equal(window.__scrollBoost, undefined)
  assert.equal(document.querySelectorAll('[data-scrollboost-row]').length, 0)

  console.log('regression test passed — surfaces, guards and height truth')
  dom.window.close()
})().catch((error) => {
  console.error(error)
  dom.window.close()
  process.exitCode = 1
})
