// The live page. Read only: it shows the run the server streams, and asks before showing held evidence.
import { rowLabel, clock, coverageLine, banners, createSelection, openSections, liveCurrent, feedTag, feedClock, whenStarted } from '/view.mjs';

const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids);
  return e;
}

const STATE_TEXT = { running: 'Running', idle: 'Quiet', stopped: 'Stopped', finished: 'Finished', missing: 'No run yet', paused: 'Paused', failed: 'Failed', starting: 'Starting' };
// The run this page shows: ?run=<id>. With none, the page lists the runs.
const runId = new URLSearchParams(location.search).get('run');
const api = runId ? `/api/runs/${encodeURIComponent(runId)}` : null;
const SCORED = ['pass', 'fail', 'bug', 'blocked', 'given'];
const CHIP = { pass: 'pass', fail: 'fail', bug: 'bug', blocked: 'blocked', given: 'given', todo: 'todo', open: 'now', ended: 'ended', interrupted: 'interrupted' };
const FEED_SHOWN = 80;
const VERDICTS_SHOWN = 30;
const PROBLEMS_SHOWN = 50;

let view = null;
let receivedAt = 0;
let feedKey = '';
let rowsKey = '';
let resultsKey = '';
// Sections the operator opened or closed by hand stay that way; the rest follow the current row.
const userOpen = new Map();
// The evidence shown belongs to one row and one file. A slower answer for an older choice is dropped.
const selection = createSelection();
let blobUrl = '';

// Tabs on phones, as in the mockup: click, or the arrow keys, Home and End.
const main = document.querySelector('main');
const tabs = [...document.querySelectorAll('[role="tab"]')];
function selectTab(tab, focus = false) {
  main.dataset.tab = tab.dataset.tab;
  for (const item of tabs) {
    item.setAttribute('aria-selected', String(item === tab));
    item.tabIndex = item === tab ? 0 : -1;
  }
  if (focus) tab.focus();
}
for (const [index, tab] of tabs.entries()) {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (event) => {
    const key = event.key;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    const next = key === 'Home' ? 0 : key === 'End' ? tabs.length - 1
      : (index + (key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    selectTab(tabs[next], true);
  });
}
// Closing the row ends its evidence choice. The Close button does it at once; the close event covers
// Escape, and running twice does no harm.
function endRow() {
  selection.drop();
  clearEvidence();
}
for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => { endRow(); button.closest('dialog').close(); });
}
$('row-dialog').addEventListener('close', endRow);
$('row-dialog').addEventListener('cancel', endRow);

// A rebuild keeps keyboard focus on the same item when that item is still on the page.
function focusedKey(box) {
  const active = document.activeElement;
  return active && box.contains(active) ? active.dataset.key ?? null : null;
}
function restoreFocus(box, key) {
  if (key) box.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
}

function render(v) {
  view = v;
  receivedAt = Date.now();
  const stateText = STATE_TEXT[v.state] ?? v.state;
  document.title = `${v.title} · ${stateText}`;
  $('title').textContent = v.title;
  $('run-state').textContent = stateText;
  $('run-state').dataset.mode = v.state;
  $('model').textContent = v.model || 'Model not written yet';
  $('agent').textContent = v.agent && v.kind === 'folder' ? `Agent ${v.agent}` : '';

  const s = v.scores;
  const counts = `${s.counts.pass} pass · ${s.counts.fail} fail · ${s.counts.bug} bug · ${s.counts.blocked} blocked`;
  $('m-scored').textContent = `${s.scored} / ${s.total}`;
  $('m-counts').textContent = counts;
  $('m-unattended').textContent = String(s.unattended);
  $('m-agent').textContent = `Agent ${s.agent} · Reviewed ${s.reviewed}`;
  $('m-cli').textContent = String(s.cliOnly);
  $('m-cli-of').textContent = `Of ${s.scored} scored rows`;
  $('m-base').textContent = String(s.baseline.score);
  $('m-coverage').textContent = coverageLine(s.baseline);
  $('mobile-score').textContent = `CLI only ${s.cliOnly} · ${coverageLine(s.baseline)}`;
  $('verdict-count').textContent = counts;

  tick();
  renderFeed(v);
  renderRows(v);
  renderResults(v);
}

// The server sends a new view only when the run changes, so the clock and the time limit banner move
// here, once a second, from the last view.
function tick() {
  if (!view) return;
  const live = { ...view, current: liveCurrent(view.current, Date.now() - receivedAt) };
  const lines = banners(live);
  const box = $('banners');
  if (lines.join('\n') !== [...box.children].map((p) => p.textContent).join('\n')) {
    box.replaceChildren(...lines.map((t) => el('p', { class: 'banner', text: t })));
  }
  renderCurrent(live);
}
setInterval(tick, 1000);

