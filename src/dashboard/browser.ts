import type { DashboardData, DashboardReview } from "../dashboard.js";

type Status = DashboardReview["status"];
type View = "queue" | "history" | "all";
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const search = element<HTMLInputElement>("query");
const repository = element<HTMLSelectElement>("repository");
const statusFilter = element<HTMLSelectElement>("status");
const refresh = element<HTMLButtonElement>("refresh");
const auto = element<HTMLButtonElement>("auto");
const rows = element<HTMLTableSectionElement>("rows");
const empty = element("empty");
const error = element("error");
const notice = element("notice");
const message = element("message");
const dialog = element<HTMLDialogElement>("dialog");
const fullCommit = element<HTMLInputElement>("fullCommit");
const confirm = element<HTMLButtonElement>("confirm");
const viewButtons = document.querySelectorAll<HTMLButtonElement>("[data-view]");
const labels: Record<Status | "active", string> = {
  active: "In progress", queued: "Queued", waiting_ci: "Waiting for CI", reviewing: "Reviewing",
  wrapping_up: "Wrapping up", publishing: "Publishing", completed: "Completed", incomplete: "Incomplete",
  equivalent: "Equivalent patch", obsolete: "Obsolete", failed: "Failed",
};
const active = new Set<Status>(["reviewing", "wrapping_up", "publishing"]);
const terminal = new Set(["completed", "incomplete", "equivalent", "obsolete", "failed"]);
const summary = ["active", "queued", "waiting_ci", "completed", "incomplete", "failed"] as const;
const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const longDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const expanded = new Set<string>();
const continuations = new Map<number, "pending" | "queued" | "unconfirmed">();
let data: DashboardData | undefined;
let view: View = "queue";
let rendered = "";
let paused = false;
let timer: ReturnType<typeof setTimeout>;
let loading: Promise<void> | undefined;

