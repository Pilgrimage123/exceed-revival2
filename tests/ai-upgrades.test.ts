import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const HTML_PATH = path.join(ROOT, 'exceed_poc.html');

function createDomStub() {
  const elements = new Map<string, { innerHTML: string; textContent: string; style: Record<string, string>; classList: { add: () => void; remove: () => void } }>();
  const getOrCreate = (id: string) => {
    let el = elements.get(id);
    if (!el) {
      el = {
        innerHTML: '',
        textContent: '',
        style: {},
        classList: { add: () => {}, remove: () => {} },
      };
      elements.set(id, el);
    }
    return el;
  };
  return {
    document: {
      getElementById: (id: string) => getOrCreate(id),
      querySelector: () => null,
      querySelectorAll: () => [],
    },
  };
}

function loadGameSandbox() {
  const html = fs.readFileSync(HTML_PATH, 'utf8');
  const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const code = scriptMatches.map((m) => m[1]).join('\n;\n');
  const dom = createDomStub();
  const sandbox: Record<string, unknown> = {
    console,
    Math,
    Object,
    Array,
    Map,
    Set,
    Number,
    String,
    Boolean,
    RegExp,
    Date,
    Error,
    setTimeout: () => 0,
    clearTimeout: () => {},
    document: dom.document,
    window: {},
    location: { reload: () => {} },
    alert: () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'exceed_poc.html' });
  const evalExpr = <T = unknown>(expr: string): T =>
    vm.runInContext(expr, sandbox) as T;
  return { sandbox, evalExpr };
}

test('knownHandKeys tracks partial revealed hand accurately across zone exits and feeds Belief Engine & naming', () => {
  const { evalExpr } = loadGameSandbox();
  const res = evalExpr<{
    initialKnown: string[];
    afterPlay: string[];
    afterDiscard: string[];
    afterDrawStillKnown: string[];
    sampledContainsRemaining: boolean;
    namedSnipedKey: string;
    zeroCopySkipped: boolean;
  }>(`(() => {
    const e = new Engine('ryu', 'ken');
    const p2 = e.P('p2');
    const c1 = cardByKey('ken', 'grasp');
    const c2 = cardByKey('ken', 'sweep');
    const c3 = cardByKey('ken', 'shoryuken_ken');
    c1.uid = 'k1'; c2.uid = 'k2'; c3.uid = 'k3';
    p2.hand = [c1, c2, c3];
    e.recordHandReveal(p2);
    const initialKnown = [...publicInfoOf(p2).knownHandKeys];

    // Play shoryuken_ken as a Strike -> removed from knownHandKeys
    e.resolveStrikeCardSelection(p2, { type: 'hand', uid: 'k3' });
    const afterPlay = [...publicInfoOf(p2).knownHandKeys];

    // Discard sweep -> removed from knownHandKeys
    e.discardFromHand(p2, 'k2');
    const afterDiscard = [...publicInfoOf(p2).knownHandKeys];

    // Drawing new unknown card keeps only grasp known
    e.draw(p2, 1);
    const pubNow = publicInfoOf(p2);
    const afterDrawStillKnown = [...pubNow.knownHandKeys];
    const sampled = sampleOpponentHand(pubNow, Math.random);
    const sampledContainsRemaining = sampled.some(c => c.key === 'grasp');

    // chooseNamedCardKey prioritizes known card still in hand when it's in the candidate pool
    const namedSnipedKey = chooseNamedCardKey({ oppPublic: pubNow, pool: ['sweep', 'grasp', 'spike'], rng: () => 0.1 });

    // chooseNamedCardKey skips cards with 0 unseen copies left when hand is unknown
    const p1b = new Engine('ryu', 'ken').P('p1');
    const sweeps = [...p1b.hand, ...p1b.deck].filter(c => c.key === 'sweep');
    for (const sc of sweeps) {
      p1b.hand = p1b.hand.filter(x => x.uid !== sc.uid);
      p1b.deck = p1b.deck.filter(x => x.uid !== sc.uid);
      p1b.discard.push(sc);
    }
    const pubZeroAfter = publicInfoOf(p1b);
    const zeroPick = chooseNamedCardKey({ oppPublic: pubZeroAfter, pool: ['sweep', 'cross'], rng: () => 0.1 });

    return {
      initialKnown,
      afterPlay,
      afterDiscard,
      afterDrawStillKnown,
      sampledContainsRemaining,
      namedSnipedKey,
      zeroCopySkipped: zeroPick === 'cross',
    };
  })()`);

  assert.equal(res.initialKnown.length, 3);
  assert.equal(res.afterPlay.includes('shoryuken_ken'), false);
  assert.equal(res.afterDiscard.includes('sweep'), false);
  assert.deepEqual(Array.from(res.afterDrawStillKnown), ['grasp']);
  assert.equal(res.sampledContainsRemaining, true);
  assert.equal(res.namedSnipedKey, 'grasp');
  assert.equal(res.zeroCopySkipped, true);
});

