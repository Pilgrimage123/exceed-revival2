# Modern Planner JS/TS Implementation Plan (Phase 0 → Milestone 4)

> **Status:** Approved Architecture & Execution Plan (No-Code Specification)  
> **Governing ADRs:** [ADR-0001](./adr/0001-differential-promotion-gate.md) · [ADR-0003](./adr/0003-async-worker-and-sunset-lifecycle.md) · [ADR-0004 (Protocol)](./adr/0004-card-key-protocol-and-canonical-information-set.md) · [ADR-0004 (Trainer)](./adr/0004-trainer-information-set-isolation.md) · [ADR-0009](./adr/0009-canonical-card-schema-partition.md) · [ADR-0011](./adr/0011-rules-oracle-is-sole-rules-authority-for-cpu.md) · [ADR-0012](./adr/0012-enemy-cpu-design-targets.md) · [ADR-0014](./adr/0014-modern-js-ts-planner-on-headless-rules-oracle.md) *(supersedes ADR-0002 and ADR-0013)*  
> **Diagnostic Baseline:** [CPU AI Core Architectural Analysis](./cpu-ai-core-architectural-analysis.md)  
> **Layer Specs:** [Layer 1: Belief Engine](./exceed-ai-layer1-belief-engine.md) → [Layer 2: Strike Resolver](./exceed-ai-layer2-strike-resolver.md) → [Layer 3: Neutral IS-MCTS](./exceed-ai-layer3-neutral-ismcts.md) → [Milestone 4: Texel/MLP Calibration (§6)](#6-milestone-4--node-worker_threads-self-play--two-head-texel--tiny-mlp-calibration)  
> **Canonical Vocabulary:** [GLOSSARY.md](../GLOSSARY.md)

---

## 1. Architectural Direction

Per [ADR-0014](./adr/0014-modern-js-ts-planner-on-headless-rules-oracle.md), we abandon the 41-fighter Rust **Effect IR** rewrite and 10M-game Set-Transformer plan (`ADR-0002`, `ADR-0013`) and build the **Modern Planner** in TypeScript/JavaScript (`src/ai/*`) directly on a **Headless Forward Model** of `game/engine.js` inside an inline `Blob` Web Worker:

- **One Rules Authority:** `game/engine.js` + `game/cards.js` (validated by `ADR-0009`'s 3-bucket schema check) is executed directly by all 41 fighters on Day 1 via `Engine.cloneForSearch`. `game/preview.js` remains dedicated to single-sided fog-of-war UI hover previews.
- **One Runtime:** `src/ai/layer1/*` is promoted to production; pure math kernels (`solve_zero_sum_cfr_rnr`, `select_puct`) are ported from `native/src/lib.rs` to `src/ai/`; `native/` and the `"Classic JS vs. Modern native"` UI toggle are retired once the **Promotion Gate** passes.
- **Frozen Classic Baseline:** `ee69b4e` `game/ai.js` (9,339 lines) receives zero new heuristics or regexes — only seeded RNG and `Engine.getInformationSet(playerId)` containment — and serves as the reproducible **Strength Benchmark** opponent until deleted.

---

## 2. Phase 0 — Containment, Determinism & Strength Benchmark Harness

1. **Seeded RNG & Headless Match Driver:** Replace remaining `Math.random()` calls in `game/ai.js` with injected seeded RNG and extract a canonical headless match runner (`Engine.runHeadlessMatch`) for deterministic replays.
2. **Information-Set Boundary Enforcement:** Extend `Engine.getInformationSet(playerId)` so `actor` includes `deckRemainingCounts`; enforce `Information Set` snapshots at all AI and **Trainer** entry points (`game/ui.js`) with automated `Proxy` / structural boundary tests in `npm test`.
3. **Test & UI Cleanup:** Wire `tests/ai-core-architecture.test.ts`, `tests/ai-economy.test.ts`, and `tests/ai-universal-mechanics.test.ts` into `package.json`; remove the dead `"Modern native"` toggle split in `game/shell.html` / `game/ui.js`.
4. **Checked-In Strength Benchmark (`scripts/benchmark-ai.mjs`):** Benchmark 8 archetype-spanning pairs + explicit coverage of the **10 collapsed Quadrant I/III fighters** (Anji, Sol, Noel, Baiken, Chipp, Jack-O, C. Viper, Millia, Vega, Zato-1) across both seats (`P1`/`P2`), reporting overall WR, 95% Wilson CI, Quadrant I/III aggregate WR, mean/p95 turns, and self-mill rate.

---

## 3. Milestone 1 — Headless Forward Model & TypeScript Inline Worker Build Seam

1. **`Engine.cloneForSearch(determinization)` & `silent: true`:**
   - Guard `events`, `log`, and `EventBus` emissions in `game/engine.js` behind `silent: true`.
   - Clone player scalars (`pos`, `life`, `exceeded`, `reshuffleUsed`, `eddiePos`, `astralCard`, `overdrive`) and shallow-copy immutable card arrays (`hand`, `deck`, `discard`, `gauge`, `boostsInPlay`, `sealedCards`).
   - Move neutral legality enumeration and turn step transitions (`getLegalNeutralActions`, `applyNeutralStep`, Force payment, Boosts, Cancels, `extraActionsRemaining`, end-of-turn draw/discard-to-7) out of `game/ui.js` onto `Engine`.
2. **Zero-Server `Blob` Web Worker in `scripts/build-game.mjs`:**
   - Transpile/bundle `src/ai/*` using TypeScript's compiler API (zero external runtime dependencies) and assemble an inline `Blob` Web Worker from `[cards.js, engine.js, compiled src/ai/*]` so `exceed_poc.html` remains playable over `file://`.
   - Maintain synchronous direct invocation in Node.js for deterministic `npm test` and `scripts/benchmark-ai.mjs`.

---

## 4. Milestone 2 — Layer 1 Integration, Zero-Sum Layer 2 CFR+ & Shared Yield Policy

1. **Promote `src/ai/layer1/*`:** Wire `BeliefState`, `CardPool`, `BayesianUpdater`, and `FisherDPSampler` (`6.1 µs`/sample) directly into the Worker's decision pipeline.
2. **Shared Deterministic Yield Micro-Policy (`resolveStrikeYield`):** Unify all **8 `*resolveStrikeSteps` generator yields** (`optional_retreat`, `grasp_move`, `block_force`, `optional_force_spend_pow`, `optional_gauge_spend`, `hadoken_recycle_choice`, `sustain_choice`, `sustain_choice_paid`) under one zero-coin-flip micro-policy evaluating discrete options on `Φ_post(s')` — used identically inside headless matrix cells and live **Enemy CPU** prompts.
3. **Factored Zero-Sum Strike Matrix (Trap 2 Guardrail):**
   - Factor rows strictly as `(single | ex | wild_swing)` × binary pre-reveal commitments (`spendCrit`, `faceUp`, `spendSetTimeOption` when legal & non-no-op); keep continuous `Before: Move up to N` inside `resolveStrikeYield` unless crossing a concrete range/corner boundary.
   - Apply pre-solve strict row dominance pruning, enforce strict antisymmetry ($U_{\text{opp}} = -U_{\text{ai}} \in [-1, +1]$) using analytic bootstrap potential $\Phi_0(s')$, and solve via **Sampled-Type Harsanyi CFR+** ($K = 48$ at root Strike) and **Availability-Capped Water-Filling CFR+** (in neutral search).

---

## 5. Milestone 3 — SO-ISMCTS, Async Trainer Decoupling & Classic JS Sunset

1. **Deterministic SO-ISMCTS & Transposition Cache (Trap 1 Guardrail):**
   - Run deterministic per-tier rollout counts (`Champion = 250`, `Warrior = 100`, `Student = 1-ply / 24`) with depth-gated Water-Filling CFR+ only at `Strike` edges/leaves.
   - Cache Strike matrix cells per turn by `(initiator, myRowActionKey, oppColActionKey, myPos, oppPos, myEddiePos, oppEddiePos, myExceeded, oppExceeded, modSig, lifeAndResourceBucket)`.
   - Bind canonical Force card keys (`ForcePruner`) and Boost choices inside each neutral macro-action and return `{ targetSpace, forceCardKeys, boostChoice, cancelPlan }`.
2. **Bounded-Rationality Difficulty Ladder:** Scale rollout count (`24 / 100 / 250`), Layer 1 belief mode (flat prior / public conservation / full Bayesian Fisher DP + RNR $\lambda \le 0.25$), and QRE Softmax $\tau$ (`0.35 / 0.12 / 0`).
3. **Async `Trainer` & `game/coach.js`:** Route `Beginner Coach`, `Study Mode`, `"Execute Advice"`, and Post-Strike Review through cancellable `Worker.advise(requestId, mode, humanInfoSet)` at `Champion` ($\tau = 0$), preempted immediately on human action or **Enemy CPU** turns.
4. **Promotion Gate & Deletion:** Once the **Modern Planner** achieves:
   - `0` **Information Set** leaks and `0` illegal actions,
   - `>= 55.0%` overall WR (`95% CI > 50.0%`) vs frozen `ee69b4e` **Classic JS** Champion,
   - **Quadrant I/III Recovery:** `>= 55.0%` aggregate WR across the 10 collapsed setup/mix-up/token fighters with `0` fighters at `0%`,
   - Strict `Champion > Warrior > Student` Elo monotonicity,
   delete `game/ai.js` and `native/`.

---

## 6. Milestone 4 — Node `worker_threads` Self-Play & Two-Head Texel / Tiny-MLP Calibration

1. **Headless Multi-Core Self-Play:** Run **25,000–50,000** headless games across all 41 fighters using Node.js `worker_threads` (`scripts/selfplay-generate.mjs`), logging character-agnostic state tuples and final win/loss outcomes.
2. **Non-Circular Two-Head Calibration (`< 10 KB` JSON, `< 5 µs` Inference):**
   - **Post-Strike Potential `Φ_post(s')` (`< 2 µs`, zero Strike matrix calls):** Trained on fast post-Strike features (life & lethal proximity, hand/Force count, **Gauge**, deck/reshuffle margin, **Advantage**, Exceeded status, 1D corner/range geometry, active Boost stat sum, token-in-play indicator) to prevent $O(N^2 M^2)$ recursive CFR+ inside matrix cells.
   - **Neutral Leaf Evaluator `V_leaf(s)` (`< 5 µs` + cached `V*_Strike`):** Combines fast state features with Layer 2 `V*_Strike(s)` at neutral IS-MCTS leaves to predict $P(\text{Win} \mid s)$.
3. **Verification Gate:** Trained weights must measurably outperform analytic bootstrap $\Phi_0$ in head-to-head **Strength Benchmark** matches across all 41 fighters.
