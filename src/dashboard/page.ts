export const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Reviews · Wormtamer</title>
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="./dashboard.css">
  <script type="module" src="./dashboard.js"></script>
</head>
<body>
  <header class="topbar"><div class="shell brand"><span class="brand-mark" aria-hidden="true">w</span><span>Wormtamer</span></div></header>
  <main class="shell">
    <div class="heading">
      <div><p class="eyebrow">MERGE REQUEST REVIEWS</p><h1>Review activity</h1><p class="muted">The queue and review history across your repositories.</p></div>
      <div class="refresh"><p id="connection" role="status">Connecting…</p><button id="refresh" type="button">Refresh</button></div>
    </div>
    <p id="error" class="error-banner" role="alert" hidden></p>
    <p id="action" class="action-banner" role="status" tabindex="-1" hidden></p>
    <noscript><p class="error-banner">Enable JavaScript to load review activity.</p></noscript>
    <section class="summary" aria-label="Review totals">
      <div><p><span class="dot blue"></span>In progress</p><strong id="count-active">—</strong></div>
      <div><p><span class="dot gray"></span>Queued</p><strong id="count-queued">—</strong></div>
      <div><p><span class="dot amber"></span>Waiting for CI</p><strong id="count-ci">—</strong></div>
      <div><p><span class="dot green"></span>Completed</p><strong id="count-completed">—</strong></div>
      <div><p><span class="dot amber"></span>Incomplete</p><strong id="count-incomplete">—</strong></div>
      <div><p><span class="dot red"></span>Failed</p><strong id="count-failed">—</strong></div>
    </section>
    <section class="activity" aria-label="Reviews">
      <div class="view-bar">
        <div class="views" role="group" aria-label="Review view">
          <button type="button" data-view="queue" aria-pressed="true">Queue <span id="count-queue">—</span></button>
          <button type="button" data-view="history" aria-pressed="false">History <span id="count-history">—</span></button>
          <button type="button" data-view="all" aria-pressed="false">All reviews</button>
        </div>
        <span class="auto-refresh">Refreshes every 10s</span>
      </div>
      <div class="filters">
        <label class="search">Search<input id="search" type="search" placeholder="Repository, MR or commit" autocomplete="off"></label>
        <label>Repository<select id="repository"><option value="">All repositories</option></select></label>
        <label>Status<select id="status"><option value="">All statuses</option></select></label>
      </div>
      <div class="table-scroll" tabindex="0" role="region" aria-label="Review list">
        <table>
          <caption class="sr-only">Merge request revisions and their review state</caption>
          <thead><tr><th scope="col">Merge request</th><th scope="col">Commit</th><th scope="col">Review status</th><th scope="col">Task</th><th scope="col">Finished</th><th scope="col">Result / action</th></tr></thead>
          <tbody id="reviews"></tbody>
        </table>
      </div>
      <div id="empty" class="empty"><strong>Loading reviews…</strong><p>Reading durable review state.</p></div>
      <footer class="list-footer"><span id="visible-count">—</span><span>One row per MR revision</span></footer>
    </section>
    <p class="footnote">Queue includes durable waits and retries; it is not a guaranteed execution order. Review comments open in GitLab.</p>
  </main>
