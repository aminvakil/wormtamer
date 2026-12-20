export const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">
  <title>Review activity · Wormtamer</title>
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="./dashboard.css">
  <script type="module" src="./dashboard.js"></script>
</head>
<body>
  <svg class="symbols" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <defs>
      <symbol id="pause" viewBox="0 0 24 24"><path d="M8 5v14m8-14v14" stroke-width="3"/></symbol>
      <symbol id="play" viewBox="0 0 24 24"><path d="M6 4v16l13-8z"/></symbol>
      <symbol id="reload" viewBox="0 0 24 24"><path d="M3 4v6h6M3.7 9A8.5 8.5 0 1 1 4 16"/></symbol>
      <symbol id="moon" viewBox="0 0 24 24"><path d="M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z"/></symbol>
      <symbol id="sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2m-10-10h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"/></symbol>
      <symbol id="repo" viewBox="0 0 24 24"><path d="M5 18V5a2 2 0 0 1 2-2h12v13H7a2.5 2.5 0 0 0 0 5h2m7 0h3v-5M9 7v5m3 7v3"/></symbol>
      <symbol id="down" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></symbol>
      <symbol id="right" viewBox="0 0 24 24"><path d="M4 12h16m-7-7 7 7-7 7"/></symbol>
      <symbol id="search" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/></symbol>
      <symbol id="filter" viewBox="0 0 24 24"><path d="M3 7h5m4 0h9M3 17h9m4 0h5"/><circle cx="10" cy="7" r="2.25"/><circle cx="14" cy="17" r="2.25"/></symbol>
      <symbol id="active" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path fill="currentColor" stroke="none" d="M12 5.6a6.4 6.4 0 0 1 0 12.8z"/></symbol>
      <symbol id="queued" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/></symbol>
      <symbol id="waiting_ci" viewBox="0 0 24 24"><path d="M5 3h14M5 21h14M7 3v3c0 3 3 4 5 6-2 2-5 3-5 6v3m10 0v-3c0-3-3-4-5-6 2-2 5-3 5-6V3M8 7h8"/></symbol>
      <symbol id="completed" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m8 12 2.6 2.6 5.6-5.6"/></symbol>
      <symbol id="incomplete" viewBox="0 0 24 24"><path d="M10.2 4.7 2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.8 4.7a2.1 2.1 0 0 0-3.6 0ZM12 10v4m0 3v.1"/></symbol>
      <symbol id="failed" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/></symbol>
      <symbol id="obsolete" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M6 18 18 6"/></symbol>
      <symbol id="equivalent" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 10h8m-8 4h8"/></symbol>
      <symbol id="mr" viewBox="0 0 24 24"><circle cx="5" cy="5" r="2.3"/><circle cx="5" cy="19" r="2.3"/><circle cx="19" cy="19" r="2.3"/><path d="M5 7.5v9M19 16.5V10a5 5 0 0 0-5-5h-3m3-3-3 3 3 3"/></symbol>
      <symbol id="external" viewBox="0 0 24 24"><path d="M5.5 18.5 18 6M7 6h11v11"/></symbol>
      <symbol id="copy" viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="13" rx="2.5"/><path d="M15.5 5a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2"/></symbol>
      <symbol id="check" viewBox="0 0 24 24"><path d="m4 13 5 5L20 6"/></symbol>
      <symbol id="next" viewBox="0 0 24 24"><path d="m8 6 6 6-6 6"/></symbol>
      <symbol id="info" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M11 11h1v5h1m-1-9v.25"/></symbol>
      <symbol id="close" viewBox="0 0 24 24"><path d="M6 6l12 12m0-12L6 18"/></symbol>
    </defs>
  </svg>
  <a class="skip" href="#main">Skip to reviews</a>
  <header>
    <div class="shell bar">
      <div class="brand"><span aria-hidden="true">w</span>Wormtamer</div>
      <span id="connection">Connecting…</span>
      <div class="utilities">
        <button type="button" class="utility" id="refresh" title="Refresh now" aria-label="Refresh now"><svg aria-hidden="true"><use href="#reload"/></svg><span>Refresh</span></button>
        <button type="button" class="utility" id="auto" title="Pause automatic updates" aria-label="Pause automatic updates every 10 seconds"><svg aria-hidden="true"><use href="#pause"/></svg><span>Every 10s</span></button>
        <button type="button" class="utility" id="theme" title="Use dark mode" aria-label="Use dark mode"><svg aria-hidden="true"><use href="#moon"/></svg></button>
      </div>
    </div>
  </header>
  <main id="main" class="shell" tabindex="-1">
    <div class="heading">
      <h1>Review activity</h1>
      <label class="control repo"><svg aria-hidden="true"><use href="#repo"/></svg><span class="sr">Repository</span><select id="repository"><option value="">All repositories</option></select><svg aria-hidden="true"><use href="#down"/></svg></label>
    </div>
    <noscript><p class="error">Enable JavaScript to load review activity.</p></noscript>
    <p id="error" class="error" role="alert" hidden></p>
    <div class="totals surface" id="totals" role="group" aria-label="Filter by review status"></div>
    <section aria-label="Reviews">
      <div class="toolbar">
        <div class="views" role="group" aria-label="Review view">
          <button type="button" data-view="queue" aria-pressed="true">Queue <span>—</span></button>
          <button type="button" data-view="history" aria-pressed="false">History <span>—</span></button>
          <button type="button" data-view="all" aria-pressed="false">All reviews <span>—</span></button>
        </div>
        <div class="filters">
          <label class="control search"><svg aria-hidden="true"><use href="#search"/></svg><span class="sr">Search repository, merge request or commit</span><input id="query" type="search" placeholder="Search repo, MR or commit" autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="search"></label>
          <label class="control states"><svg aria-hidden="true"><use href="#filter"/></svg><span class="sr">Review status</span><select id="status"></select><svg aria-hidden="true"><use href="#down"/></svg></label>
        </div>
      </div>
      <div id="notice" class="notice" hidden>
        <p role="status" id="message" tabindex="-1"></p>
        <button type="button" id="seeQueue">View queue <svg aria-hidden="true"><use href="#right"/></svg></button>
        <button type="button" id="dismiss" aria-label="Dismiss message"><svg aria-hidden="true"><use href="#close"/></svg></button>
      </div>
      <div class="surface list">
        <table id="list" role="table" hidden>
          <caption class="sr">Merge request revisions and their review status</caption>
          <thead role="rowgroup"><tr role="row"><th scope="col">Merge request</th><th scope="col">Review status</th><th scope="col">Commit</th><th scope="col" id="timeHeading">Task started</th><th scope="col" id="elapsedHeading">Elapsed</th><th scope="col" id="resultHeading">Result</th><th scope="col"><span class="sr">Details</span></th></tr></thead>
          <tbody id="rows" role="rowgroup"></tbody>
        </table>
        <div id="empty">
          <h2>Loading reviews…</h2><p></p>
          <button type="button" class="outline" id="clear" hidden>Clear filters</button>
        </div>
        <div class="foot">
          <span id="count" role="status" aria-atomic="true"></span>
          <button type="button" id="clearFilters" hidden>Clear filters</button>
          <span class="hint"><svg aria-hidden="true"><use href="#info"/></svg><span id="hint">Each row represents one merge request revision.</span></span>
        </div>
      </div>
    </section>
  </main>
  <dialog id="dialog" aria-labelledby="dialogTitle" aria-describedby="dialogText">
    <h2 id="dialogTitle"></h2>
    <p id="dialogText"></p>
    <input id="fullCommit" aria-label="Full commit" readonly hidden>
    <div class="buttons">
      <button type="button" id="cancel" class="outline" autofocus>Cancel</button>
      <button type="button" id="confirm" class="primary">Continue review</button>
    </div>
  </dialog>
  <div id="copied" class="sr" role="status"></div>
