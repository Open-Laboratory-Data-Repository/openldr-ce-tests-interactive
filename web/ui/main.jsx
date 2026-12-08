import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Layers, ArrowRight, Sun, Moon } from "lucide-react";
import {
  Button,
  Link,
  Choice,
  State,
  HeaderBlock,
  runLink,
  query,
  read,
  write,
} from "./shared";
import { Card } from "./components/card";
import { Input } from "./components/input";
import { Progress } from "./components/progress";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "./components/table";
import { whenStarted } from "../view.mjs";
import { Run } from "./run";
import { Library } from "./library";
import { Compare } from "./compare";
import { StartScreen } from "./start";
function Runs({ status }) {
  const [list, setList] = useState(null),
    [error, setError] = useState(false),
    [retry, setRetry] = useState(0),
    [search, setSearch] = useState(""),
    [filter, setFilter] = useState("all");
  useEffect(() => {
    const c = new AbortController();
    setError(false);
    fetch("/api/runs", { cache: "no-store", signal: c.signal })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((items) => {
        setList(items);
        status("Connected");
      })
      .catch(() => {
        if (!c.signal.aborted) {
          setError(true);
          status("Disconnected");
        }
      });
    return () => c.abort();
  }, [retry, status]);
  const kit = list?.find((r) => r.id === "kit"),
    runs = list?.filter((r) => r.id !== "kit") ?? [],
    shown = runs.filter(
      (r) =>
        (filter === "all" || r.state === filter) &&
        [r.id, r.title, r.agent]
          .join(" ")
          .toLowerCase()
          .includes(search.trim().toLowerCase()),
    );
  return (
    <>
      <HeaderBlock
        title="Checklist runs"
        action={
          <div className="controls">
            <Link variant="outline" href="/?compare">
              Compare runs
            </Link>
            <Link variant="default" href="/?start">
              Start a run
            </Link>
          </div>
        }
      />
      {error ? (
        <p className="warn">
          Could not load runs.{" "}
          <Button variant="link" onClick={() => setRetry(retry + 1)}>
            Retry
          </Button>
        </p>
      ) : !list ? (
        <p>Loading runs…</p>
      ) : (
        <>
          {kit && (
            <Card className="kit panel flex-row">
              <div>
                <small className="eyebrow">Kit checklist</small>
                <h2>{kit.title}</h2>
                <div className="controls">
                  <State value={kit.state} />
                  <small>Read only</small>
                </div>
              </div>
              <div className="kit-score">
                <strong>{kit.scored}</strong>{" "}
                <small>/ {kit.total} rows scored</small>
                <Progress
                  aria-label="Kit progress"
                  value={(100 * kit.scored) / (kit.total || 1)}
                />
              </div>
              <Link href={runLink("kit")}>
                Open kit <ArrowRight />
              </Link>
            </Card>
          )}
          <Card className="gap-0 py-0">
            <div className="toolbar">
              <h2>
                Agent runs <small>{shown.length}</small>
              </h2>
              <div className="controls">
                <Input
                  aria-label="Search runs"
                  placeholder="Search runs"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <Choice
                  label="Filter by state"
                  value={filter}
                  onChange={setFilter}
                  options={[
                    ["all", "All states"],
                    ...Array.from(new Set(runs.map((r) => r.state))).map(
                      (s) => [s, s.charAt(0).toUpperCase() + s.slice(1)],
                    ),
                  ]}
                />
              </div>
            </div>
            <Table className="run-table">
              <TableHeader>
                <TableRow>
                  {[
                    "Checklist",
                    "Agent / Started",
                    "State",
                    "Progress",
                    "",
                  ].map((t) => (
                    <TableHead key={t} className={t ? undefined : "wide"}>
                      {t || <span className="sr-only">Open run</span>}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((r) => (
                  <TableRow
                    key={r.id}
                    className="cursor-pointer"
                    onClick={(e) => {
                      if (
                        !e.target.closest("a") &&
                        !window.getSelection()?.toString()
                      )
                        location.href = runLink(r.id);
                    }}
                  >
                    <TableCell>
                      <a
                        href={runLink(r.id)}
                        className="table-title hover:underline"
                      >
                        {r.title}
                      </a>
                      <small className="md-id">{r.id}</small>
                    </TableCell>
                    <TableCell>
                      {r.agent}
                      <small>{whenStarted(r.startedAt)}</small>
                    </TableCell>
                    <TableCell>
                      <State value={r.state} />
                    </TableCell>
                    <TableCell>
                      <small>
                        {r.scored} / {r.total}
                      </small>
                      <Progress
                        aria-label="Scored rows"
                        value={(100 * r.scored) / (r.total || 1)}
                      />
                    </TableCell>
                    <TableCell className="wide">
                      <a href={runLink(r.id)} aria-label={"Open " + r.id}>
                        <ArrowRight size={15} />
                      </a>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {!shown.length && (
              <p className="pad meta">
                {runs.length ? "No matching runs." : "No agent runs yet."}
              </p>
            )}
          </Card>
        </>
      )}
    </>
  );
}
function App() {
  const [theme, setTheme] = useState(() =>
      read("ti.theme", "dark") === "light" ? "light" : "dark",
    ),
    [status, setStatus] = useState("Connecting");
  const themeLabel = theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
  const library = query.has("checklists"),
    id = query.get("run");
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    write("ti.theme", theme);
  }, [theme]);
  return (
    <>
      <header className="brandbar">
        <div className="nav-shell">
          <a className="brand" href="/">
            <Layers />
            OpenLDR
          </a>
          <small className="product">/　 Tests interactive</small>
          <small
            className="online"
            data-local={library}
            data-off={!library && !["Live", "Connected"].includes(status)}
            title={library ? "Checklists are stored in this browser." : undefined}
            role="status"
          >
            {library ? "Local" : status}
          </small>
          <nav aria-label="Workspace">
            {[
              ["Runs", "/", !library],
              ["Checklists", "/?checklists", library],
            ].map(([title, href, selected]) => (
              <Link
                key={title}
                size="sm"
                variant="ghost"
                href={href}
                aria-current={selected ? "page" : undefined}
              >
                {title}
              </Link>
            ))}
          </nav>
          <Button
            className="theme-toggle"
            variant="ghost"
            size="icon"
            aria-label={themeLabel}
            title={themeLabel}
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          >
            {theme === "dark" ? <Sun /> : <Moon />}
          </Button>
        </div>
      </header>
      <div className="page-scroll">
        <main className="shell">
          {library ? (
            <Library />
          ) : id ? (
            <Run id={id} status={setStatus} />
          ) : query.has("start") ? (
            <StartScreen status={setStatus} />
          ) : query.has("compare") ? (
            <Compare status={setStatus} />
          ) : (
            <Runs status={setStatus} />
          )}
        </main>
      </div>
    </>
  );
}
createRoot(document.getElementById("app")).render(<App />);
