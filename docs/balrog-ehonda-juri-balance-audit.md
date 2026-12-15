# Balrog, E. Honda & Juri Balance & Enemy CPU Attribution Audit

**Date:** 2026-12-15  
**Scope:** Diagnostic study of **Balrog**, **E. Honda**, and **Juri Han** under the **Modern Planner** at `Champion` **Difficulty Tier**, separating **Enemy CPU Blind Spots**, **Rules Oracle Bugs**, and **Kit / Mechanic Design Defects** (mirroring [`docs/blanka-dhalsim-balance-audit.md`](./blanka-dhalsim-balance-audit.md)). No card stats or fighter kits were modified during this audit; one Layer 1 stale `revealedHand` zone-conservation crash uncovered during the Balrog vs. Ramlethal benchmark was fixed (`src/ai/layer1/roster-adapter.ts`, `src/ai/worker/protocol.ts`, `game/engine.js`) so the suite could complete cleanly.

---

## 1. Executive Summary

Across **168** full-budget `Champion` vs. `Champion` gauntlet games (`72` Balrog, `72` E. Honda, `24` Juri at `rollouts: 64`, `rootStrikeSamples: 24`, `rootStrikeIterations: 80`, `maxTurns: 100`; `0` illegal fallbacks, `0` turn-cap draws, `0` deck-outs — all 168 decided by KO), supplemented by a **24-game** kit-specific telemetry & H2H probe (`rollouts: 24`, `6` games per fighter vs. `ryu/potemkin/guile` + `2` games per H2H pair):

| Fighter | Gauntlet Record (W–L–D) | Win Rate | 95% Wilson CI | P1 / P2 Split | Mean Turns | Avg Life Diff | Exceed Rate (Avg Turn) | Verdict |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Balrog** | `69–3–0` (`72`g) | **95.8%** | `[88.5%, 98.6%]` | `97.2% / 94.4%` | `24.9` | **`+14.82`** | `76.4%` (`15.6`) | **Severely Over-Tuned (`>> 55%`).** Pure kit-math dominance: `0F` card-positive *Charge Punch* (`+2/+3 POW, +1/+2 GRD`) double-stacks with `fromChargedCardStatMods` and universal `Close 2–4` Specials to produce un-stunnable `8–11 POW` Strikes for `0` Gauge. |
| **E. Honda** | `59–13–0` (`72`g) | **81.9%** | `[71.5%, 89.1%]` | `77.8% / 86.1%` | `30.9` | **`+10.57`** | `86.1%` (`13.5`) | **Strongly Over-Tuned (`>> 55%`).** Cheap `2G` Exceed (`86.1%` rate by Turn 13.5), universal `1–2` Special Armor, `+3.69/game` un-armorable *Edge of the Dohyo* **Life Loss** (`266` total), healing Boosts, and `1F` free-Critical *Sumo Spirit* overwhelm attrition races. |
| **Juri Han** | `13–11–0` (`24`g) | **54.2%** | `[35.1%, 72.1%]` | `41.7% / 66.7%` | `34.1` | `+0.79` | `29.2%` (`24.1`) | **On-Target (`45%–55%`), AI-Suppressed in Exceed.** Currently balanced on paper, but hiding a **major Enemy CPU Blind Spot**: Layer 2 (`strike-resolver.ts:296,544`) blocks Exceeded Juri from spending Fuha for `+1 POW / +1 SPD`, depressing Exceed rate to `29.2%`. |