</body>
</html>`;

export const css = `
:root {
  color-scheme: light;
  --bg: #f6f8f8; --surface: #fff; --subtle: #f8fafa; --line: #dce3e3; --rule: #e7ebeb;
  --ink: #172725; --text: #344644; --muted: #596969; --control: #839292; --hover: #f0f5f4;
  --accent: #0d6753; --selected: #e2f2ed; --fill: #105d4e; --on-fill: #fff; --focus: #1765cb;
  --active: #215bc0; --active-bg: #eaf1ff;
  --pending: #4c5c6e; --pending-bg: #edf1f5;
  --ci: #845600; --ci-bg: #fff2d3;
  --success: #147345; --success-bg: #e3f6eb;
  --partial: #a54616; --partial-bg: #fff0e5;
  --failure: #b32d42; --failure-bg: #ffeaee;
  --shadow: 0 1px 2px #10271e06, 0 3px 8px #10271e03;
  font: 400 100%/1.45 -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
  font-variant-numeric: tabular-nums; -webkit-font-smoothing: antialiased;
}
:root.dark {
  color-scheme: dark;
  --bg: #101716; --surface: #17201f; --subtle: #1b2625; --line: #32403f; --rule: #2b3837;
  --ink: #f3f8f6; --text: #dbe6e2; --muted: #a3b7b2; --control: #657f79; --hover: #23312f;
  --accent: #88dec0; --selected: #1d3c34; --fill: #99e4c9; --on-fill: #142c24; --focus: #8fbfff;
  --active: #9cbfff; --active-bg: #1c3352;
  --pending: #c0cede; --pending-bg: #283442;
  --ci: #f6cd79; --ci-bg: #40341b;
  --success: #8adeaf; --success-bg: #19392a;
  --partial: #ffb282; --partial-bg: #432b1c;
  --failure: #ffa3b0; --failure-bg: #47252e;
}
* { box-sizing: border-box; }
body, h1, h2, p, dl, dd { margin: 0; }
body { background: var(--bg); color: var(--ink); font-size: .875rem; }
button, select, input { margin: 0; font: inherit; color: inherit; border: 0; border-radius: 0; background: none; min-width: 0; }
button, a, select { cursor: pointer; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
button, a { display: inline-flex; align-items: center; justify-content: center; gap: 7px; font-weight: 550; border-radius: 6px; text-decoration: none; color: inherit; line-height: 1.4; padding: 0; }
button, select { user-select: none; }
svg { flex: none; display: block; width: 17px; height: 17px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.symbols, [hidden] { display: none!important; }
.sr, .skip:not(:focus) { position: absolute; inline-size: 1px; block-size: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
.skip:focus { position: absolute; inset: 12px auto auto 12px; z-index: 2; background: var(--surface); padding: 10px; }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.shell { width: min(1184px, 100% - 80px); margin-inline: auto; }

header { background: var(--surface); border-bottom: 1px solid var(--line); }
.bar, .brand, .utilities, .heading, .toolbar, .views, .filters, .foot, .hint, .buttons, .notice { display: flex; align-items: center; }
.bar { min-height: 64px; gap: 16px; }
.brand { gap: 10px; font-size: 1.125rem; font-weight: 680; letter-spacing: -.035em; }
.brand span { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 9px; background: #174337; color: #fff; font: italic bold 1.6rem/1 Georgia, serif; padding-block-end: 3px; }
.dark .brand span { background: var(--fill); color: var(--on-fill); }

#connection { margin-inline-start: auto; font-size: .8125rem; color: var(--muted); }
.utilities { gap: 4px; color: var(--muted); }
#auto.paused { background: var(--selected); color: var(--accent); }
.utility { font-size: .8125rem; min-height: 36px; padding: 0 10px; }
#theme { width: 36px; padding: 0; margin-inline-start: 12px; position: relative; }
#theme:before { content: ''; position: absolute; inset-inline-start: -8px; block-size: 19px; border-inline-start: 1px solid var(--line); }
#theme svg { width: 18px; height: 18px; }
main { padding: 32px 0 48px; }
.heading { justify-content: space-between; gap: 20px; margin-bottom: 22px; }
h1 { font-weight: 660; font-size: 1.75rem; line-height: 1.22; letter-spacing: -.035em; }
.control { position: relative; display: flex; align-items: center; min-width: 0; color: var(--muted); font-size: .8125rem; }
.control svg { pointer-events: none; position: absolute; inset-inline-start: 12px; }
.control svg:last-child { width: 15px; height: 15px; inset-inline-start: auto; inset-inline-end: 11px; }
select, input { display: block; width: 100%; min-height: 38px; background: var(--surface); color: var(--text); border: 1px solid var(--control); border-radius: 8px; appearance: none; padding-block: 7px; padding-inline: 37px 10px; box-shadow: 0 1px 2px #10271e05; }
select { font-weight: 520; padding-inline-end: 31px; text-overflow: ellipsis; }
input::placeholder { color: var(--muted); opacity: 1; }
.repo { max-width: min(22rem, 45%); }
.repo select { field-sizing: content; min-width: 11.8rem; max-width: 100%; }
.control.chosen select { color: var(--accent); border-color: var(--accent); background: var(--selected); }
.control.chosen { color: var(--accent); }

.surface { border-radius: 13px; background: var(--surface); border: 1px solid var(--line); box-shadow: var(--shadow); }
.totals { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); padding: 8px; margin-bottom: 25px; }
.total { position: relative; display: grid; grid-template-columns: auto minmax(0, 1fr); grid-template-rows: auto auto; justify-content: start; gap: 1px 12px; text-align: start; padding: 12px 16px; border-radius: 8px; }
.total + .total:before { content: ''; position: absolute; inset-inline-start: 0; block-size: 42px; align-self: center; border-inline-start: 1px solid var(--rule); }
.total .symbol { display: grid; place-items: center; grid-row: 1/3; border-radius: 10px; width: 38px; height: 38px; color: var(--tone); background: var(--tint); }
.symbol svg { width: 21px; height: 21px; stroke-width: 2; }
.total .label { font-size: .8125rem; font-weight: 500; color: var(--muted); align-self: end; }
.total strong { font-size: 1.5rem; line-height: 1.23; font-weight: 650; letter-spacing: -.03em; align-self: start; }
.quantity { display: flex; align-items: center; flex-wrap: wrap; gap: 0 8px; }
.total small { color: var(--tone); font-size: .75rem; font-weight: 550; }

@media (max-width: 1199px) {
  .total small { display: none; }
}
.total > .arrow { position: absolute; inset-inline-end: 9px; inset-block-start: 12px; opacity: 0; width: 15px; height: 15px; color: var(--muted); }
[dir=rtl] .arrow, [dir=rtl] .more svg { transform: scaleX(-1); }
.total[aria-pressed=true] { box-shadow: inset 0 0 0 1.5px var(--tone); background: var(--tint); }
.total[aria-pressed=true] .symbol { background: var(--surface); }
.total[aria-pressed=true] .label, .total[aria-pressed=true] strong { color: var(--tone); }
.active, .reviewing, .publishing, .wrapping_up { --tone: var(--active); --tint: var(--active-bg); }
.queued, .obsolete, .equivalent { --tone: var(--pending); --tint: var(--pending-bg); }
.waiting_ci { --tone: var(--ci); --tint: var(--ci-bg); }
.completed { --tone: var(--success); --tint: var(--success-bg); }
.incomplete { --tone: var(--partial); --tint: var(--partial-bg); }
.failed { --tone: var(--failure); --tint: var(--failure-bg); }

.toolbar { justify-content: space-between; gap: 16px; margin-bottom: 12px; }
.views { align-self: stretch; gap: 24px; }
.views button { position: relative; white-space: nowrap; min-height: 42px; color: var(--muted); gap: 7px; font-size: .875rem; }
.views span { padding: 1px 6px; font-size: .75rem; min-width: 22px; border-radius: 6px; background: var(--rule); color: var(--muted); font-weight: 600; }
.views [aria-pressed=true] { color: var(--accent); font-weight: 650; }
.views [aria-pressed=true]:after { content: ''; position: absolute; inset-inline: 0; inset-block-end: -2px; height: 2px; border-radius: 2px; background: var(--accent); }
.views [aria-pressed=true] span { background: var(--selected); color: var(--accent); }
.filters { gap: 10px; min-width: 0; }
.search { width: 17rem; }
.states { width: 11rem; }

.list { overflow: clip; }
table { width: 100%; border-spacing: 0; text-align: start; font-size: .875rem; }
th { padding: 11px 14px; text-align: start; font-size: .75rem; font-weight: 580; color: var(--muted); background: var(--subtle); line-height: 1.45; }
td { padding: 13px 14px; border-block-start: 1px solid var(--rule); vertical-align: middle; color: var(--text); }
th:first-child, td:first-child { padding-inline-start: 23px; }
th:last-child, td:last-child { padding-inline-end: 16px; }
th:last-child { width: 58px; }
.identity { width: 30%; max-width: 21rem; }
.has-results .identity { width: 26%; }
.id-block { display: flex; align-items: center; gap: 14px; }
.id-block > svg { width: 18px; height: 18px; color: var(--muted); }
.id-block > div { min-width: 0; }
.mr-link { color: var(--ink); font-size: .9375rem; letter-spacing: -.015em; font-weight: 620; gap: 6px; justify-content: flex-start; flex-wrap: wrap; overflow-wrap: anywhere; }
.mr-link .iid { color: var(--accent); font-weight: 560; direction: ltr; unicode-bidi: isolate; }
.mr-link svg { width: 14px; height: 14px; color: var(--muted); }
.secondary { margin-block-start: 3px; display: block; font-size: .8125rem; color: var(--muted); overflow-wrap: anywhere; line-height: 1.45; }
.state { width: 20%; }
.badge { vertical-align: middle; font-weight: 560; line-height: 1.5; display: inline-flex; align-items: center; gap: 6px; font-size: .8125rem; color: var(--tone); background: var(--tint); padding-block: 3px; padding-inline: 7px 9px; border-radius: 6px; }
.badge svg { height: 15px; width: 15px; stroke-width: 2.1; }
.commit { width: 18%; }
.has-results .commit { width: 15%; }
code { font-family: ui-monospace, 'SFMono-Regular', Consolas, 'Liberation Mono', monospace; font-size: .8125rem; direction: ltr; unicode-bidi: isolate; }
.sha { gap: 8px; min-height: 34px; padding-inline: 6px; margin-inline: -6px; font-weight: 400; }
.sha svg { color: var(--muted); width: 15px; height: 15px; }
.sha.done, .sha.done svg { color: var(--accent); }
.stamp time, .duration { white-space: nowrap; }
.stamp { font-size: .8125rem; color: var(--muted); }
.duration { font-size: .875rem; font-weight: 510; }
.result { text-align: end; }
.result .link { white-space: nowrap; }
.result .link:has(+ button) { display: flex; }
#resultHeading { text-align: end; }
.link { font-weight: 570; color: var(--accent); min-height: 36px; gap: 4px; font-size: .8125rem; }
.link svg { width: 15px; height: 15px; }
.primary, .outline { min-height: 36px; padding: 7px 14px; border: 1px solid transparent; font-size: .8125rem; font-weight: 580; border-radius: 8px; }
.primary { background: var(--fill); color: var(--on-fill); }
.outline { background: var(--surface); color: var(--text); border-color: var(--control); }
.na { font-size: .8125rem; color: var(--muted); }
.toggle { text-align: end; padding-inline-start: 0; }
.more { width: 36px; height: 36px; color: var(--muted); }
.more[aria-expanded=true] { color: var(--accent); background: var(--selected); }
.more[aria-expanded=true] svg { transform: rotate(90deg); }
.expanded, .detail td { background: var(--subtle); }
.detail td { padding: 16px 24px 20px; border-block-start: 1px dashed var(--line); }
dl { display: flex; flex-wrap: wrap; gap: 14px 36px; }
dt { font-size: .75rem; font-weight: 550; color: var(--muted); margin-bottom: 4px; }
dd { margin: 0; overflow-wrap: anywhere; font-size: .8125rem; font-weight: 500; }
dd code { user-select: all; }
.detail p { margin-block-start: 14px; color: var(--muted); font-size: .8125rem; overflow-wrap: anywhere; }

.foot { min-height: 48px; border-block-start: 1px solid var(--rule); gap: 14px; padding: 6px 23px; color: var(--muted); font-size: .8125rem; }
.hint { margin-inline-start: auto; gap: 6px; font-size: .75rem; }
.hint svg { width: 15px; height: 15px; }
#clearFilters, #seeQueue { color: var(--accent); min-height: 34px; text-decoration: underline; text-underline-offset: 3px; }
#empty { padding: 50px 15px; text-align: center; }
h2 { font-size: 1.125rem; font-weight: 640; line-height: 1.3; letter-spacing: -.015em; overflow-wrap: anywhere; }
#empty p { color: var(--muted); margin: 6px auto 17px; overflow-wrap: anywhere; }
.notice { gap: 12px; padding: 10px 16px; color: var(--accent); background: var(--selected); margin-block-end: 12px; border-radius: 10px; flex-wrap: wrap; }
#message { flex: 1; min-width: 0; font-weight: 500; overflow-wrap: anywhere; }
#seeQueue { margin-inline-start: auto; }
#dismiss { width: 36px; height: 36px; }

dialog { max-width: min(28rem, 100% - 32px); max-height: 90dvh; padding: 25px; color: var(--ink); background: var(--surface); border: 1px solid var(--line); border-radius: 16px; box-shadow: 0 3px 8px #0b151217, 0 20px 60px #0b15122b; overscroll-behavior: contain; }
dialog::backdrop { background: rgb(12 25 22 /.42); }
dialog p { overflow-wrap: anywhere; margin-top: 12px; color: var(--text); line-height: 1.6; }
#fullCommit { padding: 9px; margin-top: 12px; font: 1rem monospace; }
.error { color: var(--failure); background: var(--failure-bg); padding: 12px 16px; border-radius: 10px; margin-block-end: 14px; overflow-wrap: anywhere; }
button:disabled { cursor: wait; opacity: .65; }
.buttons { justify-content: flex-end; gap: 10px; flex-wrap: wrap; margin-top: 22px; }

@media (hover: hover) and (pointer: fine) {
  .utility:hover, .more:hover, .sha:hover, .outline:hover, #dismiss:hover { background: var(--hover); color: var(--ink); }
  .views button:hover { color: var(--ink); }
  .total:not([aria-pressed=true]):hover { background: var(--subtle); }
  .total:not([aria-pressed=true]):hover > .arrow { opacity: 1; }
  select:hover, input:hover { border-color: var(--text); }
  .revision:hover { background: var(--subtle); }
  .mr-link:hover, .link:hover { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
  .primary:hover { filter: brightness(1.12); }
  .dark .primary:hover { filter: brightness(.92); }
}
button:active, a:active { opacity: .72; }

@media (prefers-reduced-motion: no-preference) {
  .utility, .outline, .primary, .more, .sha { transition: transform 110ms ease-out, background-color 110ms ease; }
  :is(.utility, .outline, .primary, .more, .sha):active:not(:focus-visible) { transform: scale(.97); }
}

@media (max-width: 1160px) {
  .shell { width: calc(100% - 48px); }
  .total { padding: 10px; column-gap: 9px; }
  .total .symbol { width: 32px; height: 32px; border-radius: 9px; }
  .total > .arrow { display: none; }
  td, th { padding-inline: 10px; }
  .id-block { gap: 10px; }
  .has-results .identity { width: 25%; }
  .has-results .id-block > svg { display: none; }
}

@media (max-width: 1020px) {
  .shell { width: calc(100% - 32px); }
  .bar { min-height: 58px; }
  .heading { margin-bottom: 17px; }
  main { padding-block-start: 24px; }
  .totals { padding: 5px; margin-bottom: 18px; }
  .total { column-gap: 6px; padding-inline: 9px; }
  .total .symbol { width: 19px; height: 19px; grid-row: 1; background: transparent; }
  .symbol svg { width: 18px; height: 18px; }
  .quantity { grid-column: 2; }
  .total strong { font-size: 1.375rem; }
  .total .label { font-size: .75rem; }
  .total[aria-pressed=true] .symbol { background: none; }
  .views { gap: 16px; }
  .search { width: 15rem; }
  .states { width: 11rem; }
  .id-block > svg { display: none; }
  .identity, .has-results .identity { width: 24%; }
  .has-results .state { width: 17%; }
  .badge { padding: 3px 6px; font-size: .75rem; gap: 4px; }
  th:first-child, td:first-child, .foot { padding-inline-start: 14px; }
  th:last-child, td:last-child, .foot { padding-inline-end: 10px; }
  th:last-child { width: 46px; }
  th, td { padding-inline: 7px; }
  .mr-link { font-size: .875rem; }
  .secondary { font-size: .75rem; }
}

@media (max-width: 870px) {
  .toolbar { display: block; }
  .filters { margin-block-start: 12px; }
  .search { flex: 1; }
  .states { width: 12rem; }
  .totals { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .total { padding-block: 8px; column-gap: 10px; grid-template-columns: auto 1fr auto; grid-template-rows: 1fr; }
  .quantity { grid-column: 3; }
  .total strong { font-size: 1.125rem; }
  .total .label { align-self: center; font-size: .8125rem; }
  .total + .total:before { block-size: 24px; }
  .total:nth-child(4):before { display: none; }
  .total .symbol { width: 28px; height: 28px; background: var(--tint); }
  .utility { min-width: 40px; }
  .heading { gap: 14px; }
  .heading h1 { font-size: 1.5rem; }
  .repo { margin-inline-start: auto; }
  .list { font-size: .875rem; }
  table, tbody, tr, td { display: block; }
  thead { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; white-space: nowrap; }
  .revision { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; grid-template-areas: 'id state toggle' 'time result result'; row-gap: 5px; padding: 13px 15px 10px; align-items: center; }
  .revision+.revision, .detail+.revision { border-block-start: 1px solid var(--rule); }
  .list .revision td { border: 0; padding: 0; width: auto; }
  .identity { grid-area: id; max-width: 100%; min-width: 0; align-self: start; }
  .id-block > div { max-width: 100%; }
  .mr-link { font-size: .9375rem; min-height: 25px; position: relative; }
  .mr-link:before { content: ''; position: absolute; inset: -8px 0 -11px; }
  .state { grid-area: state; text-align: end; max-width: 13rem; }
  .toggle { grid-area: toggle; align-self: start; margin-inline-end: -9px; margin-inline-start: 5px; }
  .revision .commit { grid-area: time; justify-self: start; }
  .revision .duration { grid-area: time; justify-self: start; margin-inline-start: 7.6rem; font-size: .8125rem; color: var(--muted); }
  .revision .duration:before { content: attr(data-label); font-weight: 400; }
  .revision .stamp { display: none; }
  .result { grid-area: result; align-self: center; }
  .foot { flex-wrap: wrap; padding: 12px 16px; gap: 8px; }
  .hint { font-size: .75rem; }
  .detail td { padding: 16px; }
  dl { gap: 12px 24px; }
  dl > div { min-width: 0; }
}

@media (max-width: 700px) {
  .bar { display: grid; grid-template-columns: 1fr auto; gap: 0 8px; padding-block: 8px; }
  #connection { font-size: .75rem; margin: 0; }
  .utilities { grid-column: 2; grid-row: 1/3; }
  .brand { font-size: 1rem; gap: 7px; }
  .brand span { width: 28px; height: 28px; font-size: 1.375rem; border-radius: 7px; }
  .utilities { gap: 0; }
  .utility span, #theme:before { display: none; }
  .utility, #theme { width: 44px; height: 44px; margin: 0; padding: 0; }

  .total { grid-template-columns: auto auto; grid-template-rows: auto auto; gap: 2px 6px; justify-content: center; padding: 7px 3px; }
  .total .symbol { width: 18px; height: 18px; background: transparent; justify-self: end; }
  .quantity { grid-column: 2; grid-row: 1; justify-self: start; }
  .total .label { grid-column: 1/3; grid-row: 2; text-align: center; font-size: .75rem; }
  .total + .total:before { block-size: 32px; }
  .totals { margin-bottom: 11px; padding: 3px; }
  .views { gap: 20px; }
  .views button { min-height: 44px; }
  main { padding-block-start: 18px; }
  .heading { gap: 6px; margin-bottom: 14px; }
  .heading h1 { font-size: 1.375rem; }
  .repo { max-width: 48%; }
  .repo svg:first-child { display: none; }
  .repo select { min-width: 0; padding-inline-start: 10px; font-size: .875rem; }
  .filters { gap: 8px; }
  .states { width: 11rem; }
  .states svg:first-child { display: none; }
  .states select { padding-inline-start: 10px; }
  .filters input, .filters select { font-size: 1rem; }
  input, select { min-height: 44px; }
  .toolbar { margin-bottom: 10px; }
  .hint { margin: 0; flex-basis: 100%; align-items: start; }
  .revision { padding: 12px 13px 7px; grid-template-columns: minmax(0, 1fr) auto 37px; grid-template-areas: 'id state toggle' 'time time time'; row-gap: 3px; }
  .revision .state { max-width: 9rem; margin-inline-start: 6px; align-self: start; margin-top: 2px; }
  .toggle { margin-inline-start: 0; margin-inline-end: -7px; margin-block-start: -8px; }
  .revision .duration { margin-inline-start: 7rem; white-space: normal; }
  .has-results .revision:has(.result:not(:empty)) .duration { margin-inline-end: 7.5rem; }
  .revision .result { max-width: 7.5rem; }
  .result { grid-area: time; justify-self: end; }
  .result .na { display: block; padding-block-end: 4px; }
  .more, .primary, .outline, .sha, .link, #seeQueue, #dismiss, #clearFilters { min-height: 44px; }
  .more, #dismiss { width: 44px; }
  #message { flex-basis: 100%; }
  .notice { gap: 0; }
  #seeQueue { margin-inline: 0 auto; }
  .detail td { padding: 14px; }
}

@media (max-width: 475px) {
  .shell { width: calc(100% - 24px); }
  .filters .states { width: 44px; flex: none; }
  .states select { color: transparent; padding: 0; }
  .states option, .states optgroup { color: var(--ink); background: var(--surface); }
  .states svg:first-child { display: block; inset-inline-start: 13px; }
  .states svg:last-child { display: none; }
  .views { gap: 0; justify-content: space-between; }
  .views button { font-size: .8125rem; gap: 5px; flex-wrap: wrap; }
  .views span { font-size: .75rem; min-width: 19px; padding-inline: 4px; }
  .filters .states.chosen { width: auto; max-width: 49%; }
  .states.chosen select { color: var(--accent); padding-inline: 10px 24px; field-sizing: content; max-width: 100%; font-size: 1rem; }
  .states.chosen svg:first-child { display: none; }
  .states.chosen svg:last-child { display: block; inset-inline-end: 6px; }
  .repo { max-width: 46%; }
  .heading h1 { font-size: 1.25rem; }
  .repo select { padding-inline: 8px 23px; min-height: 44px; font-size: .8125rem; }
  .repo svg:last-child { inset-inline-end: 6px; }
  .revision .state { max-width: 7.7rem; }
  .revision { padding-inline: 12px; }
  .badge { font-size: .75rem; gap: 4px; }
  .mr-link { gap: 4px; }
  .mr-link svg { display: none; }
  .secondary { font-size: .75rem; }
  .result .primary { padding-inline: 12px; }
  .buttons button { flex: 1 0 auto; }
  dialog { padding: 20px; }
}

@media (max-width: 380px) {
  .brand { font-size: .9375rem; }
  .heading .repo { max-width: 49%; }
  .utility, #theme { width: 42px; min-width: 42px; }
  .heading h1 { font-size: 1.125rem; }
  .revision { grid-template-columns: minmax(0, 1fr) 40px; grid-template-areas: 'id toggle' 'state state' 'time time' 'result result'; }
  .revision .state { text-align: start; max-width: 100%; margin: 6px 0 0; }
  .result { grid-area: result; justify-self: start; }
  .has-results .revision:has(.result:not(:empty)) .duration { margin-inline-end: 0; }
  .views button { font-size: .8125rem; gap: 3px; }
}

@media (pointer: coarse) {
  .control select, .control input { font-size: 1rem; min-height: 44px; }
  .more, .sha, .primary, .outline, .utility, .link, .views button { min-height: 44px; }
}

@media (forced-colors: active) {
  .total[aria-pressed=true], .views [aria-pressed=true] { outline: 2px solid Highlight; outline-offset: -2px; }
  button { border: 1px solid ButtonText; }
}
`;
