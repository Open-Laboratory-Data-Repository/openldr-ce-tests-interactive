import React, { useState } from "react";
import { ArrowRight } from "lucide-react";
import {
  Button,
  Link,
  Menu,
  Choice,
  HeaderBlock,
  Rich,
  Modal,
  read,
  write,
  query,
} from "./shared";
import { Input } from "./components/input";
import { Textarea } from "./components/textarea";
import { Label } from "./components/label";
import { Switch } from "./components/switch";
import { RadioGroup, RadioGroupItem } from "./components/radio-group";
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
} from "./components/accordion";
import {
  blankChecklist,
  blankRow,
  addSection,
  idsOf,
  removeRefs,
  validate,
  rowCount,
  markdown,
} from "./drafts.mjs";
const url = (action, id) =>
  "/?checklists" +
  (action ? "&" + action + (id ? "=" + encodeURIComponent(id) : "") : "");
const catalog = __TEMPLATES__,
  store = "ti.checklists.v1";
const meta = (c) => c.sections.length + " sections · " + rowCount(c) + " rows";
function Field({ name, children }) {
  return (
    <Label className="field">
      <span>{name}</span>
      {children}
    </Label>
  );
}
function download(c) {
  const obj = URL.createObjectURL(
    new Blob([markdown(c)], { type: "text/markdown" }),
  );
  const a = document.createElement("a");
  a.href = obj;
  a.download = "checklist.md";
  a.click();
  setTimeout(() => URL.revokeObjectURL(obj), 1000);
}
function Setup({ choices, initial }) {
  const [key, setKey] = useState(initial || "openldr-ce"),
    [agent, setAgent] = useState("Claude"),
    [models, setModels] = useState({
      Claude: "claude-sonnet-5-5",
      Codex: "gpt-6.2-sol",
    }),
    [custom, setCustom] = useState({}),
    [effort, setEffort] = useState("Medium"),
    [show, setShow] = useState(false);
  const c = choices[key] ?? catalog[0],
    defaultModel = agent === "Claude" ? "claude-sonnet-5-5" : "gpt-6.2-sol",
    model =
      models[agent] === "custom" ? (custom[agent] || "").trim() : models[agent],
    bundled = catalog.some((t) => t.key === key);
  return (
    <>
      <HeaderBlock title="Run checklist" />
      <div className="panel pad stack run-setup">
        <Field name="Checklist">
          <Choice
            label="Checklist"
            value={key}
            onChange={setKey}
            options={Object.entries(choices)
              .filter(([, s]) => rowCount(s))
              .map(([k, c]) => [k, c.name])}
          />
        </Field>
        <small>{meta(c)}</small>
        <fieldset className="panel pad">
          <legend className="eyebrow">AI tester</legend>
          <RadioGroup
            value={agent}
            onValueChange={setAgent}
            className="grid-cols-2"
          >
            {["Claude", "Codex"].map((a) => (
              <Label
                key={a}
                className={"panel pad " + (agent === a ? "bg-secondary" : "")}
              >
                <RadioGroupItem value={a} />
                {a}
              </Label>
            ))}
          </RadioGroup>
        </fieldset>
        <div className="grid grid-cols-2 gap-3">
          <Field name="Model">
            <Choice
              label="Model"
              value={models[agent]}
              onChange={(m) => setModels({ ...models, [agent]: m })}
              options={[
                [
                  defaultModel,
                  agent === "Claude" ? "Sonnet 5.5" : "GPT-6.2 Sol",
                ],
                ["custom", "Other model…"],
              ]}
            />
          </Field>
          <Field name="Preferred effort">
            <Choice
              label="Preferred effort"
              value={effort}
              onChange={setEffort}
              options={["Low", "Medium", "High"]}
            />
          </Field>
        </div>
        {models[agent] === "custom" && (
          <Field name="Model ID">
            <Input
              value={custom[agent] || ""}
              onChange={(e) =>
                setCustom({ ...custom, [agent]: e.target.value })
              }
            />
          </Field>
        )}
        <p className="meta">
          A checklist kept in this browser runs from the CLI. This page cannot
          launch an agent with it or set its effort. Checklists on the server
          start from <a className="underline" href="/?start">Start a run</a>.
        </p>
        <Button
          className="justify-self-start"
          disabled={!model || !/^[-a-zA-Z0-9_.:/]+$/.test(model)}
          onClick={() => setShow(true)}
        >
          View run instructions
        </Button>
      </div>
      {show && (
        <Modal
          title="Run from the CLI"
          description={
            agent + " · " + model + " · " + effort + " preferred effort"
          }
          close={() => setShow(false)}
        >
          {bundled ? (
            <>
              <p>
                From the repository, use the following command after the model
                passes its probe.
              </p>
              <pre>
                {"node bin/ti.mjs run checklists/" +
                  key +
                  " --agent " +
                  agent.toLowerCase() +
                  " --model " +
                  model}
              </pre>
            </>
          ) : (
            <>
              <p>
                This draft lives in your browser. To run it, export the
                checklist and supply the settings, brief and section prompt in a
                runner checklist folder.
              </p>
              <Button onClick={() => download(c)}>Export checklist.md</Button>
            </>
          )}
          <small>
            The runner determines the effective effort. No run has started.
          </small>
        </Modal>
      )}
    </>
  );
}
const normalizedName = (name) => name.trim().replace(/\s+/g, " ").toLowerCase();
function checklistNames() {
  return [...catalog.map(c => [c.key, c]), ...Object.entries(read(store, {}))];
}
function copyName(name) {
  const used = new Set(checklistNames().map(([, c]) => normalizedName(c.name)));
  const base = (name.trim() || "Checklist") + " copy";
  let candidate = base;
  for (let i = 2; used.has(normalizedName(candidate)); i++) candidate = base + " " + i;
  return candidate;
}
function Editor({ original, draftKey, editingReference, save }) {
  const [c, set] = useState(() => structuredClone(original)),
    [idx, select] = useState(0),
    [error, err] = useState(""),
    [duplicate, setDuplicate] = useState(null),
    [pending, confirm] = useState(null);
  const sec = c.sections[idx];
  function section(change) {
    set({
      ...c,
      sections: c.sections.map((s, i) => (i === idx ? { ...s, ...change } : s)),
    });
  }
  function row(id, change) {
    section({
      rows: sec.rows.map((r) => (r.id === id ? { ...r, ...change } : r)),
    });
  }
  function remove(s, r) {
    const ids = new Set((r ? [r] : s.rows).map((x) => x.id)),
      refs = c.sections
        .flatMap((sec) => sec.rows)
        .filter(
          (x) => !ids.has(x.id) && idsOf(x.needs).some((id) => ids.has(id)),
        );
    const apply = () => {
      const sections = removeRefs(
        c.sections.filter((x) => r || x !== s),
        ids,
      );
      const at = sections.findIndex((t) => t.letter === sec?.letter);
      set({ ...c, sections });
      select(at < 0 ? Math.max(0, Math.min(idx, sections.length - 1)) : at);
      confirm(null);
      err("");
    };
    const populated = (r ? [r] : s.rows).some(
      (x) => x.step || x.pass || x.needs || x.root,
    );
    if (populated || (!r && s.title) || refs.length)
      confirm({
        title: "Remove " + (r ? r.id : "section " + s.letter) + "?",
        description:
          (!r ? "This removes its " + s.rows.length + " rows. " : "") +
          (refs.length
            ? "Dependencies will be cleared from " +
              refs.map((x) => x.id).join(", ") +
              "."
            : "The draft will change when you save."),
        apply,
      });
    else apply();
  }
  function submit(asCopy = false) {
    const next = { ...c, name: (asCopy ? duplicate.name : c.name).trim() };
    const k = (!asCopy && draftKey) || crypto.randomUUID();
    const problem = validate(next) || save(k, next);
    if (!problem) location.href = url("open", k);
    else if (asCopy) setDuplicate({ ...duplicate, error: problem });
    else err(problem);
  }
  return (
    <>
      <HeaderBlock
        title={draftKey || editingReference ? "Edit checklist" : "Create checklist"}
        action={
          <Menu label="Editor actions" items={[
            ["Save", () => submit()],
            ["Duplicate", () => setDuplicate({ name: copyName(c.name), error: "" })],
          ]} />
        }
      />
      {editingReference && <p className="meta mb-4">Choose a new name to save your edits as a local draft.</p>}
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
      <Field name="Checklist name">
        <Input
          value={c.name}
          onChange={(e) => set({ ...c, name: e.target.value })}
        />
      </Field>
      <div className="editor-grid mt-4">
        <div className="section-nav panel pad stack">
          <small className="eyebrow">Sections</small>
          {c.sections.map((s, i) => (
            <div className="line" key={s.letter}>
              <Button
                variant={i === idx ? "secondary" : "ghost"}
                className="flex-1 justify-start whitespace-normal h-auto text-left"
                onClick={() => select(i)}
              >
                {s.letter}. {s.title || "Untitled section"}
              </Button>
              <Menu
                label={"Actions for section " + s.letter}
                items={[["Remove section", () => remove(s)]]}
              />
            </div>
          ))}
          <Button
            variant="outline"
            onClick={() => {
              set(addSection(c));
              select(c.sections.length);
            }}
          >
            Add section
          </Button>
        </div>
        <div className="panel pad stack">
          {!sec ? (
            <small>Add a section to start entering rows.</small>
          ) : (
            <>
              <Field name="Section name">
                <Input
                  value={sec.title}
                  onChange={(e) => section({ title: e.target.value })}
                />
              </Field>
              {sec.rows.map((r) => (
                <section className="panel pad stack" key={r.id}>
                  <div className="split">
                    <b className="eyebrow">Row {r.id}</b>
                    <Menu
                      label={"Actions for row " + r.id}
                      items={[["Remove row", () => remove(sec, r)]]}
                    />
                  </div>
                  {[
                    ["Step", "step"],
                    ["Pass when", "pass"],
                    ["Needs", "needs"],
                  ].map(([name, k]) => (
                    <Field key={k} name={name}>
                      {k === "needs" ? (
                        <Input
                          value={r[k]}
                          onChange={(e) => row(r.id, { [k]: e.target.value })}
                        />
                      ) : (
                        <Textarea
                          aria-label={name}
                          value={r[k]}
                          onChange={(e) => row(r.id, { [k]: e.target.value })}
                        />
                      )}
                    </Field>
                  ))}
                  <small>Use earlier row IDs separated by commas.</small>
                  <Label>
                    <Switch
                      checked={r.root}
                      onCheckedChange={(v) => row(r.id, { root: v })}
                    />
                    Root row
                  </Label>
                </section>
              ))}
              <div className="line">
                <hr className="flex-1" />
                <Button
                  variant="outline"
                  onClick={() =>
                    section({
                      rows: [
                        ...sec.rows,
                        blankRow(
                          sec.letter +
                            (Math.max(
                              0,
                              ...sec.rows.map((r) =>
                                Number(r.id.slice(sec.letter.length)),
                              ),
                            ) +
                              1),
                        ),
                      ],
                    })
                  }
                >
                  Add row
                </Button>
                <hr className="flex-1" />
              </div>
            </>
          )}
        </div>
      </div>
      {duplicate && (
        <Modal title="Duplicate checklist" description="Save the current edits as a separate local draft." close={() => setDuplicate(null)}>
          <form className="stack" onSubmit={e => { e.preventDefault(); submit(true); }}>
            <Field name="New checklist name">
              <Input autoFocus value={duplicate.name} onChange={e => setDuplicate({ name: e.target.value, error: "" })} />
            </Field>
            {duplicate.error && <p className="warn" role="alert">{duplicate.error}</p>}
            <div className="controls">
              <Button type="button" variant="outline" onClick={() => setDuplicate(null)}>Cancel</Button>
              <Button type="submit">Duplicate</Button>
            </div>
          </form>
        </Modal>
      )}
      {pending && (
        <Modal
          title={pending.title}
          description={pending.description}
          close={() => confirm(null)}
        >
          <div className="controls">
            <Button variant="outline" onClick={() => confirm(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={pending.apply}>
              Remove
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
export function Library() {
  const drafts = read(store, {}),
    choices = {
      ...Object.fromEntries(catalog.map((c) => [c.key, c])),
      ...drafts,
    };
  function save(k, c) {
    if (checklistNames().some(([id, other]) => id !== k && normalizedName(other.name) === normalizedName(c.name)))
      return "A checklist already uses that name. Choose another name.";
    return write(store, { ...read(store, {}), [k]: c }) ? "" : "This browser could not save the draft.";
  }
  const id = query.get("open") || query.get("edit") || query.get("copy"),
    c = choices[id],
    ref = catalog.some((t) => t.key === id);
  if (query.has("start"))
    return (
      <Setup
        choices={choices}
        initial={
          choices[query.get("start")] &&
          rowCount(choices[query.get("start")]) > 0
            ? query.get("start")
            : null
        }
      />
    );
  if (
    query.has("new") ||
    (c && (query.has("copy") || query.has("edit")))
  )
    return (
      <Editor
        original={
          !c
            ? blankChecklist()
            : query.has("copy")
              ? { ...c, name: copyName(c.name) }
              : c
        }
        draftKey={query.has("edit") && !ref ? id : null}
        editingReference={query.has("edit") && ref}
        save={save}
      />
    );
  if (query.has("open") && c)
    return (
      <>
        <HeaderBlock
          title={c.name}
          meta={meta(c)}
          action={
            <Menu
              label="Checklist actions"
              items={[
                ["Edit checklist", () => location.assign(url("edit", id))],
                ...(ref ? [["Use as template", () => location.assign(url("copy", id))]] : []),
                ...(rowCount(c) ? [["Run checklist", () => location.assign(url("start", id))]] : []),
              ]}
            />
          }
        />
        <Accordion
          type="multiple"
          className="panel pad"
          defaultValue={[c.sections[0]?.letter].filter(Boolean)}
        >
          {c.sections.map((s) => (
            <AccordionItem key={s.letter} value={s.letter}>
              <AccordionTrigger>
                {s.letter}. {s.title}
                <small className="ml-auto">{s.rows.length} rows</small>
              </AccordionTrigger>
              <AccordionContent>
                {s.rows.map((r) => (
                  <div key={r.id} className="border-t py-3">
                    <div className="row-title">
                      <b>{r.id}</b>
                      <span>
                        <Rich text={r.step} />
                      </span>
                    </div>
                    <small>
                      {r.root ? "Root row · " : ""}Pass when ·{" "}
                      <Rich text={r.pass} />
                      {r.needs && " · Needs " + r.needs}
                    </small>
                  </div>
                ))}
              </AccordionContent>
            </AccordionItem>
          ))}
          {!c.sections.length && <p>No sections yet.</p>}
        </Accordion>
      </>
    );
  const card = (k, c) => (
    <Link
      key={k}
      variant="ghost"
      className="panel h-auto w-full whitespace-normal justify-between px-5 py-4"
      href={url("open", k)}
    >
      <span className="text-left">
        <b className="block">{c.name}</b>
        <small>{meta(c)}</small>
      </span>
      <ArrowRight />
    </Link>
  );
  return (
    <>
      <HeaderBlock
        title="Checklists"
        action={
          <Link href={url("new")} variant="default">
            Create checklist
          </Link>
        }
      />
      <div className="stack">
        <h2>Reference checklists</h2>
        {catalog.map((c) => card(c.key, c))}
        <h2>Your drafts</h2>
        {Object.entries(drafts).map(([k, c]) => card(k, c))}
        {!Object.keys(drafts).length && (
          <div className="panel pad meta">
            No drafts yet. Start blank or copy a reference checklist.
          </div>
        )}
      </div>
    </>
  );
}
