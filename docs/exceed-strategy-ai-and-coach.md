# Strategy-Guide CPU AI & Fair In-Game Strategic Coach (`Part 1` & `Part 2`)

> **Status:** Implemented & verified (`114 / 114` automated tests passing + Playwright desktop `1440×900` & mobile `390×844` checks clean).  
> **Primary Modules:** `game/ai.js`, `game/engine.js`, `game/ui.js`, `game/render.js`, `game/shell.html`  
> **Automated Suites:** `tests/ai-part1.test.ts`, `tests/coach-part2.test.ts`, `tests/exceed.test.ts`, `tests/strike-preview.test.ts`

---

## 1. Strategic Foundations Synthesized

Both the upgraded CPU AI (**Part 1**) and the In-Game Strategic Coach (**Part 2**) translate core competitive principles from the community guides compiled in [`docs/exceed-strategy-guides-and-ai-analysis.md`](./exceed-strategy-guides-and-ai-analysis.md) and [`docs/guilty-gear-strive-strategy-guides.md`](./guilty-gear-strive-strategy-guides.md) into concrete, board-state-driven math:

- **Marco (*How to ACTUALLY get good at Exceed*):**
  - *Danger Levels* (`Low` / `Elevated` / `Critical`) replacing passive "try not to lose" retreat habits.
  - *Myth of Card Advantage*: raw hand size on low-threat economy kits is worth less than threat density.
  - *Prepare-Chicken*: when holding few cards against a 5–7 card opponent, `Prepare` pressures them against the 7-card cap first.
  - *Taking Ls*: defending via **Wild Swing** against heavily boosted enemy Strikes rather than throwing away vital hand cards in losing exchanges.
  - *Zoner Spacing*: slow-walking 1 space toward Range 3 against Zoners/Teleporters to preserve cards rather than burning Force to rush Range 1.
  - *Avoid Win-More & Boost Disparity*: cashing in an active Continuous Boost via Strike rather than slow double-stacking; avoiding passive Boost wars against superior Boost kits.
- **Doesho (*EXCEED Theory*):**
  - Exact Speed (`SPD 4/5/6/7+`), Power (`4/5/6/7/8`), and Guard (`4/5/6`) breakpoints.
  - *Liberated Ranges*: once all printed copies of a signature threat (`Sweep`, `Focus`, `Block`, `Spike`, `Dive`, or key Specials) are visible in Discard/Gauge/Boosts/Sealed, that range/axis is safe.
  - *Threat Relevance (Anti-Boost Tech)*: only prioritize stripping opponent Boosts that actually swing breakpoints against your hand.
  - *Sole-Copy Discipline*: flagging when a Strike commits your last unseen/live copy of a cornerstone answer.
- **Season 3 / Season 5 / Season 7 Matchup & System Guides (incl. RegularGearface):**
  - Multi-Strike range sequencing (`Dive → Grasp → Assault`) and `Boost → Cancel → Strike` tempo chains.
  - Concave hand-size utility curve (peaking sharply between 2–5 cards rather than linearly encouraging over-Prepare).
  - Season 5 proactive Manual Reshuffle timing to unlock **Astral Heat / Burst** (`Draw 2 + extra action`) when deck depth and life allow.

---

## 2. Non-Negotiable Invariants

1. **Strict Fair Play (`Information-Set Isolation`):**
   - Neither Part 1 AI nor Part 2 Coach ever reads `opp.hand` or hidden deck order.
   - All opponent reasoning consumes only `publicInfoOf(opp, engine)` (`pos`, `life`, `handCount`, `deckCount`, `discardKeys`, `gaugeKeys`, `boostKeys`, `overdriveKeys`, `sealedKeys`, `knownHandKeys`, `revealedHand`, `observations`) plus static card definitions (`unseenPoolForOpponent`).
   - Enforced directly by symmetry tests in `tests/ai-part1.test.ts` and `tests/coach-part2.test.ts` that mutate `opp.hand` while keeping `publicInfoOf(opp)` constant and assert bit-identical AI/Coach output.
