import React, { useEffect, useState } from "react";
import { Choice, HeaderBlock, Link, Rich, query, runLink } from "./shared";
import { Card } from "./components/card";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "./components/table";
import { whenStarted } from "../view.mjs";

const sideName = (s) =>
  s.id === "baseline"
    ? "Baseline · " + s.label
    : [s.agent, s.model, whenStarted(s.startedAt)].filter(Boolean).join(" · ") || s.id;
// One side of a differing row. A skipped row's verdict came after the skip and is history only. Against the
// baseline, counts says what the unattended score made of the row ('' past the cutoff).
const verdict = (x) => {
  const parts = x.skipped
    ? ["Skipped", x.score && `${x.score} written after the skip, not counted`]
    : [x.score || "Not scored", x.via, x.helped && "Helped"];
  if (x.counts === "") parts.push("Not counted: past the cutoff");
  else if (x.counts && (x.skipped || x.helped || x.counts === "blocked")) parts.push("Counts as " + x.counts.toUpperCase());
  return parts.filter(Boolean).join(" · ");
};
const withCutoff = (n, cutoff) => (cutoff ? `${num(n)} (stops at ${cutoff})` : num(n));
const num = (n) => (n === null || n === undefined ? "–" : String(n));

// Two runs side by side, or a run and its baseline: the scores, then only the rows that differ.
export function Compare({ status }) {
  const [runs, setRuns] = useState(null),
    [a, setA] = useState(query.get("a") ?? ""),
    [b, setB] = useState(query.get("b") ?? "baseline"),
    [result, setResult] = useState(null),
    [problem, setProblem] = useState("");
  useEffect(() => {
    fetch("/api/runs", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((items) => {
        setRuns(items);
        status("Connected");
        if (!a && items.length) setA(items.find((r) => r.id !== "kit")?.id ?? items[0].id);
      })
      .catch(() => {
        setProblem("Could not load runs.");
        status("Disconnected");
      });
  }, []);
  useEffect(() => {
    if (!a || !b) return;
    const next = new URLSearchParams({ compare: "", a, b });
    history.replaceState(null, "", "/?" + next.toString().replace("compare=&", "compare&"));
    const c = new AbortController();
    setProblem("");
    fetch("/api/compare?a=" + encodeURIComponent(a) + "&b=" + encodeURIComponent(b), { cache: "no-store", signal: c.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setResult)
      .catch(() => {
        if (!c.signal.aborted) {
          setResult(null);
          setProblem("These two could not be compared.");
        }
      });
    return () => c.abort();
  }, [a, b]);
  const label = (r) => (r.id === "kit" ? "Kit run" : [r.agent, whenStarted(r.startedAt) || r.id].filter(Boolean).join(" · "));
  const options = (runs ?? []).map((r) => [r.id, label(r)]);
  return (
    <>
      <HeaderBlock title="Compare runs" />
      <div className="controls compare-pick">
        {runs && (
          <>
            <Choice label="First run" value={a} onChange={setA} options={options} />
            <span>with</span>
            <Choice label="Second run" value={b} onChange={setB} options={[["baseline", "Its baseline"], ...options]} />
          </>
        )}
      </div>
      {problem && <p className="warn" role="alert">{problem}</p>}
      {result && (
        <div className="stack">
          {result.b.id !== "baseline" && result.a.title !== result.b.title && (
            <p className="warn" role="alert">
              These runs use different checklists ({result.a.title} and {result.b.title}). The same row ID can be a different step.
            </p>
          )}
          <Card className="panel">
            <Table className="compare-table">
              <TableHeader>
                <TableRow>
                  <TableHead>Score</TableHead>
                  <TableHead>
                    <Link variant="link" className="h-auto whitespace-normal p-0 text-left" href={runLink(result.a.id)}>{sideName(result.a)}</Link>
                  </TableHead>
                  <TableHead>
                    {result.pair ? sideName(result.b) : <Link variant="link" className="h-auto whitespace-normal p-0 text-left" href={runLink(result.b.id)}>{sideName(result.b)}</Link>}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.pair ? (
                  <TableRow>
                    <TableCell>Unattended, matched rows</TableCell>
                    <TableCell>{withCutoff(result.pair.unattended, result.pair.cutoff)}</TableCell>
                    <TableCell>{num(result.pair.baseline)}</TableCell>
                  </TableRow>
                ) : (
                  [
                    ["Agent", "agent"],
                    ["Unattended", "unattended"],
                    ["Reviewed", "reviewed"],
                    ["Scored rows", "scored"],
                  ].map(([name, k]) => (
                    <TableRow key={k}>
                      <TableCell>{name}</TableCell>
                      {[result.a, result.b].map((side) => (
                        <TableCell key={side.id}>
                          {k === "unattended" ? withCutoff(side.scores?.[k], side.scores?.cutoff) : num(side.scores?.[k])}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
            {result.pair ? (
              <small>
                Both numbers count the same {result.pair.covers} of {result.pair.total} rows: their wording matches the baseline and
                it has a verdict for them. Only those rows are listed below. Via is not compared: the baseline records none.
                {result.pair.cutoff ? ` Counting stops at ${result.pair.cutoff}, a helped or skipped root row.` : ""}
                <br />
                Whole run: Agent {num(result.a.scores?.agent)} · Unattended {num(result.a.scores?.unattended)} · Reviewed{" "}
                {num(result.a.scores?.reviewed)} · Scored {num(result.a.scores?.scored)} of {num(result.a.scores?.total)}
              </small>
            ) : (
              <small>Both scored {result.covers} of {result.total} rows. A skipped row is not scored.</small>
            )}
          </Card>
          <h2>
            Rows that differ <small>{result.rows.length}</small>
          </h2>
          {result.rows.length === 0 ? (
            <p>No row differs.</p>
          ) : (
            <Card className="panel">
              <Table className="compare-table">
                <TableHeader>
                  <TableRow>
                    <TableHead>Row</TableHead>
                    <TableHead>First</TableHead>
                    <TableHead>Second</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {result.rows.map((r) => (
                    <TableRow key={r.id}>
                      <TableCell>
                        <b>{r.id}</b> <small><Rich text={r.step} /></small>
                      </TableCell>
                      <TableCell>{verdict(r.a)}</TableCell>
                      <TableCell>{verdict(r.b)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          )}
        </div>
      )}
    </>
  );
}
