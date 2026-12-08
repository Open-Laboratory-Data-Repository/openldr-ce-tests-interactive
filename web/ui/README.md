# Checklist run UI

The served assets are committed as `web/app.js` and `web/app.css`. Starting the page requires only Node. There are no CDN scripts, remote fonts or new API endpoints.

To edit the UI, change the sources in this directory. From this directory run `npm ci` followed by `npm run build`. Commit both the source and generated assets. The build also projects row definitions from the two bundled checklists. It excludes historical verdicts and operator-only material.

The interactive controls use shadcn/ui's New York registry components with Radix, React and Tailwind. Locally maintained component sources are under `components/`. Preserve the external scroll-lock stylesheet integration when upgrading Radix. The original page CSP disallows injected style tags.

Run `npm test` from the repository root. To exercise the page at desktop and phone widths, start a page server and run `CHROME_BIN=/path/to/chrome npm run test:browser` here. Set `TI_UI_ORIGIN` to use an origin other than the default loopback port 7091. The browser checks intercept all API requests. They do not change any real runs or evidence releases.

## Data boundaries

The run list comes from the run summaries endpoint. Individual runs load the existing snapshot and subscribe to the existing event stream. Row activity uses reported row IDs. Events with no row remain visible under Run activity. The UI never guesses a verdict, attributes an unassigned event to a row or fetches raw output.

A tool opens by its event ID. Evidence opens only after a click on a row's evidence reference. A held file needs an explicit release for the displayed run and file version. A conflict requires a new confirmation.

Run controls are read-only in this stage. Run setup shows the actual supported CLI command. Preferred effort is not passed to the runner. User-authored drafts and review notes are local to the browser. A Markdown export contains checklist rows. It is not a complete runner configuration. The draft editor can use section AA and beyond. The existing CLI parser only accepts single-letter sections.
