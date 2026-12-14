# Blanka & Dhalsim Balance & Enemy CPU Attribution Audit

**Date:** 2026-12-14  
**Scope:** Diagnostic study of **Blanka** and **Dhalsim** under the **Modern Planner** at `Champion` **Difficulty Tier**, separating **Enemy CPU Blind Spots**, **Rules Oracle Bugs**, and **Kit / Mechanic Design Defects**. No card, engine, or planner code was modified during this audit.

---

## 1. Executive Summary

Across **250** full-budget `Champion` vs. `Champion` games (`120` Blanka gauntlet games, `120` Dhalsim gauntlet games, `10` direct Blanka vs. Dhalsim games; `0` illegal fallbacks, `0` turn-cap draws, `0` deck-outs):

| Fighter | Record (W–L–D) | Win Rate | 95% Wilson CI | P1 / P2 Split | Mean Turns | Avg Life Diff | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Blanka** | `53–67–0` | **44.2%** | `[35.6%, 53.1%]` | `41.7% / 46.7%` | `29.5` | `+0.30` | **Borderline / AI-depressed.** Near target `45%–55%` band with positive life differential, but severely dragged down by **Enemy CPU** misuse of *Surprise Hop* (`77.7%` non-cross-up whiffs) and *Overcharge* (`3` Boosts in `120` games). |
| **Dhalsim** | `33–87–0` | **27.5%** | `[20.3%, 36.1%]` | `26.7% / 28.3%` | `32.7` | `-4.08` | **Severely Underperforming (`< 35%`).** Compounded by **both** major **Enemy CPU** blind spots (*Yoga Meditation* / *Yoga Illusion* ignored) **and** genuine **Kit Design** fragility (`44.3%` non-Block Normal whiff rate from `+1~1` Range). |
| **Blanka vs. Dhalsim** | `7–3–0` (Blanka) | **70.0%** (Blanka) | `[39.7%, 89.2%]` | — | `28.1` | — | Blanka's cross-ups and close-range pressure exploit Dhalsim's Range-1 blindspot. |

