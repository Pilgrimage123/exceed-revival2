# Universal CPU AI Mechanics Upgrades (Non-Character-Specific)

> **Scope:** Cross-roster Exceed Fighting System mechanics shared across all 41 fighters (Seasons 2, 5, and 7) inside `game/ai.js` and `game/ui.js`. Zero `characterKey === '...'` branching; all opponent queries strictly consume `publicInfoOf(opp)`.
> **Status:** **Complete (Fixes 1–5)** (`2026-12-11`).

---

## Summary Roadmap

| # | Universal Mechanic Area | Status | Primary Modules |
| :-: | :--- | :---: | :--- |
| **1** | Force, Hand-Limit Spillover, Dynamic Change Cards & Hand-vs-Gauge Arbitrage | **Done** (`2026-12-11`) | `game/ai.js`, `game/ui.js`, `tests/ai-economy.test.ts` |
| **2** | Opening Mulligan, Hand-Sculpting & Strategic Reshuffle / Deck-Cycle Mastery | **Done** (`2026-12-11`) | `game/ai.js`, `game/ui.js`, `tests/ai-universal-mechanics.test.ts` |
| **3** | 1D Arena Geometry, Corner-Escape Pass-Through & Advantage / Momentum Loops | **Done** (`2026-12-11`) | `game/ai.js`, `game/ui.js`, `tests/ai-universal-mechanics.test.ts` |
| **4** | Tactical Wild Swing, Defensive "Take an L" & EX / Critical / Cancel Breakpoints | **Done** (`2026-12-11`) | `game/ai.js`, `game/ui.js`, `tests/ai-universal-mechanics.test.ts` |
| **5** | Public-Information Reading, Opponent Turn Modeling & Match-Phase Adaptation | **Done** (`2026-12-11`) | `game/ai.js`, `tests/ai-universal-mechanics.test.ts` |

---

## Completed: Fix 1 — Force, Hand-Limit & Card-Economy Mastery

- **Hand-Limit Spillover Force Discount (`computeForceDiscardCost`, `planSpendForce`):** Cards at or near `maxHandSize` (7, or 9 for Goldlewis) are priced as near-free Force on non-Strike turns (`afterEndTurnDraw: true`) before end-of-turn forced discard.
- **Hand-vs-Gauge Force Arbitrage (`computeGaugeReserveFloor`, `pickForceCardsMRVWithCost`, `coachPickLowestCostCards`):** Aligns Gauge Ultra valuation to `2` Force (matching `Engine.forceValueOfCard`), protects Exceed / live-Ultra / Cancel Gauge floors, protects live EX pairs in hand, pitches unaffordable 2-Force hand Ultras, and spends surplus Gauge before cannibalizing thin hands.
- **Dynamic Change Cards (`buildChangeCardsPlans`, `chooseChangeCardsUids`, `runAITurn`):** Evaluates up to 3 deck-safe `Change Cards` plans (`CC1`–`CC4` dead-hand sculpting, standalone 2-Force Ultra pitching, and 0-hand-loss surplus Gauge-burn CC) scaled by real remaining deck reachability (`deckReachableFraction`).
- **Verification:** `tests/ai-economy.test.ts` (`3 / 3` passing) + `104 / 104` existing AI/Engine/Coach/Preview tests passing.

---

## Implemented Upgrades: Fixes 2–5

### Fix 2 — Opening Mulligan, Hand-Sculpting & Strategic Reshuffle / Deck-Cycle Mastery

#### Diagnosed Gaps
1. **Context-Blind Opening Mulligan (`scoreMulliganCard`, `chooseMulliganSetAside`, `ui.js:confirmMulligan`):**
   - Ignores Turn-1 starting spacing (`dist = 4`, spaces `2` vs `6`): fails to prioritize free approach tools (e.g., `Cross` *Run*, `Dive`, `0`-Force movement boosts) or mid/long-range openers when the hand is otherwise stranded at Range 1.
   - Ignores **opening EX pair synergy** (holding 2 copies of a playable Normal/Special can be split up during Mulligan).
   - Restricts range-diversity scoring solely to `char.prefersRangeDiversity` (Faust) instead of rewarding balanced range coverage across all fighters.
   - Caps set-aside count artificially at `Math.floor(hand.length / 2)` (`2` of 5 cards) even though Exceed rules allow setting aside any number of opening cards when the hand is completely bricked (e.g., 3+ unaffordable high-cost Ultras or redundant narrow Range-1 bricks).
   - `ui.js:confirmMulligan` does not pass `oppCharacterKey` into `chooseMulliganSetAside`, so the AI cannot tailor its opening keep against Zoners (favor mobility + mid/far reach) vs. Rushdown/Grapplers (favor fast answers `SPD >= 5` and defensive walls `Block` / `Focus` / `Sweep`).