test('Face-up strike visibility lets AI defender deterministically counter Sagat / Steady Aim with zero-cost precision', () => {
  const { evalExpr } = loadGameSandbox();
  const res = evalExpr<{
    answerCount: number;
    baseSpd: number;
    faceUpSpd: number;
    exceededFaceUpPowDelta: number;
    gambitWasChosen: boolean;
  }>(`(() => {
    const e = new Engine('sagat', 'ryu');
    const sagat = e.P('p1'), ryu = e.P('p2');
    sagat.pos = 4; ryu.pos = 6; // dist 2
    const tk = cardByKey('sagat', 'tiger_knee');
    const oppStrike = { card: tk, faceUp: true, fromWildSwing: false, criticalPaid: false };
    const answers = buildOpponentAnswerSet(publicInfoOf(sagat), Math.random, 32, 12, oppStrike);

    sagat.exceeded = true;
    const answersExc = buildOpponentAnswerSet(publicInfoOf(sagat), Math.random, 32, 12, oppStrike);

    // Also test GameController.aiChooseDefense forwarding oppStrikeSel
    const g = new GameController('sagat', 'ryu', 'champion');
    g.confirmMulligan();
    g.human().pos = 4; g.ai().pos = 6;
    const aiResp = g.aiChooseDefense(g.ai(), g.human(), { card: Object.assign({}, tk), faceUp: true, fromWildSwing: false, criticalPaid: false });

    return {
      answerCount: answers.length,
      baseSpd: tk.spd,
      faceUpSpd: answers[0].card.spd,
      exceededFaceUpPowDelta: answersExc[0].card.pow - tk.pow,
      gambitWasChosen: Boolean(aiResp && aiResp.card),
    };
  })()`);

  assert.equal(res.answerCount, 1);
  assert.equal(res.faceUpSpd, res.baseSpd + 1);
  assert.equal(res.exceededFaceUpPowDelta, 1);
  assert.equal(res.gambitWasChosen, true);
});

test('S5 Overdrive curation preserves Continuous Boosts for Platinum, unique Specials for Bang, and high-value Specials for Hakumen', () => {
  const { evalExpr } = loadGameSandbox();
  const res = evalExpr<{
    platOdHasContinuous: boolean;
    platGaugeSparedCont: boolean;
    bangOdKeys: string[];
    hakumenOdKeys: string[];
  }>(`(() => {
    // Platinum (exceedCost 3): Continuous Boost must be curated into Overdrive ahead of Normals
    const ep = new Engine('platinum', 'ragna');
    const plat = ep.P('p1');
    const cCont = cardByKey('platinum', 'plat_mami_circular'); cCont.uid = 'p_cont';
    const cCont2 = cardByKey('platinum', 'plat_happy_magicka'); cCont2.uid = 'p_cont2';
    const cNorm1 = cardByKey('platinum', 'sweep'); cNorm1.uid = 'p_n1';
    const cNorm2 = cardByKey('platinum', 'assault'); cNorm2.uid = 'p_n2';
    plat.gauge = [cNorm1, cCont, cNorm2, cCont2];
    ep.doExceed(plat);
    const platOdHasContinuous = plat.overdrive.some(c => c.uid === 'p_cont') && plat.overdrive.some(c => c.uid === 'p_cont2');
    const platGaugeSparedCont = plat.gauge.some(c => c.uid === 'p_n1' || c.uid === 'p_n2');

    // Bang: discard_match puts discard-matching/unique specials into Overdrive
    const eb = new Engine('bang', 'ragna');
    const bang = eb.P('p1');
    const bSpecMatch = cardByKey('bang', 'bang_palm_thrust'); bSpecMatch.uid = 'b_sm';
    const bDiscCopy = cardByKey('bang', 'bang_palm_thrust'); bDiscCopy.uid = 'b_disc';
    const bNorm = cardByKey('bang', 'assault'); bNorm.uid = 'b_n';
    const bNorm2 = cardByKey('bang', 'sweep'); bNorm2.uid = 'b_n2';
    bang.discard.push(bDiscCopy);
    bang.gauge = [bNorm, bSpecMatch, bNorm2];
    eb.doExceed(bang);

    // Hakumen (exceedCost 8): value_mix puts high-value Specials/Ultras into Overdrive
    const eh = new Engine('hakumen', 'ragna');
    const haku = eh.P('p1');
    const hUltra = cardByKey('hakumen', 'haku_akumetsu'); hUltra.uid = 'h_u';
    const hSpec = cardByKey('hakumen', 'haku_zantetsu'); hSpec.uid = 'h_s';
    haku.gauge = [
      cardByKey('hakumen', 'grasp'), cardByKey('hakumen', 'cross'),
      cardByKey('hakumen', 'sweep'), cardByKey('hakumen', 'assault'),
      cardByKey('hakumen', 'dive'), cardByKey('hakumen', 'spike'),
      hUltra, hSpec,
    ];
    eh.doExceed(haku);

    return {
      platOdHasContinuous,
      platGaugeSparedCont,
      bangOdKeys: bang.overdrive.map(c => c.key),
      hakumenOdKeys: haku.overdrive.map(c => c.key),
    };
  })()`);

  assert.equal(res.platOdHasContinuous, true);
  assert.equal(res.platGaugeSparedCont, true);
  assert.equal(res.bangOdKeys.includes('bang_palm_thrust'), true);
  assert.equal(res.hakumenOdKeys.includes('haku_akumetsu') && res.hakumenOdKeys.includes('haku_zantetsu'), true);
});

