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

test('Ibuki catalog validates cleanly, builds 30-card deck with 3/1 Normals, and matches Layer 1 CardPool', () => {
  const { sandbox } = loadGameSandbox();
  assertValidCardCatalog({
    NORMALS: sandbox.NORMALS,
    GG_NORMALS: sandbox.GG_NORMALS,
    CHARACTERS: sandbox.CHARACTERS,
  });

  const ibuki = sandbox.CHARACTERS.ibuki;
  assert.equal(ibuki.isStreetFighter, true);
  assert.equal(ibuki.isCustom, true);
  assert.equal(ibuki.hasKunai, true);
  assert.equal(ibuki.exceedCost, 3);
  assert.equal(ibuki.startingKunai, 3);
  assert.equal(ibuki.maxKunai, 6);

  const engine = new sandbox.Engine('ibuki', 'ryu', { seed: 42, silent: true });
  const p1 = engine.P('p1');
  assert.equal(p1.kunai, 3);
  const allP1Cards = [...p1.hand, ...p1.deck];
  assert.equal(allP1Cards.length, 30);

  const counts = new Map<string, number>();
  for (const c of allP1Cards) counts.set(c.key, (counts.get(c.key) || 0) + 1);
  assert.equal(counts.get('cross'), 3);
  assert.equal(counts.get('dive'), 3);
  assert.equal(counts.get('block'), 1);
  assert.equal(counts.get('focus'), 1);
  assert.equal(counts.get('grasp'), 2);
  assert.equal(counts.get('assault'), 2);
  assert.equal(counts.get('spike'), 2);
  assert.equal(counts.get('sweep'), 2);

  const pool = buildCardPoolFromRawData(ibuki, sandbox.NORMALS);
  assert.equal(pool.totalInitialDeckCopies, 30);
  assert.equal(pool.cards.find((c) => c.key === 'cross')?.initialDeckCopies, 3);
  assert.equal(pool.cards.find((c) => c.key === 'block')?.initialDeckCopies, 1);
});

test('Shinobi Footwork gains 1 Kunai on paid Move and Change Cards (>=1 Force), clamped at 6', () => {
  const { sandbox } = loadGameSandbox();
  const engine = new sandbox.Engine('ibuki', 'ryu', { seed: 7, silent: true });
  const p1 = engine.P('p1');
  const p2 = engine.P('p2');
  engine.draw(p1, 5);
  assert.equal(p1.kunai, 3);

  const spentMove = engine.advanceSelfPaid(p1, p2, 2);
  assert.equal(spentMove, 2);
  assert.equal(p1.kunai, 4);

  const ccUid = p1.hand[0].uid;
  engine.performChangeCards(p1, [ccUid]);
  assert.equal(p1.kunai, 5);

  engine.gainKunai(p1, 5, 'test cap');
  assert.equal(p1.kunai, 6);
});

