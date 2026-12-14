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

function sendFile(
  filePath: string,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  cacheControl: string
) {
  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const etag = `W/"${stats.size}-${Math.trunc(stats.mtimeMs)}"`;
    const encoding = pickEncoding(req, ext);

    const headers: http.OutgoingHttpHeaders = {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      ETag: etag,
    };
    if (COMPRESSIBLE_EXTS.has(ext)) {
      headers.Vary = 'Accept-Encoding';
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
    sendFile(htmlPath, req, res, 'no-cache');
    return;
  }

  const candidatePath = path.resolve(publicDir, '.' + pathname);
  if (candidatePath.startsWith(publicDir + path.sep)) {
    const cacheControl = pathname.startsWith('/assets/')
      ? 'public, max-age=86400'
      : 'no-cache';
    sendFile(candidatePath, req, res, cacheControl);
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on http://0.0.0.0:${PORT}`);
});