test('Anji planner sync, Noel +1 SPD gauge spend, Baiken lowHandThreshold & post-move range gates work properly', () => {
  const { evalExpr } = loadGameSandbox();
  const res = evalExpr<{
    noelPaidSpd: boolean;
    baikenSuppressedDraw: boolean;
    baikenActsWhenLowHand: boolean;
    baikenNoBlindWhiff: boolean;
    anjiGuardTracked: boolean;
  }>(`(() => {
    // 1. Noel (< exceedCost) pays 1 Gauge for +1 SPD when defending against known faster SPD 4 Assault
    const en = new Engine('noel', 'ky');
    const noel = en.P('p1'), ky = en.P('p2');
    noel.pos = 3; ky.pos = 5; // dist 2
    noel.gauge = [cardByKey('noel', 'grasp')]; // 1 gauge (< exceedCost 4)
    ky.hand = [cardByKey('ky', 'cross'), cardByKey('ky', 'cross'), cardByKey('ky', 'cross')];
    en.recordHandReveal(ky);
    const noelFast = { uid: 'nf1', key: 'nf1', name: 'TestShot', type: 'special', range: [1, 3], pow: 5, spd: 5, arm: 0, grd: 0 };
    const noelDecision = shouldPaySetTimeOption({
      player: noel, oppPublic: publicInfoOf(ky), card: noelFast, isInitiator: true,
      boostMods: en.activeBoostMods(noel), rng: () => 0.1,
    });

    // 2. Baiken: lowHandThreshold (4) suppresses Prepare/ChangeCards when holding >= 4 cards
    const eb = new Engine('baiken', 'ryu');
    const baiken = eb.P('p1'), ryu = eb.P('p2');
    baiken.pos = 2; ryu.pos = 7; // dist 5
    baiken.hand = [cardByKey('baiken', 'sweep'), cardByKey('baiken', 'sweep'), cardByKey('baiken', 'grasp'), cardByKey('baiken', 'cross')];
    const ctx = buildPlanContext({
      mePublicFull: baiken, oppPublic: publicInfoOf(ryu), myBoostMods: eb.activeBoostMods(baiken), rng: () => 0.5,
    });
    const root = {
      myPos: baiken.pos, oppPos: ryu.pos, dist: 5, hand: baiken.hand.length, gauge: 0, exceeded: false,
      boostMods: eb.activeBoostMods(baiken), continuousCount: 0, myLife: 30, oppLife: 30,
      deckSize: 18, reshuffleUsed: false, astralState: null, advantage: false, myDmgDealt: 0, oppDmgDealt: 0,
      lowHandThreshold: CHARACTERS.baiken.lowHandThreshold || 0,
    };
    const candsFull = planCandidateActions(root, ctx, baiken, false, []);
    const baikenSuppressedDraw = !candsFull.some(a => a.type === 'prepare' || a.type === 'changecards');

    const baikenSmall = Object.assign({}, baiken, { hand: [cardByKey('baiken', 'tatami_gaeshi'), cardByKey('baiken', 'grasp')] });
    const scoreBaikenLow = scoreCharacterAction('baiken', {
      mePublicFull: baikenSmall, oppPublic: publicInfoOf(ryu), dist: 3, life: 30, maxLife: 30, oppLife: 30, oppMaxLife: 30,
      handCount: 2, inRangeCount: 0, boostMods: eb.activeBoostMods(baiken),
    });

    const closeOnlyDist6 = Object.assign({}, baiken, { pos: 1, hand: [cardByKey('baiken', 'grasp'), cardByKey('baiken', 'spike')] });
    const scoreBaikenWhiff = scoreCharacterAction('baiken', {
      mePublicFull: closeOnlyDist6, oppPublic: publicInfoOf(ryu), dist: 6, life: 30, maxLife: 30, oppLife: 30, oppMaxLife: 30,
      handCount: 2, inRangeCount: 0, boostMods: eb.activeBoostMods(baiken),
    });

    // 3. Anji Force setTimeForceCost tracked when +2 GRD flips stun against faster attacker
    const aDetail = evalMatchupDetail({
      myCard: { key: 'a1', type: 'normal', range: [1, 2], pow: 6, spd: 3, arm: 0, grd: 3 }, myPos: 4, myBoostMods: boostModsFromKeys([]),
      oppCard: { key: 'r1', type: 'normal', range: [1, 2], pow: 5, spd: 6, arm: 0, grd: 0 }, oppPos: 5, oppBoostMods: boostModsFromKeys([]),
      iInitiated: true, myExceeded: false, oppExceeded: false,
      myCharacterKey: 'anji', oppCharacterKey: 'ryu',
      myGaugeCount: 0, oppGaugeCount: 0, myForceAvailable: 4, mySetTimeForcePrice: 0.45,
    });

    return {
      noelPaidSpd: !!(noelDecision && noelDecision.pay),
      baikenSuppressedDraw,
      baikenActsWhenLowHand: scoreBaikenLow > 0,
      baikenNoBlindWhiff: scoreBaikenWhiff === -Infinity,
      anjiGuardTracked: aDetail.setTimeOptionRecommended && aDetail.setTimeForceCost === 1,
    };
  })()`);

  assert.equal(res.noelPaidSpd, true);
  assert.equal(res.baikenSuppressedDraw, true);
  assert.equal(res.baikenActsWhenLowHand, true);
  assert.equal(res.baikenNoBlindWhiff, true);
  assert.equal(res.anjiGuardTracked, true);
});