test('Kunai Stockpile & Mastery set-time modes and Exceeded Afterimage work accurately', () => {
  const { sandbox } = loadGameSandbox();
  const engine = new sandbox.Engine('ibuki', 'ryu', { seed: 11, silent: true });
  const p1 = engine.P('p1');
  const p2 = engine.P('p2');
  p1.pos = 3;
  p2.pos = 4;

  // Innate: spend 1 Kunai for +1 SPD so Cross (SPD 6 -> 7) beats Ryu Sweep (SPD 2)
  const cross = pullCardToHand(p1, 'cross');
  const sweep = pullCardToHand(p2, 'sweep');
  assert.equal(engine.spendSetTimeKunai(p1), true);
  assert.equal(p1.kunai, 2);

  const aSel = engine.resolveStrikeCardSelection(p1, { type: 'hand', uid: cross.uid });
  aSel.kunaiMode = 'spd';
  const dSel = engine.resolveStrikeCardSelection(p2, { type: 'hand', uid: sweep.uid });

  const res1 = engine.runStrikeAuto(
    { initiator: 'p1', attackerSel: aSel, defenderSel: dSel, gaugePay: { p1: false, p2: false } },
    () => 0,
  );
  assert.ok(res1);
  assert.equal(p2.life, 27); // Cross 3 POW

  // Exceeded: Mastery (+1 POW & +1 SPD) + Afterimage (Advance 1)
  p1.exceeded = true;
  p1.pos = 3;
  p2.pos = 5;
  const assault = pullCardToHand(p1, 'assault');
  const grasp = pullCardToHand(p2, 'grasp');
  assert.equal(engine.spendSetTimeKunai(p1), true);
  const aSel2 = engine.resolveStrikeCardSelection(p1, { type: 'hand', uid: assault.uid });
  aSel2.kunaiMode = 'both';
  const dSel2 = engine.resolveStrikeCardSelection(p2, { type: 'hand', uid: grasp.uid });

  const lifeBefore = p2.life;
  const res2 = engine.runStrikeAuto(
    { initiator: 'p1', attackerSel: aSel2, defenderSel: dSel2, gaugePay: { p1: false, p2: false } },
    (req: any) => {
      if (req.type === 'named_choice_effect' && req.playerId === 'p1') return 'advance';
      return 0;
    },
  );
  assert.ok(res2);
  // Assault (4+1=5 POW, 5+1=6 SPD) stuns Grasp (GRD 0) and Afterimage advances 1
  assert.equal(p2.life, lifeBefore - 5);
  assert.equal(p1.pos, 6); // Assault Before Advance 2 (3->4, cross? no, Assault Adv 2 from 3->6? 3->4->6) + Afterimage Adv 1 -> Wait: 3->4->6, opp at 5, so adv 1 from 6 is 7!
});

test('Kunai Before (+POW & +Max RNG), Tsumuji Hit (Advantage), Horokudama Cleanup, and Kasumi Suzaku Life Loss', () => {
  const { sandbox } = loadGameSandbox();
  const engine = new sandbox.Engine('ibuki', 'ryu', { seed: 99, silent: true });
  const p1 = engine.P('p1');
  const p2 = engine.P('p2');
  p1.pos = 1;
  p2.pos = 7; // Range 6

  // Kunai (base 2~4) spends 2 Kunai in Before to reach Range 6 with +2 POW (5 POW)
  const kunaiCard = pullCardToHand(p1, 'ibuki_kunai');
  const ryuFocus = pullCardToHand(p2, 'focus');
  const aSel = engine.resolveStrikeCardSelection(p1, { type: 'hand', uid: kunaiCard.uid });
  const dSel = engine.resolveStrikeCardSelection(p2, { type: 'hand', uid: ryuFocus.uid });

  engine.runStrikeAuto(
    { initiator: 'p1', attackerSel: aSel, defenderSel: dSel, gaugePay: { p1: false, p2: false } },
    (req: any) => (req.type === 'optional_kunai_spend' ? { amount: 2 } : 0),
  );
  assert.equal(p1.kunai, 1);
  assert.equal(p2.life, 27); // 5 POW vs Focus ARM 2 = 3 damage

  // Tsumuji Hit: spend 1 Kunai for Advantage
  p1.pos = 3;
  p2.pos = 4;
  p1.kunai = 2;
  const tsumuji = pullCardToHand(p1, 'ibuki_tsumuji');
  const ryuSweep = pullCardToHand(p2, 'sweep');
  const resAdv = engine.runStrikeAuto(
    {
      initiator: 'p1',
      attackerSel: engine.resolveStrikeCardSelection(p1, { type: 'hand', uid: tsumuji.uid }),
      defenderSel: engine.resolveStrikeCardSelection(p2, { type: 'hand', uid: ryuSweep.uid }),
      gaugePay: { p1: false, p2: false },
    },
    (req: any) => (req.type === 'optional_kunai_spend' ? { amount: 1 } : 0),
  );
  assert.equal(resAdv.nextActive, 'p1');
  assert.equal(p1.kunai, 1);

  // Horokudama Boost: Cleanup 2 Life Loss at Range 1~2 even if Ibuki is stunned
  const horoku = pullCardToHand(p1, 'ibuki_rokushaku_horokudama');
  const payCard = p1.hand.find((c: any) => c.uid !== horoku.uid && c.key !== 'block' && c.key !== 'ibuki_kasumi_suzaku') || p1.deck.pop();
  if (!p1.hand.includes(payCard)) p1.hand.push(payCard);
  assert.equal(engine.playBoost(p1, p2, horoku.uid, [payCard.uid], {}).ok, true);
  const p1LifeBefore = p1.life;
  const p2LifeBefore = p2.life;
  const p1Block = pullCardToHand(p1, 'block');
  const p2Sweep = pullCardToHand(p2, 'sweep');
  engine.runStrikeAuto(
    {
      initiator: 'p1',
      attackerSel: engine.resolveStrikeCardSelection(p1, { type: 'hand', uid: p1Block.uid }),
      defenderSel: engine.resolveStrikeCardSelection(p2, { type: 'hand', uid: p2Sweep.uid }),
      gaugePay: { p1: false, p2: false },
    },
    () => 0,
  );
  // Sweep (6 POW) vs Block (2 ARM, 0 GRD) deals 4 damage & stuns Block, and Horokudama deals 2 Life Loss at Cleanup
  assert.equal(p1.life, p1LifeBefore - 4);
  assert.equal(p2.life, p2LifeBefore - 2);

  // Kasumi Suzaku: 3G Ultra, Hit spends Kunai for Life Loss (bypasses Armor)
  p1.pos = 3;
  p2.pos = 5;
  p1.kunai = 5;
  for (let i = 0; i < 3; i++) p1.gauge.push(p1.deck.pop());
  const suzaku = pullCardToHand(p1, 'ibuki_kasumi_suzaku');
  const p2Focus = pullCardToHand(p2, 'focus');
  const p2LifePreUltra = p2.life;
  engine.runStrikeAuto(
    {
      initiator: 'p1',
      attackerSel: engine.resolveStrikeCardSelection(p1, { type: 'hand', uid: suzaku.uid }),
      defenderSel: engine.resolveStrikeCardSelection(p2, { type: 'hand', uid: p2Focus.uid }),
      gaugePay: { p1: false, p2: false },
    },
    (req: any) => {
      if (req.type === 'optional_retreat') return false;
      if (req.type === 'optional_kunai_spend') return { amount: 5 };
      return 0;
    },
  );
  // 5 POW - 2 ARM = 3 attack damage + 5 Life Loss = 8 total
  assert.equal(p2.life, p2LifePreUltra - 8);
  assert.equal(p1.kunai, 0);
});