function renderCurrent(v) {
  const c = v.current;
  $('current-criteria').hidden = !c;
  $('current-time').hidden = !c;
  if (!c) {
    $('current-id').textContent = '';
    $('current-text').textContent = v.state === 'missing' ? 'No run yet.' : 'No row is open.';
    $('current-section').textContent = '';
    return;
  }
  $('current-id').textContent = c.id;
  $('current-text').textContent = c.step;
  $('current-section').textContent = `${c.section}. ${c.sectionTitle}`;
  $('current-pass').textContent = c.passWhen;
  $('current-needs').textContent = c.needs.map((n) => rowLabel(n.id, n.state)).join(' · ') || 'Nothing';
  $('current-clock').textContent = `${clock(c.elapsedMs)} of ${clock(c.limitMs)}`;
  $('current-started').textContent = `Started ${c.startedAt.slice(11, 16)}`;
  const bar = $('current-progress');
  bar.max = c.limitMs;
  bar.value = Math.min(c.elapsedMs, c.limitMs);
  bar.setAttribute('aria-label', `Time used in ${c.id}`);
  bar.textContent = $('current-clock').textContent;
}

function renderFeed(v) {
  const key = JSON.stringify(v.feed.slice(0, FEED_SHOWN));
  if (key === feedKey) return;
  feedKey = key;
  const box = $('activity');
  const focus = focusedKey(box);
  $('activity').replaceChildren(...v.feed.slice(0, FEED_SHOWN).map((e) => el('div', { class: 'event' },
    el('time', { datetime: e.t, text: feedClock(e.t) }),
    // A score line's tag is "score": "verdict" already names the result cards.
    el('p', {}, el('span', { class: `tag ${e.kind === 'verdict' ? 'score' : e.kind}`, text: feedTag(e.kind) }), feedBody(e)))));
  restoreFocus(box, focus);
}

// A tool line is a button that opens its cleaned call; a result line says only how the call ended.
function feedBody(e) {
  if (e.kind === 'tool' && e.eventId) {
    const b = el('button', { type: 'button', class: 'tool-link', 'data-key': `tool:${e.eventId}`, text: e.label });
    b.addEventListener('click', () => openTool(e));
    return b;
  }
  if (e.kind === 'result') return e.error ? 'The call ended with an error.' : 'The call finished.';
  return e.text;
}

// The cleaned call, in the row dialog's evidence area. The server cleaned it again before sending.
async function openTool(e) {
  endRow();
  const dialog = $('row-dialog');
  dialog.dataset.mode = 'tool';
  $('row-title').textContent = 'Tool call';
  $('row-step').textContent = e.label;
  const token = selection.take();
  const box = $('evidence-view');
  box.replaceChildren(el('p', { class: 'muted', text: 'Loading' }));
  if (!dialog.open) dialog.showModal();
  let res;
  let d;
  try {
    res = await fetch(`${api}/tools/${encodeURIComponent(e.eventId)}`, { cache: 'no-store' });
    if (res.status === 200) d = await res.json();
  } catch {
    if (selection.current(token)) box.replaceChildren(el('p', { class: 'problem', text: 'The server could not be reached.' }));
    return;
  }
  if (!selection.current(token)) return;
  if (!d) return box.replaceChildren(el('p', { class: 'problem', text: res.status === 404 ? 'This call is no longer in the run.' : `The server answered ${res.status}.` }));
  const parts = [el('p', { class: 'muted', text: [d.server, d.tool].filter(Boolean).join(' · ') + (d.row ? ` · row ${d.row}` : '') })];
  parts.push(el('h3', { text: 'Arguments' }));
  const args = typeof d.args === 'string' ? d.args : JSON.stringify(d.args, null, 2);
  parts.push(el('pre', { text: args === '{}' ? 'None shown' : args }));
  if (d.more?.length) {
    parts.push(el('h3', { text: 'Not shown' }));
    parts.push(el('ul', {}, ...d.more.map((f) => el('li', { text: `${f.name}: ${f.kind}, ${f.size} bytes` }))));
  }
  parts.push(el('h3', { text: d.result?.error ? 'Result (error)' : 'Result' }));
  parts.push(el('pre', { text: d.result ? d.result.text : 'No result yet' }));
  box.replaceChildren(el('div', { class: 'tool-detail' }, ...parts));
}