test('Evaluator captures stunGatedPayoff (Millia/Leo), corner payoff, Akuma mutual Critical, and Cammy wall-clamping', () => {
  const { evalExpr } = loadGameSandbox();
  const res = evalExpr<{
    milliaUnstunBonus: boolean;
    cornerBonusApplied: boolean;
    cammyOpenCrosses: boolean;
    cammyCornerBlocked: boolean;
    nonVegaPenalizesCorner: boolean;
    akumaMutualCritPow: boolean;
  }>(`(() => {
    const fast = { key: 't1', name: 'Fast', type: 'normal', range: [1, 2], pow: 4, spd: 6, arm: 0, grd: 0 };
    const slow = { key: 't2', name: 'Slow', type: 'normal', range: [1, 2], pow: 6, spd: 2, arm: 0, grd: 2 };
    const dGeneric = evalMatchupDetail({
      myCard: fast, myPos: 4, myBoostMods: boostModsFromKeys([]),
      oppCard: slow, oppPos: 5, oppBoostMods: boostModsFromKeys([]),
      iInitiated: true, myCharacterKey: 'ryu', oppCharacterKey: 'ken',
    });
    const dMillia = evalMatchupDetail({
      myCard: fast, myPos: 4, myBoostMods: boostModsFromKeys([]),
      oppCard: slow, oppPos: 5, oppBoostMods: boostModsFromKeys([]),
      iInitiated: true, myCharacterKey: 'millia', oppCharacterKey: 'ken',
    });

    // Corner payoff card ("edge of the arena")
    const cornerCard = { key: 'kc', name: 'Wall', type: 'special', range: [1, 1], pow: 4, spd: 5, arm: 0, grd: 0, text: 'Hit: Push 1. If your opponent is pushed into the edge of the arena, +2 POW.' };
    const dOpen = evalMatchupDetail({
      myCard: cornerCard, myPos: 4, myBoostMods: boostModsFromKeys([]),
      oppCard: slow, oppPos: 5, oppBoostMods: boostModsFromKeys([]),
      iInitiated: true, myCharacterKey: 'ryu', oppCharacterKey: 'ken',
    });
    const dWall = evalMatchupDetail({
      myCard: cornerCard, myPos: 7, myBoostMods: boostModsFromKeys([]),
      oppCard: slow, oppPos: 8, oppBoostMods: boostModsFromKeys([]),
      iInitiated: true, myCharacterKey: 'ryu', oppCharacterKey: 'ken',
    });

    // Cammy cross-up at corner wall
    const spiral = { key: 'sp', owner: 'cammy', name: 'Spiral', type: 'special', range: [1, 1], pow: 4, spd: 4, text: 'Before: Advance 2.' };
    const cammyOpenCrosses = cammyCrossesOpponent(spiral, 1, 4, 5);
    const cammyCornerBlocked = cammyCrossesOpponent(spiral, 1, 7, 8);

    // non-Vega bestMoveTarget steps OUT of corner (target 2) instead of staying cornered at pos 0 (dist 1)
    const universalHand = [{ key: 'u', type: 'normal', range: [1, 8], pow: 4, spd: 4 }];
    const mt = bestMoveTarget(universalHand, 1, boostModsFromKeys([]), 'ryu', 0, 1);

    // Akuma Exceed mutual critical grants +3 POW to my attack
    const dAkumaNoCrit = evalMatchupDetail({
      myCard: fast, myPos: 4, myBoostMods: boostModsFromKeys([]),
      oppCard: slow, oppPos: 5, oppBoostMods: boostModsFromKeys([]),
      iInitiated: true, myExceeded: true, myCharacterKey: 'akuma', oppCharacterKey: 'ryu',
      myGaugeCount: 0, _forceMyCritical: false,
    });
    const dAkumaCrit = evalMatchupDetail({
      myCard: fast, myPos: 4, myBoostMods: boostModsFromKeys([]),
      oppCard: slow, oppPos: 5, oppBoostMods: boostModsFromKeys([]),
      iInitiated: true, myExceeded: true, myCharacterKey: 'akuma', oppCharacterKey: 'ryu',
      myGaugeCount: 2, _forceMyCritical: true,
    });

    return {
      milliaUnstunBonus: dMillia.value > dGeneric.value + 0.5,
      cornerBonusApplied: dWall.value >= dOpen.value + 1.2,
      cammyOpenCrosses,
      cammyCornerBlocked,
      nonVegaPenalizesCorner: mt.target === 2,
      akumaMutualCritPow: dAkumaCrit.myDmg === dAkumaNoCrit.myDmg + 3,
    };
  })()`);

  assert.equal(res.milliaUnstunBonus, true);
  assert.equal(res.cornerBonusApplied, true);
  assert.equal(res.cammyOpenCrosses, true);
  assert.equal(res.cammyCornerBlocked, false);
  assert.equal(res.nonVegaPenalizesCorner, true);
  assert.equal(res.akumaMutualCritPow, true);
});