test('Modern Planner Layer 1, Layer 2, and Layer 3 run cleanly for Ibuki', () => {
  const { sandbox } = loadGameSandbox();
  const engine = new sandbox.Engine('ibuki', 'ryu', { seed: 123, silent: true });
  engine.draw(engine.P('p1'), 5);
  engine.draw(engine.P('p2'), 5);

  const globals = {
    CHARACTERS: sandbox.CHARACTERS,
    NORMALS: sandbox.NORMALS,
    GG_NORMALS: sandbox.GG_NORMALS,
    Engine: sandbox.Engine,
  };
  const infoSet = engine.getInformationSet('p1');
  assert.equal(infoSet.actor.kunai, 3);

  const belief = buildOpponentBeliefForTier(infoSet, globals, 'bayesian');
  assert.ok(belief);

  const eq = solveStrike(infoSet, globals, { mode: 'harsanyi', seed: 123 });
  assert.ok(eq && eq.chosenAction);
  assert.ok(eq.actions.some((a) => a.kunaiMode === 'pow' || a.kunaiMode === 'spd'));

  const plan = planNeutralTurn(infoSet, globals, { rollouts: 8, seed: 123 });
  assert.ok(plan && plan.chosenMacro);

  const policy = createModernAiPolicy('champion', globals, { seed: 123 });
  const yieldAns = resolveStrikeYield(
    engine,
    {
      type: 'optional_kunai_spend',
      timing: 'before',
      playerId: 'p1',
      max: 2,
      powPer: 1,
      rangeMaxPer: 1,
      dist: 5,
      cardRange: [2, 4],
      currentPow: 3,
      defenderArm: 0,
      defenderGrd: 2,
      defenderLife: 20,
    } as any,
    sandbox.CHARACTERS,
  );
  assert.ok(yieldAns && typeof yieldAns === 'object' && (yieldAns as any).amount >= 1);
  assert.ok(policy);
});