2. **Hardcoded Panic Reshuffle Outside the Planner (`chooseAction`, `planCandidateActions`, `planApplyMyAction`, `planEvaluate`):**
   - `reshuffle` is missing from `planCandidateActions`. Instead, `chooseAction` hardcodes an unconditional `return { type: 'reshuffle' }` whenever `deck.length <= 1 && discard.length >= 3`, bypassing the 3-turn planner even if the AI has a strong non-lethal Strike or is under immediate lethal pressure.
   - Conversely, the AI cannot **proactively Reshuffle** at `deck <= 4` when `discard` is rich (`discard >= 8`) with high-impact Normals/Specials/Ultras while the remaining micro-deck is mostly dead bricks.
   - Planner ignores **opponent deck-out pressure** (`oppPublic.reshuffleUsed && oppPublic.deckCount <= 6`): when the opponent has already reshuffled and is running dry, conservative trading and survival become a direct win condition.

#### Planned Implementation
- Upgrade `scoreMulliganCard(card, characterKey, hand, oppCharacterKey)` and `chooseMulliganSetAside(hand, rng, randomness, characterKey, oppCharacterKey)`:
  - Reward Turn-1 spacing coverage (`dist = 4` reach or `0`-Force advance/close boosts), opening EX pair completion (`+1.6` per paired playable copy), universal range-band balance (so keeping a single mid/far cover beats holding 3 redundant Range-1 bricks), and opponent-archetype matchup adjustments (`oppProfile.isZonerOrTeleporter` vs. close-range threats).
  - Allow setting aside up to `hand.length - 1` (or all `hand.length` if every card is a severe brick) when cards fall cleanly below the keep threshold, while keeping strong openers intact.
  - Thread `this.human().characterKey` from `game/ui.js:confirmMulligan`.
- Integrate **`{ type: 'reshuffle' }`** directly into `planCandidateActions`, `planApplyMyAction`, and `planEvaluate`:
  - Offer `{ type: 'reshuffle' }` on Ply 1 whenever `!st.reshuffleUsed && st.discard >= 4 && (st.deck <= 4 || (st.astralOutOfPlay && st.deck <= 7 && st.discard >= 7))`.
  - Model `planApplyMyAction` for `reshuffle` accurately: shuffles `st.discard` into `st.deck`, sets `st.reshuffleUsed = true`, unlocks Season 5 Astral into hand if `astralOutOfPlay`, performs the end-of-turn draw (`+1` hand, `planDraw(st, 1)`), and computes discard-vs-deck quality delta (`discardQualityBoost`).
  - Narrow `chooseAction`'s hardcoded pre-planner reshuffle trigger to genuine emergency (`deck === 0 && discard >= 1`), letting the 3-turn planner weigh Reshuffle vs. Strike / Boost / Move cleanly at `deck 1–4`.
  - Add `oppDeckCount` and `oppReshuffleUsed` to `planRootState` / `planEvaluate` so opponent post-reshuffle deck exhaustion (`oppReshuffleUsed && oppDeckCount <= 6`) boosts survival/grind value.

---

### Fix 3 — 1D Arena Geometry, Corner-Escape Pass-Through & Advantage / Momentum Loops

#### Diagnosed Gaps
1. **Broken 1D Pass-Through Movement Plumbing (`planCandidateActions`, `normalizeAct`, `ui.js:runAITurn`, `coachResolveMoveSpec`):**
   - `planCandidateActions:5298` contains `if (d === st.dist) continue;`, preventing the AI from ever evaluating a **same-distance pass-through cross-up** (e.g., escaping the corner from `pos 0` vs `oppPos 1` to `pos 2` at `dist = 1`, or `pos 0` vs `oppPos 2` to `pos 4` at `dist = 2`).
   - `planCandidateActions` sets `moveAct.targetPos = bestSq`, but `normalizeAct` strips `targetPos` and `game/ui.js:2751` checks `action.targetSpace` — meaning planned 1D pass-through destinations are silently dropped during execution!
