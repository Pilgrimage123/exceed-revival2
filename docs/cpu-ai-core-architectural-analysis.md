# CPU AI Core Architectural Analysis & Alternative Core Choices

> **Scope & Mandate:** Read-only architectural diagnosis of the Exceed Fighting System CPU AI (`game/ai.js`, `game/native-ai.js`, `src/ai/layer1/*`, `native/src/lib.rs`, and `docs/exceed-ai-layer1..4*.md`), cross-referenced against empirical benchmark data (`fighter_rating.md`), post-mortem retrospectives (`docs/ai-mechanics-retrospective.md`, `docs/recommended-fighters-ai-analysis.md`, `docs/ggst-ai-findings-and-suggestions.md`), and the live engine (`game/engine.js`, `game/cards.js`, `game/preview.js`). Zero code changes were made.

---

## Executive Verdict

**Yes — there are fundamental architectural flaws at the core of the current CPU AI, and making different core choices would produce dramatically better outcomes with significantly less code complexity.**

For dozens of iterations (`CHANGELOG.md`, `docs/ai-mechanics-retrospective.md`), the project has treated AI failures as **missing heuristic weights or missing regex clauses** inside `game/ai.js` (now **6,391 lines / 337 KB** of hand-maintained heuristics). Yet the empirical benchmark in `fighter_rating.md` (§3, 152 games / 304 character-slots across all 41 fighters) reveals a structural signature that cannot be explained by minor weight tuning:

| Roster Quadrant (`fighter_rating.md` §3) | Example Fighters & Empirical CPU Win Rates | Why the Current Core Architecture Produces This Outcome |
| :--- | :--- | :--- |
| **Quadrant II:** High Rules Complexity, Forgiving Execution *(Passive / Self-Contained Value)* | **Axl Low (`87.5%`)**, **Nagoriyuki (`87.5%`)**, **Fight (`87.5%`)**, **Nu-13 (`75.0%`)**, **Ragna (`75.0%`)**, **Leo (`75.0%`)** | Their power budget lives in **passive stat/range overrides or fat single-card numbers** that fire automatically at depth 1 without requiring multi-turn setup, dynamic hand-sculpting, or resource-cannibalizing micro-choices. |
| **Quadrant I & III:** Setup-Dependent, Resource-Cannibalizing, or Breakpoint-Sensitive Kits | **Anji Mito (`0.0%`, 0–8)**, **Sol Badguy (`12.5%`, 1–7)**, **Noel Vermillion (`12.5%`, 1–7)**, **Baiken (`14.3%`, 1–6)**, **Chipp (`14.3%`, 1–6)**, **Jack-O (`14.3%`, 1–6)**, **C. Viper (`25.0%`, 2–6)**, **Millia (`25.0%`, 2–6)**, **Vega (`25.0%`, 2–6)**, **Zato-1 (`37.5%`, 3–5)** | Their power budget requires **state-conditioned multi-step planning** (planting a puppet at $t$ to cash in at $t+1$, holding specific card-type ratios across turns, or paying Force/Gauge only when an exact Speed/Guard/Stun breakpoint flips). The current core architecture is **structurally blind** to these dependencies. |

At its core, the CPU AI suffers from **seven foundational architectural defects**:

