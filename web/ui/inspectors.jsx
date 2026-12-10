import { useEffect, useState } from "react";
import { Modal, Button } from "./shared";
// The dialog is keyed by selection. Closing or changing selection aborts the
// request and revokes image URLs. A release only applies to the displayed card.
export function Inspector({ api, choice, close }) {
  const [answer, setAnswer] = useState(null),
    [attempt, setAttempt] = useState(0),
    [note, setNote] = useState(""),
    [busy, setBusy] = useState(false);
  const tool = choice.type === "tool",
    // The operator's own pictures are never held: they open on the tap that asked for them.
    url =
      api +
      "/" +
      (tool ? "tools/" : choice.type === "picture" ? "review/pictures/" : "evidence/") +
      encodeURIComponent(choice.id);
  useEffect(() => {
    let active = true,
      objectUrl;
    const controller = new AbortController();
    async function load() {
      setAnswer(null);
      try {
        const res = await fetch(url, {
          cache: "no-store",
          signal: controller.signal,
        });
        let next;
        if (res.status === 423 && !tool) next = { held: await res.json() };
        else if (!res.ok)
          next = {
            error:
              res.status === 404
                ? "This item is no longer available."
                : res.status === 409
                  ? "This file is still being written. Open it again in a moment."
                  : "The server answered " + res.status + ".",
          };
        else if (tool) next = { detail: await res.json() };
        else if (res.headers.get("content-type")?.startsWith("image/")) {
          const bytes = await res.blob();
          if (!active) return;
          objectUrl = URL.createObjectURL(bytes);
          next = { image: objectUrl };
        } else next = { text: await res.text() };
        if (active) setAnswer(next);
      } catch {
        if (active) setAnswer({ error: "The server could not be reached." });
      }
    }
    load();
    return () => {
      active = false;
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, attempt, tool]);
  async function release(card) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(url + "/release", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ run: card.run, version: card.version }),
      });
      if (res.status === 204 || res.status === 409) {
        setNote(
          res.status === 409
            ? "The file or run changed. Review the new card before approving."
            : "",
        );
        setAnswer(null);
        setAttempt((a) => a + 1);
      } else setNote("Release refused (" + res.status + ").");
    } catch {
      setNote("The server could not be reached.");
    } finally {
      setBusy(false);
    }
  }
  const d = answer?.detail,
    c = answer?.held;
  return (
    <Modal
      title={tool ? "Tool call" : choice.label}
      description={[
        choice.row && "Row " + choice.row,
        tool ? choice.label : choice.type === "picture" ? "Your picture" : "Evidence",
      ]
        .filter(Boolean)
        .join(" · ")}
      close={close}
    >
      {!answer && <p role="status">Loading…</p>}
      {answer?.error && <p role="alert">{answer.error}</p>}
      {d && (
        <>
          <small>{[d.server, d.tool].filter(Boolean).join(" · ")}</small>
          <h3>Arguments</h3>
          <pre>
            {typeof d.args === "string"
              ? d.args
              : JSON.stringify(d.args, null, 2)}
          </pre>
          {d.more?.length > 0 && (
            <>
              <h3>Not shown</h3>
              <ul>
                {d.more.map((f, i) => (
                  <li key={i}>
                    {f.name} · {f.kind} · {f.size} bytes
                  </li>
                ))}
              </ul>
            </>
          )}
          <h3>{d.result?.error ? "Result (error)" : "Result"}</h3>
          <pre>{d.result ? d.result.text : "No result yet"}</pre>
        </>
      )}
      {answer?.image && (
        <img src={answer.image} alt={choice.label + " for " + choice.row} />
      )}
      {answer?.text !== undefined && <pre>{answer.text}</pre>}
      {c && (
        <>
          <p>
            {c.row} · {c.size} bytes
          </p>
          <p className="warn">
            {!c.run
              ? "The run identity is missing. This file cannot be released."
              : c.decision === "held"
                ? "This file may contain passwords or keys. Release it only on a private screen."
                : "Approve this version of the file to see its contents."}
          </p>
          {note && <p role="alert">{note}</p>}
          {c.run && (
            <Button disabled={busy} onClick={() => release(c)}>
              {c.decision === "held" ? "Release" : "Approve"}
            </Button>
          )}
        </>
      )}
    </Modal>
  );
}