function text<K extends keyof HTMLElementTagNameMap>(tag: K, value: string, className = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = value;
  node.className = className;
  return node;
}
function icon(id: string, className = "") {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", `#${id}`);
  svg.setAttribute("aria-hidden", "true");
  if (className) svg.setAttribute("class", className);
  svg.append(use);
  return svg;
}
function button(label: string, className: string) {
  const node = text("button", "", className);
  node.type = "button";
  node.setAttribute("aria-label", label);
  return node;
}
function link(label: string, url: string, className: string) {
  const node = text("a", "", className);
  node.setAttribute("aria-label", label);
  node.href = url;
  node.target = "_blank";
  node.rel = "noopener noreferrer";
  return node;
}
function time(value: number, full = false) {
  const date = new Date(value);
  const today = new Date(data!.refreshedAt);
  const format = full || date.getFullYear() !== today.getFullYear() ? longDate : shortDate;
  const prefix = full || date.toDateString() !== today.toDateString() ? format.format(date) + ", " : "";
  const node = text("time", prefix + clock.format(value));
  node.dateTime = date.toISOString();
  node.title = date.toLocaleString();
  return node;
}
function duration(start: number, end: number) {
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes ? `${minutes}m ` : ""}${seconds % 60}s`;
}
function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function commitButton(head: string) {
  const short = head.slice(0, 8);
  const copy = button(`Copy full commit ${short}`, "sha");
  copy.title = "Copy full commit";
  copy.append(text("code", short), icon("copy"));
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(head);
      copy.replaceChildren(text("code", "Copied"), icon("check"));
      copy.classList.add("done");
      element("copied").textContent = `Copied commit ${short}.`;
      setTimeout(() => {
        copy.replaceChildren(text("code", short), icon("copy"));
        copy.classList.remove("done");
        element("copied").textContent = "";
      }, 1600);
    } catch {
      // The clipboard API isn't available on plain HTTP outside localhost.
      element("dialogTitle").textContent = "Copy commit";
      element("dialogText").textContent = "Automatic copying is unavailable. Copy the selected commit manually.";
      element("cancel").textContent = "Close";
      confirm.hidden = true;
      fullCommit.hidden = false;
      fullCommit.value = head;
      dialog.showModal();
      fullCommit.focus();
      fullCommit.select();
    }
  };
  return copy;
}
function continueButton(review: DashboardReview, name: string) {
  const resume = button(`Continue ${name}`, "primary");
  const state = continuations.get(review.continueTaskId!);
  resume.disabled = !!state;
  resume.textContent = state ? { pending: "Continuing…", queued: "Queued", unconfirmed: "Refresh first" }[state] : "Continue";
  resume.onclick = () => {
    element("dialogTitle").textContent = `Continue ${name}?`;
    element("dialogText").textContent = "Resume from saved work rather than start over. This may use model quota and post a GitLab comment.";
    fullCommit.hidden = true;
    element("cancel").textContent = "Cancel";
    confirm.hidden = false;
    confirm.onclick = () => {
      dialog.close();
      void continueReview(review, resume);
    };
    dialog.showModal();
  };
  return resume;
}
async function continueReview(review: DashboardReview, resume: HTMLButtonElement) {
  const taskId = review.continueTaskId;
  if (taskId === null || continuations.has(taskId)) return;
  continuations.set(taskId, "pending");
  resume.disabled = true;
  resume.textContent = "Continuing…";
  notice.hidden = true;
  try {
    const response = await fetch(`./api/reviews/${review.key}/continue`, {
      method: "POST", headers: { "X-Wormtamer-Task": String(taskId) },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(response.status === 409
        ? "This review is no longer eligible to continue. Refresh to see its current state."
        : "Could not queue continuation. Refresh before trying again.");
    }
    continuations.set(taskId, "queued");
    expanded.delete(review.key);
    message.textContent = `Continuation queued for ${review.project} !${review.mr} at ${review.head.slice(0, 8)}.`;
    notice.classList.remove("error");
    element("seeQueue").hidden = false;
  } catch (failure) {
    continuations.set(taskId, "unconfirmed");
    message.textContent = failure instanceof Error && failure.name === "Error" ? failure.message
      : "Could not confirm continuation. Refresh before trying again.";
    notice.classList.add("error");
    element("seeQueue").hidden = true;
  } finally {
    notice.hidden = false;
    if (document.activeElement === document.body || document.activeElement === resume) message.focus();
    render();
    // A poll started before the POST can still contain the previous attempt.
    await loading;
    await load();
  }
}

function details(review: DashboardReview, columns: number) {
  const row = text("tr", "", "detail");
  const cell = row.insertCell();
  cell.colSpan = columns;
  const list = document.createElement("dl");
  function item(label: string, value: string | HTMLElement) {
    const pair = document.createElement("div");
    const dd = document.createElement("dd");
    dd.append(value);
    pair.append(text("dt", label), dd);
    list.append(pair);
  }
  item("Task state", capitalize(review.outcome ?? review.taskStatus ?? "unavailable"));
  if (review.status !== review.workflowStatus) item("Last workflow state", labels[review.workflowStatus]);
  if (review.startedAt !== null) item("Task started", time(review.startedAt, true));
  if (review.endedAt !== null) item("Task finished", time(review.endedAt, true));
  if (review.error) item("Failure category", text("code", review.error));
  item("Full commit", text("code", review.head));
  cell.append(list);
  if (review.status === "failed") cell.append(text("p", review.continueTaskId !== null
    ? "Saved work is available. Continue queues another attempt from that state."
    : "This revision isn’t eligible for continuation from the dashboard."));
  if (review.status === "incomplete") cell.append(text("p", "A partial review was published. It does not count as completed."));
  if (review.status === "equivalent") cell.append(text("p", "A completed review already covers the same patch."));
  if (!terminal.has(review.status)) cell.append(text("p", "Elapsed time includes any time spent waiting since the task started."));
  return row;
}
function reviewRow(review: DashboardReview) {
  const row = document.createElement("tr");
  row.className = "revision";
  row.setAttribute("role", "row");
  function cell(className: string, ...children: (Node | string)[]) {
    const td = row.insertCell();
    td.className = className;
    td.setAttribute("role", "cell");
    td.append(...children);
    return td;
  }
  const name = `${review.project} !${review.mr}`;
  const revision = `${name} at ${review.head.slice(0, 8)}`;
  const mr = link(`Open ${name} on GitLab`, review.url, "mr-link");
  mr.append(text("bdi", review.project.split("/").at(-1)!), text("span", `!${review.mr}`, "iid"), icon("external"));
  const project = document.createElement("div");
  project.append(mr, text("bdi", review.project, "secondary"));
  const block = text("div", "", "id-block");
  block.append(icon("mr"), project);
  cell("identity", block);

  const badge = text("span", "", `badge ${review.status}`);
  badge.append(icon(active.has(review.status) ? "active" : review.status), labels[review.status]);
  const state = cell("state", badge);
  if (review.error) state.append(text("span", capitalize(review.error.replaceAll("_", " ")), "secondary"));
  if (review.status !== review.workflowStatus) state.append(text("span", `Last: ${labels[review.workflowStatus]}`, "secondary"));
  cell("commit", commitButton(review.head));
  const stamp = cell("stamp");
  const timestamp = view === "history" ? review.endedAt : review.endedAt ?? review.startedAt;
  if (view === "all" && timestamp !== null) stamp.append(review.endedAt === null ? "Started " : "Finished ");
  stamp.append(timestamp === null ? "—" : time(timestamp));
  const elapsed = cell("duration");
  if (review.startedAt !== null && (!terminal.has(review.status) || review.endedAt !== null)) {
    elapsed.dataset.label = review.endedAt === null ? "Elapsed: " : "Duration: ";
    if (review.endedAt === null) elapsed.dataset.start = String(review.startedAt);
    else elapsed.textContent = duration(review.startedAt, review.endedAt);
  } else elapsed.textContent = review.taskStatus === "pending" ? "Not started" : "—";

  if (view !== "queue") {
    const result = cell("result");
    if (review.reviewUrl) {
      const comment = link(`Review for ${revision} on GitLab`, review.reviewUrl, "link");
      comment.append("Review", icon("external"));
      result.append(comment);
    }
    if (review.continueTaskId !== null) result.append(continueButton(review, revision));
    else if (review.status === "failed") result.append(text("span", "Not eligible", "na"));
  }
  const more = button(`Details for ${revision}`, "more");
  more.title = "Task details";
  more.append(icon("next"));
  cell("toggle", more);
  function toggle(open: boolean) {
    row.classList.toggle("expanded", open);
    more.setAttribute("aria-expanded", String(open));
    if (open) {
      expanded.add(review.key);
      row.after(details(review, row.cells.length));
    } else {
      expanded.delete(review.key);
      if (row.nextElementSibling?.classList.contains("detail")) row.nextElementSibling.remove();
    }
  }
  more.onclick = () => toggle(!expanded.has(review.key));
  const fragment = document.createDocumentFragment();
  fragment.append(row);
  toggle(expanded.has(review.key));
  return fragment;
}

function chooseView(next: View, status = "") {
  view = next;
  statusFilter.value = status;
  for (const button of viewButtons) button.setAttribute("aria-pressed", String(button.dataset.view === view));
  render();
}
function filter(status: string) {
  // A global status shortcut must never intersect with an incompatible view.
  chooseView(!status ? view : terminal.has(status) ? "history" : "queue", status);
}
function focusView() {
  document.querySelector<HTMLButtonElement>('[data-view][aria-pressed="true"]')!.focus();
}
function clearFilters() {
  repository.value = search.value = statusFilter.value = "";
  render();
  search.focus();
}
const totals = summary.map((status) => {
  const total = text("button", "", `total ${status}`);
  total.type = "button";
  total.title = `Show ${labels[status].toLowerCase()} reviews`;
  total.setAttribute("aria-pressed", "false");
  const symbol = text("span", "", "symbol");
  symbol.append(icon(status));
  const count = text("strong", "—");
  const quantity = text("span", "", "quantity");
  quantity.append(count);
  const eligible = document.createElement("small");
  if (status === "failed") quantity.append(eligible);
  total.append(symbol, text("span", labels[status], "label"), quantity, icon("right", "arrow"));
  total.onclick = () => filter(statusFilter.value === status ? "" : status);
  element("totals").append(total);
  return { status, total, count, eligible };
});
function matches(review: DashboardReview, filter: string) {
  return filter === "active" ? active.has(review.status) : review.status === filter;
}
function showEmpty(title: string, description: string, action?: "clear" | "all") {
  empty.querySelector("h2")!.textContent = title;
  empty.querySelector("p")!.textContent = description;
  const clear = element("clear");
  clear.hidden = !action;
  clear.textContent = action === "all" ? "Show all matches" : "Clear filters";
  clear.onclick = action === "all" ? () => {
    chooseView("all");
    focusView();
  } : clearFilters;
  empty.hidden = false;
}
function render() {
  if (!data) return;
  const query = search.value.trim().toLowerCase();
  const status = statusFilter.value;
  const all = data.reviews.filter((review) =>
    (!repository.value || review.project === repository.value) &&
    (!query || `${review.project} !${review.mr} ${review.head}`.toLowerCase().includes(query)));
  const groups = {
    all, queue: all.filter((r) => !terminal.has(r.status)), history: all.filter((r) => terminal.has(r.status)),
  };
  for (const b of viewButtons) b.querySelector("span")!.textContent = String(groups[b.dataset.view as View].length);
  for (const summary of totals) {
    const matching = all.filter((review) => matches(review, summary.status));
    summary.count.textContent = String(matching.length);
    summary.total.setAttribute("aria-pressed", String(status === summary.status));
    if (summary.status === "failed") {
      const eligible = matching.filter((review) => review.continueTaskId !== null).length;
      summary.eligible.textContent = eligible ? `${eligible} can continue` : "";
      summary.total.setAttribute("aria-label", `Failed: ${matching.length}. ${eligible} can continue.`);
    }
  }
  repository.parentElement!.classList.toggle("chosen", !!repository.value);
  statusFilter.parentElement!.classList.toggle("chosen", !!status);
  const filtered = groups[view].filter((review) => !status || matches(review, status));
  const priority = (review: DashboardReview) => active.has(review.status) ? 0 : terminal.has(review.status) ? 2 : 1;
  filtered.sort((a, b) => priority(a) - priority(b) || (b.endedAt ?? 0) - (a.endedAt ?? 0));
  const signature = JSON.stringify([view, filtered, [...continuations]]);
  // Don't replace a focused link or the trigger of an open dialog during a poll.
  if (signature !== rendered && !rows.contains(document.activeElement) && !dialog.open) {
    rows.replaceChildren(...filtered.map(reviewRow));
    rendered = signature;
  }
  for (const cell of rows.querySelectorAll<HTMLElement>("[data-start]")) {
    cell.textContent = duration(Number(cell.dataset.start), data.refreshedAt);
  }
  if (signature !== rendered) return;
  const count = filtered.length;
  const list = element("list");
  list.hidden = !count;
  list.classList.toggle("has-results", view !== "queue");
  element("timeHeading").textContent = { queue: "Task started", history: "Task finished", all: "Task time" }[view];
  element("elapsedHeading").textContent = view === "queue" ? "Elapsed" : "Duration";
  element("resultHeading").hidden = view === "queue";
  const countText = `${count} ${count === 1 ? "revision" : "revisions"}${status ? ` · ${statusFilter.selectedOptions[0]!.text}` : ""}`;
  if (element("count").textContent !== countText) element("count").textContent = countText;
  element("hint").textContent = view === "queue" ? "Queue order doesn’t determine which review runs next."
    : "Each row represents one merge request revision.";
  const any = !!(query || repository.value || status);
  element("clearFilters").hidden = !count || !any;
  empty.hidden = count > 0;
  if (!count) {
    if (any) {
      const elsewhere = !status && all.length > 0;
      showEmpty(query ? `No matches for “${search.value.trim()}”` : "No matching reviews",
        elsewhere ? "There are matching revisions in the other view." : "Try another search or clear the filters.",
        elsewhere ? "all" : "clear");
    } else if (view === "queue") showEmpty("The queue is clear", "New eligible merge requests appear after the next GitLab scan.");
    else showEmpty("No reviews yet", "Review history will appear here as merge requests are processed.");
  }
}
function updateRepositories(snapshot: DashboardData) {
  const projects = [...new Set([...snapshot.repositories, ...snapshot.reviews.map((review) => review.project)])].sort();
  const current = Array.from(repository.options).slice(1).map((option) => option.value);
  if (JSON.stringify(projects) === JSON.stringify(current)) return;
  const selected = repository.value;
  repository.replaceChildren(repository.options[0]!, ...projects.map((project) => new Option(project, project)));
  repository.value = projects.includes(selected) ? selected : "";
}
async function fetchStatus() {
  clearTimeout(timer);
  refresh.disabled = true;
  // Keep settled buttons disabled until a newer snapshot replaces the stale attempts.
  const settled = [...continuations].filter(([, state]) => state !== "pending");
  try {
    const response = await fetch("./api/status", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error("Refresh failed");
    data = await response.json() as DashboardData;
    for (const [taskId] of settled) continuations.delete(taskId);
    updateRepositories(data);
    render();
    error.hidden = true;
    element("connection").textContent = `Updated ${clock.format(data.refreshedAt)}`;
  } catch {
    element("connection").textContent = "Updates unavailable";
    error.textContent = data ? "Could not refresh. Showing the last successful snapshot. Use Refresh to try again."
      : "Could not load review state. Check the service connection and refresh.";
    error.hidden = false;
    if (!data) showEmpty("Review state unavailable", "Use Refresh to try again.");
  } finally {
    refresh.disabled = false;
    loading = undefined;
    if (!paused) timer = setTimeout(load, 10_000);
  }
}
function load() {
  return loading ??= fetchStatus();
}

statusFilter.add(new Option("All statuses", ""));
for (const group of ["Queue", "History"]) {
  const options = document.createElement("optgroup");
  options.label = group;
  for (const [value, label] of Object.entries(labels)) {
    if (terminal.has(value) === (group === "History")) options.append(new Option(label, value));
  }
  statusFilter.append(options);
}
const narrow = matchMedia("(max-width: 560px)");
function updateLabels() {
  search.placeholder = narrow.matches ? "Search reviews" : "Search repo, MR or commit";
  repository.options[0]!.text = narrow.matches ? "All repos" : "All repositories";
}
narrow.onchange = updateLabels;
updateLabels();
for (const button of viewButtons) button.onclick = () => chooseView(button.dataset.view as View);
search.oninput = render;
repository.onchange = render;
statusFilter.onchange = () => filter(statusFilter.value);
element("clearFilters").onclick = clearFilters;
element("cancel").onclick = () => dialog.close();
element("seeQueue").onclick = () => {
  notice.hidden = true;
  repository.value = search.value = "";
  chooseView("queue");
  focusView();
};
element("dismiss").onclick = () => {
  notice.hidden = true;
  focusView();
};
rows.addEventListener("focusout", () => { setTimeout(render, 0); });
refresh.onclick = load;
auto.onclick = () => {
  paused = !paused;
  auto.classList.toggle("paused", paused);
  auto.title = paused ? "Resume automatic updates" : "Pause automatic updates";
  auto.setAttribute("aria-label", paused ? "Paused. Resume automatic updates every 10 seconds" : "Pause automatic updates every 10 seconds");
  auto.replaceChildren(icon(paused ? "play" : "pause"), text("span", paused ? "Paused" : "Every 10s"));
  if (paused) clearTimeout(timer);
  else void load();
};
const theme = element("theme");
theme.onclick = () => {
  const dark = document.documentElement.classList.toggle("dark");
  theme.title = dark ? "Use light mode" : "Use dark mode";
  theme.setAttribute("aria-label", theme.title);
  theme.replaceChildren(icon(dark ? "sun" : "moon"));
};
void load();