1. **The "Shadow Rules Engine" & English Regex-Scraping Anti-Pattern:** `game/ai.js` cannot execute `game/engine.js`. Instead, it maintains a second, hand-written combat and action simulator (`evalMatchupDetail`, `planApplyMyAction`, `parseBeforeMoverSpec`, `parseHitAndAfterSpecs`, `parseOnExceedPlan`, `parseOnCancelPlan`, `economyHookValue`) that **scrapes natural-language English prose (`card.text`, `card.boostText`, `char.exceedText`) with regular expressions**.
2. **Static Root-Hand Pre-Tabulation (`buildPlanContext`) in the 3-Turn Planner:** `planThreeTurns` does not simulate cards moving between zones down the search tree. It precomputes a static lookup table from the **root hand and root board state**, reducing tree search to scalar arithmetic over `st.hand` (a float!) and `st.gauge` (a float!). Cards drawn at Ply 1 never enter the hand at Ply 3, and spatial/token state changes (like Zato's Eddie placement or corner walls) do not dynamically re-evaluate the strike matrix at Ply 3.
3. **The Split-Brain Decision Pipeline (3 Disconnected Evaluators):** Neutral planning (`planThreeTurns`), Strike card selection (`chooseStrikeSelection`), and mid-strike generator yield handlers (`resolveAIStrikeRequest`) use **three different game-theoretic models, three different value scales, and non-communicating state assumptions**.
4. **Max-Min Pessimism in Neutral vs. Mixed Nash in Strikes:** `buildPlanContext.exchangeDetail` (`game/ai.js:3921–3986`) evaluates initiating a Strike using **pure-strategy Max-Min** ($\max_i \min_j U(i, j)$ — assuming the opponent sees our face-down card and plays their exact best counter), whereas `chooseStrikeSelection` (`game/ai.js:2016–2181`) solves a **simultaneous mixed-strategy equilibrium**. Because $\max_i \min_j U(i, j)$ systematically undervalues mix-up fighters whose strength is simultaneous unreactable 50/50s (Millia, Chipp, C. Viper, Noel), the neutral planner refuses to initiate favorable mix-up Strikes!
5. **General-Sum Uncalibrated Heuristic Weight Soup:** Payoffs in `evalMatchupDetail` and `planEvaluate` are unanchored additive points (`damage + 1.0 hit bonus + 0.36/card + ...`) rather than **zero-sum Win-Probability Equity ($\in [-1, +1]$)**. Worse, `solveMixedStrategy` (`game/ai.js:1834`) runs two-player general-sum regret matching on non-zero-sum matrices $A + B \neq 0$, where Hart & Mas-Colell regret matching is **not guaranteed to converge to a Nash equilibrium** (only to a coarse correlated equilibrium).
6. **The Three-Runtime Fragmentation Trap (`game/ai.js` vs. `src/ai/layer1` vs. `native/src/lib.rs`):** The repository maintains three separate AI stacks that are not connected in production. The exact Fisher Noncentral Hypergeometric belief engine in `src/ai/layer1/` is **never called by `game/ai.js`**, and the Rust crate (`native/src/lib.rs`) only implements leaf math primitives without a 41-fighter rules engine—forcing `Modern Native` mode in the browser (`game/native-ai.js`) to fall back to Classic JS!
7. **Uniform $\epsilon$-Random Blunder Injection for Difficulty Tiers (`AI_DIFFICULTIES`):** `Warrior` (`20%`) and `Student` (`40%`) inject uniform-random blunders at *every individual micro-prompt*, creating erratic "Grandmaster for 4 clicks, suicidal random on click 5" behavior instead of human-like bounded rationality.

---

## Part I: The 7 Fundamental Core Flaws (Code & Empirical Proof)

### Core Flaw 1: The "Shadow Rules Engine" & Regex-Scraping Architecture

#### Architectural Reality
In `game/cards.js`, card and character mechanics are authored as imperative JavaScript closures (`hooks.before(ctx)`, `hooks.hit(ctx)`, `hooks.after(ctx)`, `boost.resolve(ctx)`) that mutate a live `Engine` instance and `yield` interactive prompt objects inside generator coroutines (`*resolveStrikeSteps` in `game/engine.js`).

Because `Engine` was originally coupled to the UI and lacked a fast `clone()` + headless auto-responder, three separate subsystems now re-implement the rules of Exceed independently:
1. **`game/engine.js`** — The actual authoritative generator-based rules engine.
2. **`game/preview.js`** — A cloned sandbox engine (`SimulateStrikePreview`) used only for UI hover tooltips.
3. **`game/ai.js`** — A 6,391-line "shadow simulator" (`evalMatchupDetail` at `L927–1730` and `planApplyMyAction` at `L4428–4747`) that **does not run `hooks.before/hit/after` at all**, and instead guesses what cards do by running regular expressions against English prose (`card.text`, `card.boostText`, `char.innateText`, `char.exceedText`)!

#### Concrete Evidence of Regex-Scraper Fragility in `game/ai.js`
Inspecting `game/ai.js` reveals dozens of fragile English-prose regex parsers driving core combat math:
- `parseBeforeMoverSpec(text)` (`game/ai.js:2783–2813`): Scrapes `/Before:\s*(?:If you initiated,\s*)?(?:You may\s+)?(Advance|Close|Retreat).../i`.
- `parseHitAndAfterSpecs(card)` (`game/ai.js:857–883`): Splits `card.text` on `/(?<=[.\n])\s*/` and scrapes `/\b(Advance|Retreat|Close|Push|Pull).../i`.
- `getBoostMoveSpec(card)` (`game/ai.js:2996–3050`): Splits `card.boostText` into sentences and runs 8 cascading regexes for `Advance or Retreat`, `Move`, `Push or Pull`, `Close`, etc.
- `parseOnExceedPlan(char)` (`game/ai.js:4119–4143`): Scrapes `char.exceedText` for `/When you Exceed,\s*([^.\n]+)/i`.
- `parseOnCancelPlan(char)` (`game/ai.js:4146–4168`): Scrapes `char.innateText + '\n' + char.exceedText` for `/(?:first time(?: each turn)? you Cancel|When you Cancel)[^\n]*/i`.
- `evalMatchupDetail` (`game/ai.js:1179–1700`): Runs inline regexes for `/If you (?:Advanced|moved) past the opponent/`, `/edge of the arena/i`, `/Hit,\s*Range\s*(\d+)/i`, `/Before:\s*Spend up to/i`, etc.

#### Why This Is Fundamentally Broken at the Core
Every retrospective in `/docs/` (`ai-mechanics-retrospective.md`, `recommended-fighters-ai-analysis.md`, `ggst-ai-findings-and-suggestions.md`, `exceed-video-guides-and-audit.md`) documents the exact same failure pattern:
- Whenever a card's English prose uses two sentences separated by a period (e.g., *"Hit: Gain Advantage. The opponent must discard 2 cards at random."* on Happy Chaos's *Deus Ex Machina*), a single-sentence regex (`[^.\n]*`) stops at the period and **blinds the AI to the entire second clause**.
- Whenever a card's actual implementation lives in `hooks.hit(ctx)` or `hooks.after(ctx)` with custom logic (e.g., Anji's *Shitsu* discard-topdeck check, Noel's *Drive: Chain Revolver* multi-normal chain, Sol's *Tyrant Rave*, Zato's Eddie replacement, or Sagat's *Low Tiger Shot* recycle), **`evalMatchupDetail` has zero idea the hook exists** unless a developer manually writes a 40-line duplicate approximation in `game/ai.js`!
- As `docs/exceed-video-guides-and-audit.md` (§5.1) proved with C. Viper's *Exoskeleton*, even when `boostText` has a typo, regex-scraping `boostText` propagates display typos directly into AI combat math.

---

### Core Flaw 2: Static Root-Hand Pre-Tabulation (`buildPlanContext`) Breaks Multi-Turn Setup & Card Draw

#### Architectural Reality
To make 3-turn planning (`planThreeTurns`, `game/ai.js:4881–4961`) fast, `buildPlanContext` (`game/ai.js:3879–4111`) samples opponent hands **once at the root** and builds a memoized lookup function `exchangeDetail(dist, mods, myExceeded, iInitiate, usedMask)` over **`mePublicFull.hand` (the root hand)**.

Look closely at the comment in `game/ai.js:4113–4117`:
> *"Hand CONTENTS are not tracked per node — the exchange table is built from the root hand and `handFactor` discounts it as the hand shrinks..."*

And look at what happens when the planner simulates drawing cards (`Prepare`, `Change Cards`, `Boost` with `Now: Draw N`, or `Exceed` with `Draw N`) in `planApplyMyAction` (`game/ai.js:4481–4500`):
```js
st.hand += 2; planDraw(st, 2); // st.hand is just a scalar number!
```
When the search reaches **Ply 3** (`planApplyMyAction(r2.st, a3, ctx)` at `game/ai.js:4940`) and evaluates a `Strike`, it calls:
```js
const ex = ctx.exchangeDetail(st.dist, st.mods, st.exceeded, true, st.usedMask || 0);
```