2. **Distance-Only Corner & Push/Pull Geometry (`graspPositionScore`, `bestGraspAmount`, `chooseBoostPushPullDirection`, `chooseBoostMoveDirection`, `planEvaluate`):**
   - `planEvaluate` applies a flat `±0.22` corner bonus/penalty regardless of whether the fighters are adjacent (`dist <= 2`, where the cornered player has zero free retreat and eats full corner-carry pressure) or across the arena (`dist >= 5`, where the wall is nearly irrelevant).
   - `graspPositionScore` and `bestGraspAmount` only evaluate scalar `dist`, never checking whether a *Grasp* Push/Pull slams the opponent into corner `0`/`8` or pulls ourselves into the corner.
   - `chooseBoostPushPullDirection` and `chooseBoostMoveDirection` do not score exact 1D corner/wall clamping via `Engine.simulateMovementPath`.
3. **Flat Advantage & Momentum Continuation Valuation (`planEvaluate`, `evalMatchupDetail`, `planApplyMyAction`):**
   - `planEvaluate` values `st.advantage` at a flat `w.advantage` regardless of whether the AI actually has playable in-range follow-up cards at the post-strike distance (`expectedEndDist`), and does not scale Advantage momentum higher when the opponent is pinned in the corner or at low life.

#### Planned Implementation
- **End-to-End 1D Pass-Through Movement:**
  - Allow same-distance pass-through candidates (`sq = oppPos ± st.dist`, opposite side of opponent) inside `planCandidateActions` when `has1D`, especially when cornered (`myPos === 0 || myPos === 8`) or `myPos <= 1 || myPos >= 7`, pricing exact pass-through Force (`planMoveCost`).
  - Standardize `targetSpace` across `planCandidateActions`, `normalizeAct`, `game/ui.js:runAITurn`, and `coachResolveMoveSpec` so intentional cross-up/corner-escape Moves execute faithfully.
- **Distance-Weighted Corner Pressure & 1D Push/Pull Geometry:**
  - Scale `planEvaluate` corner pressure by proximity (`dist <= 2`: `±0.55`, `dist === 3`: `±0.32`, `dist >= 4`: `±0.14`) and hand corner-payoff synergy.
  - Upgrade `graspPositionScore` / `bestGraspAmount` (and `resolveAIStrikeRequest` `grasp_move`) plus `chooseBoostPushPullDirection` / `chooseBoostMoveDirection` to simulate exact 1D coordinates (`myPos`, `oppPos`), rewarding slamming opponents into `0`/`8` and avoiding self-cornering.
- **Follow-Up-Aware Advantage Momentum:**
  - In `planEvaluate`, scale `st.advantage` value by follow-up readiness (`hand >= 2`, `myInRangeFraction(st.dist, st.usedMask) > 0`, positive `exVal`, and corner-pin bonus) so the AI aggressively chains `Hit: Advantage` pressure when stocked and doesn't overpay for empty Advantage on a dead/empty hand.

---

### Fix 4 — Tactical Wild Swing, Defensive "Take an L" & EX / Critical / Cancel Breakpoints

#### Diagnosed Gaps
1. **Wild Swing Unaffordable-Ultra Bug & Missing Economy/Deck-Out Tradeoff (`wildSwingExpectedValue`, `chooseStrikeSelection`):**
   - In `Engine.resolveStrikeSteps` (`payAttackCosts`), flipping an unaffordable Ultra on a Wild Swing discards it and forces a **re-flip**. Currently `wildSwingExpectedValue` scores unaffordable Ultras in `meDeck` as if they resolve legally for full damage, inflating Wild Swing EV whenever Gauge is low!
   - `chooseStrikeSelection` compares `wsValue` vs `bestScore + takeLMargin` using a near-constant `takeLMargin` (`0.35`, or `0.0` only if defending into a Continuous Boost with `bestScore < -0.5`). It ignores:
     - **Deck-out risk** when `reshuffleUsed && deck.length <= 4` (Wild Swinging burns precious remaining deck cards — and re-flipping an unaffordable Ultra burns 2+ cards!).
     - **Hand-preservation value** when defending (`!iAmInitiator`) on a thin hand (`hand <= 3`) or holding high-value EX pairs/cornerstones against a terrifying Strike (where "Taking an L" via Wild Swing saves a winning hand for next turn).
     - **Initiator discipline** (blinding initiating Wild Swing when holding legal attacks and without a known great top card should require a stricter bar).
2. **Flat EX Pricing Without Spillover or Breakpoint Check (`candidateResourceCost`, `chooseStrikeSelection`):**
   - `candidateResourceCost` charges full `EX_DISCARD_COST` even when at hand limit (`hand >= maxHand`, where the 2nd card is spillover) and ignores post-reshuffle deck conservation (`reshuffleUsed && deck <= 6`).
   - Fails to penalize "win-more" EX pairs that burn a second copy for negligible EV gain over the base single copy while leaving the hand thin.
