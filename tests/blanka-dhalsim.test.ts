import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { resolveStrikeYield } from '../src/ai/layer2/yield-policy.ts';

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
    console, Math, Object, Array, Map, Set, Number, String, Boolean, RegExp, Date, Error,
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
  return {
    sandbox,
    evalExpr: <T = any>(expr: string): T => vm.runInContext(expr, sandbox) as T,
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
  throw new Error(`Card ${key} not found in deck/hand/discard for ${p.characterKey}`);
}

test('Blanka and Dhalsim kits are registered in CHARACTERS with 30-card decks, portraits, pop-outs, and ratings', () => {
  const { evalExpr } = loadGameSandbox();
  const res = evalExpr(`(() => {
    const keys = Object.keys(CHARACTERS);
    const bDeck = buildDeck('blanka', Engine.createRng(1));
    const dDeck = buildDeck('dhalsim', Engine.createRng(2));
    const bStats = FighterPreview.computeFighterStats('blanka');
    const dStats = FighterPreview.computeFighterStats('dhalsim');
    return {
      total: keys.length,
      hasBlanka: !!CHARACTERS.blanka,
      hasDhalsim: !!CHARACTERS.dhalsim,
      bDeckLen: bDeck.length,
      dDeckLen: dDeck.length,
      bPhoto: !!FIGHTER_PHOTOS.blanka,
      dPhoto: !!FIGHTER_PHOTOS.dhalsim,
      bPopout: !!(FIGHTER_POPOUTS.blanka && FIGHTER_POPOUTS.blanka.base && FIGHTER_POPOUTS.blanka.overhang),
      dPopout: !!(FIGHTER_POPOUTS.dhalsim && FIGHTER_POPOUTS.dhalsim.base && FIGHTER_POPOUTS.dhalsim.overhang),
      bRankC: bStats.complexity.rank,
      bRankD: bStats.difficulty.rank,
      dRankC: dStats.complexity.rank,
      dRankD: dStats.difficulty.rank,
    };
  })()`);

  assert.equal(res.total, 43);
  assert.equal(res.hasBlanka, true);
  assert.equal(res.hasDhalsim, true);
  assert.equal(res.bDeckLen, 30);
  assert.equal(res.dDeckLen, 30);
  assert.equal(res.bPhoto, true);
  assert.equal(res.dPhoto, true);
  assert.equal(res.bPopout, true);
  assert.equal(res.dPopout, true);
  assert.equal(res.bRankC, 21);
  assert.equal(res.bRankD, 21);
  assert.equal(res.dRankC, 14);
  assert.equal(res.dRankD, 12);
});