### Top-Line Attribution Verdict
1. **Balrog's `95.8%` WR (`+14.82` avg life diff) is overwhelmingly a Kit / Mechanic Design Defect (Severe Over-Tuning).** Opponents already model his Charged Card in Layer 2 (`strike-resolver.ts:462,568,693`), yet Balrog goes `6–0` against **9 of 12** gauntlet fighters and `5–1` against the other 3 (`0` matchups under `83%`). `Charge Punch` gives Prepare's exact `+2` card economy for `0` Force *plus* `+2/+3 POW, +1/+2 GRD` *plus* per-card Charged bonuses (`9–10 POW, 5–6 GRD` *Turn Punch*; `7–8 POW, 7–8 GRD, 1 ARM, Ignore Guard` *Dash Swing Blow*), while universal `Before: Close 2–4` erases the intended spacing counterplay against a telegraphed Charged card.
2. **E. Honda's `81.9%` WR (`+10.57` avg life diff) is primarily a Kit / Mechanic Design Defect (Over-Tuned Attrition & Exceed Value).** E. Honda posts **zero losing matchups** (`50%` floor vs. `ryu`/`taokaka`, `100%` vs. `giovanna`, `cammy`, `ramlethal`, `guile`). Stacking universal Special Armor (`1–2 ARM` on all 5 Specials), `2`-Gauge Exceed (`Hit: Push 1`), `266` total *Edge of the Dohyo* **Life Loss** (`3.69/game`), healing Boosts (*Oicho Throw*, *Bathhouse Hospitality*), and `1F` *Sumo Spirit* (`+2 POW, +2 ARM, free Critical`) creates an overwhelming effective-life advantage.
3. **Juri's `54.2%` WR (`+0.79` avg life diff) masks a major Enemy CPU Blind Spot in Exceed.** `src/ai/layer2/strike-resolver.ts:296` and `:544` (and fallback `game/engine.js:5933`) gate 1-Fuha Strike spends behind `else if (!player.exceeded)`, locking Exceeded Juri out of her Exceed passive (*"discard a Fuha for +1 POW and +1 SPD"*) on every card except *Kaisen Dankairaku*. Because of that blind spot, she Exceeds in only `29.2%` of games (`avg turn 24.1`) and spams `2G` *Sakkai Fuhazan* (`21/21 = 100%` hit). Fix this AI bug **before** making any Juri balance adjustments, then re-benchmark (`5` runs/seat).
4. **Zero Rules Oracle Bugs on Fighter Kits; One Layer 1 Belief Conservation Bug Fixed.** All 21 Balrog/E. Honda/Juri cards match their printed text in `game/cards.js` and `game/engine.js`. During Balrog's Ramlethal gauntlet run, we discovered and fixed a Layer 1 bug where `createBeliefStateFromPublicSnapshot` (`src/ai/layer1/roster-adapter.ts:284`) trusted stale `revealedHand` snapshots whenever 7 zone counts collided without checking `fuhaCount`, `revealedStrike`, or exact card-copy conservation (`Zone conservation violated for "ram_dauro": remaining=-1`).

---

## 2. Methodology & Stratified Gauntlet

### Test Configuration
- **Planner & Difficulty Tier:** **Modern Planner** at `Champion` **Difficulty Tier** (`Character Persona` bias = `0.0`) for both `p1` and `p2`, using the exact same full search budgets as [`docs/blanka-dhalsim-balance-audit.md`](./blanka-dhalsim-balance-audit.md) (`rollouts: 64`, `rootStrikeSamples: 24`, `rootStrikeIterations: 80`, `maxTurns: 100`).
- **Stratified 12-Fighter Gauntlet (`BALANCE_GAUNTLET`):**
  - *All-Rounder / Footsies:* `ryu`, `ky`
  - *Rushdown:* `giovanna`, `ken`
  - *Grappler / Armored Brawler:* `potemkin`, `zangief`
  - *Zoner / Long-Range Cousins:* `guile`, `axl`
  - *Cross-Up / Mobility Cousins:* `cammy`, `taokaka`
  - *High-Value / Counterplay:* `faust`, `ramlethal`
- **Sample Size:**
  - **Main Gauntlet (`rollouts=64`):** `72` games for Balrog (`3` seeds × `2` seats × `12` opponents), `72` games for E. Honda (`3` seeds × `2` seats × `12` opponents), `24` games for Juri (`1` seed × `2` seats × `12` opponents) = **`168` total games** (`0` draws, `0` illegal fallbacks).
  - **Kit-Telemetry & H2H Probe (`rollouts=24`, updated `scripts/benchmark-ai.mjs`):** `6` games per fighter (`ryu`, `potemkin`, `guile`, both seats) + `2` games per H2H pair (`balrog vs ehonda`: `1–1`, `balrog vs juri`: `1–1`, `ehonda vs juri`: `0–2`) = **`24` additional games** capturing exact Charge Punch, Edge of the Dohyo / Ozeki, Hundred Hand Slap Force spends, and Fuha store/spend telemetry.
  - *Telemetry Note:* In the `168`-game gauntlet chunks, pre-fix `benchmark-ai.mjs` counted continuous Boosts twice (`boosts with` + `is now in play (continuous)`). Continuous Boost counts in Sections 4–6 below are normalized (`÷ 2`) and cross-checked against the exact post-fix telemetry probe.
- **Full Reproduction Command:**
  ```bash
  node scripts/benchmark-ai.mjs --mode=balance --fighters=balrog,ehonda,juri --runs=5 --rollouts=64 --workers=3
  ```

---

## 3. Quantitative Matchup Results

### Per-Matchup Breakdown (`168` Full-Budget `Champion` Gauntlet Games)