3. **Out-of-Range Critical Sampling & Gauge-Floor-Blind Cancel Decisions (`chooseCriticalPayment`, `shouldAICancel`):**
   - `chooseCriticalPayment` calls `buildOpponentAnswerSet(oppPublic, rng, 16, 8)` **without** passing `dist`, `iInitiated`, or `oppKnownStrike`, evaluating Critical against irrelevant out-of-range cards and ignoring `computeGaugeReserveFloor` / Speed-flip & Stun-flip breakpoints.
   - `shouldAICancel` does not consult `computeGaugeReserveFloor` (can burn the last Exceed/Ultra Gauge on a mediocre Cancel-Strike), ignores `followUp === 'exceed'` viability, and undervalues urgent Cancel-Strike disruption against an opponent holding an active Continuous Boost or lethal threat.

#### Planned Implementation
- **Exact Legal-Deck Wild Swing Solver & Dynamic "Take an L" Threshold:**
  - Filter unaffordable Ultras out of `wildSwingExpectedValue`'s legal deck distribution (modeling re-flip discard probability and post-reshuffle deck-out penalty when `reshuffleUsed && deck <= 5`).
  - Dynamically calibrate `takeLMargin` in `chooseStrikeSelection`: lower margin when defending into high-threat strikes (`ob.hasOwnContinuousBoost`, high opponent Gauge, or `bestScore < -0.6` while holding valuable cards), raise margin when initiating without a known top-deck hit or when post-reshuffle deck is dangerously thin.
- **Spillover-Aware & Breakpoint-Disciplined EX Valuation:**
  - Update `candidateResourceCost` to discount EX discard cost at hand-limit spillover (`handSize >= maxHand`) and penalize unnecessary EX card burn when `reshuffleUsed && deck <= 6`.
  - In `chooseStrikeSelection`, add a marginal EX-upgrade guard: if an EX candidate beats its own base single-card candidate by `< 0.55` EV without crossing a Lethal/Stun threshold while `hand.length <= 4`, apply a modest win-more surcharge so the AI saves the second copy.
- **Range-Accurate Critical & Gauge-Floor-Aware Cancel:**
  - Pass `dist`, `iInitiated`, and `oppKnownStrike` into `buildOpponentAnswerSet` inside `chooseCriticalPayment`; detect Lethal, Stun-flip, and Speed-ladder flip gains; price Gauge via `computeGaugeReserveFloor`.
  - Upgrade `shouldAICancel` to weigh Gauge reserve floor (`computeGaugeReserveFloor`), immediate Exceed follow-up (`canExceed` after Cancel), lethal urgency, and opponent active-boost disruption.

---

### Fix 5 — Public-Information Reading, Opponent Turn Modeling & Match-Phase Adaptation

#### Diagnosed Gaps
1. **Opponent Turn Under-Reacting to Active Boosts & Lethal Setups (`planApplyOppTurn`):**
   - `planApplyOppTurn` computes `pStrike` without boosting strike probability when the opponent has an **active Continuous Boost** (`oppMods.hasOwnContinuousBoost`) — in real Exceed, a player who just invested a turn in a Continuous Boost almost always Strikes next turn to cash it in!
   - Does not model **opponent lethal urgency** (`theirDetail.dmgToMe >= st.myLife`) or high-Gauge Ultra danger (`oppGauge >= 3`) when evaluating whether passing/preparing at the opponent's kill range is suicidal.
   - Does not track opponent Exceed threat (`!oppExceeded && oppGauge >= oppExceedCost`) when deciding whether to deny tempo or strike first.
2. **Static Match-Phase Weights Across Opening, Midgame & Endgame (`planEvaluate`, `planThreeTurns`):**
   - `planEvaluate` uses largely static weights for life, hand, Gauge, and setup from Turn 1 (30 vs 30) all the way to Endgame (6 vs 6).
   - In the **Kill Zone** (`myLife <= 10 || oppLife <= 10`), closing Lethal and preventing opponent Lethal must decisively outweigh slow Gauge/hand accumulation; in the **Opening** (`myLife >= 22 && oppLife >= 22`), efficient resource development and clean trades matter more than desperate Force/EX burns.