2. **100% Data-Driven Archetype Profiling:**
   - Strategic lenses and heuristics derive from card stats, ranges, boost flags, and hooks via `characterStrategicProfile(characterKey)` — zero hardcoded `characterKey === ...` branches inside Coach or Part 1 strategic evaluators.
3. **Contract Preservation:**
   - `G.suggestMove()` and `G.suggestStrike(isDefense)` preserve existing `G.hintText`, `G.trainerReport` (`source: 'classic'`, `diagnostics`, `note`), `Study Mode` (`Top lines:` / `Nash mix:` / `Opponent threats:`), and background notification behavior (`suggestMove({ background: true })` → `coachUnreadDot`).
   - Coach HTML output never renders literal `'undefined'` or `'NaN'`.

---

## 3. Part 1 — Strategy-Guide CPU AI Architecture (`game/ai.js`, `game/engine.js`, `game/ui.js`)

### 3.1 Data-Driven Fighter Profiling (`characterStrategicProfile`)

Cached per fighter in `_strategicProfileCache` (`game/ai.js:165–248`) from `CHARACTERS[key]`:

| Profile Field | Derivation Signal | Strategic Effect |
| :--- | :--- | :--- |
| `isZonerOrTeleporter` | `normalsRangeBonus`, far-range fraction (`range[1] >= 4`), retreat/teleport boosts (`!specialsRangeFromEddie`) | Triggers Zoner Slow-Walk (`target: 3`) in `bestMoveTarget` and `"vs Zoner / Teleporter"` Coach lens |
| `isArmoredBrawler` | High Armor / stun-immune close Specials or `selfMoveCap` + high `avgPow` | Boosts `ignoreArmor` valuation (`+1.2`) and armor-break Coach cues |
| `isFragileSpeedster` | `avgSpd >= 4.6` with `>= 4` low-Guard (`grd <= 2`) Specials | Rewards Guard (`>= 2`) / Armor / Stun-Immunity boosts (`+0.8`) and Speed-tie cues |
| `hasCounterThreat` | `hitImmuneToFasterAttacks`, `If you were hit` effects, `normal_name` boosts, `setTimeOption` GRD/ARM | Rewards `ignoreGuard` / `stunImmune` boosts (`+0.6`) and discard tracking |
| `boostQuality` | Weighted sum over Special/Ultra `statMods`, `ignoreArmor`, `ignoreGuard`, `stunImmune`, `cancelable`, `nowDraw` | Detects Boost Disparity (`oppProfile.boostQuality > myProfile.boostQuality * 1.25`) |
| `economyQualityFactor` | `0.80` (`>= 3` economy boosts & `avgPow < 4.4`) or `0.90` (`>= 2` & `avgPow < 4.6`), else `1.0` | Discounts raw enemy hand size when unseen EX probability `< 0.35` (*Myth of Card Advantage*) |

### 3.2 Exact Hypergeometric EX Probability (`exactUnseenExProbability`)

Computed in `game/ai.js:261–301` from `unseenPoolForOpponent(oppPublic)`:
- Immediately returns `1.0` if `knownHandKeys` already guarantees 2 affordable, valid, in-range copies.
- Otherwise computes the exact hypergeometric probability across `pool` (`N` unseen cards, `h = min(oppPublic.handCount, N)`) that at least one threatening attack (`pow >= 3 || spd >= 5`, affordable Gauge, valid `isCardValidForStrike`, in effective range) appears `>= 2` times:
  $$P(\ge 1\text{ EX pair}) = 1 - \prod_{k} \left(1 - P(\text{count}(k) \ge 2)\right)$$
- Used in `oppInitiateDetail` (`val *= oppProfile.economyQualityFactor` when `exProb < 0.35`; escalates damage/value threat when `exProb > 0.30`) and surfaced live in Part 2 Coach (`Opp EX: X%`).

### 3.3 Strike-to-Strike Sequencing & Hand/Boost Economy

