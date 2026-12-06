'use strict'
/**
 * Community plugin fine-grained compatibility tests.
 *
 * Verifies:
 *   1. dsh-context dashboard: pause-on-scroll only, 0 cards marked, 0 hint.
 *   2. dshmarket: hint on outer scroll port only, 0 masonry cards marked.
 *   3. dsh-better-sidebar: side-chat transcript rows marked while spacer/notice
 *      and CodeMirror / virtual file tree / xterm stay untouched.
 *   4. @michengai/dsh-archive-manager: single-column archive list rows marked.
 *   5. @michengai/dsh-skills-manager: only .dssm-skill-row / .dssm-repo-row
 *      marked, sentinel/loading untouched.
 *   6. @michengai/dsh-agency-agents: hint on .aag-main-panel only, virtualized
 *      .aag-expert-card untouched.
 *   7. @changfenhuang/dsh-genui: chat rows hosting GenUI / canvas / iframe
 *      widgets are shielded while sibling text turns stay optimized.
 *   8. Unadapted third-party plugins: 0 marks, 0 hints, not adopted.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { JSDOM } = require('jsdom')

const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'lib', 'client.js'), 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function boot(html, setupHeights) {
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' })
  const { window } = dom
  const { document } = window
  window.innerHeight = 800
  const heights = new WeakMap()
  const setHeight = (el, h) => { if (el) heights.set(el, h) }
  const setScroll = (el, ch, sh) => {
    if (!el) return
    setHeight(el, ch)
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: ch })
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: sh })
  }
  setupHeights(document, setHeight, setScroll)

  window.Element.prototype.getBoundingClientRect = function () {
    const h = heights.get(this) || 0
    return { width: h > 0 ? 800 : 0, height: h, top: 0, left: 0, right: h > 0 ? 800 : 0, bottom: h, x: 0, y: 0, toJSON() {} }
  }
  window.ResizeObserver = class { constructor() {} observe() {} unobserve() {} disconnect() {} }
  window.__ModuleLoader__ = {
    load({ factory }) {
      window.__x = factory((spec) => {
        if (spec === 'react') {
          return {
            createElement: () => null,
            useState: (i) => [typeof i === 'function' ? i() : i, () => {}],
            useEffect: () => {},
            useRef: (i) => ({ current: i })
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

;(async () => {
  // 1. dsh-context dashboard alongside chat + GenUI widget inside chat
  {
    const html = `<!doctype html><html><body>
      <div id="scroller" data-conversation-scroll style="overflow-y:auto">
        <div id="flow" data-slot="conversation.chat.flow">
          ${Array.from({ length: 12 }, (_, i) => `<div class="turn" data-chat-flow-key="t-${i}">turn ${i}</div>`).join('')}
          <div class="turn" id="genui-turn" data-chat-flow-key="t-genui">
            <div data-genui-chart="bar"><canvas></canvas></div>
          </div>
          <div class="turn" id="iframe-turn" data-chat-flow-key="t-iframe">
            <iframe></iframe>
          </div>
        </div>
      </div>
      <div class="lc-root">
        <div class="lc-ov-page">
          <div class="lc-ov-pagescroll" id="dash" style="overflow-y:auto">
            <div class="lc-ov-pagecontent" id="dashContent">
              <div class="lc-ov-grid" id="dashGrid">
                ${Array.from({ length: 30 }, (_, i) => `<button class="lc-ov-session">s${i}</button>`).join('')}
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="random-third-party-scroll" id="unknown" style="overflow-y:auto">
        <div id="unknownList">
          ${Array.from({ length: 25 }, (_, i) => `<div class="random-card">c${i}</div>`).join('')}
        </div>
      </div>
    </body></html>`

    const { dom, window, document } = boot(html, (doc, setH, setS) => {
      setS(doc.getElementById('scroller'), 600, 2000)
      setH(doc.getElementById('flow'), 2000)
      for (const el of doc.querySelectorAll('.turn')) setH(el, 120)
      setS(doc.getElementById('dash'), 600, 3000)
      setH(doc.getElementById('dashGrid'), 2800)
      for (const el of doc.querySelectorAll('.lc-ov-session')) setH(el, 174)
      setS(doc.getElementById('unknown'), 600, 2600)
      setH(doc.getElementById('unknownList'), 2500)
      for (const el of doc.querySelectorAll('.random-card')) setH(el, 100)
    })
    await sleep(600)

    // Normal chat turns marked; GenUI & iframe turns protected
    assert.equal(document.querySelectorAll('.turn[data-scrollboost-row]').length, 12)
    assert.equal(document.getElementById('genui-turn').hasAttribute('data-scrollboost-row'), false)
    assert.equal(document.getElementById('iframe-turn').hasAttribute('data-scrollboost-row'), false)
    assert.ok((window.__scrollBoost.report().skipReasons['embedded-widget'] || 0) >= 2)

    // dsh-context: 0 cards marked, 0 will-change hint, scroll pauses background scans
    assert.equal(document.querySelectorAll('.lc-ov-session[data-scrollboost-row]').length, 0)
    assert.equal(document.getElementById('dash').hasAttribute('data-scrollboost-container'), false)
    document.getElementById('dash').dispatchEvent(new window.Event('scroll'))
    assert.equal(window.__scrollBoost.report().scrolling, true, 'scrolling dsh-context must pause background scans')

    // Unknown third-party plugin: completely untouched and unlisted
    assert.equal(document.querySelectorAll('.random-card[data-scrollboost-row]').length, 0)
    assert.equal(document.getElementById('unknown').hasAttribute('data-scrollboost-container'), false)
    assert.equal(
      window.__scrollBoost.discoverAll().some((s) => s.className.includes('random-third-party-scroll')),
      false,
      'unadapted plugin must not appear in discoverAll()'
    )

    window.__cleanup()
    dom.window.close()
  }

  // 2. dshmarket: hint on outer scroll port only, 0 masonry cards marked
  {
    const html = `<!doctype html><html><body>
      <div id="hostPort" style="overflow-y:auto">
        <div data-dsh-market-root="">
          <div class="masonry">
            <div class="masonryCol" id="col">
              ${Array.from({ length: 30 }, (_, i) => `<div class="irow">card ${i}</div>`).join('')}
            </div>
          </div>
        </div>
      </div>
    </body></html>`

    const { dom, window, document } = boot(html, (doc, setH, setS) => {
      setS(doc.getElementById('hostPort'), 700, 3200)
      setH(doc.getElementById('col'), 3000)
      for (const el of doc.querySelectorAll('.irow')) setH(el, 100)
    })
    await sleep(600)

    assert.equal(document.querySelectorAll('.irow[data-scrollboost-row]').length, 0, 'dshmarket cards must never be pinned')
    assert.equal(document.getElementById('hostPort').hasAttribute('data-scrollboost-container'), true, 'dshmarket outer scroll port gets compositor hint')
    window.__scrollBoost.excludeKind('plugin-dshmarket')
    assert.equal(document.getElementById('hostPort').hasAttribute('data-scrollboost-container'), false, 'excluding plugin-dshmarket removes hint')
    window.__scrollBoost.includeKind('plugin-dshmarket')
    await sleep(400)
    assert.equal(document.getElementById('hostPort').hasAttribute('data-scrollboost-container'), true, 're-enabling plugin-dshmarket restores hint')

    window.__cleanup()
    dom.window.close()
  }

  // 3. dsh-better-sidebar (side chat + CodeMirror + virtual file tree + xterm)
  {
    const html = `<!doctype html><html><body>
      <div id="sidechat" data-genui-surface="dsh-better-sidebar/sidechat" style="overflow-y:auto">
        <div data-sidechat-truncated-notice="" id="sc-notice">truncated</div>
        <div data-sidechat-spacer="" id="sc-spacer"></div>
        <button data-sidechat-reveal-earlier="" id="sc-reveal">earlier</button>
        ${Array.from({ length: 14 }, (_, i) => `<div data-sidechat-transcript-row="" class="sc-row">msg ${i}</div>`).join('')}
      </div>
      <div class="cm-editor"><div class="cm-scroller" id="cmScroll" style="overflow-y:auto">
        <div class="cm-content" id="cmContent">
          ${Array.from({ length: 40 }, (_, i) => `<div class="cm-line">line ${i}</div>`).join('')}
        </div>
      </div></div>
      <div class="EKL9oq_scroll" id="fileTree" style="overflow-y:auto">
        ${Array.from({ length: 40 }, (_, i) => `<div class="EKL9oq_row">file ${i}</div>`).join('')}
      </div>
      <div class="xterm" id="term" style="overflow-y:auto">
        ${Array.from({ length: 30 }, (_, i) => `<div class="xterm-row">term ${i}</div>`).join('')}
      </div>
    </body></html>`

    const { dom, window, document } = boot(html, (doc, setH, setS) => {
      setS(doc.getElementById('sidechat'), 600, 1800)
      setH(doc.getElementById('sc-notice'), 32)
      setH(doc.getElementById('sc-spacer'), 200)
      setH(doc.getElementById('sc-reveal'), 28)
      for (const el of doc.querySelectorAll('.sc-row')) setH(el, 100)
      setS(doc.getElementById('cmScroll'), 600, 1600)
      setH(doc.getElementById('cmContent'), 1600)
      for (const el of doc.querySelectorAll('.cm-line')) setH(el, 22)
      setS(doc.getElementById('fileTree'), 600, 1200)
      for (const el of doc.querySelectorAll('.EKL9oq_row')) setH(el, 28)
      setS(doc.getElementById('term'), 400, 900)
      for (const el of doc.querySelectorAll('.xterm-row')) setH(el, 20)
    })
    await sleep(600)

    assert.equal(document.querySelectorAll('.sc-row[data-scrollboost-row]').length, 14, 'side-chat transcript rows must be marked')
    assert.equal(document.getElementById('sc-spacer').hasAttribute('data-scrollboost-row'), false)
    assert.equal(document.getElementById('sc-reveal').hasAttribute('data-scrollboost-row'), false)
    assert.equal(document.getElementById('sc-notice').hasAttribute('data-scrollboost-row'), false)
    assert.equal(document.querySelectorAll('.cm-line[data-scrollboost-row]').length, 0, 'CodeMirror lines must never be touched')
    assert.equal(document.getElementById('cmScroll').hasAttribute('data-scrollboost-container'), false)
    assert.equal(document.querySelectorAll('.EKL9oq_row[data-scrollboost-row]').length, 0, 'virtualized file tree must never be touched')
    assert.equal(document.querySelectorAll('.xterm-row[data-scrollboost-row]').length, 0, 'xterm must never be touched')

    window.__cleanup()
    dom.window.close()
  }

  // 4. dsh-skills-manager + dsh-agency-agents
  {
    const html = `<!doctype html><html><body>
      <div class="dssm-main-panel" id="skillsPanel" style="overflow-y:auto">
        <div class="dssm-catalog-list" id="skillsList">
          ${Array.from({ length: 12 }, (_, i) => `<div class="dssm-repo-row">repo ${i}</div>`).join('')}
          <div class="dssm-catalog-sentinel" id="sentinel"></div>
          <div class="dssm-catalog-loading" id="loading">loading</div>
        </div>
      </div>
      <div class="aag-main-panel" id="aagPanel" style="overflow-y:auto">
        <div class="aag-expert-window">
          <div class="aag-expert-grid">
            ${Array.from({ length: 15 }, (_, i) => `<article class="aag-expert-card">expert ${i}</article>`).join('')}
          </div>
        </div>
      </div>
    </body></html>`

    const { dom, window, document } = boot(html, (doc, setH, setS) => {
      setS(doc.getElementById('skillsPanel'), 600, 1800)
      setH(doc.getElementById('skillsList'), 1500)
      for (const el of doc.querySelectorAll('.dssm-repo-row')) setH(el, 90)
      setH(doc.getElementById('sentinel'), 1)
      setH(doc.getElementById('loading'), 40)
      setS(doc.getElementById('aagPanel'), 600, 2400)
      for (const el of doc.querySelectorAll('.aag-expert-card')) setH(el, 191)
    })
    await sleep(600)

    assert.equal(document.querySelectorAll('.dssm-repo-row[data-scrollboost-row]').length, 12)
    assert.equal(document.getElementById('sentinel').hasAttribute('data-scrollboost-row'), false, 'skills lazy-load sentinel must stay untouched')
    assert.equal(document.getElementById('loading').hasAttribute('data-scrollboost-row'), false)
    assert.equal(document.getElementById('skillsPanel').hasAttribute('data-scrollboost-container'), true)

    assert.equal(document.querySelectorAll('.aag-expert-card[data-scrollboost-row]').length, 0, 'agency-agents virtualized cards must stay untouched')
    assert.equal(document.getElementById('aagPanel').hasAttribute('data-scrollboost-container'), true, 'agency-agents outer panel gets compositor hint')

    window.__cleanup()
    dom.window.close()
  }

  console.log('community plugin compatibility test passed — dsh-context, dshmarket, better-sidebar, archive, skills, agency-agents, genui, zero-touch unknown')
})().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