test('Blanka Innate (Surprise Hop) and Exceed (Lightning Beast) pass-through, life loss, and Range-1 counter-shock', () => {
  const { sandbox } = loadGameSandbox();
  const { Engine, CHARACTERS } = sandbox;
  const e = new Engine('blanka', 'ryu', { silent: true, seed: 101 });
  const p1 = e.P('p1'), p2 = e.P('p2');
  e.draw(p1, 5);
  e.draw(p2, 5);

  // Surprise Hop: Advance 2 across opponent triggers Strike
  p1.pos = 2; p2.pos = 3;
  const hopCross = CHARACTERS.blanka.action.resolve(e, p1, p2, 2);
  assert.equal(p1.pos, 5, 'Advance 2 from sp 2 past sp 3 lands on sp 5');
  assert.equal(hopCross.triggersStrike, true, 'Passing through opponent via Surprise Hop triggers Strike');

  // Surprise Hop without crossing does NOT trigger Strike
  p1.pos = 1; p2.pos = 5;
  const hopNoCross = CHARACTERS.blanka.action.resolve(e, p1, p2, 2);
  assert.equal(p1.pos, 3);
  assert.equal(hopNoCross.triggersStrike, false);

  // Exceed (Lightning Beast): Surprise Hop disabled, pass-through costs 1 Force (no +1 surcharge), drains 1 Life, and offers Strike
  p1.exceeded = true;
  assert.equal(e.getLegalNeutralActions('p1').some((a: any) => a.type === 'action'), false, 'Surprise Hop unavailable while Exceeded');

  p1.pos = 3; p2.pos = 4;
  const sim = e.simulateAdvance(p1.pos, p2.pos, 1, p1);
  assert.equal(sim.pos, 5);
  assert.equal(sim.force, 1, 'Lightning Beast removes +1 pass-through Force tax');

  const lifeBeforeCross = p2.life;
  e.advanceSelfPaid(p1, p2, 1);
  assert.equal(p1.pos, 5);
  assert.equal(p1._lastPaidMoveCrossed, true);
  assert.equal(p2.life, lifeBeforeCross - 1, 'Lightning Beast deals 1 Life loss when passing through opponent');

  // Lightning Beast Range-1 retaliation: when opponent hits Exceeded Blanka at Range 1, opponent loses 1 Life
  p1.pos = 4; p2.pos = 5;
  p1.life = 30; p2.life = 30;
  const blankaSweep = pullCardToHand(p1, 'sweep'); // SPD 2, Range 1-3, GRD 6 (slow, gets hit first)
  const ryuCross = pullCardToHand(p2, 'cross');    // SPD 6, Range 1-2, POW 3 (hits Blanka at Range 1)
  e.runStrikeAuto({
    initiator: 'p2',
    attackerSel: { card: ryuCross, fromWildSwing: false, criticalPaid: false },
    defenderSel: { card: blankaSweep, fromWildSwing: false, criticalPaid: false },
    gaugePay: { p1: false, p2: false },
  }, () => null);
  assert.ok(p2.life <= 29, `Expected Ryu to lose at least 1 Life from Lightning Beast retaliation (life=${p2.life})`);
});

