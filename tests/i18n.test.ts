import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { advisePosition } from '../src/ai/layer3/trainer.ts';
import type { EngineGlobals } from '../src/ai/worker/protocol.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const LOCALE_FILES = [
  'game/i18n.js',
  'game/locales/cs-ui.js',
  'game/locales/cs-howtoplay.js',
  'game/locales/cs-cards-normals.js',
  'game/locales/cs-cards-sf.js',
  'game/locales/cs-cards-gg.js',
  'game/locales/cs-cards-bb.js',
  'game/locales/cs-log-coach.js',
];

function createStorageStub(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(k: string) {
      return store.has(k) ? store.get(k)! : null;
    },
    setItem(k: string, v: string) {
      store.set(k, String(v));
    },
  };
}

function loadI18nSandbox(env: { search?: string; storage?: ReturnType<typeof createStorageStub>; navigatorLanguage?: string } = {}) {
  const storage = env.storage || createStorageStub();
  const sandbox: Record<string, any> = {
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
    JSON,
    URLSearchParams,
    localStorage: storage,
    navigator: { language: env.navigatorLanguage || 'en-US' },
    window: { location: { search: env.search || '' } },
    document: {
      documentElement: { lang: 'en' },
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
  };
  vm.createContext(sandbox);
  for (const rel of ['game/events.js', 'game/cards.js', 'game/engine.js', ...LOCALE_FILES]) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    vm.runInContext(code, sandbox, { filename: rel });
  }
  vm.runInContext(
    'this.__I18n = I18n; this.__CHARACTERS = CHARACTERS; this.__NORMALS = NORMALS; this.__GG_NORMALS = GG_NORMALS; this.__Engine = Engine;',
    sandbox,
  );
  return {
    sandbox,
    storage,
    I18n: sandbox.__I18n,
    CHARACTERS: sandbox.__CHARACTERS as Record<string, any>,
    NORMALS: sandbox.__NORMALS as any[],
    GG_NORMALS: sandbox.__GG_NORMALS as any[],
    Engine: sandbox.__Engine,
  };
}

test('i18n bundle check: exceed_poc.html includes I18n and all 7 cs-* locale overlays', () => {
  const html = fs.readFileSync(path.join(ROOT, 'exceed_poc.html'), 'utf8');
  assert.ok(html.includes('const I18n ='), 'exceed_poc.html must bundle game/i18n.js');
  assert.ok(html.includes('lang-seg-btn'), 'exceed_poc.html must include EN|CS switcher controls');
  assert.ok(html.includes('Výpad'), 'exceed_poc.html must bundle cs-cards-normals.js');
  assert.ok(html.includes('Šampion'), 'exceed_poc.html must bundle cs-ui.js');
  assert.ok(html.includes('Příručka bojovníka'), 'exceed_poc.html must bundle cs-howtoplay.js');
  assert.ok(html.includes('Zónovací a trestající shoto bojovník'), 'exceed_poc.html must bundle cs-cards-sf.js');
  assert.ok(html.includes('Zónovací specialista'), 'exceed_poc.html must bundle cs-cards-gg.js');
  assert.ok(html.includes('Životy vysávající rváč'), 'exceed_poc.html must bundle cs-cards-bb.js');
  assert.ok(html.includes('——— Kolo {round} ———'), 'exceed_poc.html must bundle cs-log-coach.js');
});

test('i18n locale precedence: ?lang > localStorage > navigator.language > en and runtime fallback', () => {
  const s1 = loadI18nSandbox({ search: '?lang=cs', navigatorLanguage: 'en-US' });
  assert.equal(s1.I18n.getLang(), 'cs');

  const s2 = loadI18nSandbox({
    search: '?lang=en',
    storage: createStorageStub({ exceed_lang: 'cs' }),
    navigatorLanguage: 'cs-CZ',
  });
  assert.equal(s2.I18n.getLang(), 'en');

  const s3 = loadI18nSandbox({
    storage: createStorageStub({ exceed_lang: 'cs' }),
    navigatorLanguage: 'en-US',
  });
  assert.equal(s3.I18n.getLang(), 'cs');

  const s4 = loadI18nSandbox({ navigatorLanguage: 'cs-CZ' });
  assert.equal(s4.I18n.getLang(), 'cs');

  const s5 = loadI18nSandbox({ navigatorLanguage: 'de-DE' });
  assert.equal(s5.I18n.getLang(), 'en');

  // Toggle persistence and graceful fallback
  s5.I18n.setLang('cs');
  assert.equal(s5.storage.getItem('exceed_lang'), 'cs');
  assert.equal(s5.I18n.t('missing.key.should.fallback', { x: 2 }, 'Fallback {x}'), 'Fallback 2');
});

