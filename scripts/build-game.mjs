import fs from 'fs';
import os from 'os';
import path from 'path';
import vm from 'vm';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const gameDir = path.join(rootDir, 'game');
const aiWorkerEntry = path.join(rootDir, 'src', 'ai', 'worker', 'index.ts');

const PLACEHOLDER = '<!-- EXCEED_BUNDLE_SCRIPTS -->';

const CORE_MODULES = ['events.js', 'cards.js', 'engine.js', 'preview.js', 'native-ai.js', 'modern-worker.js', 'coach.js', 'ai.js'];
const I18N_MODULES = [
  'i18n.js',
  'locales/cs-ui.js',
  'locales/cs-howtoplay.js',
  'locales/cs-cards-normals.js',
  'locales/cs-cards-sf.js',
  'locales/cs-cards-gg.js',
  'locales/cs-cards-bb.js',
  'locales/cs-log-coach.js',
];
const UI_MODULES = ['ui.js', 'telegraph.js', 'playback.js', 'audio.js', 'input.js', 'howtoplay.js', 'portraits.js', 'standees.js', 'standee-stage.js', 'render.js', 'fighter-preview.js', 'portrait-tester.js'];

function readGameFile(name) {
  const fullPath = path.join(gameDir, name);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Missing source module: ${fullPath}`);
  }
  return fs.readFileSync(fullPath, 'utf8').replace(/\n$/, '');
}

function validateJsSyntax(filename, code) {
  try {
    new vm.Script(code, { filename });
  } catch (err) {
    throw new Error(`Syntax error in ${filename}: ${err.message}`);
  }
}

function collectJsFiles(dir, prefix = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const out = [];
  for (const ent of entries) {
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...collectJsFiles(full, rel));
    } else if (ent.isFile() && ent.name.endsWith('.js')) {
      out.push({ id: rel, code: fs.readFileSync(full, 'utf8') });
    }
  }
  return out;
}

/**
 * Compiles `src/ai/worker/index.ts` (and all imported `src/ai/layer1/*` and `src/ai/worker/*`
 * modules) using the project's TypeScript compiler (`tsc`) with zero external runtime
 * dependencies, wrapping the emitted CommonJS modules in a deterministic self-contained IIFE.
 */
export function compileModernAiBundle() {
  if (!fs.existsSync(aiWorkerEntry)) {
    throw new Error(`Missing Modern AI worker entrypoint: ${aiWorkerEntry}`);
  }
  const tscJs = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
  const tscBin = path.join(rootDir, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  if (!fs.existsSync(tscJs) && !fs.existsSync(tscBin)) {
    throw new Error(`TypeScript compiler binary not found at ${tscBin}`);
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exceed-ai-bundle-'));
  try {
    const tscArgs = [
      '--ignoreConfig',
      '--target', 'ES2022',
      '--module', 'CommonJS',
      '--rewriteRelativeImportExtensions',
      '--rootDir', path.join(rootDir, 'src', 'ai'),
      '--outDir', tmpDir,
      '--skipLibCheck',
      aiWorkerEntry,
    ];
    if (fs.existsSync(tscJs)) {
      execFileSync(process.execPath, [tscJs, ...tscArgs], { cwd: rootDir, stdio: 'pipe' });
    } else {
      execFileSync(tscBin, tscArgs, { cwd: rootDir, stdio: 'pipe', shell: process.platform === 'win32' });
    }

    const modules = collectJsFiles(tmpDir);
    if (modules.length === 0) {
      throw new Error('TypeScript compilation produced zero JS modules for src/ai');
    }

    const moduleEntries = modules.map(({ id, code }) => {
      return `  ${JSON.stringify(id)}: function(require, module, exports) {\n${code}\n  }`;
    });

    const weightsPath = path.join(rootDir, 'src', 'ai', 'calibration', 'weights.json');
    let weightsDecl = '';
    if (fs.existsSync(weightsPath)) {
      const parsedWeights = JSON.parse(fs.readFileSync(weightsPath, 'utf8'));
      weightsDecl = `  g.__EXCEED_CALIBRATED_WEIGHTS__ = ${JSON.stringify(parsedWeights)};\n`;
    }

    const bundle = [
      '(function() {',
      '  "use strict";',
      '  const __modules = {',
      moduleEntries.join(',\n'),
      '  };',
      '  const __cache = Object.create(null);',
      '  function __resolve(fromId, req) {',
      '    const base = fromId.split("/");',
      '    base.pop();',
      '    for (const part of req.split("/")) {',
      '      if (!part || part === ".") continue;',
      '      if (part === "..") base.pop();',
      '      else base.push(part);',
      '    }',
      '    const joined = base.join("/");',
      '    if (Object.prototype.hasOwnProperty.call(__modules, joined)) return joined;',
      '    if (Object.prototype.hasOwnProperty.call(__modules, joined + ".js")) return joined + ".js";',
      '    if (Object.prototype.hasOwnProperty.call(__modules, joined + "/index.js")) return joined + "/index.js";',
      '    throw new Error("Unknown Modern AI module: " + req + " (from " + fromId + ")");',
      '  }',
      '  function __require(id) {',
      '    if (__cache[id]) return __cache[id].exports;',
      '    const mod = { exports: {} };',
      '    __cache[id] = mod;',
      '    __modules[id]((req) => __require(__resolve(id, req)), mod, mod.exports);',
      '    return mod.exports;',
      '  }',
      '  const g = typeof globalThis !== "undefined" ? globalThis : self;',
      weightsDecl + '  g.ExceedModernAI = __require("worker/index.js");',
      '})();',
    ].join('\n');

    validateJsSyntax('compiled-modern-ai-bundle.js', bundle);
    return bundle;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Assembles the complete standalone Worker script `[cards.js, engine.js, compiled src/ai/*]`
 * for both inline browser `Blob` Workers and direct Node.js VM verification.
 * @param {string | null} [compiledAiBundle]
 */
export function assembleWorkerSource(compiledAiBundle = null) {
  const cardsSrc = readGameFile('cards.js');
  const engineSrc = readGameFile('engine.js');
  const aiSrc = compiledAiBundle || compileModernAiBundle();
  return [
    '// Exceed Fighting System — Inline Blob Web Worker (cards.js + engine.js + src/ai/*)',
    cardsSrc,
    ';',
    engineSrc,
    ';',
    'globalThis.CHARACTERS = CHARACTERS;',
    'globalThis.NORMALS = NORMALS;',
    'if (typeof GG_NORMALS !== "undefined") globalThis.GG_NORMALS = GG_NORMALS;',
    'globalThis.Engine = Engine;',
    aiSrc,
  ].join('\n');
}

export function ensureCardDslExport() {
  const exportScript = path.join(rootDir, 'scripts', 'export-card-dsl.mjs');
  if (fs.existsSync(exportScript)) {
    execFileSync(process.execPath, [exportScript], { stdio: 'inherit' });
  }
}

function inlineStaticPortraits(code) {
  const publicDir = path.join(rootDir, 'public');
  return code.replace(/(['"])(\/assets\/portraits\/[a-z0-9_/-]+\.(?:jpg|webp))\1/gi, (match, quote, relUrl) => {
    const absPath = path.join(publicDir, relUrl.slice(1));
    if (!fs.existsSync(absPath)) return match;
    const ext = path.extname(absPath).toLowerCase();
    const mime = ext === '.webp' ? 'image/webp' : 'image/jpeg';
    const b64 = fs.readFileSync(absPath).toString('base64');
    return `${quote}data:${mime};base64,${b64}${quote}`;
  });
}

export function buildGameBundle(opts = {}) {
  const standalone = !!opts.standalone;
  ensureCardDslExport();
  const shell = fs.readFileSync(path.join(gameDir, 'shell.html'), 'utf8');
  if (!shell.includes(PLACEHOLDER)) {
    throw new Error(`game/shell.html is missing required ${PLACEHOLDER} marker.`);
  }

  const modernAiBundle = compileModernAiBundle();
  const safeAiBundleLiteral = JSON.stringify(modernAiBundle).replace(/<\/script/gi, '<\\/script');
  const aiPayloadDecl = `globalThis.__EXCEED_MODERN_AI_BUNDLE__ = ${safeAiBundleLiteral};`;
  validateJsSyntax('modern-ai-bundle-payload.js', aiPayloadDecl);

  const coreSources = CORE_MODULES.map((name) => {
    const src = readGameFile(name);
    validateJsSyntax(`game/${name}`, src);
    if (name === 'cards.js') {
      return `/* __EXCEED_WORKER_CARDS_START__ */\n${src}\n/* __EXCEED_WORKER_CARDS_END__ */`;
    }
    if (name === 'engine.js') {
      return `/* __EXCEED_WORKER_ENGINE_START__ */\n${src}\n/* __EXCEED_WORKER_ENGINE_END__ */`;
    }
    if (name === 'modern-worker.js') {
      return `${aiPayloadDecl}\n${src}`;
    }
    return src;
  });

  const i18nSources = I18N_MODULES.filter((name) => fs.existsSync(path.join(gameDir, name))).map((name) => {
    const src = readGameFile(name);
    validateJsSyntax(`game/${name}`, src);
    return src;
  });

  const uiSources = UI_MODULES.map((name) => {
    let src = readGameFile(name);
    if (standalone && (name === 'portraits.js' || name === 'portrait-tester.js')) {
      src = inlineStaticPortraits(src);
    }
    validateJsSyntax(`game/${name}`, src);
    return src;
  });

  const injected = [
    '<script>',
    ...coreSources,
    '</script>',
    ...i18nSources.flatMap((src) => ['<script>', src, '</script>']),
    ...uiSources.flatMap((src) => ['<script>', src, '</script>']),
  ].join('\n');

  // Use a function replacer so `$` sequences inside JS strings are never interpreted as regex backreferences.
  const output = shell.replace(PLACEHOLDER, () => injected);
  const outPath = standalone
    ? path.join(rootDir, 'dist', 'exceed_poc.standalone.html')
    : path.join(rootDir, 'exceed_poc.html');
  const prev = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
  const changed = prev !== output;
  if (changed) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, output, 'utf8');
  }
  return { outPath, bytes: Buffer.byteLength(output, 'utf8'), changed, aiBundleBytes: Buffer.byteLength(modernAiBundle, 'utf8') };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const standalone = process.argv.includes('--standalone');
  const result = buildGameBundle({ standalone });
  const verb = result.changed ? 'Built' : 'Up-to-date';
  console.log(`${verb} ${path.relative(rootDir, result.outPath)} (${result.bytes} bytes, Modern AI bundle ${result.aiBundleBytes} bytes) from modular game/ and src/ai/ sources.`);
}
