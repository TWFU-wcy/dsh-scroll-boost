'use strict'
/**
 * Exclusion test (0.8.0).
 *
 * The plugin finds row lists by shape, and shape cannot tell a transcript from
 * a page of cards whose height depends on their content. When such a page
 * scrolls worse with the plugin than without it, the user needs a way to say
 * "not this page" without uninstalling or disabling everything.
 *
 * This test asserts the escape hatch actually is an escape hatch:
 *
 *   1. `scopes()` lists the containers the plugin is working on;
 *   2. `exclude(key)` removes every mark inside that container, restores its
 *      styles, and drops its compositor hint;
 *   3. a second container on the same page keeps working untouched;
 *   4. the choice survives a restart (it is stored, not in-memory only);
 *   5. `include()` adopts the container again.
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
      ${Array.from({ length: 12 }, (_, i) => `<div class="turn" data-chat-flow-key="c-${i}">turn ${i}</div>`).join('')}
    </div>
  </div>
  <div class="dsham_mainPanel" id="archive" style="overflow-y:auto">
    <div class="dsham_settingsList" id="archiveInner">
      ${Array.from({ length: 16 }, (_, i) => `<div class="dsham_row">session ${i}</div>`).join('')}
    </div>
  </div>
  <div class="unadapted-plugin-scroll" id="unadapted" style="overflow-y:auto">
    <div id="unadaptedInner">
      ${Array.from({ length: 16 }, (_, i) => `<div class="unk-card">card ${i}</div>`).join('')}
    </div>
  </div>
  <div data-trajectory-scroll id="traj" style="overflow-y:auto">
    <table><tbody>
      <tr data-record-index="0"><td>e</td><td>content 0</td></tr>
      <tr data-record-index="1"><td>e</td><td>content 1</td></tr>
    </tbody></table>
  </div>
</body></html>`

function boot(storage) {
  const dom = new JSDOM(HTML, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' })
  const { window } = dom
  const { document } = window
  window.innerHeight = 768

  // localStorage does not exist in jsdom without `url` + storage; use a plain
  // object so a "restart" can be simulated by handing in the same object.
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
      removeItem: (k) => { delete storage[k]; }
    }
  })

  const heights = new WeakMap()
  const setHeight = (el, h) => heights.set(el, h)
  setHeight(document.getElementById('scroller'), 600)
  setHeight(document.getElementById('flow'), 1400)
  for (const t of document.querySelectorAll('.turn')) setHeight(t, 100)
  setHeight(document.getElementById('archive'), 600)
  setHeight(document.getElementById('archiveInner'), 1600)
  for (const c of document.querySelectorAll('.dsham_row')) setHeight(c, 100)
  setHeight(document.getElementById('unadapted'), 600)
  setHeight(document.getElementById('unadaptedInner'), 1600)
  for (const c of document.querySelectorAll('.unk-card')) setHeight(c, 100)
  setHeight(document.getElementById('traj'), 600)

  window.Element.prototype.getBoundingClientRect = function () {
    const h = heights.get(this) || 0
    return { width: h > 0 ? 800 : 0, height: h, top: 0, left: 0, right: h > 0 ? 800 : 0, bottom: h, x: 0, y: 0, toJSON() {} }
  }
  for (const [id, ch, sh] of [['scroller', 600, 1400], ['archive', 600, 1600], ['unadapted', 600, 1600], ['traj', 600, 1200]]) {
    const el = document.getElementById(id)
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: ch })
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: sh })
  }
  window.ResizeObserver = class { constructor() {} observe() {} unobserve() {} disconnect() {} }
  window.__ModuleLoader__ = {
    load({ factory }) {
      // This test is about the engine, not the settings page. A minimal React
      // stand-in keeps the page path quiet so a warning here would mean a real
      // problem instead of the harness being unhelpful.
      window.__x = factory((spec) => {
        if (spec === 'react') {
          return {
            createElement: () => null,
            useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
            useEffect: () => {},
            useRef: (initial) => ({ current: initial })
          }
        }
        throw new Error('no require: ' + spec)
      })
    }
  }
  window.eval(source)
  window.__x.apply({
    slots: { inject(owner, cb) { cb(); return () => {} }, register() { return () => {} } },
    effect(fn) { window.__cleanup = fn() }
  })
  return { dom, window, document }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const storage = {}

  // ---- first run: both pages are optimized -------------------------------
  let { dom, window, document } = boot(storage)
  await sleep(700)

  const chatMarked = () => document.querySelectorAll('[data-chat-flow-key][data-scrollboost-row]').length
  const archiveMarked = () => document.querySelectorAll('.dsham_row[data-scrollboost-row]').length
  const unadaptedMarked = () => document.querySelectorAll('.unk-card[data-scrollboost-row]').length

  assert.ok(chatMarked() >= 10, `conversation rows must be marked (got ${chatMarked()})`)
  assert.equal(archiveMarked(), 16, 'adapted archive-manager list is optimized')
  assert.equal(unadaptedMarked(), 0, 'unadapted third-party plugin cards must not be touched')
  assert.equal(
    document.getElementById('unadapted').hasAttribute('data-scrollboost-container'),
    false,
    'unadapted third-party container must not be hinted'
  )

  // 1. scopes() lists both adapted containers, biggest first, with an accept-able key.
  const scopes = window.__scrollBoost.scopes()
  assert.ok(Array.isArray(scopes))
  assert.ok(scopes.length >= 2, `both scroll containers must be listed (got ${scopes.length})`)
  const archiveScope = scopes.find((s) => s.className.indexOf('dsham_mainPanel') !== -1)
  assert.ok(archiveScope, 'the archive container must be listed by its class signature')
  assert.equal(archiveScope.rows, 16)
  assert.equal(typeof archiveScope.key, 'string')
  assert.ok(archiveScope.key.length > 0)
  assert.equal(archiveScope.excluded, false)

  // 2. exclude() restores that container completely.
  const done = window.__scrollBoost.exclude(archiveScope.key)
  assert.equal(done.ok, true, 'exclude must succeed for a listed key')
  assert.equal(archiveMarked(), 0, 'an excluded container keeps no row marks')
  assert.equal(
    document.getElementById('archive').hasAttribute('data-scrollboost-container'),
    false,
    'an excluded container keeps no compositor hint'
  )
  for (const row of document.querySelectorAll('.dsham_row')) {
    assert.equal(row.style.getPropertyValue('contain-intrinsic-block-size'), '', 'pinned heights are removed')
    assert.equal(row.style.getPropertyValue('contain-intrinsic-size'), '', 'legacy pinned heights are removed')
    assert.equal(row.style.getPropertyValue('--sb-h'), '', 'the height readout is removed')
  }

  // 3. The conversation on the same page is untouched.
  assert.ok(chatMarked() >= 10, 'excluding one page must not stop another')
  assert.equal(
    document.getElementById('scroller').hasAttribute('data-scrollboost-container'),
    true,
    'the conversation port keeps its hint'
  )

  // 4. It survives a restart: the choice is stored, not in-memory.
  assert.ok(storage['dsh-scroll-boost.excluded.v1'], 'the exclusion must be persisted')
  window.__cleanup()
  dom.window.close()

  ;({ dom, window, document } = boot(storage))
  await sleep(700)
  assert.equal(
    document.querySelectorAll('.dsham_row[data-scrollboost-row]').length,
    0,
    'a stored exclusion must still be honoured after a restart'
  )
  assert.ok(
    document.querySelectorAll('[data-chat-flow-key][data-scrollboost-row]').length >= 10,
    'the conversation is still optimized after the restart'
  )

  // 5. include() adopts the container again.
  const restored = window.__scrollBoost.include()
  assert.equal(restored.ok, true, 'include must remove stored exclusions')
  window.__scrollBoost.scanNow()
  await sleep(600)
  assert.equal(
    document.querySelectorAll('.dsham_row[data-scrollboost-row]').length,
    16,
    'the container is adopted again after include()'
  )

  // 6. excludeKind('trajectory') removes the static trajectory CSS rule, and
  //    includeKind('trajectory') restores it.
  const styleText = () => (document.getElementById('dsh-scroll-boost-style') || {}).textContent || ''
  assert.ok(
    styleText().indexOf('[data-trajectory-scroll] tbody tr[data-record-index]') !== -1,
    'trajectory static rule is active by default'
  )
  window.__scrollBoost.excludeKind('trajectory')
  assert.equal(
    styleText().indexOf('[data-trajectory-scroll] tbody tr[data-record-index]'),
    -1,
    'excludeKind("trajectory") must remove the static trajectory rule from the stylesheet'
  )
  assert.equal(
    document.getElementById('traj').hasAttribute('data-scrollboost-container'),
    false,
    'excludeKind("trajectory") must drop its compositor hint'
  )
  window.__scrollBoost.includeKind('trajectory')
  assert.ok(
    styleText().indexOf('[data-trajectory-scroll] tbody tr[data-record-index]') !== -1,
    'includeKind("trajectory") must restore the static trajectory rule'
  )
  await sleep(400)

  // 6b. Per-container exclude() on the trajectory port disables its static rule too.
  const trajScope = window.__scrollBoost.scopes().find((s) => s.surfaces.includes('trajectory'))
  assert.ok(trajScope, 'trajectory port must be listed in scopes()')
  window.__scrollBoost.exclude(trajScope.key)
  assert.equal(
    styleText().indexOf('[data-trajectory-scroll] tbody tr[data-record-index]'),
    -1,
    'excluding the trajectory container must also disable its static CSS rule'
  )
  window.__scrollBoost.include(trajScope.key)
  assert.ok(
    styleText().indexOf('[data-trajectory-scroll] tbody tr[data-record-index]') !== -1,
    'including the trajectory container restores its static CSS rule'
  )

  // 7. excludeKind('conversation-scroll') disables ONLY the compositor hint on
  //    the scroll port without suppressing chat-flow row skipping.
  window.__scrollBoost.excludeKind('conversation-scroll')
  await sleep(400)
  assert.equal(
    document.getElementById('scroller').hasAttribute('data-scrollboost-container'),
    false,
    'excludeKind("conversation-scroll") must remove the compositor hint'
  )
  assert.ok(
    document.querySelectorAll('[data-chat-flow-key][data-scrollboost-row]').length >= 10,
    'excludeKind("conversation-scroll") must not disable chat-flow row skipping'
  )
  window.__scrollBoost.includeKind('conversation-scroll')
  await sleep(400)
  assert.equal(
    document.getElementById('scroller').hasAttribute('data-scrollboost-container'),
    true,
    'includeKind("conversation-scroll") restores the compositor hint'
  )

  // 8. excludeKind('chat-flow') clears chat rows and compact-markdown contain rule,
  //    while leaving the conversation-scroll compositor hint intact.
  window.__scrollBoost.excludeKind('chat-flow')
  await sleep(400)
  assert.equal(
    document.querySelectorAll('[data-chat-flow-key][data-scrollboost-row]').length,
    0,
    'excludeKind("chat-flow") must unmark chat rows'
  )
  assert.equal(
    styleText().indexOf('[data-markdown-variant="compact"]'),
    -1,
    'excludeKind("chat-flow") must omit the compact-markdown contain rule'
  )
  assert.equal(
    document.getElementById('scroller').hasAttribute('data-scrollboost-container'),
    true,
    'excludeKind("chat-flow") must keep conversation-scroll hint intact'
  )
  window.__scrollBoost.includeKind('chat-flow')
  await sleep(400)

  window.__cleanup()
  dom.window.close()
  console.log('exclusion test passed — scope list, per-page opt-out, persistence, restore')
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
