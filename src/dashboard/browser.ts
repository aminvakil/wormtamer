import type { DashboardData, DashboardReview } from "../dashboard.js";

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const search = element<HTMLInputElement>("search");
const repository = element<HTMLSelectElement>("repository");
const statusFilter = element<HTMLSelectElement>("status");
const refresh = element<HTMLButtonElement>("refresh");
const rows = element<HTMLTableSectionElement>("reviews");
const empty = element<HTMLDivElement>("empty");
const error = element<HTMLParagraphElement>("error");
const connection = element<HTMLParagraphElement>("connection");
const action = element<HTMLParagraphElement>("action");
const continuing = new Set<string>();
const viewButtons = document.querySelectorAll<HTMLButtonElement>("[data-view]");
const labels: Record<DashboardReview["status"], string> = {
  queued: "Queued", waiting_ci: "Waiting for CI", reviewing: "Reviewing", wrapping_up: "Wrapping up", publishing: "Publishing",
  completed: "Completed", incomplete: "Incomplete", equivalent: "Equivalent patch", obsolete: "Obsolete", failed: "Failed",
};
const terminal = new Set(["completed", "incomplete", "equivalent", "obsolete", "failed"]);
const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
let data: DashboardData | undefined;
let view = "queue";
let busy = false;
let timer: ReturnType<typeof setTimeout>;
let rendered = "";