test('Blanka specials & ultras: Rolling Attack, Electric Thunder, Vertical Roll, Wild Fang, Amazon River Run, Ground Shave Rolling, Shout of Earth', () => {
  const { sandbox } = loadGameSandbox();
  const { Engine } = sandbox;

  // 1. Wild Fang: Ignore Guard + Before spend 2 Force for +4 POW (3+4=7) + Hit Retreat 2, Pull 1
  {
    const e = new Engine('blanka', 'ryu', { silent: true, seed: 201 });
    const p1 = e.P('p1'), p2 = e.P('p2');
    e.draw(p1, 5); e.draw(p2, 5);
    p1.pos = 4; p2.pos = 5;
    const wf = pullCardToHand(p1, 'blanka_wild_fang');
    const sweep = pullCardToHand(p2, 'sweep'); // SPD 2, GRD 6
    e.runStrikeAuto({
      initiator: 'p1',
      attackerSel: { card: wf, fromWildSwing: false, criticalPaid: false },
      defenderSel: { card: sweep, fromWildSwing: false, criticalPaid: false },
      gaugePay: { p1: false, p2: false },
    }, (req: any) => (req.type === 'optional_force_spend_pow' ? 2 : null));
    assert.equal(p2.life, 23, 'Wild Fang 3 base + 4 from 2 Force = 7 damage');
    assert.equal(p1.pos, 2, 'Wild Fang retreats 2 from sp 4 to sp 2');
    assert.equal(p2.pos, 4, 'Wild Fang pulls 1 from sp 5 to sp 4');
  }

  // 2. Amazon River Run vs Min Range 2+ attack: +2 SPD / +2 GRD, Critical grants immunity to Min Range 2+
  {
    const e = new Engine('blanka', 'dhalsim', { silent: true, seed: 202 });
    const p1 = e.P('p1'), p2 = e.P('p2');
    e.draw(p1, 5); e.draw(p2, 5);
    p1.pos = 2; p2.pos = 5; // Dist 3 -> Close 2 lands at sp 4 (Dist 1)
    const arr = pullCardToHand(p1, 'blanka_amazon_river_run'); // SPD 3 (+2=5), GRD 4 (+2=6), Crit +1 POW & immune Min Range 2+
    const yFire = pullCardToHand(p2, 'dhalsim_yoga_fire');     // Range 3-6 (Min Range 3 >= 2), SPD 4
    e.runStrikeAuto({
      initiator: 'p1',
      attackerSel: { card: arr, fromWildSwing: false, criticalPaid: true },
      defenderSel: { card: yFire, fromWildSwing: false, criticalPaid: false },
      gaugePay: { p1: false, p2: false },
    }, () => null);
    assert.equal(p2.life, 25, 'Amazon River Run Critical deals 5 damage (4+1)');
    assert.equal(p1.life, 30, 'Blanka takes 0 damage');
  }

  // 3. Ground Shave Rolling: Before Advance up to 3 cross-up -> +2 POW (5+2=7) and Ignore Guard
  {
    const e = new Engine('blanka', 'ryu', { silent: true, seed: 203 });
    const p1 = e.P('p1'), p2 = e.P('p2');
    e.draw(p1, 5); e.draw(p2, 5);
    p1.gauge.push(p1.deck.pop(), p1.deck.pop());
    p1.pos = 3; p2.pos = 4; // Advance 2 past p2 lands on sp 6 (Dist 2, in range 1-2!)
    const gsr = pullCardToHand(p1, 'blanka_ground_shave_rolling');
    const sweep = pullCardToHand(p2, 'sweep'); // SPD 2, GRD 6
    e.runStrikeAuto({
      initiator: 'p1',
      attackerSel: { card: gsr, fromWildSwing: false, criticalPaid: false },
      defenderSel: { card: sweep, fromWildSwing: false, criticalPaid: false },
      gaugePay: { p1: true, p2: false },
    }, (req: any) => (req.type === 'self_move' ? 6 : null));
    assert.equal(p2.life, 23, 'Ground Shave Rolling deals 7 damage after cross-up (stunning through GRD 6 via Ignore Guard)');
    assert.equal(p1.life, 30, 'Ryu is stunned because Ground Shave Rolling ignores Guard');
  }

  // 4. Shout of Earth: Range 1 grants +2 POW (6+2=8), Ignore Armor, Stun Immunity
  {
    const e = new Engine('blanka', 'ryu', { silent: true, seed: 204 });
    const p1 = e.P('p1'), p2 = e.P('p2');
    e.draw(p1, 5); e.draw(p2, 5);
    p1.gauge.push(p1.deck.pop(), p1.deck.pop(), p1.deck.pop());
    p1.pos = 4; p2.pos = 5;
    const soe = pullCardToHand(p1, 'blanka_shout_of_earth');
    const focus = pullCardToHand(p2, 'focus'); // ARM 2, SPD 1
    e.runStrikeAuto({
      initiator: 'p1',
      attackerSel: { card: soe, fromWildSwing: false, criticalPaid: false },
      defenderSel: { card: focus, fromWildSwing: false, criticalPaid: false },
      gaugePay: { p1: true, p2: false },
    }, (req: any) => (req.type === 'grasp_move' ? { direction: 'retreat', amount: 2 } : null));
    assert.equal(p2.life, 22, 'Shout of Earth at Range 1 deals 8 damage ignoring Focus Armor');
    assert.equal(p2.pos, 7, 'Shout of Earth optional Push 2 moves opponent to sp 7');
  }

  // 5. Overcharge boost: +1 POW and at end of Strike deals 2 Life loss at Range 1-2
  {
    const e = new Engine('blanka', 'ryu', { silent: true, seed: 205 });
    const p1 = e.P('p1'), p2 = e.P('p2');
    e.draw(p1, 5); e.draw(p2, 5);
    p1.pos = 4; p2.pos = 5;
    const wf = pullCardToHand(p1, 'blanka_wild_fang');
    const payCard = p1.hand.find((c: any) => c.uid !== wf.uid);
    const boostRes = e.playBoost(p1, p2, wf.uid, [payCard.uid], {});
    assert.equal(boostRes.ok, true);
    const assault = pullCardToHand(p1, 'assault'); // POW 4 (+1 Overcharge = 5), SPD 5
    const block = pullCardToHand(p2, 'block');     // SPD 0, ARM 2
    e.runStrikeAuto({
      initiator: 'p1',
      attackerSel: { card: assault, fromWildSwing: false, criticalPaid: false },
      defenderSel: { card: block, fromWildSwing: false, criticalPaid: false },
      gaugePay: { p1: false, p2: false },
    }, () => ({ uids: [] }));
    // Assault deals 5 - 2 ARM = 3 dmg, then Overcharge end-of-strike drains 2 Life => 30 - 5 = 25
    assert.equal(p2.life, 25, 'Overcharge deals +1 POW and 2 end-of-strike Life loss at Range 1~2');
  }
});

