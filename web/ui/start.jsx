// The Start screen: pick a checklist, an agent and its model, the rows, and Reuse or Clean; see what the
// server says the run would cover and what blocks it; then start it. Clean with an earlier install in the
// way offers to remove it first, exactly as the server listed it.
import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button, Choice, HeaderBlock, Modal, runLink } from "./shared";
import { CLONE_MINUTES } from "../view.mjs";
import { Input } from "./components/input";
import { Label } from "./components/label";
import { RadioGroup, RadioGroupItem } from "./components/radio-group";

const IN_THE_WAY = "Not started: an earlier install is in the way.";
const CHANGED = "The install changed since you opened this. Check the list again.";
// The server's own rule for a model ID, so neither action goes ahead with one it would refuse.
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,99}$/;
function modelProblem(model) {
  if (!model.trim()) return "Give a model ID.";
  if (!MODEL.test(model.trim())) return "A model ID starts with a letter or digit and uses only letters, digits and . _ : / -";
  return "";
}

const post = (path, body) =>
  fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));

function Field({ name, children }) {
  return (
    <Label className="field">
      <span>{name}</span>
      {children}
    </Label>
  );
}

// The picked rows as the run takes them: a whole section by its letter, else its rows, in checklist order.
export function rowsText(c, picked) {
  const words = [];
  for (const s of c.sections) {
    const ids = s.rows.map((r) => r.id);
    if (ids.every((id) => picked.has(id))) words.push(s.letter);
    else words.push(...ids.filter((id) => picked.has(id)));
  }
  return words.join(", ");
}

function removalLine(item) {
  return item.kind === "compose"
    ? "Containers and volumes of compose project " + item.project + " in " + item.dir +
        (item.volumes?.length ? " (volumes: " + item.volumes.join(", ") + ")" : "")
    : item.path;
}

function Ids({ ids }) {
  return <span className="ids">{ids.join(" ")}</span>;
}

