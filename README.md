# exceed-poc

Exceed Fighting System proof of concept — 2-player (human vs. CPU) single-bundle fighting card game.

- **[How to Play — Command Manual (Markdown)](./HOW_TO_PLAY.md)** — rules, card anatomy, Strike clash order, Speed ladder (`0–7`), season mechanics, combat symbols, and FGC glossary.
- **[Strike Preview Architecture & Specification](./docs/strike-preview.md)** — fog-of-war-safe Information Set simulation (`game/preview.js`), full 41-fighter rules parity (effective range, Before/Hit/After movement, Critical/EX/Optional branches, life loss), and live UI surfaces.
- **[Strategy-Guide CPU AI & Fair In-Game Coach (`Part 1` & `Part 2`)](./docs/exceed-strategy-ai-and-coach.md)** — data-driven strategic profiling, exact hypergeometric EX threat estimation, multi-ply sequencing, Danger Levels, breakpoints, and strictly fair in-game coaching UI.
- **[Character Portrait Creation Guide (Cammy Benchmark)](./docs/character-portrait-creation-guide.md)** — art direction bible, Cammy style & proportion blueprint, 4-surface UI safe zones, roster archetype scaling matrix, copy-paste AI prompt templates, and pre-ingestion QA scorecard (paired with [`docs/portrait-upload-guide.md`](./docs/portrait-upload-guide.md), [`docs/portrait-popout-guide.md`](./docs/portrait-popout-guide.md), and [`docs/portrait-1to1-audit-and-corrections.md`](./docs/portrait-1to1-audit-and-corrections.md)).
- **[Fighter Preview Out-of-Bounds Pop-Out Playbook (Ryu Benchmark)](./docs/portrait-popout-guide.md)** — Two-Layer Sandwich Stack frame-coordinate math, 5 Anti-Square Composition Rules, CSS `drop-shadow` interior-seam prevention, verified recipes (`ryu`, `ken`, `cammy`, `zangief`, `giovanna`), and rollout SOP.
- **[Standee Animation Architecture & Upgrade Pipeline](./docs/standee-animation-architecture.md)** — dual-paradigm standee kinematics, matting/calibration, WebGL2 `4×6` rig architecture, and Strike choreography mapped to `game/standees.js` and `game/playback.js`.
- **[Standee Animation Creation Experience — Pitfalls & Lessons Learned](./docs/standee-animation-lessons-learned.md)** — full engineering retrospective on the 10 pitfalls encountered while building the 60 FPS WebGL2 deformable standee and Exceed Mode aura engine, what we learned to do, and what to avoid next time.
- **Architecture & Contributor Notes:** see [`HANDOFF.md`](./HANDOFF.md) and [`CHANGELOG.md`](./CHANGELOG.md).

## Commands

```bash
npm run dev          # Start local server on port 3000
npm run build:game   # Bundle game/* into exceed_poc.html
npm run build        # Rebuild exceed_poc.html + Vite production bundle
npm test             # Run all automated test suites
npm run lint         # Run TypeScript typecheck
```