test('solveMixedStrategy water-filling caps, chooseCriticalPayment EV discipline, Sol Cancel gating, and S5 Astral Heat reshuffle', () => {
  const { evalExpr } = loadGameSandbox();
  const res = evalExpr<{
    cappedRespFreq: number;
    zeroBluffOnDeadCard: boolean;
    solRejectsBadCancel: boolean;
    astralReshuffleTriggered: boolean;
  }>(`(() => {
    const A = [[0, 10], [10, -5]];
    const B = [[10, -5], [-5, 10]];
    const eq = solveMixedStrategy(A, B, [0.85, 0.15], 300, [0.85, 0.2]);

    const e = new Engine('ryu', 'ken');
    const ryu = e.P('p1'), ken = e.P('p2');
    ryu.pos = 4; ken.pos = 5;
    const noCritCard = cardByKey('ryu', 'sweep');
    const zeroBluffOnDeadCard = !chooseCriticalPayment({
      card: noCritCard, rng: () => 0.5, randomness: 0,
      ownerCharacterKey: 'ryu', dist: 1, fromWildSwing: false,
      oppPublic: publicInfoOf(ken), myBoostMods: boostModsFromKeys([]),
      myExceeded: false, myGaugeCount: 3, myPos: 4, myLife: 25, oppLife: 25, iInitiated: true,
    });

    const es = new Engine('sol', 'axl');
    const sol = es.P('p1'), axl = es.P('p2');
    sol.pos = 2; axl.pos = 7;
    const weakR5 = { uid: 'w5', key: 'w5', name: 'WeakPoke', type: 'normal', range: [1, 5], pow: 1, spd: 1, arm: 0, grd: 0 };
    sol.hand = [weakR5];
    sol.gauge = [cardByKey('sol', 'grasp'), cardByKey('sol', 'sweep')];
    const boostCard = cardByKey('sol', 'sol_gun_flame') || cardByKey('sol', 'sweep');
    const solRejectsBadCancel = !shouldAICancel({
      player: sol, oppPublic: publicInfoOf(axl), boostCard, dist: 5, myBoostMods: boostModsFromKeys([]), rng: () => 0.1,
    });

    const er = new Engine('ragna', 'jin');
    const ragna = er.P('p1'), jin = er.P('p2');
    ragna.astralState = 'out_of_play';
    ragna.life = 20;
    ragna.deck = ragna.deck.slice(0, 4);
    ragna.discard = new Array(10).fill(null).map(() => cardByKey('ragna', 'sweep'));
    ragna.reshuffleUsed = false;
    const act = chooseAction({
      me: ragna, mePublicFull: ragna, oppPublic: publicInfoOf(jin),
      canExceed: false, rng: () => 0.1, randomness: 0, myBoostMods: boostModsFromKeys([]),
    });

    return {
      cappedRespFreq: eq.opp[1],
      zeroBluffOnDeadCard,
      solRejectsBadCancel,
      astralReshuffleTriggered: act && act.type === 'reshuffle',
    };
  })()`);

  assert.ok(res.cappedRespFreq <= 0.25, 'Rare answer must stay bounded near its availability cap');
  assert.equal(res.zeroBluffOnDeadCard, true);
  assert.equal(res.solRejectsBadCancel, true);
  assert.equal(res.astralReshuffleTriggered, true);
});

