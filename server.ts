import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const htmlPath = path.resolve(__dirname, 'exceed_poc.html');
const publicDir = path.resolve(__dirname, 'public');
const gameDir = path.resolve(__dirname, 'game');
const aiSrcDir = path.resolve(__dirname, 'src', 'ai');
const buildScriptPath = path.resolve(__dirname, 'scripts', 'build-game.mjs');

function dirHasNewerFile(dirPath: string, thresholdMs: number): boolean {
  if (!fs.existsSync(dirPath)) return false;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (dirHasNewerFile(full, thresholdMs)) return true;
    } else if (entry.isFile() && fs.statSync(full).mtimeMs > thresholdMs) {
      return true;
    }
  }
  return false;
}

function isBundleStale(): boolean {
  if (!fs.existsSync(htmlPath)) return true;
  const bundleMtime = fs.statSync(htmlPath).mtimeMs;
  if (fs.existsSync(buildScriptPath) && fs.statSync(buildScriptPath).mtimeMs > bundleMtime) {
    return true;
  }
  if (dirHasNewerFile(gameDir, bundleMtime)) return true;
  if (dirHasNewerFile(aiSrcDir, bundleMtime)) return true;
  return false;
}

function ensureFreshGameBundle() {
  if (!fs.existsSync(gameDir) || !fs.existsSync(buildScriptPath)) return;
  if (!isBundleStale()) return;
  execFileSync(process.execPath, [buildScriptPath], { stdio: 'inherit' });
}

ensureFreshGameBundle();

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg']);

function pickEncoding(req: http.IncomingMessage, ext: string): 'br' | 'gzip' | null {
  if (!COMPRESSIBLE_EXTS.has(ext)) return null;
  const accept = String(req.headers['accept-encoding'] || '');
  if (accept.includes('br')) return 'br';
  if (accept.includes('gzip')) return 'gzip';
  return null;
}

const FAST_PORTRAITS_DIR = path.resolve(publicDir, 'assets', 'portraits', 'fast');
const FAST_NEGOTIABLE_RE = /^\/assets\/portraits\/(photos|headshots|popouts)\/([a-z0-9_-]+)\.(jpg|webp)$/i;
const FAST_AISTUDIO_LOGO = '/assets/aistudio/image_8e2d2a86.png';

type CompressedHtmlCache = {
  key: string;
  etag: string;
  raw: Buffer;
  br: Buffer;
  gzip: Buffer;
};
let htmlCache: CompressedHtmlCache | null = null;

function resolveFastWebpCandidate(pathname: string, rawUrl: string, req: http.IncomingMessage): { filePath: string; negotiated: boolean } {
  const accept = String(req.headers['accept'] || '');
  const query = rawUrl.includes('?') ? rawUrl.split('?')[1] : '';
  const bypassFast = /(?:^|&)(?:raw|canonical)=1(?:&|$)/.test(query);
  if (accept.includes('image/webp') && !bypassFast) {
    const m = FAST_NEGOTIABLE_RE.exec(pathname);
    if (m) {
      const fastPath = path.join(FAST_PORTRAITS_DIR, m[1].toLowerCase(), `${m[2]}.webp`);
      if (fs.existsSync(fastPath)) {
        return { filePath: fastPath, negotiated: true };
      }
    }
    if (pathname === FAST_AISTUDIO_LOGO) {
      const fastLogo = path.join(FAST_PORTRAITS_DIR, 'aistudio', 'image_8e2d2a86.webp');
      if (fs.existsSync(fastLogo)) {
        return { filePath: fastLogo, negotiated: true };
      }
    }
  }
  return { filePath: path.resolve(publicDir, '.' + pathname), negotiated: false };
}

function sendHtmlBundle(req: http.IncomingMessage, res: http.ServerResponse) {
  fs.stat(htmlPath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const cacheKey = `${stats.size}-${Math.trunc(stats.mtimeMs)}`;
    if (!htmlCache || htmlCache.key !== cacheKey) {
      const raw = fs.readFileSync(htmlPath);
      htmlCache = {
        key: cacheKey,
        etag: `W/"${cacheKey}"`,
        raw,
        br: zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }),
        gzip: zlib.gzipSync(raw, { level: 6 }),
      };
    }

    const encoding = pickEncoding(req, '.html');
    const headers: http.OutgoingHttpHeaders = {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      ETag: htmlCache.etag,
      Vary: 'Accept-Encoding',
    };

    if (req.headers['if-none-match'] === htmlCache.etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }

    const payload = encoding === 'br' ? htmlCache.br : encoding === 'gzip' ? htmlCache.gzip : htmlCache.raw;
    if (encoding) {
      headers['Content-Encoding'] = encoding;
    }
    headers['Content-Length'] = payload.length;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(payload);
  });
}

function sendFile(
  filePath: string,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  cacheControl: string,
  negotiatedWebp = false
) {
  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const etag = `W/"${negotiatedWebp ? 'fast-' : ''}${stats.size}-${Math.trunc(stats.mtimeMs)}"`;
    const encoding = pickEncoding(req, ext);

    const headers: http.OutgoingHttpHeaders = {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      ETag: etag,
    };
    const varyParts: string[] = [];
    if (COMPRESSIBLE_EXTS.has(ext)) varyParts.push('Accept-Encoding');
    if (negotiatedWebp) varyParts.push('Accept');
    if (varyParts.length > 0) {
      headers.Vary = varyParts.join(', ');
    }

    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }

    if (encoding) {
      headers['Content-Encoding'] = encoding;
    } else {
      headers['Content-Length'] = stats.size;
    }

    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath);
    const onError = () => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      res.end();
    };
    stream.on('error', onError);

    if (encoding === 'br') {
      const compressor = zlib.createBrotliCompress({
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
      });
      compressor.on('error', onError);
      stream.pipe(compressor).pipe(res);
    } else if (encoding === 'gzip') {
      const compressor = zlib.createGzip({ level: 6 });
      compressor.on('error', onError);
      stream.pipe(compressor).pipe(res);
    } else {
      stream.pipe(res);
    }
  });
}

const server = http.createServer((req, res) => {
  const rawUrl = req.url || '/';
  let pathname = '/';
  try {
    pathname = decodeURIComponent(rawUrl.split('?')[0] || '/');
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  if (pathname === '/' || pathname === '/exceed_poc.html') {
    sendHtmlBundle(req, res);
    return;
  }

  const resolved = resolveFastWebpCandidate(pathname, rawUrl, req);
  if (resolved.filePath.startsWith(publicDir + path.sep)) {
    const cacheControl = pathname.startsWith('/assets/')
      ? 'public, max-age=86400'
      : 'no-cache';
    sendFile(resolved.filePath, req, res, cacheControl, resolved.negotiated);
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on http://0.0.0.0:${PORT}`);
});