| Opponent | Archetype | Balrog (`6`g/opp) | E. Honda (`6`g/opp) | Juri (`2`g/opp) | Notes |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `ryu` | All-Rounder | `6–0` (`100%`, `+14.3`) | `3–3` (`50%`, `+1.3`) | `1–1` (`50%`, `-1.0`) | Ryu's honest shoto tools trade evenly with E. Honda & Juri, but get steamrolled by Balrog's Charged damage. |
| `ky` | Footsies | `5–1` (`83%`, `+9.5`) | `5–1` (`83%`, `+9.7`) | `0–2` (`0%`, `-16.5`) | Ky's Cancel spacing & Range-2 spikes punish Juri's setup turns, while Balrog/Honda power through. |
| `giovanna` | Rushdown | `6–0` (`100%`, `+17.7`) | `6–0` (`100%`, `+19.0`) | `2–0` (`100%`, `+15.5`) | Range-1 rushdown feeds straight into Balrog's Charged bombs, E. Honda's Armor/throws, and Juri's speed. |
| `ken` | Rushdown | `6–0` (`100%`, `+8.5`) | `4–2` (`67%`, `+7.0`) | `2–0` (`100%`, `+17.5`) | Ken keeps games closer in life diff against Balrog (`+8.5`) & Honda (`+7.0`), still loses cleanly. |
| `potemkin` | Grappler | `5–1` (`83%`, `+11.5`) | `5–1` (`83%`, `+13.2`) | `1–1` (`50%`, `+0.5`) | Balrog's `Ignore Guard` *Dash Swing Blow* and Honda's *Oicho Throw* / *Edge* damage out-brawl Potemkin. |
| `zangief` | Grappler | `6–0` (`100%`, `+17.3`) | `5–1` (`83%`, `+11.2`) | `0–2` (`0%`, `-18.5`) | Zangief's Range-1 Criticals punish Juri's `0`-Armor kit; Balrog/Honda out-stat him up close. |
| `guile` | Zoner | `6–0` (`100%`, `+17.7`) | `6–0` (`100%`, `+13.0`) | `1–1` (`50%`, `+1.5`) | Balrog's `Close 2–4` + *Turn Punch* Range 3+ immunity and Honda's *Neko Damashi* completely nullify Guile's zoning. |
| `axl` | Zoner Cousin | `6–0` (`100%`, `+15.7`) | `5–1` (`83%`, `+10.0`) | `1–1` (`50%`, `+0.5`) | Balrog (`19.0` avg turns) & Honda (`19.7` avg turns) blow through Axl's Range 1–2 blindspot immediately. |
| `cammy` | Cross-Up | `6–0` (`100%`, `+15.5`) | `6–0` (`100%`, `+14.5`) | `2–0` (`100%`, `+14.5`) | All three SF challengers crush Cammy (`14–0` combined). |
| `taokaka` | Mobility | `6–0` (`100%`, `+20.3`) | `3–3` (`50%`, `+3.5`) | `1–1` (`50%`, `-3.0`) | Taokaka's mandatory lunges feed Balrog's worst blowout (`+20.3` life diff), but side-swaps escape Honda's corner pins (`3–3`). |
| `faust` | High-Value | `6–0` (`100%`, `+17.0`) | `5–1` (`83%`, `+10.3`) | `1–1` (`50%`, `0.0`) | Even `85.7%`-baseline Faust gets blown out by Balrog (`6–0`) and E. Honda (`5–1`). |
| `ramlethal` | Counterplay | `5–1` (`83%`, `+12.8`) | `6–0` (`100%`, `+14.2`) | `1–1` (`50%`, `-1.5`) | Ramlethal's corner pressure can't race Balrog's Charged output or Honda's Armor + Edge pushback. |
| **Gauntlet Total** | **12 Fighters** | **`69–3` (`95.8%`)** | **`59–13` (`81.9%`)** | **`13–11` (`54.2%`)** | **All `168` games ended by KO (`0` draws, `0` illegal fallbacks).** |

---

## 4. Balrog Deep Dive

### 4.1 Card & Mechanic Telemetry (`72` Gauntlet Games + `6`-Game Kit Probe)