test('AI-vs-AI smoke simulation across upgraded roster archetypes completes cleanly without hangs or rule violations', () => {
  const { evalExpr } = loadGameSandbox();
  const res = evalExpr<{ completed: number; total: number; violations: string[]; unfinished: string[] }>(`(() => {
    let seed = 0x1a2b3c4d;
    Math.random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const matchups = [
      ['millia', 'sol'],
      ['leo', 'anji'],
      ['noel', 'platinum'],
      ['baiken', 'hakumen'],
    ];
    const violations = [];
    const unfinished = [];
    let completed = 0;
    for (const [c1, c2] of matchups) {
      const g = new GameController(c1, c2, 'champion');
      G = g;
      g.confirmMulligan();
      let steps = 0;
      while (g.mode !== 'game_over' && !g.engine.winner && steps++ < 900) {
        if (g.engine.active === g.aiId && g.mode === 'awaiting_action') {
          g.runAITurn();
        } else if (g.engine.active === g.humanId && g.mode === 'awaiting_action') {
          const me = g.human(), opp = g.ai();
          const act = chooseAction({ me, mePublicFull: me, oppPublic: publicInfoOf(opp), canExceed: g.engine.canExceed(me), rng: Math.random, randomness: 0, myBoostMods: g.engine.activeBoostMods(me), turnNumber: g.engine.turn });
          if (act.type === 'strike') {
            const aSelRes = chooseStrikeSelection({
              hand: me.hand, myPos: me.pos, oppPublic: publicInfoOf(opp), iAmInitiator: true, rng: Math.random,
              samples: 32, buildExCardFn: (a, b) => g.engine.buildExCard(a, b),
              myBoostMods: g.engine.activeBoostMods(me), randomness: 0,
              myGaugeCount: g.engine.gaugeCount(me), myExceeded: me.exceeded,
              myCharacterKey: me.characterKey, myEddiePos: me.eddiePos, meFull: me, turnNumber: g.engine.turn,
            });
            const sel = aSelRes.selection;
            if (sel.type === 'wildswing') { g.startStrike(); g.pickWildSwing(); }
            else if (sel.type === 'ex') { g.startStrike(); g.pickExStrike(sel.uid1, sel.uid2); }
            else if (sel.type === 'hand') { g.startStrike(); g.pickStrikeCard(sel.uid); }
            else g.actionPrepare();
          } else if (act.type === 'move' && Number.isInteger(act.target)) {
            const dist = g.engine.range(me, opp);
            const dir = dist > act.target ? 'advance' : (dist < act.target ? 'retreat' : null);
            const amt = Math.min(3, Math.abs(dist - act.target));
            const maxUseful = dir ? g.engine.maxUsefulSpaces(me, opp, dir) : 0;
            const moveAmt = Math.min(amt || 1, maxUseful);
            const simForce = dir === 'advance' ? g.engine.simulateAdvance(me.pos, opp.pos, moveAmt).force : moveAmt;
            const totalForce = [...me.hand, ...me.gauge].reduce((s, c) => s + g.engine.forceValueOfCard(c), 0);
            if (dir && moveAmt > 0 && totalForce >= simForce && pickForceCardsMRV(me, simForce)) {
              g.startMove(); g.setMoveDir(dir);
              if (moveAmt > 1) g.adjustMoveSpaces(moveAmt - 1);
              g.confirmMove();
            } else g.actionPrepare();
          } else if (act.type === 'exceed' && g.engine.canExceed(me)) g.actionExceed();
          else if (act.type === 'reshuffle' && !me.reshuffleUsed) g.actionReshuffle();
          else if (act.type === 'action' && CHARACTERS[me.characterKey].action) g.actionSpecial();
          else if (act.type === 'boost' && act.uid) g.pickBoostCard(act.uid);
          else g.actionPrepare();
        } else if (g.mode === 'move_force_select') {
          const p = g.human(); const needed = g.sel.force != null ? g.sel.force : (g.sel.forceCost || 0);
          const uids = pickForceCardsMRV(p, needed) || [];
          g.sel.chosen = uids; g.confirmMoveForce();
        } else if (g.mode === 'boost_force_select') {
          const p = g.human(); const needed = g.sel.need != null ? g.sel.need : (g.sel.cost || 0);
          const uids = pickForceCardsMRV(p, needed, g.sel.cardUid) || [];
          g.sel.chosen = uids; g.confirmBoostForce();
        } else if (g.mode === 'boost_bonus_force_select') { g.sel.bonusChosen = []; g.confirmBonusForce(); }
        else if (g.mode === 'name_choice') { const opts = (g.sel && g.sel.namePool) || (g.sel && g.sel.pool) || []; if (opts.length) g.pickNamedKey(opts[0]); else { g.mode = 'awaiting_action'; g.actionPrepare(); } }
        else if (g.mode === 'name_range_choice' || g.mode === 'range_name_choice') g.pickNamedRange(1);
        else if (g.mode === 'boost_target_choice') { const t = (g.sel && g.sel.boostTargets && g.sel.boostTargets[0]); if (t) g.pickBoostTarget(t.uid); else { g.mode = 'awaiting_action'; g.actionPrepare(); } }
        else if (g.mode === 'decklook_choice') g.confirmDeckLookChoice('skip');
        else if (g.mode === 'strike_select') {
          const p = g.human();
          const valid = p.hand.find(c => g.engine.isValidStrikeCard(p, c) && (c.type !== 'ultra' || g.engine.gaugeCount(p) >= (c.gaugeCost || 0)));
          if (valid) g.pickStrikeCard(valid.uid); else g.pickWildSwing();
        } else if (g.mode === 'defend_select') {
          const p = g.human();
          if (g.sel && g.sel.forcedWildSwingOnly) g.humanDefend({ type: 'wildswing' });
          else if (g.sel && g.sel.forcedUid) g.humanDefend({ type: 'hand', uid: g.sel.forcedUid });
          else {
            const selRes = chooseStrikeSelection({
              hand: p.hand, myPos: p.pos, oppPublic: publicInfoOf(g.ai()), iAmInitiator: false, rng: Math.random,
              samples: 24, buildExCardFn: (a, b) => g.engine.buildExCard(a, b),
              myBoostMods: g.engine.activeBoostMods(p), randomness: 0,
              myGaugeCount: g.engine.gaugeCount(p), myExceeded: p.exceeded,
              myCharacterKey: p.characterKey, myEddiePos: p.eddiePos, meFull: p, turnNumber: g.engine.turn,
              oppKnownStrike: (g.pendingAiAttack && g.pendingAiAttack.faceUp && !g.pendingAiAttack.fromWildSwing) ? g.pendingAiAttack : null,
            });
            g.humanDefend(selRes.selection);
          }
        } else if (g.mode === 'critical_choice') g.resolveCriticalChoice(false);
        else if (g.mode === 'face_up_choice') g.resolveFaceUpChoice(false);
        else if (g.mode === 'set_time_option_choice') g.resolveSetTimeOption(false);
        else if (g.mode === 'strike_result') g.continueAfterStrikeResult();
        else if (g.mode === 'discard_to_seven') {
          const p = g.human(); const maxH = g.engine.getMaxHandSize(p.characterKey);
          g.sel.chosen = p.hand.slice(0, p.hand.length - maxH).map(c => c.uid); g.confirmDiscardToSeven();
        } else if (g.mode === 'overdrive_choice') g.resolveOverdriveChoice(((g.sel.options || [])[0] || {}).key || 'skip');
        else if (g.mode === 'grasp_choice') g.resolveGraspChoice(1, 'retreat');
        else if (g.mode === 'block_force_choice') { g.sel.chosen = []; g.confirmBlockForce(); }
        else if (g.mode === 'named_choice_effect') g.resolveNamedChoiceEffect(((g.sel.request.options || [])[0] || {}).key || null);
        else if (g.mode === 'may_exceed_choice') g.resolveMayExceedChoice(true);
        else if (g.mode === 'hadoken_recycle_choice') g.resolveHadokenRecycle(false);
        else if (g.mode === 'sustain_choice') g.resolveSustainChoice(true);
        else if (g.mode === 'sustain_choice_paid') g.resolveSustainChoicePaid(false);
        else if (g.mode === 'optional_force_spend_pow_choice') g.resolveOptionalForceSpendPow(0);
        else if (g.mode === 'optional_gauge_spend_choice') g.resolveOptionalGaugeSpend(false);
        else if (g.mode === 'optional_retreat_choice') g.resolveOptionalRetreat(false);
        else if (g.mode === 'push_pull_choice') g.pickPushPullDirection('push');
        else if (g.mode === 'move_direction_choice') g.pickMoveDirection('advance');
        else if (g.mode === 'place_eddie_choice') g.resolvePlaceEddie(null);
        else if (g.mode === 'eddie_space_choice') g.pickEddieSpace(g.sel.spaces[0]);
        else if (g.mode === 'cancel_choice') g.resolveCancelChoice(false);
        else if (g.mode === 'may_strike_choice') g.resolveMayStrikeChoice(false);
        else if (g.mode === 'retreat_after_boost_choice') g.resolveRetreatAfterBoostChoice(false);
        else if (g.mode === 'char_exceed_strike_choice' || g.mode === 'char_exceed_action_choice') g.finishNonStrikeAction();
        else if (g.mode === 'range_discard_choice') g.resolveRangeDiscardChoice(g.sel.matchingCards[0].uid);
        else if (g.mode === 'special_move1') g.resolveSpecialMove1('advance');
        else { g.mode = 'awaiting_action'; g.actionPrepare(); }

        const p1 = g.engine.P('p1'), p2 = g.engine.P('p2');
        if (Number.isNaN(p1.life) || Number.isNaN(p2.life)) violations.push(c1 + ' vs ' + c2 + ': NaN life');
        if (p1.pos === p2.pos) violations.push(c1 + ' vs ' + c2 + ': overlapping tokens');
        if (p1.pos < 0 || p1.pos >= BOARD_SIZE || p2.pos < 0 || p2.pos >= BOARD_SIZE) violations.push(c1 + ' vs ' + c2 + ': OOB pos');
      }
      if (g.engine.winner) completed++;
      else unfinished.push(c1 + ' vs ' + c2 + ' (mode=' + g.mode + ', life=' + g.engine.P('p1').life + '/' + g.engine.P('p2').life + ')');
    }
    return { completed, total: matchups.length, violations, unfinished };
  })()`);

  assert.deepEqual(Array.from(res.violations), []);
  assert.deepEqual(Array.from(res.unfinished), []);
  assert.equal(res.completed, res.total);
});
