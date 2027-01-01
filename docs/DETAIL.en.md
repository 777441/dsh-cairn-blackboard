# Cairn Blackboard Guide

This plugin brings Cairn's Fact–Intent–Hint state-space search into DeepSeek Harness. Facts (`origin`, `goal`, `f001…`) record confirmed objective results, Intents (`i001…`) are exploration edges and claimable work directions (`from` existing Facts → `to` a conclusion Fact or `goal`), and Hints are out-of-graph human or coordination judgments absorbed on the next graph read.

## Where to see and use it

0. **Native draggable "黑板图" (Blackboard Graph) main page — ARTEX style, no external browser required**
   - Click the **network-graph icon ("黑板图") in DSH's left main navigation** to open a full-page node-link canvas, or click the **"黑板图" button next to the session title** to jump straight to that session's shared board.
   - Inspired by ARTEX's `ExplorationGraph`: dot-grid background, left-to-right layered DAG layout with barycenter ordering, colored rounded cards with icon badges (origin slate, Goal emerald, Fact amber, finding rose, negative red, Hint violet), colored curved edges with arrowheads and labels, flowing dashed animation on active intents, pannable/zoomable MiniMap, zoom/fit controls, clickable filter legend, and a right-hand detail drawer with provenance sources, clickable neighbor nodes, and copyable JSON.
   - Toggle between **只看 Fact** (Fact cards linked by labeled Intent causal edges, open intents pointing to Goal with dashed blue lines) and **Fact + Intent** (shows blue Intent cards; option to hide concluded intents while rewiring direct Fact→Fact links).
   - Nodes are freely draggable and their positions persist in `localStorage`; polling compares `revision` and preserves dragged positions, never interrupting or resetting your layout. Click "自动整理" to restore auto-layout.
   - Live browser URL (authenticated by DSH session): `http://<your-gui-host>/api/cairn-blackboard/graph` (e.g. `http://127.0.0.1:17201/api/cairn-blackboard/graph`). Opening `board.html` via `file://` shows the embedded snapshot with full drag/pan/zoom and an "点此打开在线实时图 ↗" link to the live page (cross-origin `file://` fetches lack DSH owner credentials, so live polling only runs same-origin or inside the native panel).

1. **Human quick view — `/cairn` in chat**
   - `/cairn` shows a Markdown board, exact paths for `board.json` / `graph.yaml` / `timeline.md` / `board.html`, and a clickable `file:///` link to `board.html`.
   - `/cairn yaml` prints the Cairn graph snapshot; `/cairn timeline` prints the causal timeline; `/cairn help` prints usage.
2. **Browser visual board — `board.html`**
   - Open `board.html` in the board folder (default `~/.dsh/cairn-boards/<root-session-dir>/board.html`).
   - Three columns: Facts (with collapsible provenance sources) | Intents (filterable by text, Fact id, or worker) | Hints.
   - While `active`, it refreshes every 4 seconds **without losing filter text, focus, expanded details, or scroll position** (HTTP mode uses in-place DOM updates; `file://` mode preserves state in `sessionStorage` and skips reload while you type in the filter). `stopped` and `completed` stop automatic refresh with distinct labels.
3. **Model tool — `cairn_board`**
   - Every model step automatically receives a compact `cairn:graph` snapshot (latest Facts, open/claimed Intents, Hints, provenance tags, and a situational next-action suggestion), so findings are read and used by later steps.
   - `action="observe"` reads the full board (and lists all file paths); other actions: `propose`, `claim`, `heartbeat`, `release`, `conclude`, `record_fact`, `hint`, `reason_claim` / `reason_heartbeat` / `reason_release`, `complete`, `reopen`, `status`.

## Automatic recording and subagents

- **External tools**: Host `tools/result` captures high-signal command, search/fetch, MCP and plugin tool results plus file writes automatically. Repeated findings merge provenance onto an existing Fact instead of creating duplicate nodes. Explicit `Next step:` / `TODO:` / `下一步线索:` lines and blocking errors (network/timeout/5xx) create unclaimed `lead` Intents. Pure UI click/scroll/screenshot receipts, `plugin_manager`, noisy boilerplate, own tool calls, and board-self I/O are filtered.
- **Subagents**: On `subagent/start` an explore Intent is declared by the parent worker and pre-claimed by the child worker on the same tree board. Tool findings inside local DSH subagents land live on the shared board and touch claim heartbeats. `subagent/end` concludes open intents with the child's final report (long text saved under `artifacts/` and referenced by path) or releases claims on `aborted`/`error` so other workers can take over. Continuable epilogue turns without new task input do not create duplicate summary nodes.
- **Completion and reopen**: Only `complete` creates the `to="goal"` completion Intent and switches `status` to `completed` (hard stop: new exploration writes are rejected with guidance to `reopen`). `reopen` removes the old goal edge, adds a corrective Fact via an `external_feedback` edge, and returns `status` to `active`.

## Configuration

Tune values in the row `config` in `cordis.patch.yml` (or a higher-priority profile patch override for row id `cairn-blackboard`). Because DSH row overrides replace the whole `config` object, write all keys you want to keep. Common keys: `dataDir` (default `~/.dsh/cairn-boards`), `intentTimeoutMs` (180000), `reasonTimeoutMs` (120000), `maxIntentsPerReason` (3), `autoToolFacts` (true), `autoLeadIntents` (true), `autoConcludeSubagent` (true), `excludeTools` (extra excluded tool substrings), `allowTools` (opt specific built-in-excluded tools back in).

## Boundaries

- Tools executed **internally** inside an out-of-process CLI harness (`local: false` external subagent) do not pass through Host `ctx.tools`; Host hooks cannot observe them one by one. Their start/end lifecycle, task intent, final report Fact and provenance are still recorded.
- If a tool is executed programmatically with no `exec.agent`, automatic root-tree attribution is skipped to avoid cross-project leakage; `cairn_board` accepts `board` (root session id) explicitly for such programmatic calls.
- Disabling the plugin stops hooks, context injection, and `cairn_board`; all generated `board.json` and export files stay on disk.