| Card / Mechanic | Strikes | Hits (Hit %) | Whiffs | Boosts (Est. Plays) | Criticals | Key Observation |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `balrog_turn_punch` | `77` | `65` (`84.4%`) | `12` | `~5` | `17` | Primary Charged bomb: **`9–10 POW, 5–6 GRD, 1 ARM, Close 3, Range 3+ Immune`** for `0G`. |
| `balrog_dash_swing_blow` | `71` | `56` (`78.9%`) | `15` | `~3` | `28` | Un-stunnable wall-breaker: **`7–8 POW, 7–8 GRD, 1 ARM, Ignore Guard, Close 2`** for `0G`. |
| `balrog_buffalo_headbutt` | `59` | `40` (`67.8%`) | `19` | `~12` | `8` | Range-1 anti-rushdown staple (`5–8 POW, 2 ARM, 4–6 GRD`). |
| `balrog_dash_straight` | `47` | `44` (**`93.6%`**) | `3` | `16` | `27` | Speed `6` (Charged), `Close 3`, `8–9 POW` w/ Crit; `93.6%` hit rate. |
| `balrog_crazy_buffalo` | `42` | `42` (**`100.0%`**) | `0` | `18` | `0` | **`2G` Ultra with `Close 4`, `S6`, `7–8 POW` (Charged) + `Advantage`** — never missed once in 42 uses! |
| `balrog_dash_low` | `21` | `20` (`95.2%`) | `1` | `27` | `4` | Played heavily as `0F` *Close 2 + Immediate Strike (if Charged)* Boost (`27` uses) and `95.2%`-hit Strike. |
| `balrog_dirty_bull` | **`2`** | `2` (`100.0%`) | `0` | **`~37`** | `0` | **`18.5:1` Boost-to-Strike skew:** `1F Continuous: +3 POW, Close 2, Strike` stacks onto Charged Specials for `11–13 POW`! |
| **Non-Block Normals (7)** | `218` | `155` (`71.1%`) | `63` | `~105` | `2` | Clean `71.1%` non-Block Normal hit rate (`gg_block` only needed `23` times in `72` games!). |