export function StartScreen({ status = () => {} }) {
  const [list, setList] = useState(null),
    [loadError, setLoadError] = useState(false),
    [id, setId] = useState(""),
    [agent, setAgent] = useState(""),
    [model, setModel] = useState(""),
    [scope, setScope] = useState("whole"),
    [picked, setPicked] = useState(() => new Set()),
    [open, setOpen] = useState(null),
    [install, setInstall] = useState("clean"),
    [preview, setPreview] = useState(null),
    [again, setAgain] = useState(0),
    [message, setMessage] = useState(""),
    [confirm, setConfirm] = useState(null),
    [working, setWorking] = useState(false);
  const asked = useRef(0);

  useEffect(() => {
    fetch("/api/checklists", { cache: "no-store" })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((items) => {
        setList(items);
        status("Connected");
        const first = items.find((x) => !x.error);
        if (first) choose(first);
      })
      .catch(() => {
        setLoadError(true);
        status("Disconnected");
      });
  }, []);

  const usable = list?.filter((x) => !x.error) ?? [];
  const broken = list?.filter((x) => x.error) ?? [];
  const c = usable.find((x) => x.id === id);
  // Checklists whose settings do not load: named with the reason, never offered.
  const brokenNote = broken.map((x) => (
    <p key={x.id} className="meta">
      {x.id + " cannot be used: " + x.error}
    </p>
  ));
  function choose(next) {
    const first = Object.keys(next.agents)[0] ?? "";
    setId(next.id);
    setAgent(first);
    setModel(next.agents[first]?.model ?? "");
    setPicked(new Set());
    setOpen(null);
  }
  const rows = scope === "whole" ? null : c ? rowsText(c, picked) : "";
  const waiting = scope === "some" && !rows;
  // What the preview was asked for. A preview is shown, and acted on, only while it answers these inputs.
  const key = JSON.stringify([c?.id ?? null, rows, install]);

  // The preview, asked again 300 ms after the last change; any answer still on its way is dropped.
  useEffect(() => {
    const n = ++asked.current;
    if (!c || waiting) {
      setPreview(null);
      return;
    }
    const asking = key;
    const t = setTimeout(() => {
      post("/api/start/preview", { checklist: c.id, rows, install })
        .then((r) => {
          if (n === asked.current) setPreview({ key: asking, ...(r.status === 200 ? r.body : { chosen: [], setup: [], blockers: [r.body.error ?? "The preview could not be made."], removal: null }) });
        })
        .catch(() => {
          if (n === asked.current) setPreview({ key: asking, chosen: [], setup: [], blockers: ["The server could not be reached."], removal: null });
        });
    }, 300);
    return () => clearTimeout(t);
  }, [key, waiting, again]);
  const current = preview && preview.key === key ? preview : null;

  function setWhole(v) {
    setScope(v);
    if (v === "whole" && install === "reuse") setInstall("clean");
  }
  function toggle(ids) {
    const all = ids.every((x) => picked.has(x));
    const next = new Set(picked);
    for (const x of ids) {
      if (all) next.delete(x);
      else next.add(x);
    }
    setPicked(next);
  }

  // Asks the preview again from nothing, so no old list or token stays usable meanwhile.
  function previewAgain() {
    setPreview(null);
    setAgain((x) => x + 1);
  }

  async function start(inputs = { checklist: c.id, agent, model: model.trim(), rows, install }) {
    setWorking("start");
    setMessage("");
    try {
      const r = await post("/api/start", inputs);
      if (r.status === 201 && r.body.id) {
        location.assign(runLink(r.body.id));
        return;
      }
      setMessage(r.body.error ?? "The run did not start.");
      previewAgain();
    } catch {
      setMessage("The server could not be reached.");
    } finally {
      setWorking(false);
    }
  }

  // Removes exactly what the open dialog showed, then starts the run the dialog was opened for.
  async function removeThenStart() {
    const plan = confirm;
    setConfirm(null);
    if (!plan) return;
    setWorking("remove");
    setMessage("");
    try {
      const r = await post("/api/start/remove", { checklist: plan.start.checklist, token: plan.token, agent: plan.start.agent, model: plan.start.model });
      if (r.status === 409 && !r.body.error) {
        setMessage(CHANGED);
        previewAgain();
        setWorking(false);
        return;
      }
      if (r.status !== 200 || !r.body.ok) {
        const left = r.body.left?.length ? "Still in the way:\n" + r.body.left.map((l) => "  " + l).join("\n") : "";
        setMessage([r.body.error, left].filter(Boolean).join("\n") || "The install could not be removed.");
        previewAgain();
        setWorking(false);
        return;
      }
    } catch {
      setMessage("The server could not be reached.");
      setWorking(false);
      return;
    }
    setWorking(false);
    await start(plan.start);
  }

  if (loadError) return <p className="warn">Could not load the checklists.</p>;
  if (!list) return <p>Loading checklists…</p>;
  if (!usable.length)
    return (
      <>
        <HeaderBlock title="Start a run" />
        <p className="meta">No checklist on the server can be run.</p>
        {brokenNote}
      </>
    );

  const blockers = current?.blockers ?? [];
  const removal = install === "clean" ? current?.removal : null;
  const onlyInTheWay = blockers.length === 1 && blockers[0].startsWith(IN_THE_WAY);
  const problem = !agent ? "Pick an agent." : modelProblem(model);
  const ready = !problem && !working;
  // Remove is offered only when removing the list is all that stands between this preview and a start;
  // a blank or bad model then only disables it.
  const offersRemoval = Boolean(removal && removal.items.length > 0 && removal.blockers.length === 0 && onlyInTheWay);
  const canRemove = ready && offersRemoval;
  const canStart = ready && current && !waiting && blockers.length === 0;
  const reuseOff = scope === "whole";
  // The dialog holds the plan it was opened on; it closes if the screen no longer shows that plan.
  const openConfirm = () =>
    setConfirm({ key, token: removal.token, items: removal.items, start: { checklist: c.id, agent, model: model.trim(), rows, install } });
  const confirmStale = confirm && (confirm.key !== key || confirm.token !== removal?.token || confirm.start.agent !== agent || confirm.start.model !== model.trim() || !canRemove);

  return (
    <>
      <HeaderBlock title="Start a run" />
      <div className="panel pad stack run-setup start-screen">
        <Field name="Checklist">
          <Choice
            label="Checklist"
            value={id}
            onChange={(v) => choose(usable.find((x) => x.id === v))}
            options={usable.map((x) => [x.id, x.name])}
          />
          {brokenNote}
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field name="Agent">
            <Choice
              label="Agent"
              value={agent}
              onChange={(a) => {
                setAgent(a);
                setModel(c.agents[a]?.model ?? "");
              }}
              options={Object.keys(c?.agents ?? {}).map((a) => [a, a.charAt(0).toUpperCase() + a.slice(1)])}
            />
          </Field>
          <Field name="Model">
            <Input aria-label="Model" value={model} onChange={(e) => setModel(e.target.value)} />
          </Field>
        </div>
        <fieldset className="stack-tight">
          <legend className="eyebrow">Scope</legend>
          <RadioGroup value={scope} onValueChange={setWhole} className="choice-row">
            {[["whole", "Whole checklist"], ["some", "Some rows"]].map(([v, t]) => (
              <Label key={v} className="choice">
                <RadioGroupItem value={v} aria-label={t} />
                {t}
              </Label>
            ))}
          </RadioGroup>
          {scope === "some" && c && (
            <div className="section-picks">
              {c.sections.map((s) => {
                const ids = s.rows.map((r) => r.id);
                const all = ids.every((x) => picked.has(x));
                const some = !all && ids.some((x) => picked.has(x));
                return (
                  <div key={s.letter} className="section-pick">
                    <div className="section-pick-head">
                      <Button
                        size="sm"
                        variant={all ? "default" : some ? "secondary" : "outline"}
                        aria-pressed={all}
                        onClick={() => toggle(ids)}
                      >
                        {s.letter + ". " + s.title}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-expanded={open === s.letter}
                        aria-label={"Rows of " + s.letter}
                        onClick={() => setOpen(open === s.letter ? null : s.letter)}
                      >
                        {open === s.letter ? <ChevronDown /> : <ChevronRight />}
                        <small>{ids.filter((x) => picked.has(x)).length + " / " + ids.length}</small>
                      </Button>
                    </div>
                    {open === s.letter && (
                      <div className="row-picks">
                        {s.rows.map((r) => (
                          <label key={r.id} className="row-pick">
                            <input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle([r.id])} />
                            <span>
                              <strong>{r.id}</strong> {r.step.replace(/\*\*root\*\*\s*/, "")}
                            </span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </fieldset>
        <fieldset className="stack-tight">
          <legend className="eyebrow">Install</legend>
          <RadioGroup value={install} onValueChange={setInstall} className="choice-row">
            <Label className="choice">
              <RadioGroupItem value="reuse" aria-label="Reuse the install" disabled={reuseOff} />
              Reuse the install
            </Label>
            <Label className="choice">
              <RadioGroupItem value="clean" aria-label="Clean" />
              Clean
            </Label>
          </RadioGroup>
          {reuseOff && <small className="meta">Reuse needs some rows.</small>}
        </fieldset>
        <section className="start-preview" aria-label="Preview">
          <small className="eyebrow">Preview</small>
          {waiting ? (
            <p className="meta">Pick a section or a row.</p>
          ) : !current ? (
            <p className="meta">Checking…</p>
          ) : (
            <>
              <p>
                <strong>{"Your rows (" + current.chosen.length + ")"}</strong>{" "}
                <small className="meta">counted in the score</small>
                <br />
                <Ids ids={current.chosen} />
              </p>
              {current.setup.length > 0 && (
                <p className="setup-rows">
                  <strong>{"Setup (" + current.setup.length + ")"}</strong>{" "}
                  <small className="meta">not counted</small>
                  <br />
                  <Ids ids={current.setup} />
                </p>
              )}
              {install === "reuse" && current.setup.length > 0 && (
                <p className="meta">Reuse: each setup row is checked first; it is GIVEN if its "Pass when" holds.</p>
              )}
            </>
          )}
        </section>
        {removal && (removal.items.length > 0 || removal.blockers.length > 0) && (
          <section className="panel pad removal" aria-label="Removal">
            {removal.items.length > 0 && (
              <>
                <p>To start clean, these will be removed:</p>
                <ul>
                  {removal.items.map((item) => (
                    <li key={item.kind + (item.project ?? item.path)}>{removalLine(item)}</li>
                  ))}
                </ul>
              </>
            )}
            {removal.blockers.map((b) => (
              <p key={b} className="warn pre">
                {"Not removed: " + b}
              </p>
            ))}
            {offersRemoval && (
              <Button variant="destructive" disabled={!canRemove} onClick={openConfirm}>
                Remove and start clean
              </Button>
            )}
          </section>
        )}
        {(blockers.length > 0 || message || problem) && (
          <div role="alert" className="start-blockers">
            {problem && <p className="warn pre">{problem}</p>}
            {message && <p className="warn pre">{message}</p>}
            {blockers.map((b) => (
              <p key={b} className="warn pre">
                {b}
              </p>
            ))}
          </div>
        )}
        <Button className="start-run justify-self-start" disabled={!canStart} onClick={() => start()}>
          Start run
        </Button>
        {/* Always present, so a screen reader announces the text when a start begins. */}
        <p role="status" className="start-waiting meta">
          {working === "start" ? `Starting. Copying the checkout can take up to ${CLONE_MINUTES} minutes.` : ""}
        </p>
      </div>
      {confirm && !confirmStale && (
        <Modal
          title="Remove the install and start clean?"
          description="This cannot be undone. Only what the list shows is removed."
          close={() => setConfirm(null)}
        >
          <ul className="removal-list">
            {confirm.items.map((item) => (
              <li key={item.kind + (item.project ?? item.path)}>{removalLine(item)}</li>
            ))}
          </ul>
          <div className="controls">
            <Button variant="destructive" onClick={removeThenStart}>
              Remove and start
            </Button>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