3. **Opponent Answer-Set Behavioral Priors & Public Tell Conditioning (`handLikelihood`, `buildOpponentAnswerSet`):**
   - `buildOpponentAnswerSet` does not modulate opponent attack priors by **life differential** (desperate low-life opponents lean heavier on high-POW/Ultra/EX swings; big-lead opponents lean safer on fast pokes and high-Guard/Armor answers) or **active opponent boost synergy** (e.g., if opponent boosted `+SPD`, slower heavy hitters become deadlier).
   - `handLikelihood` does not condition on public `exceed` / `reshuffle` timing tells (e.g., an opponent who repeatedly skips striking at Range 1–2 despite high hand size likely holds out-of-range/slow/defensive cards).

#### Planned Implementation
- **Boost- & Lethal-Aware `planApplyOppTurn`:**
  - Boost `pStrike` substantially when `ctx.oppMods.hasOwnContinuousBoost` is true (and the opponent has in-range coverage), reflecting real Continuous Boost cash-in pressure.
  - Add a steep survival penalty in `planApplyOppTurn` / `planEvaluate` whenever `pStrike * theirDetail.dmgToMe` threatens Lethal (`theirDetail.dmgToMe >= st.myLife`), preventing greedy Prepare/Move-into-range turns into an opponent's loaded lethal Strike.
  - Track `oppGauge`, `oppExceeded`, `oppExceedCost`, `oppDeckCount`, and `oppReshuffleUsed` in `planRootState` so the planner accounts for imminent opponent Exceed / Ultra pressure and opponent post-reshuffle deck-out clocks.
- **Dynamic Match-Phase Evaluation (`computeMatchPhaseWeights` in `planEvaluate`):**
  - Introduce smooth phase multipliers (`opening`, `midgame`, `endgame`) driven purely by `(myLife, oppLife)`:
    - **Opening:** Modestly boosts Gauge/Exceed development and hand stability.
    - **Endgame (`myLife <= 10 || oppLife <= 10`):** Amplifies life/lethal conversion (`w.life` + kill-range `strikeSetup`), scales down long-horizon `exceed` / slow `gauge` hoarding when the game ends in 1–2 Strikes, and rewards closing guaranteed/near-lethal setups.
- **Life-State & Boost-Aware Priors in `buildOpponentAnswerSet`:**
  - Modulate non-uniform column priors gently by opponent life state (behind → higher weight on lethal/high-POW threats; ahead → higher weight on fast/safe/high-Guard cards) while keeping exact hypergeometric `availCap` bounds and strict `publicInfoOf` fairness intact.

---

## Verification Summary (Unit Tests + Headless Multi-Fighter Smoke)

1. **`tests/ai-universal-mechanics.test.ts` (`4 / 4` passing):** Deterministically verifies Fixes 2–5 plus 6 full headless Champion AI-vs-AI smoke matches across Seasons 2, 5, and 7:
   - **Fix 2:** Opening EX pairs, Turn-1 Range-4 / Zoner vs. Rushdown adaptation (`characterStrategicProfile().preferredDist`), severe Turn-1 Ultra/Block brick set-asides, strategic planner `reshuffle`, holding non-panic lethal/strong Strikes at `deck === 1`, and opponent post-reshuffle deck-out pressure.
   - **Fix 3:** Exact `Engine.simulateAdvance` Force parity (`planMoveCost`), same-distance corner-escape pass-through candidates and `targetSpace` execution plumbing (`planThreeTurns` -> `normalizeAct` -> `coachResolveMoveSpec` -> `ui.js`), proximity-weighted corner pressure, 1D `graspPositionScore` / `bestGraspAmount` / Boost Push-Pull wall-slam scoring, and follow-up-ready `st.advantage` scaling.
   - **Fix 4:** Unaffordable-Ultra legal-deck filtering and post-reshuffle deck-out penalty in `wildSwingExpectedValue`, EX spillover & win-more conservation in `candidateResourceCost` & `chooseStrikeSelection`, range/Stun-flip/Gauge-floor-aware `chooseCriticalPayment`, and Reserve-floor / Exceed-aware `shouldAICancel`.
   - **Fix 5:** Continuous-boost strike surge and lethal-danger deterrence in `planApplyOppTurn`, `computeMatchPhaseWeights` transitions (`opening` -> `midgame` -> `endgame`), life-state & boost-synergy priors in `buildOpponentAnswerSet`, and 6-matchup Champion headless smoke games with zero crashes.
2. **Stand-Alone Bundle & Regression Suites:** Rebuilt `/exceed_poc.html` via `npm run build:game`; all universal AI, economy, core architecture, Part 1, Upgrades, GGST, Coach, Engine, Strike Preview, and Belief Engine test suites (`111 / 111`) pass cleanly.