</body>
</html>`;

export const css = `
:root { color-scheme: light; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #20272c; background: #f6f7f8; font-size: 14px; }
* { box-sizing: border-box; }
body { margin: 0; }
button, input, select { font: inherit; }
button, select { cursor: pointer; }
button { background: #fff; color: #34414b; border: 1px solid #cdd3d9; border-radius: 6px; padding: 8px 13px; font-weight: 550; }
button:hover { background: #f0f3f5; }
button:disabled { opacity: .6; cursor: wait; }
a { color: #24588c; text-decoration: none; }
a:hover { text-decoration: underline; }
:focus-visible { outline: 2px solid #2366ac; outline-offset: 3px; }
[hidden] { display: none !important; }
p { margin: 0; }
.shell { width: min(1280px, 100% - 64px); margin-inline: auto; }
.topbar { background: #fff; border-bottom: 1px solid #e1e5e8; }
.brand { min-height: 68px; display: flex; align-items: center; gap: 10px; font-weight: 650; font-size: 17px; letter-spacing: -.4px; }
.brand-mark { display: grid; place-items: center; background: #203b35; color: #fff; width: 29px; height: 29px; border-radius: 7px; font-size: 22px; font-family: Georgia, serif; font-style: italic; }
.heading { display: flex; justify-content: space-between; align-items: flex-end; gap: 24px; margin: 42px 0 28px; }
.eyebrow { font-size: 11px; letter-spacing: 1.5px; color: #64717a; font-weight: 650; }
h1 { font-size: 30px; letter-spacing: -.9px; font-weight: 650; margin: 8px 0; }
.muted { color: #606d78; line-height: 1.5; }
.refresh { display: flex; align-items: center; gap: 14px; flex-shrink: 0; }
#connection { font-size: 12px; color: #606d78; }
.summary { display: grid; grid-template-columns: repeat(6, 1fr); border: 1px solid #dce2e6; border-radius: 8px; background: #fff; margin-bottom: 28px; }
.summary > div { padding: 19px 22px; }
.summary > div + div { border-left: 1px solid #e5e8eb; }
.summary p { display: flex; align-items: center; gap: 8px; font-size: 12px; color: #55616b; }
.summary strong { display: block; font-size: 30px; font-weight: 600; letter-spacing: -.5px; font-variant-numeric: tabular-nums; margin-top: 10px; }
.dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; display: inline-block; flex-shrink: 0; }
.blue { color: #397cbd; }.gray { color: #7c8791; }.amber { color: #b17a12; }.green { color: #338466; }.red { color: #c24f4f; }
.activity { border: 1px solid #dce2e6; border-radius: 8px; background: #fff; overflow: hidden; }
.view-bar { padding: 0 20px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #e1e5e8; gap: 16px; }
.views { display: flex; gap: 22px; }
.views button { border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: transparent; padding: 17px 0 15px; color: #626e78; white-space: nowrap; }
.views button:hover { color: #20272c; }
.views button[aria-pressed="true"] { border-bottom-color: #276a55; color: #203b35; }
.views span { display: inline-block; font-variant-numeric: tabular-nums; background: #edf0f2; color: #56616c; padding: 1px 6px; border-radius: 5px; font-size: 11px; margin-left: 4px; }
.auto-refresh { color: #66717b; font-size: 12px; }
.filters { padding: 18px 20px; display: flex; gap: 14px; }
.filters label { display: flex; flex-direction: column; gap: 6px; font-size: 12px; font-weight: 550; color: #55616b; min-width: 0; flex: 1; }
.filters .search { flex: 2; }
input, select { width: 100%; min-width: 0; border: 1px solid #cdd3d9; border-radius: 5px; background: #fff; color: #303b44; padding: 9px 10px; height: 37px; font-size: 13px; }
input::placeholder { color: #68757f; }
.table-scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; text-align: left; font-size: 13px; }
th { background: #f8f9fa; font-size: 11px; color: #63717c; font-weight: 600; padding: 11px 20px; border-block: 1px solid #e7eaed; white-space: nowrap; }
td { padding: 17px 20px; border-bottom: 1px solid #edf0f2; vertical-align: top; }
tr:last-child td { border-bottom: 0; }
tbody tr:hover { background: #fafbfc; }
td:first-child { min-width: 230px; max-width: 380px; }
.mr-link { display: block; font-weight: 600; line-height: 1.5; overflow-wrap: anywhere; color: #293f51; }
.secondary { color: #63717c; font-size: 11px; margin-top: 5px; line-height: 1.5; overflow-wrap: anywhere; }
code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; color: #53616e; white-space: nowrap; }
.badge { display: inline-flex; align-items: center; gap: 6px; border-radius: 4px; padding: 4px 7px; font-size: 11px; font-weight: 550; white-space: nowrap; background: #eef1f4; color: #52616e; }
.badge.reviewing, .badge.wrapping_up, .badge.publishing { background: #eaf2fc; color: #285d99; }
.badge.waiting_ci, .badge.incomplete { background: #fff3da; color: #805805; }
.badge.completed, .badge.equivalent { background: #e9f5ef; color: #246248; }
.badge.failed { background: #fceeee; color: #a33c3c; }
.badge.obsolete { background: #f0f1f2; color: #646b72; }
.task, .time, .result { white-space: nowrap; line-height: 1.8; font-size: 12px; }
.time { color: #63717c; }
.error-category { color: #a33c3c; }
.continue-review { display: block; margin-top: 5px; font-size: 12px; }
.continue-review:first-child { margin-top: 0; }
.action-banner { color: #246248; background: #e9f5ef; border: 1px solid #c5dfd0; padding: 13px 16px; border-radius: 6px; margin-bottom: 20px; line-height: 1.5; }
.empty { text-align: center; padding: 54px 24px; border-top: 1px solid #edf0f2; }
.empty strong { font-size: 15px; font-weight: 600; }
.empty p { margin-top: 9px; color: #63717c; font-size: 13px; line-height: 1.5; }
.list-footer { display: flex; justify-content: space-between; gap: 16px; padding: 12px 20px; color: #63717c; font-size: 11px; border-top: 1px solid #e7eaed; }
.footnote { font-size: 11px; line-height: 1.6; color: #66717b; margin: 16px 0 32px; }
.error-banner { color: #933333; background: #fff0f0; border: 1px solid #e9c9c9; padding: 13px 16px; border-radius: 6px; margin-bottom: 20px; line-height: 1.5; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
@media (max-width: 900px) {
  .shell { width: calc(100% - 32px); }
  .heading { align-items: flex-start; margin-top: 28px; }
  .refresh { flex-direction: column-reverse; align-items: flex-end; gap: 8px; }
  .summary > div { padding: 16px 12px; }
  th, td { padding-inline: 14px; }
}
@media (max-width: 600px) {
  .brand { min-height: 56px; }
  .heading { display: block; margin-bottom: 20px; }
  h1 { font-size: 26px; }
  .refresh { flex-direction: row; justify-content: space-between; align-items: center; margin-top: 18px; }
  .summary { grid-template-columns: repeat(2, 1fr); margin-bottom: 20px; }
  .summary > div + div { border-left: 0; }
  .summary > div:nth-child(even) { border-left: 1px solid #e5e8eb; }
  .summary > div:nth-child(n+3) { border-top: 1px solid #e5e8eb; }
  .summary strong { font-size: 26px; margin-top: 6px; }
  .view-bar { padding-inline: 14px; }
  .views { gap: 16px; }
  .auto-refresh { display: none; }
  .filters { padding: 14px; flex-wrap: wrap; gap: 12px; }
  .filters .search { flex-basis: 100%; }
  .list-footer { padding-inline: 14px; }
}
`;