function text<K extends keyof HTMLElementTagNameMap>(tag: K, value: string, className = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.textContent = value;
  node.className = className;
  return node;
}
function link(label: string, url: string, className = "") {
  const node = text("a", label, className);
  node.href = url;
  node.target = "_blank";
  node.rel = "noopener noreferrer";
  return node;
}
function time(value: number) {
  const node = text("time", dateFormat.format(value));
  node.dateTime = new Date(value).toISOString();
  node.title = new Date(value).toLocaleString();
  return node;
}
function reviewRow(review: DashboardReview) {
  const row = document.createElement("tr");
  const mr = row.insertCell();
  mr.append(link(`${review.project.split("/").at(-1)} !${review.mr}`, review.url, "mr-link"), text("p", review.project, "secondary"));
  const head = text("code", review.head.slice(0, 8));
  head.title = review.head;
  row.insertCell().append(head);
  const state = row.insertCell();
  const badge = text("span", "", `badge ${review.status}`);
  badge.append(text("span", "", "dot"), document.createTextNode(labels[review.status]));
  state.append(badge);
  if (review.error) state.append(text("p", review.error, "secondary error-category"));
  if (review.status !== review.workflowStatus) state.append(text("p", `Last workflow state: ${labels[review.workflowStatus]}`, "secondary"));
  const task = row.insertCell();
  task.className = "task";
  const taskLabel = review.outcome ?? review.taskStatus ?? "unavailable";
  task.append(text("span", taskLabel.charAt(0).toUpperCase() + taskLabel.slice(1)));
  if (review.startedAt !== null) {
    const started = text("p", "Started ", "secondary");
    started.append(time(review.startedAt));
    task.append(started);
  }
  const finished = row.insertCell();
  finished.className = "time";
  finished.append(review.endedAt === null ? text("span", "—") : time(review.endedAt));
  const result = row.insertCell();
  result.className = "result";
  if (review.reviewUrl) result.append(link("Review ↗", review.reviewUrl));
  if (review.continueTaskId !== null) {
    const button = text("button", continuing.has(review.key) ? "Continuing…" : "Continue", "continue-review");
    button.type = "button";
    button.disabled = continuing.has(review.key);
    button.setAttribute("aria-label", `Continue ${review.project} !${review.mr} at ${review.head.slice(0, 8)}`);
    button.addEventListener("click", () => { void continueReview(review, button); });
    result.append(button);
  } else if (!review.reviewUrl) result.append(text("span", "—", "muted"));
  return row;
}
async function continueReview(review: DashboardReview, button: HTMLButtonElement) {
  if (continuing.has(review.key) || review.continueTaskId === null) return;
  continuing.add(review.key);
  const hadFocus = document.activeElement === button;
  button.disabled = true;
  button.textContent = "Continuing…";
  action.hidden = true;
  try {
    const response = await fetch(`./api/reviews/${review.key}/continue`, {
      method: "POST", headers: { "X-Wormtamer-Task": String(review.continueTaskId) },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(response.status === 409
        ? "This review is no longer eligible to continue. Refresh to see its current state."
        : "Could not queue continuation. Refresh before trying again.");
    }
    button.textContent = "Queued";
    action.textContent = `Continuation queued for ${review.project} !${review.mr}. View Queue for progress.`;
    action.className = "action-banner";
  } catch (failure) {
    button.disabled = false;
    button.textContent = "Continue";
    action.textContent = failure instanceof Error && failure.name === "Error" ? failure.message
      : "Could not confirm continuation. Refresh before trying again.";
    action.className = "error-banner";
  } finally {
    action.hidden = false;
    continuing.delete(review.key);
    if (hadFocus && (document.activeElement === button || document.activeElement === document.body)) action.focus({ preventScroll: true });
    rendered = "";
    await load();
  }
}
function showEmpty(title: string, description: string) {
  empty.replaceChildren(text("strong", title), text("p", description));
  empty.hidden = false;
}
function render() {
  if (!data) return;
  const all = data.reviews;
  const count = (statuses: string[]) => all.filter((review) => statuses.includes(review.status)).length;
  element("count-active").textContent = String(count(["reviewing", "wrapping_up", "publishing"]));
  element("count-queued").textContent = String(count(["queued"]));
  element("count-ci").textContent = String(count(["waiting_ci"]));
  element("count-completed").textContent = String(count(["completed"]));
  element("count-incomplete").textContent = String(count(["incomplete"]));
  element("count-failed").textContent = String(count(["failed"]));
  element("count-queue").textContent = String(all.filter((review) => !terminal.has(review.status)).length);
  element("count-history").textContent = String(all.filter((review) => terminal.has(review.status)).length);
  const query = search.value.trim().toLowerCase();
  const filtered = all.filter((review) =>
    (view === "all" || (view === "history") === terminal.has(review.status)) &&
    (!repository.value || review.project === repository.value) &&
    (!statusFilter.value || review.status === statusFilter.value) &&
    (!query || `${review.project} !${review.mr} ${review.head}`.toLowerCase().includes(query)),
  );
  const priority = (review: DashboardReview) => ["reviewing", "wrapping_up", "publishing"].includes(review.status) ? 0 : terminal.has(review.status) ? 2 : 1;
  filtered.sort((a, b) => priority(a) - priority(b) || (b.endedAt ?? 0) - (a.endedAt ?? 0));
  // Leave focused links and action buttons in place during automatic refreshes.
  if (rows.contains(document.activeElement)) return;
  const signature = JSON.stringify([filtered, [...continuing]]);
  if (signature !== rendered) {
    rows.replaceChildren(...filtered.map(reviewRow));
    rendered = signature;
  }
  empty.hidden = filtered.length > 0;
  if (!filtered.length) {
    if (query || repository.value || statusFilter.value) showEmpty("No matching reviews", "Try another search or clear the filters.");
    else if (view === "queue") showEmpty("The queue is clear", "New eligible merge requests appear after the next GitLab scan.");
    else showEmpty("No reviews yet", "Review history will appear here as merge requests are processed.");
  }
  element("visible-count").textContent = `${filtered.length} ${filtered.length === 1 ? "revision" : "revisions"}`;
}
function updateRepositories() {
  const projects = [...new Set([...data!.repositories, ...data!.reviews.map((review) => review.project)])].sort();
  const current = Array.from(repository.options).slice(1).map((option) => option.value);
  if (JSON.stringify(projects) === JSON.stringify(current)) return;
  const selected = repository.value;
  repository.replaceChildren(new Option("All repositories", ""), ...projects.map((project) => new Option(project, project)));
  repository.value = projects.includes(selected) ? selected : "";
}
async function load() {
  if (busy) return;
  busy = true;
  clearTimeout(timer);
  refresh.disabled = true;
  try {
    const response = await fetch("./api/status", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error("Refresh failed");
    data = await response.json() as DashboardData;
    updateRepositories();
    render();
    error.hidden = true;
    connection.textContent = `Updated ${new Date(data.refreshedAt).toLocaleTimeString()}`;
  } catch {
    connection.textContent = "Updates unavailable";
    error.textContent = data
      ? "Could not refresh. Showing the last successful snapshot; retrying automatically."
      : "Could not load review state. Check the service connection; retrying automatically.";
    error.hidden = false;
    if (!data) showEmpty("Review state unavailable", "Use Refresh to try again.");
  } finally {
    busy = false;
    refresh.disabled = false;
    timer = setTimeout(() => { void load(); }, 10_000);
  }
}
for (const [value, label] of Object.entries(labels)) statusFilter.add(new Option(label, value));
for (const button of viewButtons) button.addEventListener("click", () => {
  view = button.dataset.view!;
  for (const other of viewButtons) other.setAttribute("aria-pressed", String(other === button));
  render();
});
search.addEventListener("input", render);
repository.addEventListener("change", render);
statusFilter.addEventListener("change", render);
rows.addEventListener("focusout", () => { setTimeout(render, 0); });
refresh.addEventListener("click", () => { void load(); });
void load();