test('i18n 100% fighter & card template coverage across all 46 fighters and 352 cards', () => {
  const { I18n, CHARACTERS, NORMALS, GG_NORMALS } = loadI18nSandbox();
  const cs = I18n.getLocaleData('cs');

  const expectedNormalNames: Record<string, string> = {
    assault: 'Výpad',
    block: 'Blok',
    cross: 'Kříž',
    dive: 'Skok',
    focus: 'Soustředění',
    grasp: 'Chvat',
    spike: 'Hrot',
    sweep: 'Podmet',
    gg_block: 'Blok',
    gg_cross: 'Kříž',
    gg_dive: 'Skok',
    gg_dust: 'Prach',
    gg_focus: 'Soustředění',
    gg_grasp: 'Chvat',
    gg_slash: 'Sek',
    gg_sweep: 'Podmet',
  };

  assert.equal(NORMALS.length + GG_NORMALS.length, 16);
  for (const n of [...NORMALS, ...GG_NORMALS]) {
    const ov = cs.cards[n.key];
    assert.ok(ov, `Missing cs overlay for normal ${n.key}`);
    assert.equal(ov.name, expectedNormalNames[n.key], `Normal ${n.key} name must match glossary`);
    if (n.text) assert.ok(ov.text && ov.text.trim().length > 0, `Missing text for ${n.key}`);
    if (n.boostText) assert.ok(ov.boostText && ov.boostText.trim().length > 0, `Missing boostText for ${n.key}`);
  }

  const charKeys = Object.keys(CHARACTERS);
  assert.equal(charKeys.length, 48);
  let totalSpecialCards = 0;

  for (const key of charKeys) {
    const ch = CHARACTERS[key];
    const cov = cs.characters[key];
    assert.ok(cov, `Missing cs character overlay for ${key}`);
    if (ch.blurb) {
      assert.ok(cov.blurb && cov.blurb.trim().length > 0, `Missing blurb for ${key}`);
      assert.notEqual(cov.blurb, ch.blurb, `Untranslated blurb for ${key}`);
    }
    if (ch.innateText) {
      assert.ok(cov.innateText && cov.innateText.trim().length > 0, `Missing innateText for ${key}`);
      assert.notEqual(cov.innateText, ch.innateText, `Untranslated innateText for ${key}`);
    }
    if (ch.exceedText) {
      assert.ok(cov.exceedText && cov.exceedText.trim().length > 0, `Missing exceedText for ${key}`);
      assert.notEqual(cov.exceedText, ch.exceedText, `Untranslated exceedText for ${key}`);
    }
    if (ch.overdrive && ch.overdrive.text) {
      assert.ok(cov.overdriveText && cov.overdriveText.trim().length > 0, `Missing overdriveText for ${key}`);
    }

    const cards = [...(ch.specials || []), ...(ch.astral ? [ch.astral] : [])];
    totalSpecialCards += cards.length;
    for (const card of cards) {
      const ov = cs.cards[card.key];
      assert.ok(ov, `Missing cs card overlay for ${card.key} (${key})`);
      if (card.text) assert.ok(ov.text && ov.text.trim().length > 0, `Missing text for ${card.key}`);
      if (card.boostText) assert.ok(ov.boostText && ov.boostText.trim().length > 0, `Missing boostText for ${card.key}`);
      if (card.criticalText) assert.ok(ov.criticalText && ov.criticalText.trim().length > 0, `Missing criticalText for ${card.key}`);
      if (card.notes) assert.ok(ov.notes && ov.notes.trim().length > 0, `Missing notes for ${card.key}`);
    }
  }
  assert.equal(totalSpecialCards, 350);
});