#### Why This Is Fundamentally Broken at the Core
1. **Drawn Cards Have Zero Combat Identity at Ply 3:**
   - Suppose the AI's root hand is bricked (e.g., 2 out-of-range cards). If the AI takes `Change Cards (2)` or `Prepare` or a `Draw 3` Boost (*Stylish* / *Bison Dollars*) on Ply 1, **`ctx.exchangeDetail` at Ply 3 still evaluates the exact same bricked root hand!**
   - The newly drawn cards never enter `ctx.myHand`—they only increment the scalar `st.hand`, which solely feeds a generic concave bonus in `planEvaluate` (`+0.36/card`) and `planHandFactor(st)` (`<= 1.0`).
   - Consequently, the 3-turn planner **cannot see that drawing/cycling unbricks its Strike at Ply 3**, forcing developers to bolt on ad-hoc `+0.55` quality hacks (`st.quality += 0.55` at `L4483, L4499`).
2. **Spatial & Puppet State Is Erased by Distance-Only Indexing (`dist`):**
   - Look at `buildPlanContext.exchangeDetail` (`game/ai.js:3924–3930`):
     ```js
     const key = dist + '|' + planModsKey(mods) + '|' + (myExceeded ? 1 : 0) + '|' + (iInitiate ? 1 : 0) + '|' + usedMask;
     ...
     const myPos = (oppPublic.pos + dist <= BOARD_SIZE - 1) ? oppPublic.pos + dist : oppPublic.pos - dist;
     ```
   - Notice what `exchangeDetail` does: **it throws away the actual 1D board coordinates `(st.myPos, st.oppPos)` and `eddiePositions`!** It fabricates a synthetic `myPos = oppPublic.pos ± dist` against the **root `oppPublic.pos`** and passes **`eddiePositions: null` (omitted!)** to `evalMatchupDetail` (`L3950–3962`).
   - **Catastrophic consequence for Corner Kits, Vega, Cammy, and Zato-1:**
     - **Zato-1 (`37.5%` W/R):** Because `exchangeDetail` omits `eddiePositions`, the 3-turn planner's exchange table thinks Zato's Eddie is `null` at every node in the 3-turn tree! It literally cannot plan *"Ply 1: Strike/Boost to place Eddie $\rightarrow$ Ply 3: Strike from Eddie's space"*.
     - **Corner & Side-Swap Kits (Sol `12.5%`, Vega `25.0%`, Cammy `50.0%`, Goldlewis):** Because `exchangeDetail` reconstructs `myPos` solely from `dist` relative to root `oppPublic.pos`, two states with the same `dist = 2`—one where the opponent is pinned at arena edge `0` (`oppPos = 0, myPos = 2`) and one in mid-screen (`oppPos = 4, myPos = 6`)—receive the **exact same `memo` key and exchange value**! Thus the 3-turn planner is blind to corner-pinning setup, wall-blocked cross-ups (Cammy's *Spiral Arrow* failing at `pos 0/8`), and Vega's edge bonus (`pos === 0 || pos === 8`) inside `exchangeDetail`!

---

### Core Flaw 3: Pessimistic Max-Min in Neutral (`exchangeDetail`) vs. Simultaneous Nash in Strikes (`chooseStrikeSelection`)

#### Architectural Reality
Compare how `buildPlanContext.exchangeDetail` (`game/ai.js:3932–3982`) computes the value of a Strike during neutral planning versus how `chooseStrikeSelection` (`game/ai.js:2155`) computes the value of a Strike once committed:

- **In Neutral Planning (`exchangeDetail`, `L3932–3981`):**
  ```js
  for (let mi = 0; mi < myHand.length; mi++) {
    ...
    for (let hi = 0; hi < oppHands.length; hi++) {
      let worst = null;
      for (let i = 0; i < n; i++) {
        const d = evalMatchupDetail({ myCard, oppCard: oppHand[i], ... });
        if (!worst || d.value < worst.value) worst = d; // <-- PURE MAX-MIN!
      }
      totalV += worst.value * hw;
    }
  }
  ```
  Mathematically, `exchangeDetail` computes:
  $$V_{\text{plan}}(\text{Strike}) = \max_{a \in \text{MyHand}} \mathbb{E}_{H_{\text{opp}}} \left[ \min_{b \in H_{\text{opp}}} U(a, b) \right]$$
- **In Actual Strike Resolution (`chooseStrikeSelection`, `L2155`):**
  Solves a mixed strategy $\sigma^*$ over simultaneous hidden choices:
  $$V_{\text{nash}}(\text{Strike}) = \max_{\sigma \in \Delta(\text{MyHand})} \min_{\tau \in \mathcal{Q}(w)} \sigma^T U \tau$$

#### Why This Is Fundamentally Broken at the Core
By Von Neumann's Minimax Theorem, for any simultaneous game where no single pure card dominates every opponent response, **the pure Max-Min value is strictly smaller than the simultaneous Mixed Nash value**:
$$\max_{a} \min_{b} U(a, b) \;<\; \max_{\sigma} \min_{\tau} \sigma^T U \tau$$
What does $\max_a \min_b U(a, b)$ physically assume? **It assumes the AI must play every attack face-up, allowing the opponent to see the card and pick their hard counter $b$ from hand!**

In Exceed:
- A heavy stat-ball fighter (Quadrant II: **Axl, Nagoriyuki, Fight, Ragna**) often has a single card that beats *almost everything* in the opponent's hand ($\max_a \min_b U(a,b) > 0$), so `exchangeDetail` happily tells them to Strike.
- A mix-up / fragile speedster / RPS fighter (Quadrant III: **Chipp `14.3%`, Millia `25.0%`, Noel `12.5%`, Baiken `14.3%`, C. Viper `25.0%`**) wins via **simultaneous unreactable mix-ups**: Card $A_1$ (fast poke) crushes $B_1$ (slow heavy) but loses to $B_2$ (high guard), while Card $A_2$ (Spike / guard-break) crushes $B_2$ but loses to $B_1$.
- Under simultaneous mixed Nash ($\sigma = [0.5, 0.5]$), the mix-up fighter has a **strongly positive expected value (`+1.5`)**.
- Under `exchangeDetail`'s pure Max-Min ($\max_a \min_b$), Card $A_1$'s worst case is `-3.0` (vs $B_2$) and Card $A_2$'s worst case is `-3.0` (vs $B_1$), so **`exchangeDetail` scores the Strike at `-3.0`!**
- **Result:** The neutral planner (`planThreeTurns`) systematically thinks initiating a Strike with a mix-up fighter is suicidal (`-3.0`), so it wastes turns playing passive boosts, moving aimlessly, or Preparing while the opponent farms it! This is one of the single biggest mathematical bugs explaining why Chipp (`14.3%`), Noel (`12.5%`), Millia (`25.0%`), and C. Viper (`25.0%`) collapse in `fighter_rating.md`.

---

### Core Flaw 4: The Split-Brain Pipeline & Decoupled Micro-Decision Yield Handlers

#### Architectural Reality
A single turn in Exceed is not an atomic choice—it is a sequential decision chain:
$$\text{Neutral Action} \;\longrightarrow\; \text{Force Payment UIDs} \;\longrightarrow\; \text{Boost Choice / Cancel} \;\longrightarrow\; \text{Set-Time Option / Face-Up / Critical} \;\longrightarrow\; \text{Strike Card} \;\longrightarrow\; \text{Before/Hit/After/Cleanup Yields}$$

In the current codebase, this chain is fractured across **four completely decoupled code paths** (`game/ai.js` + `game/ui.js`):
1. **Stage 1 (`planThreeTurns` / `chooseAction`):** Picks an abstract action (`{ type: 'move', target: 2 }` or `{ type: 'boost', uid }`) assuming average Force-per-card (`st.forcePerCard`, `game/ai.js:4213`) without choosing *which* cards will be pitched to Force.
2. **Stage 2 (`ui.js` Force / Choice Prompts & `pickForceCardsMRVWithCost`):** After the action is already committed, a separate greedy knapsack heuristic decides which hand/gauge cards to discard for Force.
3. **Stage 3 (`chooseStrikeSelection` + `shouldPaySetTimeOption` + `chooseFaceUp`):** Re-samples opponent hands from scratch with a different RNG seed and sample count (`samples = 120` vs `oppHandSamples = 12`), picks a Strike card, and *then* separately calls `shouldPaySetTimeOption` (`game/ai.js:5348`) and `chooseFaceUp` (`game/ai.js:2469`).
4. **Stage 4 (`resolveAIStrikeRequest`, `game/ai.js:2219–2463`):** During `*resolveStrikeSteps`, every interactive generator yield (`grasp_move`, `block_force`, `sustain_choice`, `sustain_choice_paid`, `optional_force_spend_pow`, `optional_gauge_spend`, `place_eddie`, `named_choice_effect`) is answered by a local greedy 1-ply rule that has **zero memory of why `chooseStrikeSelection` or `planThreeTurns` entered the Strike**.

#### Concrete Proof: Why Anji (`0.0%`), Sol (`12.5%`), and Noel (`12.5%`) Fail Here
- **Noel Vermillion (`12.5%` W/R) & Ramlethal (`setTimeOption`):** `chooseStrikeSelection` evaluates cards using `evalMatchupDetail`, which assumes an optimistic heuristic for `setTimeOption`. Then, *after* the card is chosen, `shouldPaySetTimeOption` (`game/ai.js:5348`) re-evaluates whether to pay `{1}` Force or `1G` on a newly sampled answer set. If `shouldPaySetTimeOption` declines (or burns the exact card needed for next turn's follow-up), the Strike whiffs or loses the breakpoint that justified picking that card in the first place!
- **Sagat & Happy Chaos (`chooseFaceUp`):** Instead of treating `(Card, FaceDown)` and `(Card, FaceUp)` as distinct rows inside the Nash payoff matrix $A$ during `chooseStrikeSelection`, the AI first picks a card assuming it is **face-down**, and *only afterwards* calls `chooseFaceUp` (`game/ai.js:2469`) to ask if that already-chosen card should be flipped face-up! Thus, a card that is mediocre face-down (like Sagat's R6–8 *Low Tiger Shot* at Speed 2, or Exceeded *Tiger Destruction*) is under-selected in Step 1 because Step 1 didn't evaluate it with its face-up stat bonus!
- **Anji Mito (`0.0%` W/R, 0–8):** Anji's kit revolves around **Guard-point counters** (*Suigetsu No Hakobi*, *Midare*, *Kou*) and **topdeck-reveal / Guard-transfer hooks** (*Shitsu*, *Fuujin*, *Rin*). In `game/ai.js`, his neutral planning, boost choices, and strike selection do not jointly plan topdeck setup (`knownDeckTop`) with Guard-breakpoint counter strikes.

---

### Core Flaw 5: Non-Zero-Sum General-Sum Regret Matching & Unanchored Heuristic Weight Soup

#### Architectural Reality
1. **Non-Zero-Sum Matrix in `solveMixedStrategy` (`game/ai.js:1834–1935`):**
   Look at the comment on `solveMixedStrategy` (`game/ai.js:1826–1830`):
   > *"`A[i][j]` is my value when I play i and they play j; `B[i][j]` is THEIR value in the same cell — the game is general-sum here (evalMatchup gives both sides a tempo bonus for connecting, so both can score positively in one exchange), so both sides get their own regret vector rather than assuming zero-sum."*
   - **Fundamental Game-Theory Flaw:** Exceed is a **strictly two-player zero-sum game with terminal outcomes $\{0, 1\}$ (Win / Loss)**. A single Strike exchange cannot genuinely be "+2 for me AND +2 for my opponent" in win probability!
   - Because `evalMatchupDetail` adds asymmetric positive constants (`+1.0` hit tempo bonus to whoever connects, so a mutual hit gives `+1.0` to *both* $A[i][j]$ and $B[i][j]$) and `chooseStrikeSelection` (`L2095–2120`) subtracts `candidateResourceCost` from $A[i][j]$ **without adding it to $B[i][j]$**, the solver runs simultaneous external regret matching on a **general-sum bimatrix $(A, B)$ where $A + B \neq 0$**.
   - In game theory (Hart & Mas-Colell 2000), independent regret matching on a general-sum game $(A, B)$ converges only to the set of **Coarse Correlated Equilibria (CCE)**, **NOT a Nash Equilibrium**—and its time-averaged marginals $(\bar{\sigma}_A, \bar{\sigma}_B)$ can cycle or place mass on dominated/exploitable strategies when $A + B \neq 0$!
2. **Unanchored Additive Weight Soup in `planEvaluate` (`game/ai.js:4805–4875`):**
   - `planEvaluate` sums `w.life * Δlife + w.strikeSetup * exVal + w.range * Δrange + w.gauge * gauge + handVal + w.boost * effContinuous + w.exceeded + st.quality`.
   - Meanwhile, `planApplyMyAction` injects dozens of ad-hoc patches directly into `st.quality` (`-0.70` at `L4457`, `-0.75` at `L4473`, `+0.55` at `L4483`, `-0.45` at `L4487`, `+0.15 * act.n` at `L4495`, `-0.55` at `L4506`, `-0.70` at `L4507`, `-0.25` at `L4511`).
   - Because these weights are in arbitrary "net damage points" rather than calibrated win-probability equity, every time a new `+0.55` patch is added to fix one scenario (e.g., Prepare-Chicken), it shifts the relative indifference boundary between moving, boosting, and striking across all 41 fighters.

---

### Core Flaw 6: The Three-Runtime Fragmentation Trap (`game/ai.js` vs. `src/ai/layer1` vs. `native/src/lib.rs`)

#### Architectural Reality
Currently, the repository contains **three parallel AI implementations** that do not work together at runtime:

| Codebase Layer | Language & Location | What It Actually Contains Today | Is It Wired Into Live Browser Gameplay? |
| :--- | :--- | :--- | :--- |
| **1. Classic JS AI** | Vanilla JS (`game/ai.js`, 6,391 lines) | Ad-hoc uniform sampling (`sampleOpponentHand`) + heuristic multiplier (`handLikelihood`), regex shadow evaluator (`evalMatchupDetail`), general-sum regret matching (`solveMixedStrategy`), static 3-turn table planner (`planThreeTurns`). | **YES** — powers 100% of live browser CPU games. |
| **2. Layer 1 Belief Engine** | TypeScript (`src/ai/layer1/*`, ~1,200 lines) | Exact 41-fighter card conservation ledger, Bayesian log-odds Soft-Tell updater, and exact $O(U \cdot K)$ Fisher Noncentral Hypergeometric DP compiler & rejection-free sampler (`6 µs`/sample in V8). | **NO!** Tested by `npm test`, never imported or called by `game/ai.js` or `exceed_poc.html`. |
| **3. Native Rust Crate** | Rust (`native/src/lib.rs`, 655 lines) + JS Bridge (`game/native-ai.js`, 357 lines) | Only 5 isolated math functions (`BeliefState::probability_at_least_one`, `choose_force_payment`, `compute_force_discard_cost`, `solve_zero_sum_cfr_rnr`, `select_puct`). **Has no Exceed rules engine, no card definitions, and no `chooseNeutralAction` / `chooseStrikeAction` implementation!** | **NO!** Per `native/README.md`, no `.wasm` binary is shipped, and `NativeCpuAI` always falls back to `game/ai.js`. |

#### Why This Is a Core Strategic Trap
The 4-layer architecture docs (`docs/exceed-ai-layer1..4.md`) envision porting all 41 fighters' rules into Rust/C++ and training a 192K-parameter Set-Transformer neural network in PyTorch over 10,000,000 self-play games.
- **The bottleneck is NOT V8 speed vs. Rust speed:** `src/ai/layer1` already benchmarks **12,000 exact Fisher Noncentral Hypergeometric determinizations in 73 ms (`6.1 µs` per sample)** inside Node.js/V8!
- **The bottleneck IS the rules engine duplication:** Porting 41 fighters with ~350 unique card hooks and interactive generator choices from `game/cards.js` + `game/engine.js` into Rust would create a **fourth** duplicate rules engine that has to be kept in sync with `game/engine.js` under ADR-0001's differential fuzzing gate.
- Meanwhile, because Layer 1 (`src/ai/layer1`) and the clean Layer 2/3 algorithms (`docs/exceed-ai-layer2-strike-resolver.md`, `docs/exceed-ai-layer3-neutral-ismcts.md`) were treated as a "future native/WASM replacement" instead of being wired directly into the JS/TS browser runtime, **the live game is still running `game/ai.js`'s ad-hoc `sampleOpponentHand` and static 3-ply table lookup!**

---

### Core Flaw 7: Naive Uniform $\epsilon$-Randomness Difficulty Tiers (`AI_DIFFICULTIES`)

#### Architectural Reality
In `game/ai.js:91–95`:
```js
const AI_DIFFICULTIES = {
  champion: { key: 'champion', label: 'Champion', randomness: 0 },
  warrior:  { key: 'warrior',  label: 'Warrior',  randomness: 0.20 },
  student:  { key: 'student',  label: 'Student',  randomness: 0.40 },
};
```
Every decision entry point (`chooseAction` at `L5790`, `chooseStrikeSelection` at `L2057`, `chooseNamedCardKey` at `L2647`, `chooseRangeToName` at `L2765`, `resolveAIStrikeRequest` at `L2220`, `chooseOverdriveOption` at `L2558`, `chooseFaceUp` at `L2475`) begins with:
```js
if (rng() < randomness) return pickRandomLegalChoice(...);
```

#### Why This Is Fundamentally Broken at the Core
1. **Compound Failure on Multi-Prompt Turns:** A turn with a Boost + Choice + Cancel + Strike + Set-Time Option + Hit Prompt makes **5 to 6 sequential calls** to AI decision functions. At `Student` (`randomness = 0.40`), the probability that the AI completes a single multi-step turn without at least one uniform-random blunder is $(1 - 0.40)^5 = \mathbf{7.7\%}$!
2. **Unnatural, Immersion-Breaking Mistakes:** Uniform random selection does not make human-like "second-best" mistakes (like playing a slightly suboptimal poke at Range 2). It makes **absurd, immersion-breaking blunders** like throwing a 4-Gauge Ultra at Range 6 when its range is `1–2`, spending 4 Force on Block against a 1-damage attack, or randomly pitching a 2-Force Ultra to pay a 1-Force Move when holding four dead Normals.
3. **Failure to Separate Skill Levels Smoothly:** As noted in `HANDOFF.md` §9 (*"Difficulty ladder noise"*), on 1-step kits 20% random noise barely changes win rate, whereas on multi-step kits it causes total self-destruction.

---

## Part II: What Alternative Core Choices Should Be Made for Better Outcomes?

To achieve high win rates across **all four quadrants** of the 41-fighter roster (especially fixing Quadrant I/III setup, puppet, and breakpoint kits like Anji, Sol, Noel, Baiken, Chipp, Jack-O, C. Viper, Millia, Vega, and Zato-1) while *shrinking* maintenance overhead and eliminating regex drift, five foundational core choices should replace the current architecture.

---

### Core Choice 1: Unify `engine.js`, `preview.js`, and `ai.js` onto One Fast Headless Forward Model (Eliminate the Regex Shadow Evaluator)

#### The Paradigm Shift
**Stop parsing English prose (`card.text` / `card.boostText`) in `game/ai.js` to guess what a Strike or Boost does.** The repository *already* has the exact, authoritative rules of all 41 fighters in `game/engine.js` and `game/cards.js`, and `game/preview.js` (`SimulateStrikePreview`) *already* demonstrates that `Engine` can be cloned into a silent headless sandbox (`silent: true`, no DOM, no logs) to run `*resolveStrikeSteps`!

#### How to Architect It Properly
1. **Fast Struct-Clone (`Engine.cloneForSearch(infoSetDeterminization)`):**
   - Replace slow deep-object cloning in `preview.js` with a lightweight state-array clone (copying player scalars `pos, life, exceeded, reshuffleUsed, eddiePos, astralState` and shallow-copying the card-reference arrays `hand, deck, discard, gauge, boostsInPlay, overdrive, sealed` since card definitions in `cards.js` are immutable once instantiated).
   - A lightweight `Engine` state clone in V8 takes **`< 1.5 µs`**.
2. **Deterministic Micro-Policy Auto-Responder for Generator Yields:**
   - When the AI evaluates a Strike cell `(myAction, oppAction)` or a Neutral action `(Boost / Action / Exceed)` inside the headless `Engine`, step the generator `gen.next(answer)` using a fast, deterministic **Breakpoint Micro-Policy** (`fastMicroPolicy(yieldReq, engineState)`):
     - For `block_force` / `optional_force_spend_pow`: compute exact lethal / stun thresholds directly from the live `ctx.attStats` and `ctx.defStats` exposed by the engine yield!
     - For `grasp_move` / `before_move` / `after_move` / `place_eddie`: evaluate the resulting `(myPos, oppPos, eddiePos)` coordinates directly against the remaining hand's in-range threat coverage.
3. **Why Outcomes Improve Immediately:**
   - **Zero Simulator Drift:** Every single card hook (`hooks.before`, `hooks.hit`, `hooks.after`, `critical.hit`, `liveStatMods`, `setTimeOption`) in `game/cards.js` is executed **for real** by the AI's combat evaluator.
   - **Deletes ~2,500 Lines of Regex Fragility:** Eliminates `parseBeforeMoverSpec`, `parseHitAndAfterSpecs`, `parseOnExceedPlan`, `parseOnCancelPlan`, `economyHookValue`, and 800+ lines of fragile regex branches in `evalMatchupDetail`.
   - **Single Source of Truth:** Fixing a card bug in `game/cards.js` (such as C. Viper's *Exoskeleton* or *Temple Massage* or Sagat's *Low Tiger Shot*) automatically updates the live engine, the UI Strike Preview, AND the CPU AI simultaneously.

---

### Core Choice 2: Factor Mid-Strike & Set-Time Choices into "Macro-Actions" Inside a True Zero-Sum Matrix

#### The Paradigm Shift
Instead of picking a card first and delegating `Critical`, `Face-Up` (Sagat / Happy Chaos), `setTimeOption` (Noel / Ramlethal / Giovanna / Nagoriyuki), and `Before: Move up to N` to disconnected post-hoc heuristics, **enumerate distinct tactical variants as rows in the Strike Payoff Matrix $U$**, and enforce **strict antisymmetry ($U_{\text{opp}} = -U_{\text{ai}}$)**.

#### How to Architect It Properly
1. **Factored Strike Row Candidates ($\mathcal{A}_{\text{AI}}$):**
   - For each legal card/EX pair in hand, generate candidate rows `(card, isEX, spendCrit, spendSetTimeOption, faceUp, beforeMoveTarget)`:
     - Only expand `spendCrit = true` or `spendSetTimeOption = true` when affordable.
     - Only expand `faceUp = true` for fighters with `faceUpStatBonus` (Sagat, Happy Chaos holding *Steady Aim*).
     - Only expand distinct `beforeMoveTarget` values when `Before:` movement is optional (`up to N` or `Advance or Retreat`).
   - Apply **Strict Row Dominance Pruning** (`docs/exceed-ai-layer2-strike-resolver.md` §2.2): any variant that is dominated across all legal opponent columns is pruned in microseconds before CFR+ runs, keeping the active matrix tiny ($4 \times 8$ to $10 \times 12$).
2. **Strictly Antisymmetric Win-Probability-Anchored Payoff ($U_{ij} \in [-1, +1]$):**
   - Define a single state potential function $\Phi(s)$ calibrated in **effective life-equivalents** (where 1 Force/card, 1 Gauge, Advantage, corner pin, and active Eddie/Continuous Boosts have state-dependent shadow prices), and map the post-strike state $s'_{ij}$ to zero-sum equity:
     $$U_{ij} = \tanh\!\left(\frac{\Phi_{\text{AI}}(s'_{ij}) - \Phi_{\text{Opp}}(s'_{ij})}{S(\text{life}_{\text{AI}}, \text{life}_{\text{Opp}})}\right)$$
     with terminal states anchored at $\pm 1.0$.
   - Because $U_{\text{opp}}(i, j) = -U_{ij}$ is strictly zero-sum, **Water-Filling Availability-Capped CFR+ / Sampled-Type Harsanyi CFR+** (`docs/exceed-ai-layer2-strike-resolver.md` §2.2) is mathematically guaranteed to converge to the exact Nash Equilibrium in 50–150 iterations (`< 0.3 ms`).
3. **Why Outcomes Improve Immediately:**
   - **Fixes Sagat (`chooseFaceUp`), Noel (`12.5%`), Sol (`12.5%`), and Ramlethal:** The solver sees inside the matrix that `(Low Tiger Shot, Face-Up)` at Range 6–8 dominates `(Low Tiger Shot, Face-Down)`, and that Noel paying her `setTimeOption` (`Drive`) flips specific opponent Normal columns from losses to stuns.

---

### Core Choice 3: Replace Static 3-Ply Table Lookup (`buildPlanContext`) with In-Browser Single-Observer IS-MCTS + Layer 2 Rollout Value

#### The Paradigm Shift
Replace `buildPlanContext` + `planThreeTurns` (which precomputes a static root-hand Max-Min table indexed only by `dist`) with **Single-Observer Information-Set Monte Carlo Tree Search (SO-ISMCTS)** running directly in JavaScript/TypeScript on top of the **already-built `src/ai/layer1` belief engine** and **Layer 2 Water-Filling CFR+ strike evaluation**.

#### Why This Directly Fixes the Empirical Failure Modes in `fighter_rating.md`
1. **True Card-Zone Tracking Across Plies (Fixes Bricked-Hand Cycling & Combo Setup):**
   - In IS-MCTS, each iteration $k \in \{1, \dots, N_{\text{sims}}\}$ samples a concrete determinization $d_k = (\text{OppHand}_k, \text{OppDeck}_k, \text{MyDeckOrder}_k)$ from `src/ai/layer1` in **`6 µs`**.
   - As the simulation steps through Ply 1 (`Prepare`, `Change Cards`, `Boost: Stylish`, `Action: Bison/Bang`) $\rightarrow$ Ply 2 $\rightarrow$ Ply 3, **real card keys move from `MyDeckOrder_k` into `MyHand`!**
   - At Ply 3, the AI evaluates the Strike using the **actual post-draw, post-boost, post-move hand and 1D board coordinates `(myPos, oppPos, eddiePos)`**, not a static root-hand table!
2. **Nash Strike Value Instead of Pessimistic Max-Min in Neutral (Fixes Mix-Up Fighters):**
   - Whenever a search node evaluates a `Strike` action (or reaches a leaf state), instead of computing pessimistic pure Max-Min ($\max_i \min_j U_{ij}$), it evaluates the **Availability-Capped Water-Filling CFR+ game value $V^*_{\text{Strike}}$** (or the exact response against the sampled determinization's best response during tree traversal).
   - Consequently, mix-up and fast-pressure kits (**Chipp `14.3%`, Millia `25.0%`, Noel `12.5%`, C. Viper `25.0%`, Baiken `14.3%`**) accurately recognize when their simultaneous 50/50 mix-up holds positive expected value (`+High Ground`), cashing in with Strikes instead of passively stalling!
3. **Exact 1D Spatial & Token Coordinates (Fixes Zato-1, Vega, Cammy, Sol, Anji):**
   - Because tree nodes preserve full `(myPos, oppPos, eddiePos, activeBoosts, knownDeckTop)` state rather than collapsing the board into a scalar `dist`, the search natively discovers:
     - **Zato-1 (`37.5%` W/R):** Ply 1 action/strike plants `eddiePos` behind the opponent $\rightarrow$ Ply 3 Special attacks from `eddiePos` become inescapable.
     - **Vega (`25.0%` W/R):** Moving to space `0` or `8` activates his edge passive for Ply 3 Specials/Ultras.
     - **Anji (`0.0%` W/R):** Setting up `knownDeckTop` or Guard-boosts on Ply 1 directly unlocks high-GRD counter strikes on Ply 2/3.

---

### Core Choice 4: Wire `src/ai/layer1` Directly into the Browser Runtime Now (Stop Waiting on a 41-Fighter Rust Rewrite)

#### The Paradigm Shift
Look at the Three-Runtime split in Flaw 6:
- `src/ai/layer1` (`belief-engine.ts`, `card-ledger.ts`, `soft-tell-updater.ts`, `fisher-dp-sampler.ts`) is **already written, debugged, and passing 100% of unit tests in TypeScript**, running at **`6.1 µs` per rejection-free sample** in V8.
- Meanwhile, `game/ai.js` still uses its own inferior `unseenPoolForOpponent` + `sampleOpponentHand` + `handLikelihood` (`game/ai.js:18–195`), which lacks Fisher Noncentral Hypergeometric marginal compilation ($P(c \in H_{\text{opp}})$ and $P(\text{EX}(c) \subseteq H_{\text{opp}})$) and lacks hard reveal exclusions (`Parry`, `Reading`, `Intimidate`, `Shadaloo Intelligence`).
- **Core Architectural Decision:** Compile/bundle `src/ai/layer1` (along with TypeScript implementations of Layer 2 Water-Filling CFR+ and Layer 3 IS-PUCT) directly into the browser bundle so `game/ai.js` and `Modern` mode immediately use exact Fisher DP beliefs and water-filling CFR+ across all 41 fighters **today**, using the JS/TS forward model. Rust/WASM (`native/src/lib.rs`) should only be used as an optional SIMD accelerator for the numeric matrix/CFR+ hot loop, **never** as a duplicate 41-fighter rules engine.

---

### Core Choice 5: Replace Uniform $\epsilon$-Random Blunders with Bounded-Rationality Difficulty Scaling (Quantal Response + Belief/Horizon Attenuation)

#### The Paradigm Shift
Eliminate `if (rng() < randomness) return pickRandomLegalChoice()` from every function in `game/ai.js`. Replace it with a three-axis **Bounded Rationality** model that makes lower difficulties play like human beginners and intermediates:

| Difficulty Axis | **Student** (Beginner) | **Warrior** (Intermediate) | **Champion** (Master) |
| :--- | :--- | :--- | :--- |
| **1. Search Horizon & Rollout Budget** | **1-Ply Myopic** (evaluates immediate turn only; no multi-turn Cancel/Setup lookahead) | **2-Ply Tactical** (evaluates my action + opponent's immediate response; 150 rollouts) | **Full 3–4 Ply IS-MCTS** (full setup/counter-setup lookahead; 800+ rollouts) |
| **2. Belief Sophistication (Layer 1)** | **Flat Uniform Prior** (does not count opponent discard/gauge or infer hand ranges from movement tells) | **Public Card Counting Only** (tracks discard/gauge conservation, but ignores behavioral soft-tells $\beta = 0$) | **Full Bayesian Fisher DP** (exact card conservation + movement/boost/prepare soft-tells + RNR adaptation) |
| **3. Action Selection Temperature ($\tau$-Softmax / Quantal Response Equilibrium)** | **Softmax $\tau = 0.35$** over action Q-values (frequently picks 2nd- or 3rd-best plausible moves, **never** 0-probability suicidal blunders like whiffing an Ultra at Range 6) | **Softmax $\tau = 0.12$** over action Q-values (occasionally picks near-tied suboptimal lines) | **Exact Nash Mix (Strikes) / Greedy $\arg\max Q$ (Neutral)** ($\tau \to 0$) |

#### Why Outcomes Improve Immediately
- **Zero Suicidal Immersion-Breakers:** Because a Range-1 Ultra at Range 6 has $Q \ll -2.0$, under Softmax $\exp(Q / \tau)$ its selection probability is `< 0.01%` even at `Student` ($\tau = 0.35$). Instead, `Student` makes natural human-beginner mistakes: choosing a slightly predictable `Assault` instead of `Cross`, forgetting that both opponent `Focus` copies are already in the discard pile, or failing to spot a 2-turn Cancel setup.
- **Monotonic, Tunable Win-Rate Separation:** Horizon depth + Softmax temperature $\tau$ produces a smooth, predictable Elo ladder (`Champion > Warrior > Student` across *all* 41 fighters, including multi-prompt kits).

---

## Part III: Side-by-Side Architectural Comparison

| Architectural Dimension | Current Core (`game/ai.js` Classic JS) | Proposed Core Choice | Impact on Win Rate, Code Size, & Maintainability |
| :--- | :--- | :--- | :--- |
| **Rules & Combat Evaluation** | **Regex Shadow Simulator** (`evalMatchupDetail` + `planApplyMyAction` scraping English strings `card.text` / `card.boostText`). | **Headless Cloned Engine Forward Model** (`Engine.cloneForSearch` + deterministic breakpoint micro-policy stepping real `cards.js` hooks). | **Eliminates 100% of simulator/regex drift**; deletes ~2,500 lines of duplicate regex logic; fixes custom hook kits (Anji, Noel, Sol, Zato-1, C. Viper). |
| **Neutral Search State Representation** | **Static Root-Hand Lookup Table** (`buildPlanContext` indexed only by `dist`, `st.hand` as a float, `eddiePos` omitted, corner coords lost). | **In-Browser SO-ISMCTS with Real Zone & 1D Coordinate Transitions** (`(myPos, oppPos, eddiePos, handKeys, deckKeys)`). | **Fixes Quadrant I & III setup kits:** drawn cards actually unbrick Ply-3 strikes; Zato Eddie setups, Vega edge bonuses, and corner pins are seen across turns. |
| **Neutral Strike Valuation** | **Pessimistic Pure Max-Min** ($\max_i \min_j U_{ij}$ — assumes opponent sees our card face-up). | **Simultaneous Water-Filling CFR+ Game Value** ($\max_\sigma \min_{\tau \in \mathcal{Q}(w)} \sigma^T U \tau$). | **Stops undervaluing mix-up Strikes in neutral**; directly fixes low initiation rates for Chipp (`14.3%`), Millia (`25.0%`), Noel (`12.5%`), and C. Viper (`25.0%`). |
| **Mid-Strike & Set-Time Choices** | **Disconnected 4-Stage Pipeline** (card chosen first, then `chooseFaceUp`, `shouldPaySetTimeOption`, and `resolveAIStrikeRequest` run greedily in isolation). | **Factored Macro-Action Rows in Strike Matrix + Shared Breakpoint Policy** (`(Card, Crit, SetOption, FaceUp, BeforeMove)`). | **Joint optimization of card + modifiers:** fixes Sagat/Happy Chaos face-up inversion, Noel/Ramlethal set-time options, and optional Force-for-POW / Armor thresholds. |
| **Payoff & Equilibrium Math** | **General-Sum Regret Matching** ($A + B \neq 0$) over uncalibrated additive damage + heuristic constants. | **Strictly Zero-Sum Win-Probability Equity** ($U_{ij} = \tanh(\Delta \Phi / S) \in [-1, +1]$, $B = -A$). | **Guaranteed Nash convergence**; prevents weight-soup attractors (like infinite boost-stacking or passive deck-outs). |
| **Opponent Hand Belief Engine** | **Ad-hoc Uniform Sampler + Heuristic Multiplier** (`sampleOpponentHand` + `handLikelihood` in `game/ai.js`); `src/ai/layer1` sits unused. | **Direct Integration of `src/ai/layer1` Fisher Noncentral Hypergeometric DP** into live browser AI (`6 µs`/sample in V8). | **Exact card counting, hard reveal exclusions, and exact EX-pair capacity caps $w_j$** active in every browser match immediately. |
| **Difficulty Tiers** | **Uniform $\epsilon$-Random Blunders** (`20%` / `40%` chance of random legal click at *every* prompt). | **Bounded Rationality (QRE Softmax $\tau$ + Search Horizon + Belief Flattening)**. | **Human-like intermediate/beginner play** without compound multi-prompt self-destruction or absurd out-of-range Ultra whiffs. |

---

## Part IV: Recommended Execution Roadmap (When Code Changes Are Authorized)

Rather than continuing to add character-specific patches and regex clauses to the 6,391-line `game/ai.js`—or waiting on a massive 41-fighter Rust rules rewrite—the highest-leverage path forward is a **4-step architectural pivot inside the existing JS/TS runtime**:

1. **Step 1 — Wire `src/ai/layer1` + Strictly Zero-Sum Availability-Capped Water-Filling CFR+ into Live Strike Selection (`chooseStrikeSelection`):**
   - Replace `sampleOpponentHand` + general-sum `solveMixedStrategy(A, B)` with `src/ai/layer1`'s exact Fisher DP marginals ($w_j$) and the zero-sum $O(M \log M)$ Water-Filling CFR+ solver (`solve_availability_capped_cfr_plus`).
   - Expand `Face-Up` and `setTimeOption` as factored row variants inside the payoff matrix so `chooseStrikeSelection` optimizes card + modifier jointly.
2. **Step 2 — Fix the Neutral Planner's Pessimistic Max-Min & Missing 1D Coordinates (`exchangeDetail`):**
   - Pass real 1D coordinates `(myPos, oppPos, eddiePositions)` into `exchangeDetail` instead of fabricating `myPos = oppPublic.pos ± dist` with `eddiePositions = null`.
   - Replace the inner pure Max-Min loop ($\max_i \min_j$) in `exchangeDetail` with a fast 30-iteration Water-Filling CFR+ value (or optimistic/mixed blend) so the neutral planner values simultaneous mix-ups accurately.
3. **Step 3 — Replace the Regex Combat Shadow Simulator with Headless Engine Rollouts (`Engine.cloneForSearch`):**
   - Extract `SimulateStrikePreview`'s silent generator runner in `game/preview.js` into a shared, zero-allocation `Engine.simulateStrikeHeadless(state, myChoice, oppChoice, microPolicy)` used by **both** the UI Strike Preview and the CPU AI.
4. **Step 4 — Replace Uniform `randomness` with Softmax Temperature ($\tau$) & Horizon Scaling:**
   - Replace `if (rng() < randomness)` across all decision functions with QRE Softmax over scored candidates (`exp(score / tau)`) and belief/depth scaling for `Warrior` and `Student`.
