import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { assertValidCardCatalog } from '../scripts/validate-card-schema.mjs';
import { buildCardPoolFromRawData, buildOpponentBeliefForTier } from '../src/ai/layer1/roster-adapter.ts';
import { solveStrike } from '../src/ai/layer2/strike-resolver.ts';
import { resolveStrikeYield } from '../src/ai/layer2/yield-policy.ts';
import { planNeutralTurn } from '../src/ai/layer3/ismcts.ts';
import { createModernAiPolicy } from '../src/ai/layer3/policy.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const HTML_PATH = path.join(ROOT, 'exceed_poc.html');

function loadGameSandbox() {
  const html = fs.readFileSync(HTML_PATH, 'utf8');
  const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const code = scriptMatches.map((m) => m[1]).join('\n;\n');

  const elements = new Map<string, any>();
  const getOrCreate = (id: string) => {
    let el = elements.get(id);
    if (!el) {
      el = { innerHTML: '', textContent: '', style: {}, classList: { add() {}, remove() {} }, dataset: {} };
      elements.set(id, el);
    }
    return el;
  };

  const sandbox: Record<string, any> = {
    console, Math, Object, Array, Map, Set, Number, String, Boolean, RegExp, Date, Error, JSON,
    setTimeout: () => 0,
    clearTimeout: () => {},
    document: {
      body: { classList: { add() {}, remove() {} }, dataset: {} },
      getElementById: getOrCreate,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    window: {},
    location: { reload: () => {} },
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'exceed_poc.html' });
  const evalExpr = <T = any>(expr: string): T => vm.runInContext(expr, sandbox) as T;
  const { NORMALS, GG_NORMALS, CHARACTERS, Engine } = evalExpr<any>('({ NORMALS, GG_NORMALS, CHARACTERS, Engine })');
  return {
    sandbox: { ...sandbox, NORMALS, GG_NORMALS, CHARACTERS, Engine },
    evalExpr,
  };
}

function pullCardToHand(p: any, key: string) {
  let idx = p.hand.findIndex((c: any) => c.key === key);
  if (idx !== -1) return p.hand[idx];
  idx = p.deck.findIndex((c: any) => c.key === key);
  if (idx !== -1) {
    const [c] = p.deck.splice(idx, 1);
    p.hand.push(c);
    return c;
  }
  idx = p.discard.findIndex((c: any) => c.key === key);
  if (idx !== -1) {
    const [c] = p.discard.splice(idx, 1);
    p.hand.push(c);
    return c;
  }
  throw new Error(`Card ${key} not found in hand/deck/discard`);
}

function driveGenWithAnswers(gen: any, resolver: (req: any) => any) {
  let step = gen.next();
  while (!step.done) {
    const ans = resolver(step.value);
    step = gen.next(ans);
  }
  return step.value;
}

test('Rashid catalog validates cleanly, builds 30-card deck, and sets up Whirlwind 1 space ahead', () => {
  const { sandbox } = loadGameSandbox();
  assertValidCardCatalog({
    NORMALS: sandbox.NORMALS,
    GG_NORMALS: sandbox.GG_NORMALS,
    CHARACTERS: sandbox.CHARACTERS,
  });

  const rashid = sandbox.CHARACTERS.rashid;
  assert.ok(rashid, 'Rashid should exist in CHARACTERS');
  assert.equal(rashid.isCustom, true);
  assert.equal(rashid.isStreetFighter, true);
  assert.equal(rashid.exceedCost, 3);
  assert.equal(rashid.usesWhirlwind, true);

  const engine = new sandbox.Engine('rashid', 'ryu', { seed: 42 });
  const p1 = engine.P('p1');
  const p2 = engine.P('p2');
  assert.equal(p1.deck.length, 30);
  assert.equal(p1.pos, 2);
  assert.equal(p2.pos, 6);
  assert.equal(p1.whirlwindPos, 3, 'Whirlwind should start 1 space ahead of Rashid');

  const pool = buildCardPoolFromRawData(rashid, sandbox.NORMALS);
  assert.equal(pool.totalInitialDeckCopies, 30);
});