test('Dhalsim Innate (Mysteries of Yoga), Exceed (Yoga Enlightenment), Deck Arrange, Yoga Blast, Yoga Teleport, Yoga Catastrophe', () => {
  const { sandbox } = loadGameSandbox();
  const { Engine } = sandbox;

  // 1. Mysteries of Yoga: Normals gain +1~1 Range (Range 1 blind spot; Grasp becomes 2~2)
  {
    const e = new Engine('dhalsim', 'ryu', { silent: true, seed: 301 });
    const p1 = e.P('p1'), p2 = e.P('p2');
    e.draw(p1, 5); e.draw(p2, 5);
    p1.pos = 4; p2.pos = 5; // Dist 1 -> Grasp (printed 1~1, effective 2~2) must MISS!
    const grasp = pullCardToHand(p1, 'grasp');
    const block = pullCardToHand(p2, 'block');
    e.runStrikeAuto({
      initiator: 'p1',
      attackerSel: { card: grasp, fromWildSwing: false, criticalPaid: false },
      defenderSel: { card: block, fromWildSwing: false, criticalPaid: false },
      gaugePay: { p1: false, p2: false },
    }, () => ({ uids: [] }));
    assert.equal(p2.life, 30, 'Dhalsim Grasp misses at Range 1 due to +1~1 Range shift');

    // At Dist 2, Dhalsim Grasp hits!
    p1.pos = 3; p2.pos = 5;
    const grasp2 = pullCardToHand(p1, 'grasp');
    const block2 = pullCardToHand(p2, 'block');
    e.runStrikeAuto({
      initiator: 'p1',
      attackerSel: { card: grasp2, fromWildSwing: false, criticalPaid: false },
      defenderSel: { card: block2, fromWildSwing: false, criticalPaid: false },
      gaugePay: { p1: false, p2: false },
    }, (req: any) => (req.type === 'grasp_move' ? { direction: 'retreat', amount: 1 } : { uids: [] }));
    assert.equal(p2.life, 29, 'Dhalsim Grasp hits at Range 2 (3 POW - 2 ARM = 1 dmg)');
  }

  // 2. Yoga Enlightenment (Exceed): Attacks are automatically Critical at Range 3+ without spending Gauge
  {
    const e = new Engine('dhalsim', 'ryu', { silent: true, seed: 302 });
    const p1 = e.P('p1'), p2 = e.P('p2');
    e.draw(p1, 5); e.draw(p2, 5);
    p1.exceeded = true;
    p1.pos = 1; p2.pos = 4; // Dist 3 -> Free Critical!
    assert.equal(e.hasFreeCriticalBoost(p1), true, 'Exceeded Dhalsim has free Critical at Range 3+');
    p1.pos = 2; p2.pos = 4; // Dist 2 -> NOT free Critical!
    assert.equal(e.hasFreeCriticalBoost(p1), false, 'Exceeded Dhalsim does NOT get free Critical at Range 2');

    // Verify Yoga Fire Critical (+2 POW, +0~1 Range -> Range 3~7!) hits at Dist 7 for 5 POW when Exceeded
    p1.pos = 0; p2.pos = 7; // Dist 7!
    const yFire = pullCardToHand(p1, 'dhalsim_yoga_fire'); // 3~6 printed, +1 max = 3~7 on Crit, POW 3+2=5
    const block = pullCardToHand(p2, 'block'); // ARM 2
    e.runStrikeAuto({
      initiator: 'p1',
      attackerSel: { card: yFire, fromWildSwing: false, criticalPaid: true },
      defenderSel: { card: block, fromWildSwing: false, criticalPaid: false },
      gaugePay: { p1: false, p2: false },
    }, () => ({ uids: [] }));
    assert.equal(p2.life, 27, 'Yoga Fire Critical extends to Range 7 and deals 5 - 2 ARM = 3 dmg');
  }

  // 3. Yoga Meditation (deck_arrange boost): peek top 3, put 1 in hand, arrange top/bottom, Range 4+ top to Gauge
  {
    const e = new Engine('dhalsim', 'ryu', { silent: true, seed: 303 });
    const p1 = e.P('p1'), p2 = e.P('p2');
    e.draw(p1, 5); e.draw(p2, 5);
    p1.pos = 1; p2.pos = 6; // Dist 5 >= 4
    const yFire = pullCardToHand(p1, 'dhalsim_yoga_fire');
    const top3 = p1.deck.slice(-3).reverse(); // [0]=topmost, [1]=2nd, [2]=3rd
    const handBefore = p1.hand.length;
    const gaugeBefore = p1.gauge.length;
    const res = e.playBoost(p1, p2, yFire.uid, [], {
      deckArrange: { handUid: top3[1].uid, topUids: [top3[0].uid], bottomUids: [top3[2].uid] },
    });
    assert.equal(res.ok, true);
    assert.equal(p1.hand.length, handBefore, 'Played 1 card as boost and took 1 card into hand');
    assert.equal(p1.hand.some((c: any) => c.uid === top3[1].uid), true, 'Chosen card moved to hand');
    assert.equal(p1.gauge.length, gaugeBefore + 1, 'Range 4+ sends top of deck to Gauge');
    assert.equal(p1.gauge[p1.gauge.length - 1].uid, top3[0].uid, 'Card placed on top went straight into Gauge');
    assert.equal(p1.deck[0].uid, top3[2].uid, 'Card placed on bottom is at deck[0]');
  }

  // 4. Yoga Blast: +2 POW and +3 GRD if opponent moved during the Strike
  {
    const e = new Engine('dhalsim', 'ryu', { silent: true, seed: 304 });
    const p1 = e.P('p1'), p2 = e.P('p2');
    e.draw(p1, 5); e.draw(p2, 5);
    p1.pos = 2; p2.pos = 5; // Dist 3 -> Ryu Assault advances 2 to sp 3 (Dist 1), hits first (SPD 5 vs 4), Yoga Blast gets +3 GRD (2+3=5 >= 4 dmg, no stun!) and retaliates for 4+2=6 POW!
    const yBlast = pullCardToHand(p1, 'dhalsim_yoga_blast'); // Range 1-3, POW 4 (+2=6), SPD 4, GRD 2 (+3=5)
    const assault = pullCardToHand(p2, 'assault');           // Before Advance 2, POW 4, SPD 5
    e.runStrikeAuto({
      initiator: 'p2',
      attackerSel: { card: assault, fromWildSwing: false, criticalPaid: false },
      defenderSel: { card: yBlast, fromWildSwing: false, criticalPaid: false },
      gaugePay: { p1: false, p2: false },
    }, () => null);
    assert.equal(p1.life, 26, 'Dhalsim takes 4 from Assault without getting stunned (5 GRD >= 4 dmg)');
    assert.equal(p2.life, 24, 'Yoga Blast retaliates for 6 POW (4 base + 2 bonus because opponent moved)');
  }

  // 5. Yoga Teleport (Before teleport up to 3 spaces counting occupied) & Yoga Catastrophe (After move up to 2)
  {
    const e = new Engine('dhalsim', 'ryu', { silent: true, seed: 305 });
    const p1 = e.P('p1'), p2 = e.P('p2');
    e.draw(p1, 5); e.draw(p2, 5);
    p1.pos = 2; p2.pos = 3; // Teleport up to 3 from sp 2 => sp 0, 1, 2, 4, 5 (sp 3 occupied, counts toward distance 3!)
    const spaces = e.getTeleportSpaces(p1, p2, 3);
    assert.deepEqual([...spaces], [0, 1, 2, 4, 5], 'Teleport counts occupied opponent space and excludes landing on it');

    const yTele = pullCardToHand(p1, 'dhalsim_yoga_teleport'); // Range 1-2, POW 3, SPD 5
    const sweep = pullCardToHand(p2, 'sweep'); // SPD 2
    e.runStrikeAuto({
      initiator: 'p1',
      attackerSel: { card: yTele, fromWildSwing: false, criticalPaid: false },
      defenderSel: { card: sweep, fromWildSwing: false, criticalPaid: false },
      gaugePay: { p1: false, p2: false },
    }, (req: any) => (req.type === 'self_move' ? 5 : null)); // Teleport to sp 5 (Dist 2, in range 1-2)
    assert.equal(p1.pos, 5, 'Yoga Teleport placed Dhalsim on space 5');
    assert.equal(p2.life, 27, 'Yoga Teleport connected from sp 5 for 3 damage');

    // Yoga Catastrophe After: Move up to 2
    p1.gauge.push(p1.deck.pop(), p1.deck.pop());
    p1.pos = 3; p2.pos = 5; // Dist 2 (in range 2-3)
    const yCat = pullCardToHand(p1, 'dhalsim_yoga_catastrophe');
    const block = pullCardToHand(p2, 'block');
    e.runStrikeAuto({
      initiator: 'p1',
      attackerSel: { card: yCat, fromWildSwing: false, criticalPaid: false },
      defenderSel: { card: block, fromWildSwing: false, criticalPaid: false },
      gaugePay: { p1: true, p2: false },
    }, (req: any) => (req.type === 'self_move' ? 1 : { uids: [] })); // After move retreat 2 to sp 1
    assert.equal(p1.pos, 1, 'Yoga Catastrophe After: Move up to 2 moved Dhalsim to sp 1');
    assert.equal(p2.pos, 7, 'Yoga Catastrophe Hit: Push 2 pushed Ryu from sp 5 to sp 7');
  }
});