test('i18n Czech 3-form pluralization and template placeholder validation', () => {
  const { I18n } = loadI18nSandbox({ search: '?lang=cs' });
  const cs = I18n.getLocaleData('cs');

  // Verify 3-form pluralization across 0, 1, 2, 3, 4, 5, 11
  const forms = ['karta', 'karty', 'karet'];
  assert.equal(I18n.pluralCs(0, forms), 'karet');
  assert.equal(I18n.pluralCs(1, forms), 'karta');
  assert.equal(I18n.pluralCs(2, forms), 'karty');
  assert.equal(I18n.pluralCs(3, forms), 'karty');
  assert.equal(I18n.pluralCs(4, forms), 'karty');
  assert.equal(I18n.pluralCs(5, forms), 'karet');
  assert.equal(I18n.pluralCs(11, forms), 'karet');

  for (const sectionName of ['ui', 'howtoplay', 'log', 'coach'] as const) {
    const dict = cs[sectionName];
    assert.ok(Object.keys(dict).length > 0, `Section ${sectionName} must not be empty`);
    for (const [k, val] of Object.entries(dict)) {
      assert.equal(typeof val, 'string', `${sectionName}.${k} must be a string`);
      assert.ok((val as string).trim().length > 0, `${sectionName}.${k} must be non-empty`);
      const pluralMatches = [...(val as string).matchAll(/\{([a-zA-Z0-9_]+)\|([^}]+)\}/g)];
      for (const m of pluralMatches) {
        const parts = m[2].split('|');
        assert.equal(parts.length, 3, `${sectionName}.${k} plural {${m[1]}|...} must have 3 Czech forms`);
        assert.ok(parts.every((p) => p.trim().length > 0), `${sectionName}.${k} plural forms must be non-empty`);
      }
    }
  }
});

test('i18n live mid-match log & Trainer structured payload localization with zero mutation', () => {
  const { I18n, CHARACTERS, NORMALS, Engine } = loadI18nSandbox({ search: '?lang=en' });
  const eng = new Engine('ryu', 'ken', { seed: 42 });
  eng.startRound();
  eng.draw(eng.P('p1'), 1);
  eng.logMsg(`${eng.P('p1').name} Prepare: draws Sweep.`, 'draw', 'p1');
  eng.logMsg(`${eng.P('p1').name} advances 2 spaces.`, 'move', 'p1');
  eng.logMsg(`${eng.P('p1').name} hits ${eng.P('p2').name} for 4 damage (1 Armor)!`, 'hit', 'p1');

  assert.ok(eng.events.length >= 4, 'Smoke match must emit structured Match Events');
  const csLogDict = I18n.getLocaleData('cs').log;
  for (const ev of eng.events) {
    assert.ok(ev.i18n && ev.i18n.key, 'Every emitted Match Event must carry structured i18n.key');
    assert.ok(Object.prototype.hasOwnProperty.call(csLogDict, ev.i18n.key), `Unknown i18n log key: ${ev.i18n.key}`);
  }

  const enSnapshot = eng.events.map((ev: any) => I18n.formatLogEvent(ev));
  I18n.setLang('cs');
  const csSnapshot = eng.events.map((ev: any) => I18n.formatLogEvent(ev));

  assert.ok(csSnapshot.some((line: string) => line.includes('Kolo 1')), 'Round header must translate to Czech');
  assert.ok(csSnapshot.some((line: string) => line.includes('Příprava:') && line.includes('Podmet')), 'Prepare + Normal name must translate to Czech');
  assert.ok(csSnapshot.some((line: string) => line.includes('postupuje o 2 pole')), 'Advance must use Czech plural');
  assert.ok(csSnapshot.some((line: string) => line.includes('zasahuje') && line.includes('Zbroj 1')), 'Hit damage must translate to Czech');
  assert.notDeepEqual(csSnapshot, enSnapshot, 'Switching en -> cs must re-render Fight Log');

  // Verify canonical data was never mutated
  assert.equal(NORMALS.find((n: any) => n.key === 'sweep').name, 'Sweep');
  assert.ok(CHARACTERS.ryu.innateText.startsWith('Innate'));

  // Verify Trainer advisePosition structured payload formats in Czech
  const globals: EngineGlobals = {
    Engine,
    CHARACTERS,
    NORMALS,
    GG_NORMALS: [],
  };
  const infoSet = eng.getInformationSet('p1');
  const advice = advisePosition(infoSet, globals, { mode: 'strike_select', isInitiator: true, seed: 42 });
  const csAdvice = I18n.formatCoachAdvice(advice);
  assert.equal(csAdvice.contextLabel, 'Zahájení Úderu (Šampion)');
  assert.ok(csAdvice.headline.startsWith('Zahraj '), `Expected Czech headline, got: ${csAdvice.headline}`);
  assert.ok(csAdvice.reasons.length >= 2);
  assert.ok(csAdvice.reasons[0].includes('Rovnovážná hodnota:'));
});