// The squares are rebuilt only when a row's state or the current row changes. Only the sections near the
// current row start open, so the results stay close by on a wide screen.
function renderRows(v) {
  const key = `${v.current?.id ?? ''}|${v.rows.map((r) => `${r.id}:${r.state}`).join(',')}`;
  if (key === rowsKey) return;
  rowsKey = key;
  const byId = new Map(v.rows.map((r) => [r.id, r]));
  const near = openSections(v.sections, v.current?.id ?? v.rows.find((r) => r.state === 'todo')?.id ?? null);
  const box = $('rows');
  const focus = focusedKey(box);
  $('rows-count').textContent = `${v.sections.length} sections · ${v.rows.length} rows`;
  box.replaceChildren(...v.sections.map((s) => {
    const scored = s.ids.filter((id) => SCORED.includes(byId.get(id)?.state)).length;
    // A folded section is a small pill showing its letter and count. Its label names it in full.
    const summary = el('summary', { 'data-key': `section:${s.letter}`, title: s.title, 'aria-label': `${s.letter}, ${s.title}, ${scored} of ${s.ids.length} scored` },
      el('b', { text: s.letter }), el('span', { class: 'sec-name', text: `· ${s.title}` }), el('small', { text: `${scored}/${s.ids.length}` }));
    const group = el('details', { class: 'row-group' }, summary,
      el('div', { class: 'chips' }, ...s.ids.map((id) => {
        const r = byId.get(id);
        const b = el('button', { type: 'button', class: `chip ${CHIP[r.state] ?? 'unknown'}`, 'aria-label': rowLabel(id, r.state), 'data-key': id, text: id });
        if (r.state === 'open') b.setAttribute('aria-current', 'step');
        b.addEventListener('click', () => openRow(id));
        return b;
      })));
    // The section holding the keyboard focus never folds under it.
    const holdsFocus = focus === `section:${s.letter}` || s.ids.includes(focus);
    group.open = userOpen.get(s.letter) ?? (holdsFocus || near.has(s.letter));
    summary.addEventListener('click', () => userOpen.set(s.letter, !group.open));
    return group;
  }));
  restoreFocus(box, focus);
}

function renderResults(v) {
  const done = v.rows.filter((r) => SCORED.includes(r.state))
    .sort((a, b) => String(b.endedAt ?? '').localeCompare(String(a.endedAt ?? '')))
    .slice(0, VERDICTS_SHOWN);
  const key = JSON.stringify([v.problems, done.map((r) => [r.id, r.state, r.via, r.note, r.score, r.startedAt, r.endedAt])]);
  if (key === resultsKey) return;
  resultsKey = key;
  const box = $('view-results');
  const focus = focusedKey(box);
  const problems = v.problems.slice(0, PROBLEMS_SHOWN).map((p) => el('p', { class: 'problem', text: p }));
  if (v.problems.length > PROBLEMS_SHOWN) problems.push(el('p', { class: 'problem', text: `and ${v.problems.length - PROBLEMS_SHOWN} more` }));
  $('problems').replaceChildren(...problems);
  $('verdicts').replaceChildren(...done.map((r) => {
    const took = r.startedAt && r.endedAt ? clock(new Date(r.endedAt) - new Date(r.startedAt)) : '';
    const button = el('button', { type: 'button', class: 'text', 'data-key': r.id, text: `View ${r.id}` });
    button.addEventListener('click', () => openRow(r.id));
    return el('div', { class: 'verdict' },
      el('div', {}, el('b', { text: r.id }), el('span', { class: `label ${r.state}`, text: r.state.toUpperCase() }),
        el('small', { text: [r.via, took].filter(Boolean).join(' · ') })),
      el('p', { text: r.note || r.score }),
      button);
  }));
  restoreFocus(box, focus);
}

function openRow(id) {
  endRow();
  $('row-dialog').dataset.mode = 'row';
  const r = view.rows.find((x) => x.id === id);
  $('row-title').textContent = `Row ${r.id}`;
  $('row-step').textContent = r.step;
  $('row-pass').textContent = r.passWhen;
  $('row-state').textContent = rowLabel(r.id, r.state).slice(r.id.length + 2);
  $('row-score').textContent = [r.score, r.note].filter(Boolean).join(' · ') || 'Not scored yet';
  $('row-via').textContent = r.via || 'Not written';
  $('row-evidence').replaceChildren(...(r.evidence.length ? r.evidence.map((e) => {
    const b = el('button', { type: 'button', text: e.label });
    b.addEventListener('click', () => showEvidence(r, e, '', selection.take()));
    return b;
  }) : [el('p', { class: 'muted', text: 'None' })]));
  $('row-dialog').showModal();
}

const kb = (n) => (n < 1024 ? `${n} bytes` : `${Math.round(n / 1024)} KB`);

function clearEvidence() {
  if (blobUrl) URL.revokeObjectURL(blobUrl);
  blobUrl = '';
  $('evidence-view').replaceChildren();
}

