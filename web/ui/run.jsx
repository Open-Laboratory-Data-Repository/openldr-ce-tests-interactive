import React, { useEffect, useMemo, useState } from "react";
import { Pause, Play, Square } from "lucide-react";
import {
  Button,
  Choice,
  Menu,
  State,
  Rich,
  HeaderBlock,
  Modal,
  read,
  write,
} from "./shared";
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
} from "./components/accordion";
import { Switch } from "./components/switch";
import { Label } from "./components/label";
import { Textarea } from "./components/textarea";
import { Progress } from "./components/progress";
import { Table, TableRow, TableBody, TableCell } from "./components/table";
import { Alert, AlertDescription } from "./components/alert";
import { Card } from "./components/card";
import { Inspector } from "./inspectors";
import {
  clock,
  banners,
  coverageLine,
  feedClock,
  feedTag,
  visibleFeed,
  whenStarted,
  liveCurrent,
  noteHint,
  requestLabel,
  markLabel,
  rowShown,
} from "../view.mjs";

function Events({ events, inspect }) {
  if (!events.length)
    return <small>No reported activity in the available feed.</small>;
  return events.map((e, i) => (
    <div className="event" key={e.eventId ?? i}>
      <time>{feedClock(e.t)}</time>
      <small>{feedTag(e.kind)}</small>
      <div className="message">
        {e.kind === "tool" && e.eventId ? (
          <Button
            variant="link"
            onClick={() =>
              inspect({
                type: "tool",
                id: e.eventId,
                label: e.label,
                row: e.row,
              })
            }
          >
            {e.label}
          </Button>
        ) : e.kind === "result" ? (
          e.error ? (
            "The tool returned an error."
          ) : (
            "The call finished."
          )
        ) : (
          <Rich text={e.text} />
        )}
      </div>
    </div>
  ));
}
// Replay of one row of a run that is not running: its whole event history from the run folder, read a
// page at a time from the start of the log. Mounted when the row opens.
function RowReplay({ api, row, inspect }) {
  const [state, setState] = useState({ events: [], next: 0, busy: false, problem: "", loaded: false });
  async function more(from) {
    setState((s) => ({ ...s, busy: true, problem: "" }));
    try {
      const r = await fetch(api + "/rows/" + row + "/events?from=" + from);
      if (!r.ok) throw Error();
      const j = await r.json();
      setState((s) => ({ events: [...s.events, ...j.events], next: j.next, busy: false, problem: "", loaded: true }));
    } catch {
      setState((s) => ({ ...s, busy: false, problem: "The row's events could not be loaded." }));
    }
  }
  useEffect(() => {
    more(0);
  }, [api, row]);
  return (
    <>
      {state.loaded ? (
        <Events events={state.events} inspect={inspect} />
      ) : (
        !state.problem && <small>Loading the row's events…</small>
      )}
      {state.problem && <p role="alert">{state.problem}</p>}
      {state.loaded && state.next !== null && (
        <Button size="sm" variant="outline" disabled={state.busy} onClick={() => more(state.next)}>
          Show more
        </Button>
      )}
    </>
  );
}
function Fold({ name, children, initial = false }) {
  return (
    <Accordion
      type="single"
      collapsible
      defaultValue={initial ? "item" : ""}
      className="panel px-4"
    >
      <AccordionItem value="item">
        <AccordionTrigger>{name}</AccordionTrigger>
        <AccordionContent>{children}</AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}
export function Run({ id, status }) {
  const api = "/api/runs/" + encodeURIComponent(id),
    [snapshot, setSnapshot] = useState(null),
    [error, setError] = useState(""),
    [attempt, retry] = useState(0);
  useEffect(() => {
    let alive = true,
      source,
      timer;
    const ctl = new AbortController();
    function accept(v) {
      if (alive) {
        setSnapshot({ v, at: Date.now() });
        setError("");
        document.title = v.title + " · OpenLDR";
      }
    }
    function connect() {
      if (!alive) return;
      source = new EventSource(api + "/stream");
      source.addEventListener("run", (e) => {
        try {
          accept(JSON.parse(e.data));
        } catch {
          status("Reconnecting");
        }
      });
      source.onopen = () => status("Live");
      source.onerror = () => {
        if (!alive) return;
        status("Reconnecting");
        if (source.readyState === EventSource.CLOSED)
          timer = setTimeout(connect, 5000);
      };
    }
    fetch(api, { signal: ctl.signal, cache: "no-store" })
      .then((r) => {
        if (!r.ok)
          throw Error(
            r.status === 404
              ? "Run not found."
              : "The server could not load this run.",
          );
        return r.json();
      })
      .then((v) => {
        accept(v);
        connect();
      })
      .catch((e) => {
        if (alive) {
          setError(e.message);
          status("Disconnected");
        }
      });
    return () => {
      alive = false;
      ctl.abort();
      source?.close();
      clearTimeout(timer);
    };
  }, [api, attempt, status]);
  return (
    <>
      {error ? (
        <p className="warn">
          {error}{" "}
          <Button variant="link" onClick={() => retry(attempt + 1)}>
            Retry
          </Button>
        </p>
      ) : snapshot ? (
        <Workspace
          key={id + "|" + snapshot.v.startedAt}
          snapshot={snapshot}
          api={api}
        />
      ) : (
        <p>Loading run…</p>
      )}
    </>
  );
}
function Workspace({ snapshot, api }) {
  const { v, at } = snapshot,
    s = v.scores,
    cur = v.current,
    initial =
      cur?.id ??
      v.rows.find((r) => ["fail", "bug"].includes(r.state))?.id ??
      v.rows[0]?.id;
  const [sections, setSections] = useState(() =>
      v.sections.filter((s) => s.ids.includes(initial)).map((s) => s.letter),
    ),
    [rows, setRows] = useState(initial ? [initial] : []),
    [follow, setFollow] = useState(true),
    [filter, setFilter] = useState("all"),
    [choice, inspect] = useState(null);
  const notesKey = "ti.notes." + v.id + "." + v.startedAt,
    [notes, setNotes] = useState(() => read(notesKey, {})),
    [note, setNote] = useState(null),
    [draft, setDraft] = useState(""),
    [problem, setProblem] = useState(""),
    [asking, setAsking] = useState(null),
    [agentNote, setAgentNote] = useState(null),
    [agentDraft, setAgentDraft] = useState(""),
    [sendProblem, setSendProblem] = useState(""),
    [sending, setSending] = useState(false);
  // The page's controls. The runner decides what each request does; the view shows the outcome.
  const ctl = v.controls || null,
    target = ctl?.target ?? null,
    can = !!ctl?.canControl && !!target,
    // Stop is the run's, so it needs only a live attempt, not a row.
    canStop = !!ctl?.canControl && !!ctl?.stop,
    requests = ctl?.requests ?? [],
    marks = new Map((v.marks ?? []).map((m) => [m.row, m]));
  async function control(body) {
    setSendProblem("");
    setSending(true);
    try {
      const r = await fetch(api + "/control", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (r.status === 202) return true;
      const j = await r.json().catch(() => ({}));
      setSendProblem("Not sent: " + (j.error || "the server refused it") + ".");
      return false;
    } catch {
      setSendProblem("Not sent: the server could not be reached.");
      return false;
    } finally {
      setSending(false);
    }
  }
  const aim = { attempt: target?.attempt, row: target?.row };
  // A note box and a confirmation hold the attempt and row they were opened for. When the live target
  // moves on, they no longer send: a repeated row ID in a new attempt is a different target.
  const same = (a) => !!a && !!target && !target.paused && target.attempt === a.attempt && target.row === a.row;
  const noteStale = !!agentNote && !same(agentNote);
  useEffect(() => {
    if (asking?.kind === "skip" && !same(asking)) {
      setAsking(null);
      setSendProblem("Not sent: the agent moved on from " + asking.row + " before you confirmed.");
    }
  }, [target?.attempt, target?.row, target?.paused, asking]);
  function openAgentNote(id) {
    setAgentNote({ attempt: target.attempt, row: id });
    setAgentDraft("");
    setSendProblem("");
  }
  async function sendAgentNote() {
    if (noteStale) return;
    if (await control({ kind: "note", attempt: agentNote.attempt, row: agentNote.row, text: agentDraft }))
      setAgentNote(null);
  }
  function controlActions(id) {
    if (!can || target.paused || target.row !== id) return [];
    return [
      ["Send note to agent", () => openAgentNote(id)],
      ["Skip row", () => setAsking({ kind: "skip", attempt: target.attempt, row: id })],
    ];
  }
  const feed = useMemo(() => visibleFeed(v.feed, v.feed.length), [v.feed]),
    byId = useMemo(() => new Map(v.rows.map((r) => [r.id, r])), [v.rows]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!cur) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [!!cur]);
  const current = liveCurrent(cur, Math.max(0, now - at));
  function reveal(id, scroll = false) {
    const sec = byId.get(id)?.section;
    if (!sec) return;
    setSections((prev) => (prev.includes(sec) ? prev : [...prev, sec]));
    setRows([id]);
    if (scroll) {
      setFilter("all");
      requestAnimationFrame(() =>
        document
          .getElementById("item-" + id)
          ?.scrollIntoView({ block: "center" }),
      );
    }
  }
  useEffect(() => {
    if (follow && cur) reveal(cur.id);
  }, [follow, cur?.id]);
  function changeNote(r, remove = false) {
    setDraft(notes[r] || "");
    setNote({ id: r, remove });
    setProblem("");
  }
  function saveNote() {
    const n = { ...notes };
    if (note.remove || !draft.trim()) delete n[note.id];
    else n[note.id] = draft.trim();
    if (!write(notesKey, n)) {
      setProblem("This browser could not save the note.");
      return;
    }
    setNotes(n);
    setNote(null);
  }
  function noteActions(id) {
    return [
      [notes[id] ? "Edit note" : "Add note", () => changeNote(id)],
      ...(notes[id] ? [["Remove note", () => changeNote(id, true)]] : []),
    ];
  }
  const rowFeed = new Map();
  for (const e of feed) {
    if (!rowFeed.has(e.row)) rowFeed.set(e.row, []);
    rowFeed.get(e.row).push(e);
  }
  const matches = (r) =>
    filter === "all" ||
    (filter === "issues" &&
      ["fail", "bug", "blocked", "interrupted"].includes(r.state)) ||
    (filter === "bug" && r.state === "bug") ||
    (filter === "notes" && notes[r.id]);
  const selected = v.sections
    .map((section) => ({
      ...section,
      items: section.ids
        .map((id) => byId.get(id))
        .filter((r) => r && matches(r)),
    }))
    .filter((section) => section.items.length);
  const global = feed.filter((e) => !e.row),
    latest = cur ? rowFeed.get(cur.id)?.[0] : null;
  return (
    <>
      <HeaderBlock
        title={v.title}
        meta={
          <>
            {[v.agent, v.model, whenStarted(v.startedAt)]
              .filter(Boolean)
              .join(" · ")}
          </>
        }
      />
      <div className="scorebar">
        <div className="controls">
          <State value={v.state} />
          {["pass", "fail", "bug", "blocked", "given"]
            .filter((k) => k !== "given" || s.counts[k])
            .map((k) => (
              <State key={k} value={k}>
                {s.counts[k]} {{ pass: "passed", fail: "failed" }[k] ?? k}
              </State>
            ))}
          <State value="todo">{s.total - s.scored} unscored</State>
        </div>
        {(v.state === "running" || v.state === "paused") && (
        <div
          className="controls actions"
          title={canStop ? undefined : "Run controls are available from the CLI."}
        >
          {!canStop && <small className="wide">Read only</small>}
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={
              target?.paused
                ? "Resume"
                : "Pause after " + (target?.row ?? "this row")
            }
            title={
              target?.paused
                ? "Resume"
                : "Pause after " + (target?.row ?? "this row")
            }
            disabled={!can || sending}
            onClick={() =>
              control({ kind: target.paused ? "resume" : "pause", ...aim })
            }
          >
            {target?.paused ? <Play /> : <Pause />}
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Stop"
            title="Stop"
            disabled={!canStop || sending}
            onClick={() => setAsking({ kind: "stop", ...ctl.stop })}
          >
            <Square />
          </Button>
        </div>
        )}
      </div>
      <div className="stack">
        {sendProblem && !agentNote && (
          <Alert className="warn" role="alert">
            <AlertDescription>{sendProblem}</AlertDescription>
          </Alert>
        )}
        {[...new Set([...banners({ ...v, current }), ...v.problems])].map(
          (m, i) => (
            <Alert className="warn" key={i}>
              <AlertDescription>{m}</AlertDescription>
            </Alert>
          ),
        )}
        {current && (
          <Card className="panel current gap-1">
            <div className="cardhead">
              <small className="eyebrow">
                {cur.id} · {cur.sectionTitle}
              </small>
              <Menu
                label={"Current row actions"}
                items={[
                  ["Show row " + cur.id, () => reveal(cur.id, true)],
                  ...(agentNote
                    ? [["Cancel note", () => setAgentNote(null)]]
                    : controlActions(cur.id)),
                ]}
              />
            </div>
            <h2>
              <Rich text={cur.step} />
            </h2>
            <small>Pass when</small>
            <p>
              <Rich text={cur.passWhen} />
            </p>
            {cur.needs?.length > 0 && (
              <small>
                Needs ·{" "}
                {cur.needs.map((n) => n.id + " (" + n.state + ")").join(", ")}
              </small>
            )}
            <div className="line">
              <small>
                {clock(current.elapsedMs)} of {clock(cur.limitMs)} · Started{" "}
                {feedClock(cur.startedAt)}
              </small>
            </div>
            <Progress
              aria-label="Row time used"
              value={Math.min(100, (100 * current.elapsedMs) / cur.limitMs)}
            />
            <h3 className="mt-3">Latest AI activity</h3>
            <Events events={latest ? [latest] : []} inspect={inspect} />
            {requests
              .filter((r) => r.row === cur.id && r.kind === "note")
              .map((r) => (
                <small key={r.id} className="request">
                  {requestLabel(r)}
                </small>
              ))}
            {agentNote && (
              <div className="stack agent-note">
                <Label htmlFor="agent-note">Note to the agent · {agentNote.row}</Label>
                <Textarea
                  id="agent-note"
                  maxLength={2000}
                  value={agentDraft}
                  onChange={(e) => setAgentDraft(e.target.value)}
                />
                <small>{noteHint(v.agent)}</small>
                {noteStale && (
                  <p role="alert">
                    The agent moved on from {agentNote.row}. This note can no longer be sent; copy it if you need it.
                  </p>
                )}
                {sendProblem && <p role="alert">{sendProblem}</p>}
                <div className="controls">
                  <Button
                    size="sm"
                    disabled={!agentDraft.trim() || sending || noteStale}
                    onClick={sendAgentNote}
                  >
                    Send note
                  </Button>
                </div>
              </div>
            )}
          </Card>
        )}
        <Fold name="Score details">
          <div className="summary-grid">
            {[
              ["Scored rows", s.scored + " / " + s.total, ""],
              ["Agent score", s.agent, "As the agent scored its rows"],
              [
                "Unattended score",
                s.unattended,
                [
                  s.helped?.length ? s.helped.length + " helped" : "",
                  s.skipped?.length ? s.skipped.length + " skipped" : "",
                  s.cutoff ? "counting stops at " + s.cutoff : "",
                ]
                  .filter(Boolean)
                  .join(" · ") || "No help from the operator",
              ],
              ["Reviewed score", s.reviewed, "Your review verdicts come later"],
              ["CLI only", s.cliOnly, "Of " + s.scored + " scored rows"],
              ["Baseline", s.baseline.score, coverageLine(s.baseline)],
            ].map(([k, n, sub]) => (
              <div key={k}>
                <small>{k}</small>
                <strong>{n}</strong>
                <small>{sub}</small>
              </div>
            ))}
          </div>
        </Fold>
        {requests.length > 0 && (
          <Fold name={"Requests to the agent (" + requests.length + ")"}>
            <Table className="note-table">
              <TableBody>
                {[...requests].reverse().map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>{r.row}</TableCell>
                    <TableCell>
                      {requestLabel(r)}
                      {r.text && (
                        <>
                          <br />
                          <small>{r.text}</small>
                        </>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Fold>
        )}
        <Fold name={"Review notes (" + Object.keys(notes).length + ")"}>
          {Object.keys(notes).length ? (
            <Table className="note-table">
              <TableBody>
                {Object.entries(notes).map(([id, n]) => (
                  <TableRow key={id}>
                    <TableCell>{id}</TableCell>
                    <TableCell>{n}</TableCell>
                    <TableCell>
                      <Menu
                        label={"Note actions for " + id}
                        items={[
                          [
                            "View row",
                            () => {
                              setFollow(false);
                              reveal(id, true);
                            },
                          ],
                          ...noteActions(id),
                        ]}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <small>Your saved notes appear here.</small>
          )}
        </Fold>
        <div className="split">
          <h2>
            Full checklist <small>{v.rows.length} rows</small>
          </h2>
          <div className="controls">
            <Switch
              id="follow"
              checked={follow}
              onCheckedChange={(b) => {
                setFollow(b);
                if (b) setFilter("all");
              }}
            />
            <Label htmlFor="follow">Follow active row</Label>
            <Choice
              label="Show rows"
              value={filter}
              onChange={(f) => {
                setFilter(f);
                setFollow(false);
                if (f !== "all") setSections(v.sections.map((s) => s.letter));
              }}
              options={[
                ["all", "All rows"],
                ["issues", "Needs attention"],
                ["bug", "Bugs for review"],
                ["notes", "With notes"],
              ]}
            />
          </div>
        </div>
        <Accordion
          type="multiple"
          className="panel section-body"
          value={sections}
          onValueChange={(a) => {
            setFollow(false);
            setSections(a);
          }}
        >
          {selected.map((sec) => (
            <AccordionItem key={sec.letter} value={sec.letter}>
              <AccordionTrigger>
                {sec.letter}. {sec.title}
                <small className="ml-auto">
                  {
                    sec.ids.filter((id) =>
                      ["pass", "fail", "bug", "given", "blocked"].includes(
                        byId.get(id)?.state,
                      ),
                    ).length
                  }{" "}
                  / {sec.ids.length} scored
                </small>
              </AccordionTrigger>
              <AccordionContent>
                <Accordion
                  type="multiple"
                  value={rows}
                  onValueChange={(a) => {
                    setFollow(false);
                    setRows(a);
                  }}
                >
                  {sec.items.map((r) => (
                    <AccordionItem key={r.id} value={r.id} id={"item-" + r.id}>
                      <div className="rowhead">
                        <AccordionTrigger>
                          <span className="row-title">
                            <b>{r.id}</b>
                            <span>
                              <Rich text={r.step} />
                            </span>
                          </span>
                        </AccordionTrigger>
                        {marks.get(r.id)?.kind === "helped" && (
                          <small className="mark">Helped</small>
                        )}
                        <State value={rowShown(r, marks.get(r.id)).state} />
                        <Menu
                          label={"Actions for " + r.id}
                          noted={!!notes[r.id]}
                          items={[...noteActions(r.id), ...controlActions(r.id)]}
                        />
                      </div>
                      <AccordionContent>
                        <div className="rowbody stack">
                          <p>
                            <b>Pass when</b> · <Rich text={r.passWhen} />
                          </p>
                          <small>Via · {r.via || "Not recorded"}</small>
                          {marks.get(r.id) && <small>{markLabel(marks.get(r.id))}</small>}
                          {(r.note || r.score) && (
                            <p>
                              {rowShown(r, marks.get(r.id)).late && (
                                <small>Written after the skip, not counted · </small>
                              )}
                              <strong>{r.score}</strong> <Rich text={r.note} />
                            </p>
                          )}
                          <section>
                            <h3>Reported AI activity</h3>
                            {v.kind === "folder" && v.state !== "running" ? (
                              <RowReplay api={api} row={r.id} inspect={inspect} />
                            ) : (
                              <Events
                                events={rowFeed.get(r.id) ?? []}
                                inspect={inspect}
                              />
                            )}
                          </section>
                          <div className="controls">
                            <small>Evidence</small>
                            {r.evidence.length ? (
                              r.evidence.map((e) => (
                                <Button
                                  key={e.ref}
                                  size="sm"
                                  variant="outline"
                                  onClick={() =>
                                    inspect({
                                      type: "evidence",
                                      id: e.ref,
                                      label: e.label,
                                      row: r.id,
                                    })
                                  }
                                >
                                  {e.label}
                                </Button>
                              ))
                            ) : (
                              <small>None</small>
                            )}
                          </div>
                        </div>
                      </AccordionContent>
                    </AccordionItem>
                  ))}
                </Accordion>
              </AccordionContent>
            </AccordionItem>
          ))}
          {!selected.length && <p className="pad meta">No matching rows.</p>}
        </Accordion>
        {global.length > 0 && (
          <Fold name={"Run activity (" + global.length + ")"}>
            <Events events={global} inspect={inspect} />
          </Fold>
        )}
      </div>
      {choice && (
        <Inspector
          key={choice.type + choice.id}
          api={api}
          choice={choice}
          close={() => inspect(null)}
        />
      )}
      {asking && (
        <Modal
          title={asking.kind === "stop" ? "Stop the run" : "Skip " + asking.row}
          description={
            asking.kind === "stop"
              ? "The agent stops now and the run ends. Stopped at is written in the results. The run cannot be resumed."
              : "The agent leaves " + asking.row + " unscored and goes on with the next row. The unattended score counts it as failed."
          }
          close={() => setAsking(null)}
        >
          {sendProblem && <p role="alert">{sendProblem}</p>}
          <div className="controls">
            <Button
              variant={asking.kind === "stop" ? "destructive" : "default"}
              disabled={sending}
              onClick={async () => {
                if (await control({ kind: asking.kind, attempt: asking.attempt, row: asking.row })) setAsking(null);
              }}
            >
              {asking.kind === "stop" ? "Stop run" : "Skip row"}
            </Button>
            <Button variant="ghost" onClick={() => setAsking(null)}>
              Cancel
            </Button>
          </div>
        </Modal>
      )}
      {note && (
        <Modal
          title={
            (note.remove ? "Remove note" : "Review note") + " · " + note.id
          }
          description={
            note.remove
              ? "Remove this note from this run?"
              : "Saved in this browser. The row verdict stays unchanged."
          }
          close={() => setNote(null)}
        >
          {!note.remove && (
            <Textarea
              aria-label="Review note"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          )}{" "}
          {problem && <p role="alert">{problem}</p>}
          <Button onClick={saveNote}>
            {note.remove ? "Remove note" : "Save note"}
          </Button>
        </Modal>
      )}
    </>
  );
}