**Kit-Specific Telemetry (`6`-game post-fix probe, `6–0` record, `6/6` Exceeded):**
- **Charge Punch Uses:** `21` (`3.5/game`) → **`21` Charged Strikes** (`2` EX Charged, `13` hits / `5` whiffs / `3` stunned or KO'd before slow activation).
- **Exceed Rate (72g gauntlet):** `55/72` (`76.4%`, avg turn `15.6`).

### 4.2 Bucket 1 — Enemy CPU Blind Spots (Balrog)
1. **Stale `revealedHand` Zone-Conservation Crash (Fixed during audit):** `createBeliefStateFromPublicSnapshot` (`src/ai/layer1/roster-adapter.ts:284`) previously lacked `fuhaCount`, `revealedStrike`, and copy-conservation validation, crashing Balrog vs. Ramlethal (`seed 30123/30124`) inside IS-MCTS rollouts. Now fixed and regression-tested.
2. **No Major Opponent AI Blind Spot Explaining `95.8%` WR:** Opponents properly enumerate Balrog's Charged Card in Layer 2 (`strike-resolver.ts:462,568,693`) and penalize his Charge state in `evaluator.ts` / `features.ts`. The `95.8%` WR persists because Balrog's Charged stat numbers simply beat every legal opponent response in the zero-sum matrix.

### 4.3 Bucket 2 — Rules Oracle Check (Balrog)
- **No Rules Oracle bugs found.** `Charge Punch`, `chargedStatBonus`, `fromChargedCardStatMods`, EX Charged pairing, `Dash Low` conditional Strike Boost, and `Turn Punch` Range 3+ immunity all execute strictly as written in `game/cards.js` and `game/engine.js`.

### 4.4 Bucket 3 — Kit / Mechanic Design Defects (Balrog — PRIMARY CAUSE)
1. **`Charge Punch` Is Strictly Better Than `Prepare` (Zero-Cost Card-Positive Mega-Buff):**
   - `Charge Punch` costs `0` Force, sets 1 card face-down (`-1` hand), draws 1 (`+1` hand), and triggers the non-Strike end-of-turn draw (`+1` hand) = **exact same `+2` card economy as `Prepare`**, while adding **`+2 POW / +1 GRD`** (`+3 POW / +2 GRD` Exceeded) on top!
2. **Double-Stacking `fromChargedCardStatMods` Breaks Exceed's Stat Ceiling:**
   - Stacking Character Card bonuses (`+2/+3 POW, +1/+2 GRD`) *with* card-level `fromChargedCardStatMods` creates `0`-Gauge Specials stronger than most `3G`–`4G` Ultras:
     - Exceeded Charged *Turn Punch*: **`10 POW, 6 GRD, 1 ARM, Close 3, Range 3+ Immune`** (`11 POW / 7 GRD / 2 ARM` if EX!).
     - Exceeded Charged *Dash Swing Blow*: **`8 POW, 8 GRD, 1 ARM, Ignore Guard, Close 2`** (takes `10` Power just to stun!).
     - Exceeded Charged *Dash Straight* (+ Crit): **`9 POW, 6 SPD, 4 GRD, Close 3`**.
3. **Universal `Before: Close 2–4` Erases Charged-Card Spacing Counterplay:**
   - Five of Balrog's 7 kit cards have `Before: Close 2–4`, plus *Dash Low* Boost (`0F: Close 2, Strike`) and *Dirty Bull* Boost (`1F: +3 POW, Close 2, Strike`). Opponents cannot zone or space out a telegraphed Charged card (`6–0` vs. Guile, `6–0` vs. Axl).
4. **Snowball Loops (`Crazy Buffalo` `2G` + `Dirty Bull` Boost `1F: +3 POW, Close 2, Strike`):**
   - `2G` *Crazy Buffalo* (`100%` hit rate, `Close 4`, `S6`, `Hit: Advantage`) lets Balrog immediately reload `Charge Punch` with Advantage. Meanwhile *Dirty Bull* Boost (`~37` plays vs. `2` Strikes) converts `1 Force` into `+3 POW` + `Close 2` + immediate Strike on top of an already Charged bomb.

---

## 5. E. Honda Deep Dive

### 5.1 Card & Mechanic Telemetry (`72` Gauntlet Games + `6`-Game Kit Probe)

| Card / Mechanic | Strikes | Hits (Hit %) | Whiffs | Boosts (Est. Plays) | Criticals | Key Observation |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `ehonda_sumo_smash` | `81` | `68` (`84.0%`) | `13` | `~3` | `40` | Workhorse brawler: `P5 (7 cross-up), A2, G3, Advance 2, Push 2`; Crit reaches **`A3, G5`**. |
| `ehonda_sumo_headbutt` | `65` | `58` (**`89.2%`**) | `7` | `30` | `40` | `Close 3` + `Push 2`; Crit reaches **`P5, S5, A2, G3`**; strong `1F` gap-closer Boost (`30` uses). |
| `ehonda_neko_damashi` | `61` | `38` (`62.3%`) | `23` | `21` | `33` | Anti-zoner wall (`A4, G6 + Adv` vs. Range 4+) shutting down `guile` (`6–0`) & `axl` (`5–1`); `21` *Salt Throw* wipes. |
| `ehonda_hundred_hand_slap` | `54` | `45` (`83.3%`) | `9` | `~16` | `42` | Speed `5`, `1 ARM`, Force-for-POW/Push + **Advantage**; probe spends `2F` in `4/5` uses (`5–6 POW, Push 3`). |
| `ehonda_oicho_throw` | `43` | `33` (`76.7%`) | `10` | `22` | `25` | `Ignore Guard` throw (`7 POW, S5` w/ Crit) + `22` healing Boosts (`+2 Life, draw 1`). |
| `ehonda_ultimate_killer_head_ram` | `14` | `13` (`92.9%`) | `1` | **`~28`** | `5` | **`2:1` Boost skew (probe: `11:1`!):** `1F` *Sumo Spirit* (`+2 POW, +2 ARM, free Critical`) fuels `200` total Criticals (`2.78/game`). |
| `ehonda_the_final_bout` | **`0`** | `0` (`—`) | `0` | **`35`** | `3` | **Never struck once in `72` games (`0` vs. `35` Boosts):** strictly played as `0F` *Bathhouse Hospitality* (heal + Gauge). |
| **Non-Block Normals (7)** | `293` | `201` (`68.6%`) | `92` | `~135` | `20` | `20` Normal Criticals reflect *Sumo Spirit* free-Critical activations; `gg_block` used `35` times. |

**Kit-Specific Telemetry:**
- **Edge of the Dohyo Life Loss (`72`g gauntlet):** **`266` total Life Loss (`3.69/game` = `133` wall-push triggers, `1.85/game`)**!
- **Exceed Rate (`72`g gauntlet):** **`62/72` (`86.1%`, avg turn `13.5`)** — highest and earliest Exceed rate of the three fighters (`exceedCost: 2`).
- **`6`-game Post-Fix Probe:** `6` Edge triggers (`12` Life Loss), `9` *Ozeki* Exceed Pushes (`1.5/game`), *Hundred Hand Slap* Force spends `[0F: 0, 1F: 1, 2F: 4]`, `2` *Salt Throw* Boosts (`1` enemy Boost wiped), `7` *Bathhouse Hospitality* Boosts.

### 5.2 Bucket 1 — Enemy CPU Blind Spots (E. Honda)
1. **`ehonda_the_final_bout` Strike Ignored (`0` Strikes vs. `35` Boosts):** At `4G / S3 / Close 1`, the Modern Planner never holds `4` Gauge when `2G` Exceed + `1G` Criticals + `Bathhouse Hospitality` Boost produce higher EV.
2. **Moderate Opponent Corner Risk:** Opponents already evaluate `oppEdgePush` in `evaluator.ts` and `features.ts`, so E. Honda's `81.9%` WR is **not** caused by opponents ignoring Edge of the Dohyo — they simply cannot out-trade universal Armor + `Push 2–3` + `Ozeki Push 1`.

### 5.3 Bucket 2 — Rules Oracle Check (E. Honda)
- **No Rules Oracle bugs found.** *Edge of the Dohyo* (`once per Strike`, non-stun Life Loss), *Ozeki* (`Exceed` optional `Push 1`), *Bathhouse Hospitality* (`preOptionalForceDiscardLen` guard), *Oicho Throw* (`Pull 0–1 then Push 2`), and *Salt Throw* (`discardAllContinuousBoosts`) all work strictly as written.

### 5.4 Bucket 3 — Kit / Mechanic Design Defects (E. Honda — PRIMARY CAUSE)
1. **`exceedCost: 2` Unlocks Permanent Free Push/Edge Engine by Turn `13.5` (`86.1%` Exceed Rate):**
   - Paying only `2 Gauge` permanently grants `"Hit: You may Push 1"` on every attack, supercharging *Edge of the Dohyo* (`3.69` free Life Loss/game) for the entire second half of almost every match.
2. **Universal Special Armor + High Base Stats Across Every Range Band:**
   - Every single E. Honda Special carries `1–2` innate Armor (`1` on HHS/Headbutt/Oicho Throw, `2` on Sumo Smash/Neko Damashi) *and* strong Power/Guard/Close/Push simultaneously, making it nearly impossible for rushdown (`giovanna` `6–0`, `cammy` `6–0`), zoners (`guile` `6–0`, `axl` `5–1`), or even fellow grapplers (`potemkin` `5–1`, `zangief` `5–1`) to win damage races.
3. **Triple Life-Swing Economy (Armor + Un-Armorable Edge Life Loss + Healing):**
   - `3.69/game` Edge Life Loss + `22` *Oicho Throw* heals (`+2 Life`) + `35` *Bathhouse Hospitality* heals (`+1–2 Life` + Gauge) create a massive `+6` to `+10` effective HP swing every game (`+10.57` avg life diff).
4. **Over-Tuned *Sumo Spirit* (`ehonda_ultimate_killer_head_ram` Boost):**
   - `1 Force | Continuous: +2 POW, +2 ARM, and your attacks are Critical` is hugely above-rate when combined with E. Honda's multi-stat Special Criticals (e.g., `+3 POW, +3 ARM, +1 SPD` on *Sumo Headbutt*, or `+4 POW, +2 ARM, +1 SPD` on *Oicho Throw* for `1 Force` and `0 Gauge`).

---

## 6. Juri Han Deep Dive

### 6.1 Card & Mechanic Telemetry (`24` Gauntlet Games + `6`-Game Kit Probe)

| Card / Mechanic | Strikes | Hits (Hit %) | Whiffs | Boosts (Est. Plays) | Criticals | Key Observation |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `juri_sakkai_fuhazan` | **`21`** | **`21`** (**`100.0%`**) | `0` | `~1` | `0` | **`2G` Ultra (`R 1–6` w/ Fuha, `P5, S5–6, G3, Ignore Armor, Push 3`)** — never missed once (`21/21` gauntlet, `5/5` probe)! |
| `juri_tensenrin` | `16` | `9` (`56.3%`) | `7` | `~2` | `0` | Range `1`-only DP (`S6–7`); highest whiff rate among Specials (`43.8%`). |
| `juri_saihasho` | `15` | `11` (`73.3%`) | `4` | `~5` | `0` | `R 2–6` (w/ Fuha) projectile + `After: Close 2`; balanced Strike/Boost use. |
| `juri_ankensatsu` | `13` | `13` (**`100.0%`**) | `0` | `~3` | `8` | `Close 1`, `Ignore Guard`, `P6` (w/ Fuha), `100%` hit rate; *Kasatsushu* Boost triggered `2×` in probe. |
| `juri_fuhajin` | `12` | `9` (`75.0%`) | `3` | `16` | `9` | Healthy split between Strike (`After: discard→Fuha`) and `0F` Boost (`toFuha + draw 1`). |
| `juri_shikusen` | `11` | `9` (`81.8%`) | `2` | `13` | `0` | Solid `Close 3` divekick & `0F` *Advance/Retreat 2 + Strike* Boost (`13` uses). |
| `juri_kaisen_dankairaku` | `9` | `8` (`88.9%`) | `1` | **`1`** | `0` | Strong `3G` finisher (`88.9%` hit, multi-Fuha spends working in probe); *Pure Sadism* Boost rarely used (`1`). |
| **Non-Block Normals (7)** | `118` | `84` (`71.2%`) | `34` | `~50` | `0` | Healthy `71.2%` non-Block Normal hit rate (`gg_block` used `21` times). |

**Kit-Specific Telemetry (`6`-game post-fix probe, `3–3` record, `1/6` Exceeded):**
- **Fuha Generation:** `21` *Store Fuha* actions (`3.5/game`), `1` *Fuhajin* Boost Fuha, `0` *Fuhajin* After Fuha, `5` Exceed discard-to-Fuha.
- **Fuha Spending:** `20` Fuha-spent Strikes (`23` total Fuha tokens spent = `3.8/game`), including `2` multi-Fuha *Kaisen Dankairaku* Strikes (`3` extra Fuha spent).
- **Kasatsushu (`Ankensatsu` Boost):** `2` Advantage triggers in `6` games.
- **Exceed Rate (`24`g gauntlet):** Only **`7/24` (`29.2%`, avg turn `24.1`)**!

### 6.2 Bucket 1 — Enemy CPU Blind Spots (Juri — MAJOR BUG FOUND)
1. **EXCEEDED FUHA SPEND LOCKED OUT IN LAYER 2 (`src/ai/layer2/strike-resolver.ts:296 & 544` + `game/engine.js:5933`):**
   - Both `enumerateActorStrikeActions` (line `296`) and `enumerateOpponentCandidates` (line `544`) contain:
     ```ts
     if (card.allowsExtraFuhaSpend) {
       for (let f = 1; f <= fuhaStored; f++) fuhaOptions.push(f);
     } else if (!player.exceeded) {
       fuhaOptions.push(1);
     }
     ```
   - **Why this is wrong:** Juri's Exceed text states: *"Your Fuha effects are always active. **When you set an attack, you may discard a Fuha for `+1 POW` and `+1 SPD`.**"* (`game/engine.js:3128-3129` properly awards `{ pow: 1, spd: 1 }` when Exceeded!). Because of `else if (!player.exceeded)`, **Layer 2 NEVER enumerates `fuhaSpent: 1` while Juri is Exceeded** on any Normal, Special, or *Sakkai Fuhazan*!
   - **Impact:** Exceed looks dramatically weaker to IS-MCTS than it actually is, causing Juri to Exceed in only `29.2%` of games (avg turn `24.1`) and leaving `+1 POW / +1 SPD` on the table whenever she does Exceed.
   - *(The same `!player.exceeded` guard also exists in `game/engine.js:5933`'s default `chooseFuhaSpend` fallback.)*
2. **Under-Utilization of *Pure Sadism* (`juri_kaisen_dankairaku` Boost, `1` use in `24` games):**
   - `1F: Look at opponent's hand and discard 1` is valued at `0.95` in `force-pruner.ts:118`, which competes with holding the `3G` multi-Fuha finisher Strike. Monitor after fixing Exceeded Fuha spend.

### 6.3 Bucket 2 — Rules Oracle Check (Juri)
- **No Rules Oracle bugs found** in live Strike/Boost resolution (`game/engine.js:3126-3134` implements Exceeded `+1 POW / +1 SPD` Fuha spend, permanent Fuha effects, `Kaisen Dankairaku` extra Fuha spend, `Fuhajin`, and `Kasatsushu` accurately). Only the AI fallback helper at `game/engine.js:5933` shares the `!player.exceeded` omission.

### 6.4 Bucket 3 — Kit / Mechanic Assessment (Juri)
- **Wait for Phase 1 AI fix before tuning Juri:** At `54.2%` WR (`+0.79` avg life diff) *while handicapped by the Exceeded Fuha lockout*, Juri is already near the top of the `45%–55%` target band. Once `strike-resolver.ts:296,544` is fixed, Juri's Exceed rate and win rate will rise (likely into the **`58%–65%`** range).
- **Primary Post-Fix Watch Items for Juri:**
  1. **`juri_sakkai_fuhazan` (`2G` Ultra, `21/21 = 100%` hit rate):** `R 1–6` (w/ Fuha), `P5`, `S5` (`S6` w/ Fuha), `G3`, `Ignore Armor`, `Push 3` for only `2 Gauge` is exceptionally efficient — primary nerf candidate (`gaugeCost: 2 → 3` or `fuha.rangeMaxBonus: 2 → 1`) if Juri overshoots `55%` post-Phase-1.
  2. **`juri_ankensatsu` (`13/13 = 100%` hit rate):** `Close 1`, `Ignore Guard`, `P6` (w/ Fuha), `G3` is very clean; monitor alongside Exceeded `+1 POW / +1 SPD`.

---

## 7. Prioritized Action Plan

> **Rule (matching Dhalsim audit):** Fix **Phase 1 (Enemy CPU bugs)** first so we measure true kit strength, then apply **Phase 2 (Kit Rebalance)** for Balrog and E. Honda (and Juri only if she exceeds `55%` post-Phase-1).

### Phase 1 — Enemy CPU Fixes (`src/ai/` & `game/engine.js`)
1. **Fix Juri Exceeded Fuha spend lockout** (`src/ai/layer2/strike-resolver.ts:296,544` and `game/engine.js:5933`):
   - Remove the `!player.exceeded` / `!opp.exceeded` restriction so Exceeded Juri always considers `fuhaSpent: 1` (`+1 POW, +1 SPD`) on all non-`alwaysMiss` Strikes (and `1..fuhaStored` on `allowsExtraFuhaSpend`).
2. **Keep the Layer 1 stale `revealedHand` conservation fix** (`src/ai/layer1/roster-adapter.ts`, `src/ai/worker/protocol.ts`, `game/engine.js` — already applied & regression-tested in `tests/belief-engine.test.ts`).

### Phase 2 — Kit / Balance Nerf Candidates (`game/cards.js`)
1. **Balrog (Target: `95.8%` → `45%–55%` — Heavy Nerf Required):**
   - **Remove free draw from `Charge Punch` (or charge `1 Force`):** Changing `Charge Punch` from *"set face-down and draw 1"* to ***"set face-down (no extra draw; still gets end-of-turn draw 1)"*** stops it from being a strictly better `Prepare`.
   - **Trim `chargedStatBonus`:** Reduce Innate `+2 POW, +1 GRD` → **`+1 POW, +1 GRD`** and Exceeded `+3 POW, +2 GRD` → **`+2 POW, +1 GRD`** (so double-stacking with `fromChargedCardStatMods` caps Charged Specials at `7–8 POW` instead of `10–11 POW`, and *Dash Swing Blow* caps at `6–7 GRD` instead of `8 GRD`).
   - **Rebalance `Crazy Buffalo` & `Dirty Bull` Boost:** Raise *Crazy Buffalo* `gaugeCost: 2 → 3` (or drop `Close 4 → Close 3` / remove `Advantage`), and trim *Dirty Bull* Boost (`+3 POW, Close 2, Strike` → `+2 POW, Close 2, Strike` or `2 Force`).
   - **Create real spacing counterplay:** Trim `Close 3 → Close 2` on *Turn Punch* (or drop `fromChargedCardStatMods.pow: 2 → 1`).
2. **E. Honda (Target: `81.9%` → `45%–55%` — Moderate-to-Heavy Nerf Required):**
   - **Raise `exceedCost: 2 → 3`:** Delays his free `Hit: Push 1` engine from Turn `13.5` to a normal midgame curve instead of `86.1%` automatic uptime.
   - **Trim universal Special Armor & *Sumo Spirit* Boost:** Remove `1 ARM` from fast/offensive Specials (*Hundred Hand Slap* `A1 → A0`, *Oicho Throw* `A1 → A0`, or *Sumo Headbutt* `A1 → A0`) so E. Honda's Armor lives on his defensive/heavy moves (*Sumo Smash*, *Neko Damashi*, Ultras), and tone down *Sumo Spirit* (`+2 POW, +2 ARM, free Critical` → **`+1 POW, +1 ARM, free Critical`** or `2 Force`).
   - **Watch *Edge of the Dohyo*:** If still `> 55%` after `exceedCost: 3` + Armor/Boost trim, consider `edgePushLifeLoss: 2 → 1` (or keep `2` as his signature identity and trim *Bathhouse Hospitality* / *Oicho Throw* healing).
3. **Juri (Re-benchmark at `runs=5` after Phase 1 before touching cards):**
   - If post-Phase-1 WR exceeds `55%`, adjust `juri_sakkai_fuhazan` (`gaugeCost: 2 → 3` or `fuha.rangeMaxBonus: 2 → 1`).