- **Multi-Ply Attack Tracking (`usedMask` & `estimateStrikeEndDist`):** `buildPlanContext` (`game/ai.js:2834–2893`) tracks which root hand indices have been spent via bitmask `usedMask` and projects end-of-strike distance via `estimateStrikeEndDist(card, startDist, boostMods)` so 3-turn planning models chains like `Dive (R4 → R1) → Grasp / Assault`.
- **6-Event Observation Window:** `Engine.recordObservation` & UI action handlers record `prepare` (`handAfter`, `deckAfter`) and `changecards` (`spentCount`, `handAfter`) inside the 6-entry sliding window (`aiObs`), informing `handLikelihood` and Prepare-Chicken logic.
- **Zoner Slow-Walk (`bestMoveTarget`):** Against `isZonerOrTeleporter` when `currentDist >= 4`, reserves stopping at `dist = 3` instead of burning extra Force to rush Range 1 unless hand attacks require close range.
- **Concave Hand Curve (`planEvaluate`):** Beyond Baiken's `lowHandThreshold`, hand utility transitions from `-0.55` (0 cards, wild-swing exposure) to `+0.36/card` (cards 2–5) and tapers to `+0.14/card` (6+ cards) to prevent passive Prepare hoarding.
- **Continuous Boost Win-More & Threat-Relevance (`scoreBoostCardContextual`, `scoreTechBoostCard`):**
  - Discounts stacking a second Continuous Boost when `hasOwnContinuousBoost` is true (`0.55×` uncancelable, `0.78×` cancelable) unless it draws or grants another action.
  - Adds breakpoint bonuses (`+0.45` crossing Speed `5`/`6`; `+0.40` crossing Power `6`/`7`) and discounts out-of-range combat boosts (`0.55×`).
  - `scoreTechBoostCard` scales *Dive* (*Tech*) up (`1.25×`) against `ignoreArmor` boosts when holding Armor (`arm >= 2`), and down (`0.72×`) against pure `+POW` boosts when holding `<= 2` Guard attacks (`0.80×` when `0` attacks reach range).
- **Taking an L on Defense (`chooseStrikeSelection`):** Lowers the Wild Swing threshold margin (`takeLMargin` `0.35 → 0.0`) when defending against an opponent's active Continuous Boost with negative best hand EV (`bestScore < -0.5`).
- **Season 5 Astral Reshuffle Window:** Allows proactive `Manual Reshuffle` when `astralState === 'out_of_play'`, `deck.length <= 6`, `discard.length >= 8`, and `life >= 12` to unlock **Burst**.

---

## 4. Part 2 — In-Game Strategic Coach (`game/ai.js`, `game/ui.js`, `game/render.js`, `game/shell.html`)

### 4.1 Coach Advisor API (`game/ai.js:4326–4849`)

- **`planThreeTurns(..., { includeRanked = false })` & `chooseStrikeSelection`:**
  - `planThreeTurns` accepts `includeRanked: true` to return normalized top first-ply candidates (`ranked`) alongside `{ action, score }` without altering default callers.
  - `chooseStrikeSelection` additionally attaches `{ wsValue, candidates }` for Strike Coach comparison.
- **`computeBoardTacticalRead({ mePublicFull, oppPublic, dist, myBoostMods, oppBoostMods, canExceed })`:**
  - Computes live **Danger Level** (`Low` / `Elevated` / `Critical`) + concise reason from life, Gauge/Exceed parity, `oppExProb`, unseen in-range threat count, active relevant opponent Boosts, and Economy correction.
  - Computes top **Unseen In-Range Threats** (`oppThreats`, up to 4 with `rem/max` counts and EX eligibility).
  - Detects **Liberated Zones** (`liberatedZones`): depleted notable Normals (`focus`, `sweep`, `block`, `spike`, `dive`, normalized across both SF and `gg_`-prefixed GG kits!) and high-impact Specials with `0` unseen copies left.
  - Evaluates **Boost Threat Relevance** (`boostRelevant` + `boostThreatNote`).
  - Synthesizes **Matchup Lens** (`matchupLabel`, `matchupAdvice`) purely from `characterStrategicProfile`.
  - Discovers **Sequencing Chains** (`sequencingChains`, up to 3): multi-card range transitions (`Dive (R4→R1) → Donkey Kick → Hadoken`) and `Cancelable Boost → Cancel (1G) → Attack`.
  - Surfaces up to 3 high-signal **Coaching Cues**: *Boost Threat Note*, *Prepare-Chicken*, *Zoner Spacing*, *Avoid Win-More*, *Boost Disparity*, *Myth of Card Advantage*, *Astral Burst Window*, and *Liberated Range*.