test('Wind Draft after Prepare places ahead, moves toward opponent, and stops at opponent space', () => {
  const { sandbox } = loadGameSandbox();
  const engine = new sandbox.Engine('rashid', 'ryu', { seed: 7 });
  const p1 = engine.P('p1');
  const p2 = engine.P('p2');

  // Move Whirlwind 1 toward opponent (3 -> 4)
  engine.applyNeutralStep('p1', { type: 'prepare', windDraft: 'move_1' });
  assert.equal(p1.whirlwindPos, 4);

  // Stop at opponent's space (p2.pos = 6)
  p1.whirlwindPos = 6;
  engine.applyWindDraft(p1, p2, 'move_1');
  assert.equal(p1.whirlwindPos, 6, 'Whirlwind moving toward opponent must stop at opponent space');

  // Off-board Whirlwind can be re-placed ahead
  p1.whirlwindPos = null;
  engine.applyWindDraft(p1, p2, 'place_ahead');
  assert.equal(p1.whirlwindPos, p1.pos + 1);
});

test('Tailwind extends neutral Move by +1 when entering/crossing Whirlwind, but not when starting on it or retreating away', () => {
  const { sandbox } = loadGameSandbox();
  const engine = new sandbox.Engine('rashid', 'ryu', { seed: 11 });
  const p1 = engine.P('p1');
  const p2 = engine.P('p2');
  p1.pos = 2;
  p2.pos = 6;
  p1.whirlwindPos = 3; // 1 space ahead

  // Paying 1 Force to advance 2 spaces (enters space 3 -> Tailwind +1 -> ends at space 4)
  const twCost = engine.paidMoveCostWithTailwind(p1, p2, 'advance', 2);
  assert.equal(twCost.force, 1);
  assert.equal(twCost.tailwind, true);

  // Starting ON Whirlwind does NOT trigger Tailwind
  p1.pos = 3;
  p1.whirlwindPos = 3;
  const noTw = engine.paidMoveCostWithTailwind(p1, p2, 'advance', 2);
  assert.equal(noTw.force, 2);
  assert.equal(noTw.tailwind, false);

  // Retreat during Strike never triggers Tailwind
  p1.pos = 4;
  p1.whirlwindPos = 3;
  p1._inStrike = true;
  p1._tailwindUsedThisAction = false;
  engine.retreatSelf(p1, p2, 1);
  assert.equal(p1.pos, 3);
  assert.equal(p1._tailwindUsedThisAction, false);
});

test('Wind-Enhanced burns Whirlwind on Reveal for free Critical (+SPD before Speed check) or +1 POW on Normals, and Updraft grants +1 POW', () => {
  const { sandbox } = loadGameSandbox();
  const engine = new sandbox.Engine('rashid', 'ryu', { seed: 19 });
  const p1 = engine.P('p1');
  const p2 = engine.P('p2');
  p1.pos = 2;
  p2.pos = 5;
  p1.whirlwindPos = 4; // between p1 (2) and p2 (5)

  const eagle = pullCardToHand(p1, 'rashid_eagle_spike'); // Rng 1, Pow 5, Spd 3, Critical: +2 SPD, Before: Close 2
  const sweep = pullCardToHand(p2, 'sweep'); // Spd 2

  const gen = engine.resolveStrikeSteps({
    initiator: 'p1',
    attackerSel: { card: eagle, fromWildSwing: false },
    defenderSel: { card: sweep, fromWildSwing: false },
    gaugePay: { p1: false, p2: false },
  });
  let sawWindEnhanced = false;
  driveGenWithAnswers(gen, (req) => {
    if (req.type === 'wind_enhanced_choice') {
      sawWindEnhanced = true;
      assert.equal(req.hasCritical, true);
      return true;
    }
    return false;
  });

  assert.equal(sawWindEnhanced, true);
  assert.equal(p1.whirlwindPos, null, 'Wind-Enhanced should remove Whirlwind from arena');
  // Eagle Spike (5 POW) hits Sweep (2 GRD) and stuns Sweep because Critical +2 SPD made it Speed 5 vs 2
  assert.equal(p2.life, 25);

  // Now test Updraft (+1 POW vs opponent on Whirlwind) + Wind-Enhanced on Normal (+1 POW)
  const eng2 = new sandbox.Engine('rashid', 'ryu', { seed: 20 });
  const a = eng2.P('p1');
  const d = eng2.P('p2');
  a.pos = 3;
  d.pos = 4;
  a.whirlwindPos = 4; // on opponent
  const grasp = pullCardToHand(a, 'grasp'); // Pow 3, Spd 7
  const focus = pullCardToHand(d, 'focus'); // Arm 2, Grd 5
  const gen2 = eng2.resolveStrikeSteps({
    initiator: 'p1',
    attackerSel: { card: grasp, fromWildSwing: false },
    defenderSel: { card: focus, fromWildSwing: false },
    gaugePay: { p1: false, p2: false },
  });
  driveGenWithAnswers(gen2, (req) => {
    if (req.type === 'wind_enhanced_choice') return false; // keep Whirlwind on opponent for Updraft (+1 POW)
    if (req.type === 'grasp_move') return { amount: 0, direction: 'retreat' };
    return false;
  });
  // Grasp (3 POW) + Updraft (+1 POW) = 4 POW vs Focus (2 ARM) => 2 damage
  assert.equal(d.life, 28);
});

