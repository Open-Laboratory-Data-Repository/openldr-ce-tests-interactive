import React, { useRef, useState } from "react";
import { Button, Choice, Modal, Rich } from "./shared";
import { Textarea } from "./components/textarea";
import { Table, TableRow, TableBody, TableCell } from "./components/table";
import { feedClock } from "../view.mjs";

const TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX = 10 * 1024 * 1024;
const PER_ENTRY = 3;
const REMARK_MAX = 2000;

// Who and when, as one short line.
const byline = (e) => (e.who || "local") + " · " + (feedClock(e.t) || e.t);

// The operator's own verdict on a row: a new one, a change, or a withdrawal (withdraw: true).
// Pictures are sent one at a time as they are picked; the verdict names them when it is saved.
// run is the run identity the page showed when the form opened. It is sent with every write, so a form
// left open while the kit folder starts a new run is refused rather than saved onto the new run.
// A change starts from the current remark and pictures, read once when the form opens; a picture
// leaves the verdict only through its Remove button. A withdrawal has a remark of its own.
export function VerdictForm({ api, run, row, withdraw, close }) {
  const start = withdraw ? null : row.review;
  const [verdict, setVerdict] = useState(row.review?.verdict || "FAIL"),
    [remark, setRemark] = useState(start?.remark || ""),
    [pictures, setPictures] = useState(() =>
      (start?.pictures || []).map((name, i) => ({ name, label: "Your picture " + (i + 1) })),
    ),
    [busy, setBusy] = useState(false),
    [problem, setProblem] = useState(""),
    picker = useRef(null);
  async function add(e) {
    const files = [...(e.target.files || [])];
    e.target.value = "";
    setProblem("");
    for (const file of files) {
      if (pictures.length >= PER_ENTRY) {
        setProblem("At most " + PER_ENTRY + " pictures.");
        break;
      }
      if (!TYPES.includes(file.type)) {
        setProblem(file.name + " is not a PNG, JPEG or WebP picture.");
        continue;
      }
      if (file.size > MAX) {
        setProblem(file.name + " is over 10 MB.");
        continue;
      }
      setBusy(true);
      try {
        const r = await fetch(api + "/review/pictures?row=" + encodeURIComponent(row.id) + "&run=" + encodeURIComponent(run || ""), {
          method: "POST",
          headers: { "content-type": file.type },
          body: file,
        });
        const j = await r.json().catch(() => ({}));
        if (r.status === 201) setPictures((p) => [...p, { name: j.name, label: file.name }]);
        else setProblem("Not added: " + (j.error || "the server refused it") + ".");
      } catch {
        setProblem("Not added: the server could not be reached.");
      } finally {
        setBusy(false);
      }
    }
  }
  async function save() {
    if (!remark.trim()) {
      setProblem("Write a remark first.");
      return;
    }
    setBusy(true);
    setProblem("");
    try {
      const r = await fetch(api + "/review", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          run,
          row: row.id,
          verdict: withdraw ? null : verdict,
          remark,
          pictures: withdraw ? [] : pictures.map((p) => p.name),
        }),
      });
      if (r.status === 201) return close();
      const j = await r.json().catch(() => ({}));
      setProblem("Not saved: " + (j.error || "the server refused it") + ".");
    } catch {
      setProblem("Not saved: the server could not be reached.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={(withdraw ? "Withdraw your verdict" : "Your verdict") + " · " + row.id}
      description={
        withdraw
          ? "The row goes back to the agent's verdict. Your earlier verdict stays in the history."
          : "This changes the reviewed score. The agent verdict and run history stay recorded."
      }
      close={close}
    >
      <div className="stack verdict-form">
        <small>Agent verdict · {row.score || "None yet"}</small>
        {!withdraw && (
          <Choice
            label="Verdict"
            value={verdict}
            onChange={setVerdict}
            options={["PASS", "FAIL", "BUG"]}
          />
        )}
        <Textarea
          aria-label="Remark"
          placeholder="Why, in a sentence or two"
          value={remark}
          maxLength={REMARK_MAX}
          onChange={(e) => setRemark(e.target.value)}
        />
        {!withdraw && (
          <div className="stack">
            {pictures.map((p) => (
              <div key={p.name} className="controls">
                <small className="picture-name">{p.label}</small>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={"Remove " + p.label}
                  onClick={() => setPictures((all) => all.filter((x) => x.name !== p.name))}
                >
                  Remove
                </Button>
              </div>
            ))}
            {pictures.length < PER_ENTRY && (
              <div className="controls">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => picker.current?.click()}
                >
                  Add picture
                </Button>
                <small>PNG, JPEG or WebP, up to 10 MB. At most {PER_ENTRY}.</small>
                <input
                  ref={picker}
                  className="sr-only"
                  type="file"
                  tabIndex={-1}
                  aria-label="Picture file"
                  accept={TYPES.join(",")}
                  onChange={add}
                />
              </div>
            )}
          </div>
        )}
        {problem && <p role="alert">{problem}</p>}
        <div className="controls">
          <Button disabled={busy} onClick={save}>
            {withdraw ? "Withdraw verdict" : "Save verdict"}
          </Button>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// One entry's pictures, each opened only on a tap.
function Pictures({ entry, inspect }) {
  return entry.pictures.map((name, i) => (
    <Button
      key={name}
      size="sm"
      variant="outline"
      onClick={() => inspect({ type: "picture", id: name, label: "Your picture " + (i + 1), row: entry.row })}
    >
      Your picture {i + 1}
    </Button>
  ));
}

// The row detail's "Your verdict" block: the current verdict, the chain badge, and earlier entries.
export function YourVerdict({ row, inspect }) {
  const history = row.reviewHistory || [];
  if (!row.review && !row.blockedByReview && !history.length) return null;
  return (
    <section className="your-verdict stack">
      <h3>Your verdict</h3>
      {row.blockedByReview && <small className="mark">Blocked by your verdict</small>}
      {row.review ? (
        <>
          <p>
            <strong>{row.review.verdict}</strong> <Rich text={row.review.remark} />
          </p>
          <small>{byline(row.review)}</small>
          {row.review.pictures.length > 0 && (
            <div className="controls">
              <Pictures entry={row.review} inspect={inspect} />
            </div>
          )}
        </>
      ) : (
        !row.blockedByReview && <small>None now. The agent's verdict counts.</small>
      )}
      {history.length > 0 && (
        <details>
          <summary>Earlier verdicts ({history.length})</summary>
          <div className="stack">
            {history.map((e) => (
              <div key={e.id}>
                <small>
                  <strong>{e.verdict || "Withdrawn"}</strong> · {byline(e)}
                </small>
                <p>
                  <Rich text={e.remark} />
                </p>
                {e.pictures.length > 0 && (
                  <div className="controls">
                    <Pictures entry={e} inspect={inspect} />
                  </div>
                )}
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

// Every remark of the run, newest first. A row the checklist no longer has cannot be opened.
export function ForLater({ entries, open }) {
  if (!entries.length) return <small>Your remarks appear here.</small>;
  return (
    <Table className="note-table later-table">
      <TableBody>
        {entries.map((e) => (
          <TableRow key={e.id}>
            <TableCell>{e.row}</TableCell>
            <TableCell>
              <strong>{e.verdict || "withdrawn"}</strong> <Rich text={e.remark} />
              <br />
              <small>{byline(e)}</small>
            </TableCell>
            <TableCell>
              {e.known ? (
                <Button size="sm" variant="outline" onClick={() => open(e.row)}>
                  Open {e.row}
                </Button>
              ) : (
                <small>Not in this checklist</small>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