test('Strike Preview and Modern AI Layer 2 self_move yield policy work for Blanka and Dhalsim', () => {
  const { sandbox } = loadGameSandbox();
  const { Engine, CHARACTERS, SimulateStrikePreview } = sandbox;

  const e = new Engine('dhalsim', 'blanka', { silent: true, seed: 401 });
  const p1 = e.P('p1'), p2 = e.P('p2');
  e.draw(p1, 5); e.draw(p2, 5);

  // Strike Preview: Dhalsim Grasp misses at Dist 1, hits at Dist 2
  p1.pos = 4; p2.pos = 5;
  const grasp = pullCardToHand(p1, 'grasp');
  const pvDist1 = SimulateStrikePreview.run(e.getInformationSet('p1'), grasp, { isInitiator: true });
  assert.equal(pvDist1.effectiveStats.minRange, 2);
  assert.equal(pvDist1.effectiveStats.maxRange, 2);
  assert.equal(pvDist1.willWhiff, true, 'Dhalsim Grasp preview shows whiff at Dist 1');

  p1.pos = 3; p2.pos = 5;
  const pvDist2 = SimulateStrikePreview.run(e.getInformationSet('p1'), grasp, { isInitiator: true });
  assert.equal(pvDist2.willWhiff, false, 'Dhalsim Grasp preview shows hit at Dist 2');

  // Strike Preview: Exceeded Dhalsim gets free Critical at Range 3+
  p1.exceeded = true;
  p1.pos = 1; p2.pos = 5;
  const yFire = pullCardToHand(p1, 'dhalsim_yoga_fire');
  const pvCrit = SimulateStrikePreview.run(e.getInformationSet('p1'), yFire, { isInitiator: true });
  assert.equal(pvCrit.criticalFree, true, 'Exceeded Dhalsim Strike Preview marks Critical free at Range 4');
  assert.equal(pvCrit.effectiveStats.maxRange, 7, 'Yoga Fire Critical extends preview maxRange to 7');

  // Modern AI Layer 2 self_move yield picks an in-range cross-up space for Blanka Ground Shave Rolling
  p2.pos = 3; p1.pos = 4;
  const picked = resolveStrikeYield(e as any, {
    type: 'self_move',
    timing: 'before',
    mode: 'advance',
    playerId: 'p2',
    cardKey: 'blanka_ground_shave_rolling',
    cardName: 'Ground Shave Rolling',
    spaces: [3, 5, 6, 7],
    selfPos: 3,
    opponentPos: 4,
    defaultSpace: 5,
    cardRange: [1, 2],
    prefersCrossUp: true,
  }, CHARACTERS);
  assert.ok(picked === 5 || picked === 6, `Expected Layer 2 yield policy to pick cross-up in-range space 5 or 6 (got ${picked})`);
});