- **`adviseClassicTurn(...)` & `adviseClassicStrike(...)`:**
  - **`adviseClassicTurn`** aligns with `chooseAction` overrides (`certainLethal`, `burstBoost`, `reshuffle`, empty hand Wild Swing) and `planThreeTurns(..., { includeRanked: true })`, returning `{ action, headline, why, boardRead, alternatives }` (top 3 alternatives with score deltas).
  - **`adviseClassicStrike`** explains the Nash/Wild-Swing recommendation (`headline`, `why`), extracts **Speed / Power / Guard / Ignore-Armor Breakpoints** (`breakpoints`, up to 3), emits a **`soleCopyAlert`** when committing the last live copy of a cornerstone card in `hand + deck`, flags **"Take an L cleanly"** when Wild Swinging on defense into opponent Boosts, and ranks the top 3 Strike/EX/Wild Swing `alternatives`.

### 4.2 Controller Wiring & UI Surfaces (`game/ui.js`, `game/render.js`, `game/shell.html`)

- **Controller (`game/ui.js`):**
  - Added `autoCoach` flag (`toggleAutoCoach()`) and turn-memoized `getCoachBoardRead()`.
  - `suggestMove(opts)` and `suggestStrike(isDefense, opts)` attach `trainerReport.coach = { kind, headline, why, breakpoints, soleCopyAlert, alternatives, boardRead }` while keeping `trainerReport.source`, `diagnostics`, `note`, `G.hintText`, `opts.background` (unread dot), and `opts.noRender` intact.
  - Clears stale `this.trainerReport` alongside `this.hintText` on turn transitions and triggers background `Auto-Coach` when `this.autoCoach === true`.
- **Rendering & Styling (`game/render.js`, `game/shell.html`):**
  - `boardReadHTML(read)` renders live `Tactical Read · Range X`, semantic `Danger: Low|Elevated|Critical` text indicator, `Opp EX · Hand Reach · Opp Hand` metric strip with `tabular-nums`, matchup lens, top unseen threats, sequencing chains, and cues.
  - `trainerPanelHTML(G)` renders the hairline-bordered `.coach-advice-card` (recommendation headline, explanation, breakpoints, sole-copy warning, and ranked alternative table) plus preserves `Study Mode` (`Top lines:`, `Nash mix:`, `Opponent threats:`) when enabled.
  - Right Rail Coach tab provides context-aware action (`Suggest a move`, `Ask Coach (Attack)`, or `Ask Coach (Defense)`), `Study: ON/OFF`, and `Auto: ON/OFF`, with single-line header utility buttons (`white-space: nowrap`) and proportional 4-tab layout on portrait mobile (`390×844`).

---

## 5. Verification

| Check | Command | Result |
| :--- | :--- | :--- |
| Deterministic Bundle Build | `npm run build:game` / `npm run build` | Clean build (`exceed_poc.html` + Vite bundle) |
| TypeScript Check | `npm run lint` (`tsc --noEmit`) | 0 errors |
| Full Automated Suite | `npm test` | `114 / 114` subtests passing (`ai-part1.test.ts` + `coach-part2.test.ts` + existing suites) |
| Live Browser QA (`playwright-cli`) | `http://localhost:3000/?autostart=1` (`1440×900` & `390×844`) | Idle read, Move suggestion, Strike Attack Coach, `Auto: ON`, 0 console errors, 0 overflow, 0 `undefined`/`NaN` |