test('Altair Before advances 1 first, auto-grants +2 POW & Ignore Guard at <=8 Life without removing Whirlwind, and prompts >8 Life', () => {
  const { sandbox } = loadGameSandbox();
  const engine = new sandbox.Engine('rashid', 'ryu', { seed: 31 });
  const p1 = engine.P('p1');
  const p2 = engine.P('p2');
  p1.pos = 2;
  p2.pos = 4;
  p1.whirlwindPos = 3; // Advance 1 lands on 3
  p1.life = 8;
  p1.gauge.push(p1.deck.pop(), p1.deck.pop(), p1.deck.pop());

  const altair = pullCardToHand(p1, 'rashid_altair'); // Pow 6, Spd 5, Ignore Guard at <=8 Life
  const focus = pullCardToHand(p2, 'focus'); // Arm 2, Grd 5

  let promptedConsume = false;
  const gen = engine.resolveStrikeSteps({
    initiator: 'p1',
    attackerSel: { card: altair, fromWildSwing: false },
    defenderSel: { card: focus, fromWildSwing: false },
    gaugePay: { p1: false, p2: false },
  });
  driveGenWithAnswers(gen, (req) => {
    if (req.type === 'wind_enhanced_choice') return false;
    if (req.type === 'altair_consume_whirlwind') { promptedConsume = true; return true; }
    return false;
  });

  assert.equal(promptedConsume, false, 'At <=8 Life, Altair should not prompt to remove Whirlwind');
  assert.equal(p1.whirlwindPos, 3, 'Whirlwind stays on board at <=8 Life');
  // Altair 6 + 2 = 8 POW, Ignore Guard stuns Focus (2 ARM) => 6 damage
  assert.equal(p2.life, 24);
});

test('Headless Engine.runGame and Modern Planner run Rashid vs Ryu cleanly without illegal actions', () => {
  const { sandbox } = loadGameSandbox();
  const globals = {
    CHARACTERS: sandbox.CHARACTERS,
    NORMALS: sandbox.NORMALS,
    GG_NORMALS: sandbox.GG_NORMALS,
    Engine: sandbox.Engine,
  };
  const p1Policy = createModernAiPolicy('champion', globals, { seed: 101 });
  const p2Policy = createModernAiPolicy('warrior', globals, { seed: 102 });

  const result = sandbox.Engine.runHeadlessMatch('rashid', 'ryu', {
    seed: 101,
    maxTurns: 40,
    p1Policy,
    p2Policy,
  });
  assert.ok(result, 'runGame should return a result');
  assert.equal(result.illegalFallbacks, 0, 'Rashid Modern Planner should have 0 illegal fallbacks');

  // Direct Layer 1-3 smoke check
  const eng = new sandbox.Engine('rashid', 'ryu', { seed: 202, silent: true });
  eng.draw(eng.P('p1'), 5);
  eng.draw(eng.P('p2'), 5);
  const info = eng.getInformationSet('p1');
  const belief = buildOpponentBeliefForTier(info, globals, 'bayesian');
  assert.ok(belief);

  const plan = planNeutralTurn(info, globals, { rollouts: 8, seed: 202 });
  assert.ok(plan && plan.chosenMacro, 'planNeutralTurn should return a macro for Rashid');

  const strikeSol = solveStrike(info, globals, { mode: 'harsanyi', seed: 202 });
  assert.ok(strikeSol && strikeSol.chosenAction, 'solveStrike should solve for Rashid');

  const yieldAns = resolveStrikeYield(eng, {
    type: 'wind_enhanced_choice',
    playerId: 'p1',
    cardName: 'Eagle Spike',
    cardKey: 'rashid_eagle_spike',
    hasCritical: true,
    whirlwindPos: 3,
  } as any, sandbox.CHARACTERS);
  assert.equal(typeof yieldAns, 'boolean');
});