// Every await is followed by a check that this is still the operator's choice. An image is shown from
// the bytes of this one checked answer, so it cannot turn into a different file or a refusal later.
async function showEvidence(row, e, note, token) {
  if (!selection.current(token)) return;
  clearEvidence();
  const box = $('evidence-view');
  box.replaceChildren(el('p', { class: 'muted', text: 'Loading' }));
  const url = `${api}/evidence/${encodeURIComponent(e.ref)}`;
  let res;
  let body;
  try {
    res = await fetch(url, { cache: 'no-store' });
    if (res.status === 200) body = (res.headers.get('content-type') ?? '').startsWith('image/') ? await res.blob() : await res.text();
    else if (res.status === 423) body = await res.json();
  } catch {
    if (selection.current(token)) box.replaceChildren(el('p', { class: 'problem', text: 'The server could not be reached.' }));
    return;
  }
  if (!selection.current(token)) return;
  if (res.status === 200) {
    if (body instanceof Blob) {
      blobUrl = URL.createObjectURL(body);
      box.replaceChildren(el('img', { alt: `${e.label} for ${row.id}`, src: blobUrl }));
    } else {
      box.replaceChildren(el('pre', { text: body }));
    }
    return;
  }
  if (res.status === 423) return heldCard(row, e, body, note, token);
  box.replaceChildren(el('p', { class: 'problem', text: res.status === 404 ? 'This file is no longer there.' : `The server answered ${res.status}.` }));
}

// A held file is shown only after the operator says so, for the exact file version and run on this card.
// After a conflict the card is fetched again and the operator is asked again; nothing retries alone.
function heldCard(row, e, card, note, token) {
  const parts = [
    el('p', {}, el('strong', { text: `${e.label} for ${card.row}` }), ` · ${kb(card.size)}`),
  ];
  if (note) parts.push(el('p', { class: 'warn', text: note }));
  if (!card.run) {
    parts.push(el('p', { text: 'This run has no Model or Started line yet, so its evidence cannot be released.' }));
    return $('evidence-view').replaceChildren(el('div', { class: 'held' }, ...parts));
  }
  const releasing = card.decision === 'held';
  parts.push(el('p', { class: releasing ? 'warn' : '', text: releasing
    ? 'This row may show a password or a key. Release it only if this screen is private.'
    : 'This checklist shows evidence only after you approve each file.' }));
  const button = el('button', { type: 'button', class: 'primary', text: releasing ? 'Release' : 'Approve' });
  button.addEventListener('click', async () => {
    button.disabled = true;
    let res;
    try {
      res = await fetch(`${api}/evidence/${encodeURIComponent(e.ref)}/release`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version: card.version, run: card.run }),
      });
    } catch {
      button.disabled = false;
      return;
    }
    if (!selection.current(token)) return;
    if (res.status === 204) return showEvidence(row, e, '', token);
    if (res.status === 409) return showEvidence(row, e, 'The file or the run changed since this card was shown. Check it again.', token);
    showEvidence(row, e, `The server refused this (${res.status}).`, token);
  });
  parts.push(button);
  $('evidence-view').replaceChildren(el('div', { class: 'held' }, ...parts));
}

function link(up) {
  $('link').textContent = up ? 'Live' : 'Reconnecting';
  $('link').dataset.down = String(!up);
}

// EventSource retries by itself after a network drop. If the server refused the stream, it gives up, so
// the page starts a new one a little later.
function connect() {
  const es = new EventSource(`${api}/stream`);
  es.addEventListener('run', (ev) => { try { render(JSON.parse(ev.data)); } catch { /* a broken event waits for the next */ } });
  es.addEventListener('open', () => link(true));
  es.addEventListener('error', () => {
    link(false);
    if (es.readyState === EventSource.CLOSED) setTimeout(connect, 5000);
  });
}
// The runs list: the kit run, then each run folder, newest first.
async function showRuns() {
  $('run-ui').hidden = true;
  $('runs-list').hidden = false;
  document.title = 'Checklist runs';
  let list;
  try {
    const res = await fetch('/api/runs', { cache: 'no-store' });
    list = await res.json();
    link(true);
  } catch {
    link(false);
    $('runs').replaceChildren(el('p', { class: 'problem', text: 'The server could not be reached.' }));
    return;
  }
  $('runs').replaceChildren(...list.map((r) => el('a', { class: 'run-card', href: `/?run=${encodeURIComponent(r.id)}` },
    el('b', { text: r.id === 'kit' ? `${r.title} · kit run` : r.title }),
    el('span', { class: 'run-score', text: `${r.scored} / ${r.total}` }),
    el('span', { class: 'run-meta', text: [r.id === 'kit' ? 'The kit\'s own run' : `Agent ${r.agent}`, STATE_TEXT[r.state] ?? r.state, whenStarted(r.startedAt)].filter(Boolean).join(' · ') }),
    el('span', { class: 'run-id', text: r.id }))));
}

if (api) connect(); else showRuns();