### Top-Line Attribution Verdict
1. **Blanka's `44.2%` WR is primarily an Enemy CPU Blind Spot problem, not a weak kit.** When Blanka's kit connects, he maintains a `+0.30` average life differential even in a `53–67` sample, crushes Range-1 brawlers/rushdown (`8–2` vs. Giovanna, `8–2` vs. Potemkin), and closes games cleanly. Fixing the **Modern Planner**'s *Surprise Hop* cross-up modeling, *Lightning Beast* `Move + Strike` scoring, and *Overcharge* valuation is expected to push Blanka squarely into or above the `45%–55%` band before any card buffs are considered.
2. **Dhalsim's `27.5%` WR is a dual-cause failure (Enemy CPU Blind Spots + Kit Design Fragility).** The **Modern Planner** virtually ignores Dhalsim's signature 0-Force *Yoga Meditation* (`22` uses in `120` games) and *Yoga Illusion* (`9` uses in `120` games) while burning his Ultras as passive boosts (`96` *Yoga Inferno* boosts vs. `22` Strikes; `107` *Yoga Catastrophe* boosts vs. `36` Strikes). However, even with perfect AI, Dhalsim suffers a **structural Normal-suite deadzone**: shifting all 16 Normals by `+1~1` Range creates `207` Range-1 Normal whiffs (`44.3%` whiff rate across non-Block Normals, `72.3%` on *Assault*, `70.7%` on *Focus*) that leaves him unable to contest midrange/rushdown kits (`0–10` vs. Ky, `2–8` vs. Ryu, Ken, Potemkin, Ramlethal, Cammy).
3. **Zero Rules Oracle Bugs found.** Both kits in [cards.js](file:///c:/Users/kocnaro/.gemini/antigravity/scratch/exceed%20revival%202/game/cards.js) and [engine.js](file:///c:/Users/kocnaro/.gemini/antigravity/scratch/exceed%20revival%202/game/engine.js) match [blanka-character-design.md](file:///c:/Users/kocnaro/.gemini/antigravity/scratch/exceed%20revival%202/docs/blanka-character-design.md) and [dhalsim-character-design.md](file:///c:/Users/kocnaro/.gemini/antigravity/scratch/exceed%20revival%202/docs/dhalsim-character-design.md) 1:1.

---

## 2. Methodology & Stratified Gauntlet

### Test Configuration
- **Planner & Difficulty Tier:** **Modern Planner** at `Champion` **Difficulty Tier** (`Character Persona` bias = `0.0`) for both `p1` and `p2`, using full search budgets (`rollouts: 64`, `rootStrikeSamples: 24`, `rootStrikeIterations: 80`, `maxTurns: 100`).
- **Stratified 12-Fighter Gauntlet:**
  - *All-Rounder / Footsies:* `ryu`, `ky`
  - *Rushdown:* `giovanna`, `ken`
  - *Grappler / Armored Brawler:* `potemkin`, `zangief`
  - *Zoner / Long-Range Cousins:* `guile`, `axl`
  - *Cross-Up / Mobility Cousins:* `cammy`, `taokaka`
  - *High-Value / Counterplay:* `faust`, `ramlethal`
- **Sample Size:** `5` seeds × `2` seats (`P1` and `P2`) = `10` games per matchup (`120` gauntlet games per fighter + `10` head-to-head games = `250` total).
- **Reproduction Command:**
  ```bash
  node scripts/benchmark-ai.mjs --mode=balance --fighters=blanka,dhalsim --runs=5 --rollouts=64
  ```

### Three-Bucket Attribution Rubric
Every observed anomaly is classified into one of three buckets:
1. **Enemy CPU Blind Spot:** A legal, high-EV mechanic is ungenerated, pruned, or mis-scored by the **Modern Planner** (`src/ai/`).
2. **Rules Oracle Bug:** `game/engine.js` or `game/cards.js` diverges from the character design doc.
3. **Kit / Mechanic Design Defect:** Card math, deadzones, costs, or triggers produce dead cards, degenerate loops, or severe polarity even when played competently.

---

## 3. Quantitative Matchup Results

### Per-Matchup Breakdown

| Opponent | Archetype | Blanka W–L (WR) | Dhalsim W–L (WR) | Notes |
| :--- | :--- | :---: | :---: | :--- |
| `ryu` | All-Rounder | `4–6` (`40%`) | `2–8` (`20%`) | Ryu's clean Range 1–3 Normals & *Hadoken* punish Dhalsim's Range-1 blindspot. |
| `ky` | Footsies | `2–8` (`20%`) | `0–10` (`0%`) | Ky's Cancel spacing & Range-2 speed spikes shut down both kits (`0–10` vs. Dhalsim). |
| `giovanna` | Rushdown | `8–2` (`80%`) | `5–5` (`50%`) | Blanka's Range-1 **Life Loss** (*Lightning Beast* / *Electric Thunder*) farms Gio's Range-1 rushdown. |
| `ken` | Rushdown | `1–9` (`10%`) | `2–8` (`20%`) | Ken's `Close 1, draw 1` Action & Range-1/2 pressure exploit wasted *Surprise Hop* turns & Dhalsim's deadzone. |
| `potemkin` | Grappler | `8–2` (`80%`) | `2–8` (`20%`) | Blanka's *Wild Fang* (`Ignore Guard`) & Range-1 **Life Loss** beat Potemkin; Dhalsim gets cornered & crushed once Potemkin closes. |
| `zangief` | Grappler | `4–6` (`40%`) | `5–5` (`50%`) | Zangief's Range-1 Criticals punish Blanka's `0`-Armor kit; Dhalsim keeps Zangief out better than Potemkin. |
| `guile` | Zoner | `4–6` (`40%`) | `4–6` (`40%`) | Guile's `Change Cards` economy edges out both fighters slightly. |
| `axl` | Zoner Cousin | `4–6` (`40%`) | `3–7` (`30%`) | Axl's Range 3+ pressure out-trades Dhalsim in the long-range mirror. |
| `cammy` | Cross-Up Cousin | `3–7` (`30%`) | `2–8` (`20%`) | Cammy's range-immunity & cross-up Specials out-race Blanka and trap Dhalsim at Range 1. |
| `taokaka` | Mobility Cousin | `6–4` (`60%`) | `3–7` (`30%`) | Blanka out-scrambles Taokaka's mandatory lunges; Taokaka dives inside Dhalsim's deadzone. |
| `faust` | High-Value | `5–5` (`50%`) | `3–7` (`30%`) | Blanka trades evenly; Faust's free Action-Strike tempo overwhelms Dhalsim. |
| `ramlethal` | Counterplay | `4–6` (`40%`) | `2–8` (`20%`) | Ramlethal's `+1` Range & corner push-bonuses punish Dhalsim's lack of Range-1 answers. |
| **Gauntlet Total** | **12 Fighters** | **`53–67` (`44.2%`)** | **`33–87` (`27.5%`)** | **All `240` gauntlet games ended by KO (`0` draws, `0` illegal fallbacks).** |

---

## 4. Blanka Deep Dive

### 4.1 Card & Mechanic Telemetry (`120` Gauntlet Games)

| Card / Mechanic | Strikes | Hits (Hit %) | Whiffs | Boosts | Criticals | Key Observation |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `blanka_rolling_attack` | `47` | `46` (`97.9%`) | `1` | `6` | `23` | Hyper-reliable hit rate; *Coward Crouch* Boost rarely used (`6`). |
| `blanka_electric_thunder` | `61` | `29` (`47.5%`) | `32` | `49` | `9` | High whiff rate (Range `1` only, Speed `4`), but strong Boost (`49`) & `60` **Life Loss**. |
| `blanka_vertical_roll` | `77` | `51` (`66.2%`) | `26` | `18` | `34` | Solid all-around Special. |
| `blanka_wild_fang` | `96` | `77` (`80.2%`) | `19` | **`3`** | `48` | Workhorse (`Ignore Guard`, `70×` 2-Force spends), but **Overcharge Boost almost never played (`3`)**. |
| `blanka_amazon_river_run` | `69` | `56` (`81.2%`) | `13` | `15` | `22` | Strong anti-zoner Special (`Close 2`, `Advantage`). |
| `blanka_ground_shave_rolling` | `21` | `20` (`95.2%`) | `1` | **`106`** | `0` | *Primal Roar* (`0F: +2 POW, +1 SPD`) heavily spammed as a Boost (`106` vs. `21` Strikes). |
| `blanka_shout_of_earth` | `34` | `22` (`64.7%`) | `12` | `57` | `0` | Balanced Strike/Boost split. |
| **Normals (all 8)** | `590` | `350` (`59.3%`) | `240` | `239` | `0` | `82` of `240` whiffs are `gg_block` (`0` hits by design); non-Block Normal hit rate is `68.9%`. |

**Kit-Specific Telemetry:**
- **Surprise Hop:** **`287` uses**, of which only **`64` (`22.3%`)** crossed up into a Strike (`223` uses paid `1` Force just to advance `1–2` spaces and pass the turn!).
- **Exceed (`Lightning Beast`):** Exceeded in `57/120` games (`47.5%`, avg turn `17.9`).
- **Life Loss Dealt:** **`172` total** (`1.43/game`): `110` from *Lightning Beast*, `60` from *Electric Thunder*, **`2`** from *Overcharge* (`Static Charge` triggered `13` times).
- **Wild Fang Force Spends:** `0F`: `0`, `1F`: `12`, `2F`: `70` (Layer 2 yield policy handles this well).

### 4.2 Bucket 1 — Enemy CPU Blind Spots (Blanka)
1. **Surprise Hop Mis-modeled as Pure Closing (`game/cards.js:6180` + `src/ai/layer3/neutral-evaluator.ts:591-600`):**
   - `CHARACTERS.blanka.action.planning` sets `{ base: 0.25, closes: 2 }`.
   - In `scoreNeutralActionQuick`, `planning.closes` computes `postDist = Math.max(1, dist - planning.closes)` and gives a Strike-action bonus whenever `postReach.count > 0`. It **never checks whether `Advance steps` actually crosses `opp.pos`**! As a result, the **Modern Planner** clicks *Surprise Hop* from Range 3–4 expecting a Strike, advances `2` spaces to Range 1–2 without crossing up, wastes `1` Force, and hands the turn to the opponent (`77.7%` non-cross-up rate across `287` uses!).
2. **Overcharge (`blanka_wild_fang` Boost) Blind Spot (`src/ai/calibration/features.ts:40-67`):**
   - *Overcharge* (`1 Force | Continuous: +1 POW; end of Strike at Range 1~2 -> opp loses 2 Life`) implements its **Life Loss** via `boost.onEndOfStrike`.
   - `scoreContinuousBoostCard` only scores `statMods`, `stunImmune`, `ignoreArmor`, `ignoreGuard`, `rangeMaxBonus`, `onHit`, etc., and **completely ignores `onEndOfStrike`**. It scores *Overcharge* at `0.45`, so the AI plays it only `3` times in `120` games (`2` total **Life Loss**).
3. **Lightning Beast `Move + Strike` Under-scored in Rollouts (`src/ai/layer3/neutral-evaluator.ts:514-539`):**
   - While `enumerateCanonicalNeutralMacros` (`force-pruner.ts:646-668`) correctly generates `move:<space>+strike`, `scoreNeutralActionQuick` has **no `followUpStrike` bonus** for `move` actions and still applies `-1.55` for entering `oppBand.optimalMax` (line 531) even when Blanka immediately Strikes instead of passing!

### 4.3 Bucket 2 — Rules Oracle Check (Blanka)
- **No bugs found.** All 7 Specials/Ultras, *Surprise Hop*, *Lightning Beast*, and *Wild Fang* match [blanka-character-design.md](file:///c:/Users/kocnaro/.gemini/antigravity/scratch/exceed%20revival%202/docs/blanka-character-design.md) and pass all tests in `tests/blanka-dhalsim.test.ts`.

### 4.4 Bucket 3 — Kit / Mechanic Design Defects (Blanka)
1. **Primal Roar (`blanka_ground_shave_rolling` Boost) vs. Ultra Strike Skew:**
   - `0 Force | Continuous: +2 POW, +1 SPD` is so universally strong that the AI boosts *Ground Shave Rolling* **`106` times** and Strikes with it only **`21` times** (`5:1` Boost-to-Strike ratio). Worth monitoring once *Surprise Hop* and *Overcharge* AI fixes land, though `0F` Ultra boosts being high-priority is common in Exceed.
2. **Electric Thunder Whiff Rate (`52.5%`):**
   - At Range `1` only and Speed `4` with no `Before` movement, *Electric Thunder* whiffs over half the time when played proactively; its main value is reactive Range-1 deterrence (`60` **Life Loss**) and *Static Charge*. Not broken, but contributes to his polarity against midrange spacers (`ky`, `ken`).

---

## 5. Dhalsim Deep Dive

### 5.1 Card & Mechanic Telemetry (`120` Gauntlet Games)

| Card / Mechanic | Strikes | Hits (Hit %) | Whiffs | Boosts | Criticals | Key Observation |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `dhalsim_yoga_fire` | `91` | `72` (`79.1%`) | `19` | **`22`** | `61` | Good projectile, but **0-Force *Yoga Meditation* Boost barely played (`22`)**. |
| `dhalsim_yoga_flame` | `67` | `46` (`68.7%`) | `21` | `65` | `47` | Solid close-range answer & *Breath of Agni* Boost. |
| `dhalsim_yoga_blast` | `116` | `94` (`81.0%`) | `22` | `23` | `71` | Reliable workhorse; *Agni's Discipline* Boost played `23` times. |
| `dhalsim_yoga_mummy` | `92` | `91` (`98.9%`) | `1` | `19` | `51` | `Before: Close 2` makes it nearly unwhiffable (`98.9%` hit). |
| `dhalsim_yoga_teleport` | `95` | `92` (`96.8%`) | `3` | **`9`** | `77` | Best Strike (`96.8%` hit), but ***Yoga Illusion* Boost almost ignored (`9`)**. |
| `dhalsim_yoga_inferno` | `22` | `21` (`95.5%`) | `1` | **`96`** | `9` | `4.4:1` Boost-to-Strike ratio (*Spirit of Agni* `0F: +3 POW, Ignore Armor`). |
| `dhalsim_yoga_catastrophe` | `36` | `23` (`63.9%`) | `13` | **`107`** | `6` | `3.0:1` Boost-to-Strike ratio (*Yoga Sunburst* `+2 POW, +1 RNG, Stun Immunity`). |
| `assault` (Normal) | `47` | `13` (`27.7%`) | **`34`** | `34` | `10` | **72.3% whiff rate** (only hits from exact Range `4`). |
| `gg_focus` (Normal) | `92` | `27` (`29.3%`) | **`65`** | `13` | `13` | **70.7% whiff rate** (Range `2~3` deadzone at Range `1`). |
| `spike` (Normal) | `52` | `20` (`38.5%`) | **`32`** | `36` | `13` | **61.5% whiff rate** (Range `3~4` deadzone at Range `1–2`). |
| `gg_dive` (Normal) | `53` | `30` (`56.6%`) | **`23`** | `30` | `6` | **43.4% whiff rate** (only hits from exact Range `2` or `5`). |
| `gg_sweep` / `gg_grasp` / `gg_cross` | `293` | `209` (`71.3%`) | `84` | `130` | `27` | Core playable Normals, still `28.7%` whiff rate. |
| `gg_block` (Normal) | `121` | `0` (`0.0%`) | `121` | `8` | `14` | Used `121` times to survive Range 1. |

**Kit-Specific Telemetry:**
- **Range-1 Deadzone:** `401` Range-1 Strike activations across `120` games; **`207` Range-1 Normal whiffs (`1.73/game`)**.
- **Non-Block Normal Whiff Rate:** `238` whiffs out of `537` non-Block Normal Strikes (**`44.3%`**).
- **Exceed (`Yoga Enlightenment`):** Exceeded in `68/120` games (`56.7%`, avg turn `18.9`). High Critical counts (`77` on *Yoga Teleport*, `71` on *Yoga Blast*, `61` on *Yoga Fire*) reflect automatic free Range 3+ Criticals.

### 5.2 Bucket 1 — Enemy CPU Blind Spots (Dhalsim)
1. **Yoga Meditation (`deck_arrange`) Scored as `0.0` (`src/ai/calibration/features.ts:282-325` + `src/ai/layer3/force-pruner.ts:55-89`):**
   - `getBoostEffectSummary` only inspects `b.draw`, `b.nowDraw`, `b.gainGauge`, and `b.resolve(...)`. Because *Yoga Meditation* uses `choice: { kind: 'deck_arrange', count: 3, pickToHand: 1 }` and `afterArrange: { gaugeTopIfRangeAtLeast: 4 }`, `getBoostEffectSummary` returns `{ draw: 0, gainGauge: 0 }`.
   - `estimateQuickBoostValue` therefore scores this **0-Force draw-1 + top-3 deck filter + conditional +1 Gauge** Boost at **`0.0`**, so Dhalsim plays it only `22` times in `120` games (`0.18/game`)!
2. **Yoga Illusion (`teleport_space`) Escape Unmodeled (`src/ai/layer3/neutral-evaluator.ts:421` + `src/ai/calibration/features.ts:282`):**
   - `applyBoostDistDelta` and `getBoostEffectSummary` do not model `teleport_space`. When Dhalsim is trapped at Range 1, the rollout evaluator does not see that *Yoga Illusion* (`2 Force | Place up to 3 + Extra Turn`) immediately escapes Range 1 into Range 2–4 while keeping the turn (`9` uses in `120` games).
3. **Public Threat Band Assumes Normals Threaten Range 1 (`src/ai/layer3/neutral-evaluator.ts:56`):**
   - `getPublicOptimalThreatBand` assumes every fighter threatens Range 1–3 via Normals, ignoring `normalsRangeMinBonus` (`+1`).

### 5.3 Bucket 2 — Rules Oracle Check (Dhalsim)
- **No bugs found.** All 7 Specials/Ultras, *Mysteries of Yoga*, *Yoga Enlightenment*, `deck_arrange`, and `teleport_space` match [dhalsim-character-design.md](file:///c:/Users/kocnaro/.gemini/antigravity/scratch/exceed%20revival%202/docs/dhalsim-character-design.md) and pass `tests/blanka-dhalsim.test.ts`.

### 5.4 Bucket 3 — Kit / Mechanic Design Defects (Dhalsim)
1. **Severe `+1~1` Normal Range Deadzone (`44.3%` Non-Block Normal Whiff Rate):**
   - Compare Dhalsim to **Axl Low** (his closest mechanical cousin, `+0~2 RNG, -1 SPD` on Normals): Axl keeps Range `1`–`2` coverage on *Grasp* (`1~3`), *Cross* (`1~4`), *Sweep* (`1~5`), and *Focus* (`1~4`) — wait: Axl's *normalsRangeMinBonus* is `0` (`+0~2 RNG`), whereas Dhalsim's is `+1~1 RNG`!
   - By shifting **minimum** Normal range by `+1`, Dhalsim loses **every single Normal at Range 1** except *Block* (`alwaysMiss`), turns *Assault* (`Range 2`, `Close 2`) into an exact-Range-4-only card (`72.3%` whiff), and turns *Focus* (`Range 2~3`, `70.7%` whiff) and *Spike* (`Range 3~4`, `61.5%` whiff) into frequent bricks.
   - Because `16` of his `30` cards are Normals, **over half his deck cannot hit at Range 1**, and his only Range-1 Specials (*Yoga Flame* Speed `3`, *Yoga Blast* Speed `3`, *Yoga Teleport* Speed `5` / Power `2`, *Yoga Mummy* Speed `5` / Power `3` with `Close 2` which doesn't escape Range 1) lack a fast, high-Guard defensive reversal or reliable Range-1 pushback.
2. **Exceed (`Yoga Enlightenment`) Does Not Help When Trapped at Range 1–2:**
   - Free Criticals are gated on `Range >= 3` (`freeCriticalMinRange: 3`). Against rushdown/footsies opponents (`ky` `0–10`, `ryu` `2–8`, `ken` `2–8`, `cammy` `2–8`) who stay at Range 1–2, Dhalsim's Exceed passive is effectively **blanked** for most of the match.

---

## 6. Prioritized Action Plan

> **Rule:** Land and benchmark **Phase 1 (Enemy CPU fixes)** *before* making any Phase 2 card/kit balance changes, so we measure true kit strength without AI self-sabotage.

### Phase 1 — Enemy CPU Fixes (`src/ai/`) — Do First
1. **Fix Blanka *Surprise Hop* modeling** (`game/cards.js` + `src/ai/layer3/neutral-evaluator.ts`):
   - Replace `planning: { closes: 2 }` with a cross-up-aware check (`postDist` and `triggersStrike` only when `Advance steps` actually crosses `opp.pos`), so Blanka stops burning `1` Force to advance into Range 1–2 without crossing up (`77.7%` waste today).
2. **Score `onEndOfStrike` Continuous Boosts** (`src/ai/calibration/features.ts`):
   - Teach `scoreContinuousBoostCard` to value `b.onEndOfStrike` (e.g., Blanka's *Overcharge* `+1 POW` + `2 Life Loss` at Range 1–2).
3. **Add `followUpStrike` rollout bonus for `Move + Strike`** (`src/ai/layer3/neutral-evaluator.ts`):
   - Reward `macro.payload.followUpStrike` on `move` actions and suppress the `oppBand.optimalMax` pass-turn penalty when `followUpStrike` is true.
4. **Model `deck_arrange` and `teleport_space` in `getBoostEffectSummary` & `applyBoostDistDelta`** (`src/ai/calibration/features.ts`, `src/ai/layer3/neutral-evaluator.ts`):
   - Credit `choice.kind === 'deck_arrange'` with `draw += choice.pickToHand || 0` plus deck-filtering equity and `afterArrange.gaugeTopIfRangeAtLeast` when in range (fixes *Yoga Meditation* & *Agni's Discipline* scoring `0.0`).
   - Model `teleport_space` in `applyBoostDistDelta` using `handRangeFitAtDist` so *Yoga Illusion* is recognized as a Range-1 escape + extra turn.
5. **Re-run `node scripts/benchmark-ai.mjs --mode=balance --fighters=blanka,dhalsim --runs=5 --rollouts=64`** and measure the post-fix win rates.

### Phase 2 — Candidate Kit / Balance Adjustments (`game/cards.js`) — Evaluate Only After Phase 1
- **Blanka:** Likely **no buffs needed** once Phase 1 lands (already `44.2%` WR with `+0.30` life diff despite `223` wasted *Surprise Hop* turns). Monitor *Primal Roar* (`0F: +2 POW, +1 SPD`) boost spam if Blanka overshoots `55%+`.
- **Dhalsim:** If Dhalsim remains `< 40%` after Phase 1 *Yoga Meditation* and *Yoga Illusion* AI fixes:
  1. **Reduce Range-1 Normal bricking** — e.g., change *Mysteries of Yoga* from `+1~1 RNG` to **`+0~1 RNG`** on Normals (matching Axl's reach without deleting Range 1, or keeping `+1~1` only on non-`Close`/`Advance` Normals), OR give *Yoga Flame* / *Yoga Blast* stronger Range-1 defensive Guard (`+1 GRD` or Speed `4` on *Yoga Flame*) so Range 1 is a weakness rather than an instant `0–10` checkmate.
  2. **Lower `freeCriticalMinRange` from `3` to `2`** (or grant `+1` Push on *Yoga Teleport* hit) so Exceed remains live in midrange scrambles.

---

## 7. Phase 1 Post-Fix Verification Results

All four **Enemy CPU** fixes in Section 6 Phase 1 were implemented test-first in [cards.js](file:///c:/Users/kocnaro/.gemini/antigravity/scratch/exceed%20revival%202/game/cards.js), [features.ts](file:///c:/Users/kocnaro/.gemini/antigravity/scratch/exceed%20revival%202/src/ai/calibration/features.ts), [force-pruner.ts](file:///c:/Users/kocnaro/.gemini/antigravity/scratch/exceed%20revival%202/src/ai/layer3/force-pruner.ts), and [neutral-evaluator.ts](file:///c:/Users/kocnaro/.gemini/antigravity/scratch/exceed%20revival%202/src/ai/layer3/neutral-evaluator.ts), verified with `npm run lint` (`0` errors) and `npm test` (`181/181` passed), and re-benchmarked on the exact same 250-game `Champion` gauntlet (`--runs=5 --rollouts=64`, `0` illegal fallbacks, `0` draws).

### Before vs. After Win Rates

| Fighter / Metric | Before Phase 1 | After Phase 1 | Delta | Verdict |
| :--- | :---: | :---: | :---: | :--- |
| **Blanka Gauntlet WR** | `53–67` (**44.2%**, CI `[35.6%, 53.1%]`) | `63–57` (**52.5%**, CI `[43.6%, 61.2%]`) | **`+8.3 pp`** | **Balanced (`45%–55%` target achieved).** No kit buffs needed; monitor `giovanna` (`10–0`). |
| **Blanka Avg Life Diff** | `+0.30` | `+0.96` | `+0.66` | Healthy positive margin across 120 games. |
| **Dhalsim Gauntlet WR** | `33–87` (**27.5%**, CI `[20.3%, 36.1%]`) | `42–78` (**35.0%**, CI `[27.1%, 43.9%]`) | **`+7.5 pp`** | **Improved, still underperforming (`35.0%`).** Confirms Phase 2 Range-1 kit defect. |
| **Blanka vs. Dhalsim H2H** | `7–3` (`70.0%`) | `6–4` (`60.0%`) | `-10.0 pp` | Tighter head-to-head. |

### Telemetry Deltas Confirming Root-Cause Attribution

| Telemetry Signal | Before Phase 1 | After Phase 1 | Delta |
| :--- | :---: | :---: | :--- |
| **Blanka *Surprise Hop* Uses / Cross-Ups** | `287` uses / `64` cross-ups (**`22.3%`**) | `92` uses / `74` cross-ups (**`80.4%`**) | Non-cross-up waste dropped **`223 → 18` (`-91.9%`)** |
| **Blanka *Overcharge* Boosts / Life Loss** | `3` Boosts / `2` Life Loss | `25` Boosts / `16` Life Loss | **`8.3×`** Boost usage; total Life Loss `172 → 239` |
| **Dhalsim *Yoga Meditation* Uses** | `22` | `39` | **`+77.3%`** |
| **Dhalsim *Yoga Illusion* Boosts** | `9` | `17` | **`+88.9%`** |
| **Dhalsim *Agni's Discipline* Uses** | `23` | `28` | **`+21.7%`** |
| **Dhalsim Range-1 Normal Whiffs** | `207` (`1.73/game`) | `233` (`1.94/game`) | Structural `+1~1` Range deadzone persists despite smarter AI |

