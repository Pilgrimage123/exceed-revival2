#!/usr/bin/env node
/**
 * Manifest-Locked Portrait Ingestion & Audit Pipeline for Exceed Revival
 * ----------------------------------------------------------------------
 * Prepares raw, uncropped fighter Source Art (`1:1` square new standard or `2:3` legacy vertical) into:
 *   1. Full Portraits (`720x720` JPEG for `1:1` square / `480px` wide JPEG for `2:3` vertical -> FIGHTER_PHOTOS)
 *   2. Face/upper-center Headshots (`480x600` 4:5 JPEG -> FIGHTER_HEADSHOTS)
 *   3. Side-by-side `Raw | Previous | New` QA diff contact sheet (with 3:4 cover preview & inner 2:3 guides)
 *   4. Pure-Node 41-fighter `--audit` comparison against any git ref
 *
 * Usage:
 *   node scripts/import-portraits.mjs --stage-candidate <key> <candidateFile> [--out .playwright-cli/portrait-batch] [--run-headless]
 *   node scripts/import-portraits.mjs --ingest <key> <rawFilePath>
 *   node scripts/import-portraits.mjs --rollback <key>
 *   node scripts/import-portraits.mjs --unlock <k1,k2>
 *   node scripts/import-portraits.mjs --stage [manifestPath] [--only k1,k2] [--force-stage] [--out .playwright-cli/portrait-batch] [--run-headless|--serve --port 3099]
 *   node scripts/import-portraits.mjs --apply <results.json> [--unlock k1,k2] [--allow-qa-errors]
 *   node scripts/import-portraits.mjs --lock <k1,k2|all>
 *   node scripts/import-portraits.mjs --mark-needs-source <k1,k2>
 *   node scripts/import-portraits.mjs --audit [--out ../.scratch/portrait-audit] [--compare-ref adc29ad~1]
 */
import crypto from 'crypto';
import { execSync, spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import vm from 'vm';
import { fileURLToPath, pathToFileURL } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function computeFullPortraitDimensions(srcW, srcH) {
  const safeW = Math.max(1, Number(srcW) || 1);
  const safeH = Math.max(1, Number(srcH) || 1);
  const ratio = safeW / safeH;
  // Square (1:1) Source Art (w/h >= 0.92): target 720px tall so the centered inner 2:3 band
  // preserves 480x720 pixel density while keeping uncropped left/right reach-out wings.
  if (ratio >= 0.92) {
    const height = 720;
    const width = Math.round(height * ratio);
    return { width, height, layout: 'square' };
  }
  // Legacy vertical (2:3) Source Art: preserve exact 480px width (~480x714) for zero drift.
  const width = 480;
  const height = Math.round(width * (safeH / safeW));
  return { width, height, layout: 'vertical' };
}

export function computeCoverTopCenterSrcRect(srcW, srcH, dstW, dstH) {
  const safeSrcW = Math.max(1, Number(srcW) || 1);
  const safeSrcH = Math.max(1, Number(srcH) || 1);
  const safeDstW = Math.max(1, Number(dstW) || 1);
  const safeDstH = Math.max(1, Number(dstH) || 1);
  const srcAspect = safeSrcW / safeSrcH;
  const dstAspect = safeDstW / safeDstH;
  if (srcAspect > dstAspect) {
    const sw = Math.min(safeSrcW, Math.round(safeSrcH * dstAspect));
    const sx = Math.max(0, Math.round((safeSrcW - sw) / 2));
    return { sx, sy: 0, sw, sh: safeSrcH };
  }
  const sh = Math.min(safeSrcH, Math.round(safeSrcW / dstAspect));
  return { sx: 0, sy: 0, sw: safeSrcW, sh };
}

export function computeAutoHeadshotCrop(imgData) {
  const { data, width: w, height: h } = imgData;
  const rowCounts = new Int32Array(h);
  const colCounts = new Int32Array(w);
  for (let y = 0; y < h; y++) {
    let rc = 0;
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 32) {
        rc++;
        colCounts[x]++;
      }
    }
    rowCounts[y] = rc;
  }
  const minRowMass = Math.max(8, Math.floor(w * 0.025));
  const minColMass = Math.max(8, Math.floor(h * 0.025));
  let minY = 0; while (minY < h - 1 && rowCounts[minY] < minRowMass) minY++;
  let maxY = h - 1; while (maxY > minY && rowCounts[maxY] < minRowMass) maxY--;
  let minX = 0; while (minX < w - 1 && colCounts[minX] < minColMass) minX++;
  let maxX = w - 1; while (maxX > minX && colCounts[maxX] < minColMass) maxX--;

  const fgW = Math.max(1, maxX - minX);
  const fgH = Math.max(1, maxY - minY);
  // Scope face search and 4:5 crop width to the centered inner 2:3 band on square (1:1) art
  // so arms/weapons reaching into the left/right wings never over-zoom or pull the headshot off-face.
  const coreW = Math.min(w, Math.round(h * (2 / 3)));
  const effFgW = Math.min(fgW, coreW);
  const coreMinX = Math.max(minX, Math.floor((w - coreW) * 0.5));
  const coreMaxX = Math.min(maxX, Math.ceil((w + coreW) * 0.5));

  const yStart = minY;
  const yEnd = Math.min(h - 2, Math.floor(minY + fgH * 0.42));
  const winW = Math.max(32, Math.floor(effFgW * 0.22));
  const winH = Math.max(32, Math.floor(fgH * 0.16));
  const step = Math.max(4, Math.floor(Math.min(w, h) / 140));

  let bestScore = -1;
  let bestCx = Math.floor((coreMinX + coreMaxX) / 2);
  let bestCy = Math.floor(minY + fgH * 0.20);

  for (let cy = yStart + Math.floor(winH * 0.45); cy <= yEnd; cy += step) {
    const relY = (cy - minY) / fgH;
    const yPrior = Math.exp(-Math.pow((relY - 0.21) / 0.13, 2));
    for (let cx = coreMinX + Math.floor(winW * 0.35); cx <= coreMaxX - Math.floor(winW * 0.35); cx += step) {
      const relX = (cx - w * 0.5) / (coreW * 0.5);
      const xPrior = 0.65 + 0.35 * Math.exp(-Math.pow(relX / 0.7, 2));
      let skinSum = 0, detailSum = 0, alphaSum = 0, samples = 0;
      const x0 = Math.max(1, cx - Math.floor(winW / 2));
      const x1 = Math.min(w - 2, cx + Math.floor(winW / 2));
      const y0 = Math.max(1, cy - Math.floor(winH / 2));
      const y1 = Math.min(h - 2, cy + Math.floor(winH / 2));
      for (let yy = y0; yy <= y1; yy += 4) {
        for (let xx = x0; xx <= x1; xx += 4) {
          const i = (yy * w + xx) * 4;
          const a = data[i + 3];
          samples++;
          if (a < 48) continue;
          alphaSum++;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          if (r > g + 8 && r > b + 18 && r > 75 && (r - b) < 165) skinSum++;
          const nr = data[((yy * w + xx + 2) * 4)];
          const dr = Math.abs(r - nr);
          if (dr > 14 && dr < 140) detailSum++;
        }
      }
      if (!samples) continue;
      const fillRatio = alphaSum / samples;
      if (fillRatio < 0.35) continue;
      const score = yPrior * xPrior * (fillRatio * 0.8 + (skinSum / samples) * 2.4 + (detailSum / samples) * 1.1);
      if (score > bestScore) {
        bestScore = score;
        bestCx = cx;
        bestCy = cy;
      }
    }
  }

  const rawCropW = Math.round(Math.min(coreW * 0.72, Math.max(coreW * 0.42, effFgW * 0.56)));
  const maxCropWForH = Math.floor(h / 1.25);
  const cropW = Math.max(1, Math.min(w, rawCropW, maxCropWForH));
  const cropH = Math.min(h, Math.round(cropW * 1.25));
  const cropX = Math.max(0, Math.min(w - cropW, Math.round(bestCx - cropW / 2)));
  const cropY = Math.max(0, Math.min(h - cropH, Math.round(bestCy - cropH * 0.34)));

  return { x: cropX, y: cropY, w: cropW, h: cropH, autoCenter: [bestCx, bestCy] };
}

export function taperSquareEdgeEffects(imgData, config = {}) {
  const { data, width: w, height: h } = imgData;
  const out = new Uint8ClampedArray(data);
  if (config === false) {
    return { data: out, width: w, height: h, taperedEdges: [] };
  }
  const cfg = config && typeof config === 'object' ? config : {};
  if (cfg.enabled === false) {
    return { data: out, width: w, height: h, taperedEdges: [] };
  }

  const minEdgeCoverage = typeof cfg.minEdgeCoverage === 'number' ? cfg.minEdgeCoverage : 0.05;
  const depthFrac = typeof cfg.depthFrac === 'number' ? cfg.depthFrac : 0.115;
  const leftDepthFrac = typeof cfg.leftDepthFrac === 'number' ? cfg.leftDepthFrac : depthFrac;
  const rightDepthFrac = typeof cfg.rightDepthFrac === 'number' ? cfg.rightDepthFrac : depthFrac;
  const topDepthFrac = typeof cfg.topDepthFrac === 'number' ? cfg.topDepthFrac : depthFrac * 0.85;
  const outerPadFrac = typeof cfg.outerPadFrac === 'number' ? cfg.outerPadFrac : 0.015;
  const cornerPullFrac = typeof cfg.cornerPullFrac === 'number' ? cfg.cornerPullFrac : 0.55;
  const waveAmp = typeof cfg.waveAmp === 'number' ? cfg.waveAmp : 0.30;
  const legGuardY = typeof cfg.legGuardY === 'number' ? cfg.legGuardY : 0.86;
  const protectAnatomy = cfg.protectAnatomy !== false;
  const protectRects = Array.isArray(cfg.protectRects) ? cfg.protectRects : [];
  const edgeOverrides = cfg.edges && typeof cfg.edges === 'object' ? cfg.edges : {};

  const smoothstep = (t) => {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  };

  const inNormRect = (nx, ny, rect) =>
    rect &&
    nx >= Number(rect.x || 0) &&
    nx <= Number(rect.x || 0) + Number(rect.w || 0) &&
    ny >= Number(rect.y || 0) &&
    ny <= Number(rect.y || 0) + Number(rect.h || 0);

  const scanStrip = Math.max(2, Math.min(4, Math.round(Math.min(w, h) * 0.004)));
  const maxSideY = Math.max(1, Math.floor(h * legGuardY));

  const analyzeEdge = (edge) => {
    let hits = 0;
    let total = 0;
    let sumAlong = 0;
    let sumW = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;

    if (edge === 'left' || edge === 'right') {
      total = maxSideY;
      for (let y = 0; y < maxSideY; y++) {
        let rowHit = false;
        for (let d = 0; d < scanStrip; d++) {
          const x = edge === 'left' ? d : w - 1 - d;
          const i = (y * w + x) * 4;
          const a = out[i + 3];
          if (a >= 28) {
            rowHit = true;
            const wt = a / 255;
            sumR += out[i] * wt;
            sumG += out[i + 1] * wt;
            sumB += out[i + 2] * wt;
            sumAlong += (y / h) * wt;
            sumW += wt;
          }
        }
        if (rowHit) hits++;
      }
    } else {
      total = w;
      for (let x = 0; x < w; x++) {
        let colHit = false;
        for (let d = 0; d < scanStrip; d++) {
          const y = d;
          const i = (y * w + x) * 4;
          const a = out[i + 3];
          if (a >= 28) {
            colHit = true;
            const wt = a / 255;
            sumR += out[i] * wt;
            sumG += out[i + 1] * wt;
            sumB += out[i + 2] * wt;
            sumAlong += (x / w) * wt;
            sumW += wt;
          }
        }
        if (colHit) hits++;
      }
    }

    const coverage = total > 0 ? hits / total : 0;
    const forced = edgeOverrides[edge];
    const active = forced === true || (forced !== false && coverage >= minEdgeCoverage);
    const eR = sumW > 0 ? sumR / sumW : 128;
    const eG = sumW > 0 ? sumG / sumW : 128;
    const eB = sumW > 0 ? sumB / sumW : 128;
    const eLum = eR * 0.299 + eG * 0.587 + eB * 0.114;
    const eSat = Math.max(eR, eG, eB) - Math.min(eR, eG, eB);
    const center = sumW > 0 ? sumAlong / sumW : 0.5;
    return { edge, active, coverage, center, eR, eG, eB, eLum, eSat };
  };

  const leftInfo = analyzeEdge('left');
  const rightInfo = analyzeEdge('right');
  const topInfo = analyzeEdge('top');
  const activeEdges = [leftInfo, rightInfo, topInfo].filter((e) => e.active);
  if (!activeEdges.length) {
    return { data: out, width: w, height: h, taperedEdges: [] };
  }

  const isProtectedAnatomy = (r, g, b, lum, sat, edgeInfo) => {
    if (!protectAnatomy) return false;
    // White-hot electric/energy cores and dim outer aura glow are always taperable energy
    if ((lum >= 218 && sat <= 46) || lum <= 78) return false;

    const eWarm = edgeInfo.eR > edgeInfo.eG + 10 && edgeInfo.eR - edgeInfo.eB >= 32;
    const isWarmSkin = r > g && g >= b && r - b >= 16 && r - b <= 115 && lum >= 48 && lum <= 232;
    if (isWarmSkin && !eWarm) return true;

    // Neutral off-white cloth/gi/armor
    if (sat <= 24 && lum >= 138 && lum < 218) return true;

    // Strongly opposing chromatic hue vs. the clipped edge's energy palette
    // (e.g., red gloves/headband next to blue Hadouken energy)
    if (edgeInfo.eSat >= 24 && sat >= 36) {
      const dr = r - lum, dg = g - lum, db = b - lum;
      const er = edgeInfo.eR - edgeInfo.eLum, eg = edgeInfo.eG - edgeInfo.eLum, eb = edgeInfo.eB - edgeInfo.eLum;
      const dot = dr * er + dg * eg + db * eb;
      const pMag = Math.hypot(dr, dg, db);
      const eMag = Math.hypot(er, eg, eb);
      if (pMag > 1 && eMag > 1 && dot / (pMag * eMag) < 0.15) {
        return true;
      }
    }
    return false;
  };

  const applyEdge = (info) => {
    const isSide = info.edge === 'left' || info.edge === 'right';
    const dim = isSide ? w : h;
    const dFrac = info.edge === 'left' ? leftDepthFrac : info.edge === 'right' ? rightDepthFrac : topDepthFrac;
    const baseDepth = Math.max(8, Math.round(dim * dFrac));
    const outerPad = Math.max(2, Math.round(dim * outerPadFrac));
    const anatomySafePad = Math.max(4, Math.round(dim * 0.008));
    const phase = info.edge === 'left' ? 0.65 : info.edge === 'right' ? 2.35 : 1.45;
    const maxScan = Math.min(dim, Math.ceil(baseDepth * (1 + cornerPullFrac * 1.55 + waveAmp)));

    for (let y = 0; y < h; y++) {
      const ny = y / h;
      if (!isSide && y >= maxScan) break;
      const legBlend = isSide ? smoothstep((Math.min(0.98, legGuardY + 0.1) - ny) / 0.1) : 1;
      if (legBlend <= 0) continue;

      const xStart = info.edge === 'right' ? Math.max(0, w - maxScan) : 0;
      const xEnd = info.edge === 'left' ? Math.min(w, maxScan) : w;

      for (let x = xStart; x < xEnd; x++) {
        const idx = (y * w + x) * 4;
        const origA = out[idx + 3];
        if (origA === 0) continue;

        const nx = x / w;
        const dist = info.edge === 'left' ? x : info.edge === 'right' ? w - 1 - x : y;
        const along = isSide ? ny : nx;
        const rel = (along - info.center) / 0.42;
        const curvePull = cornerPullFrac * Math.min(1.5, rel * rel);
        const wave =
          0.5 * Math.sin(along * Math.PI * 7.0 + phase) +
          0.32 * Math.sin(along * Math.PI * 16.0 + phase * 1.7) +
          0.18 * Math.sin(along * Math.PI * 31.0 + phase * 0.6);
        const depthAt = outerPad + (baseDepth - outerPad) * Math.max(0.45, 1 + curvePull + waveAmp * wave);
        if (dist >= depthAt) continue;

        const r = out[idx];
        const g = out[idx + 1];
        const b = out[idx + 2];
        const lum = r * 0.299 + g * 0.587 + b * 0.114;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);

        const explicitProtect = protectRects.some((rect) => inNormRect(nx, ny, rect));
        if (explicitProtect || isProtectedAnatomy(r, g, b, lum, sat, info)) {
          if (dist < anatomySafePad) {
            const s = smoothstep(dist / anatomySafePad);
            out[idx + 3] = Math.round(origA * (1 - legBlend * (1 - s)));
          }
          continue;
        }

        let energyScale = 0;
        if (dist > outerPad) {
          const u = (dist - outerPad) / Math.max(1, depthAt - outerPad);
          // Luminance-guided needle-tip dissolve: dimmer outer haze fades first,
          // bright electric/flame cores linger slightly further as tapered wisps.
          const coreBoost = (lum / 255) * 0.36;
          const t = Math.max(0, Math.min(1, (u * (1 + coreBoost) - 0.08) / 0.92));
          energyScale = Math.pow(smoothstep(t), 1.3);
        }

        const finalScale = 1 - legBlend * (1 - energyScale);
        if (finalScale <= 0) {
          out[idx + 3] = 0;
        } else if (finalScale < 1) {
          out[idx + 3] = Math.round(origA * finalScale);
        }
      }
    }
  };

  for (const info of activeEdges) {
    applyEdge(info);
  }

  return {
    data: out,
    width: w,
    height: h,
    taperedEdges: activeEdges.map((e) => ({ edge: e.edge, coverage: Number(e.coverage.toFixed(3)) })),
  };
}

export function applyOverhangMask(imgData, maskConfig = {}) {
  const { data, width: w, height: h } = imgData;
  const out = new Uint8ClampedArray(data);
  const cfg = maskConfig && typeof maskConfig === 'object' ? maskConfig : {};
  const maxYNorm = typeof cfg.maxY === 'number' ? Math.max(0, Math.min(1, cfg.maxY)) : 0.81;
  const featherPx = typeof cfg.featherPx === 'number' ? Math.max(0, cfg.featherPx) : 12;
  const excludeRects = Array.isArray(cfg.excludeRects) ? cfg.excludeRects : [];
  const excludePolysRaw = Array.isArray(cfg.excludePolys) ? cfg.excludePolys : [];
  const keepRects = Array.isArray(cfg.keepRects) ? cfg.keepRects : [];
  const ef = cfg.edgeFeather && typeof cfg.edgeFeather === 'object' ? cfg.edgeFeather : {};
  const edgeLeftPx = Math.max(0, Number(ef.leftPx || 0));
  const edgeRightPx = Math.max(0, Number(ef.rightPx || 0));
  const edgeTopPx = Math.max(0, Number(ef.topPx || 0));
  const organicFade = cfg.organicFade !== false;

  const smoothstep = (t) => {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  };

  const inNormRect = (nx, ny, rect) =>
    rect &&
    nx >= Number(rect.x || 0) &&
    nx <= Number(rect.x || 0) + Number(rect.w || 0) &&
    ny >= Number(rect.y || 0) &&
    ny <= Number(rect.y || 0) + Number(rect.h || 0);

  const organicWave = (u, phase) =>
    0.55 * Math.sin(u * Math.PI * 8.0 + phase) +
    0.30 * Math.sin(u * Math.PI * 19.0 + phase * 1.6) +
    0.15 * Math.sin(u * Math.PI * 37.0 + phase * 0.7);

  const excludePolys = excludePolysRaw
    .filter((p) => p && Array.isArray(p.points) && p.points.length >= 3)
    .map((p) => {
      const pts = p.points.map(([px, py]) => [Number(px || 0) * w, Number(py || 0) * h]);
      const defF = Math.max(0, Number(p.featherPx || 0));
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const [px, py] of pts) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
      const edgeFeathers = pts.map((a, idx) => {
        if (Array.isArray(p.edgeFeathers) && typeof p.edgeFeathers[idx] === 'number') {
          return Math.max(0, p.edgeFeathers[idx]);
        }
        const b = pts[(idx + 1) % pts.length];
        const onOuterBoundary =
          (a[0] <= 1 && b[0] <= 1) ||
          (a[0] >= w - 1 && b[0] >= w - 1) ||
          (a[1] <= 1 && b[1] <= 1) ||
          (a[1] >= h - 1 && b[1] >= h - 1);
        return onOuterBoundary ? 0 : defF;
      });
      return { pts, minX, maxX, minY, maxY, edgeFeathers };
    });

  const pointInPoly = (px, py, pts) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0], yi = pts[i][1];
      const xj = pts[j][0], yj = pts[j][1];
      const intersect = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi || 1e-9) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  };

  const distToSeg = (px, py, ax, ay, bx, by) => {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq <= 1e-6) return Math.hypot(px - ax, py - ay);
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  };

  const cutEndY = Math.round(maxYNorm * h);

  for (let y = 0; y < h; y++) {
    const ny = y / h;
    for (let x = 0; x < w; x++) {
      const pIdx = (y * w + x) * 4;
      const idx = pIdx + 3;
      const origA = out[idx];
      if (origA === 0) continue;
      const nx = x / w;
      const lum = out[pIdx] * 0.299 + out[pIdx + 1] * 0.587 + out[pIdx + 2] * 0.114;
      const lumBoost = organicFade ? (lum / 255) * 0.28 : 0;

      let alphaScale = 1;

      // Check keepRects first (optional organic bottom feather)
      let keptScale = -1;
      for (const r of keepRects) {
        if (!inNormRect(nx, ny, r)) continue;
        const fb = Math.max(0, Number(r.featherBottomPx || 0));
        const waveShift = organicFade && fb > 0 ? organicWave(nx, 1.1) * fb * 0.26 : 0;
        const rBottomPx = (Number(r.y || 0) + Number(r.h || 0)) * h + waveShift;
        let s = 1;
        if (fb > 0 && y > rBottomPx - fb) {
          const u = Math.max(0, (rBottomPx - y) / fb);
          s = smoothstep(Math.min(1, u * (1 + lumBoost)));
        } else if (y >= rBottomPx) {
          s = 0;
        }
        if (s > keptScale) keptScale = s;
      }

      if (keptScale >= 0) {
        alphaScale = keptScale;
      } else {
        const cutWave = organicFade && featherPx > 0 ? organicWave(nx, 0.4) * featherPx * 0.24 : 0;
        const localCutEndY = cutEndY + cutWave;
        const localCutStartY = Math.max(0, localCutEndY - featherPx);
        if (y >= localCutEndY) {
          alphaScale = 0;
        } else if (featherPx > 0 && y > localCutStartY) {
          const u = (localCutEndY - y) / Math.max(1, localCutEndY - localCutStartY);
          alphaScale = Math.min(alphaScale, smoothstep(Math.min(1, u * (1 + lumBoost))));
        }

        if (alphaScale > 0) {
          for (const r of excludeRects) {
            if (!inNormRect(nx, ny, r)) continue;
            const ft = Math.max(0, Number(r.featherTopPx || 0));
            const fb = Math.max(0, Number(r.featherBottomPx || 0));
            const fl = Math.max(0, Number(r.featherLeftPx || 0));
            const fr = Math.max(0, Number(r.featherRightPx || 0));
            let keepFactor = 0;
            if (ft > 0) {
              const exWave = organicFade ? organicWave(nx, 2.2) * ft * 0.26 : 0;
              const rTopPx = Number(r.y || 0) * h + exWave;
              if (y < rTopPx + ft) {
                const u = Math.max(0, (rTopPx + ft - y) / ft);
                keepFactor = Math.max(keepFactor, smoothstep(Math.min(1, u * (1 + lumBoost))));
              }
            }
            if (fb > 0) {
              const exWave = organicFade ? organicWave(nx, 3.1) * fb * 0.26 : 0;
              const rBotPx = (Number(r.y || 0) + Number(r.h || 0)) * h + exWave;
              if (y > rBotPx - fb) {
                const u = Math.max(0, (y - (rBotPx - fb)) / fb);
                keepFactor = Math.max(keepFactor, smoothstep(Math.min(1, u * (1 + lumBoost))));
              }
            }
            if (fl > 0) {
              const exWave = organicFade ? organicWave(ny, 1.7) * fl * 0.26 : 0;
              const rLeftPx = Number(r.x || 0) * w + exWave;
              if (x < rLeftPx + fl) {
                const u = Math.max(0, (rLeftPx + fl - x) / fl);
                keepFactor = Math.max(keepFactor, smoothstep(Math.min(1, u * (1 + lumBoost))));
              }
            }
            if (fr > 0) {
              const exWave = organicFade ? organicWave(ny, 2.9) * fr * 0.26 : 0;
              const rRightPx = (Number(r.x || 0) + Number(r.w || 0)) * w + exWave;
              if (x > rRightPx - fr) {
                const u = Math.max(0, (x - (rRightPx - fr)) / fr);
                keepFactor = Math.max(keepFactor, smoothstep(Math.min(1, u * (1 + lumBoost))));
              }
            }
            alphaScale = Math.min(alphaScale, keepFactor);
            if (alphaScale <= 0) break;
          }
        }

        if (alphaScale > 0 && excludePolys.length > 0) {
          for (const poly of excludePolys) {
            if (x < poly.minX || x > poly.maxX || y < poly.minY || y > poly.maxY) continue;
            if (!pointInPoly(x, y, poly.pts)) continue;
            let keepFactor = 0;
            const n = poly.pts.length;
            for (let e = 0; e < n; e++) {
              const efPx = poly.edgeFeathers[e];
              if (efPx <= 0) continue;
              const a = poly.pts[e];
              const b = poly.pts[(e + 1) % n];
              const d = distToSeg(x, y, a[0], a[1], b[0], b[1]);
              if (d < efPx) {
                const wave = organicFade ? organicWave((x + y) / (w + h), 2.5 + e) * efPx * 0.14 : 0;
                const u = Math.max(0, (efPx + wave - d) / efPx);
                keepFactor = Math.max(keepFactor, smoothstep(Math.min(1, u * (1 + lumBoost))));
              }
            }
            alphaScale = Math.min(alphaScale, keepFactor);
            if (alphaScale <= 0) break;
          }
        }
      }

      // Soften extreme outer square-canvas edges so cropped energy/effects dissipate organically
      if (alphaScale > 0 && edgeLeftPx > 0 && x < edgeLeftPx) {
        alphaScale *= smoothstep(x / edgeLeftPx);
      }
      if (alphaScale > 0 && edgeRightPx > 0 && x > w - 1 - edgeRightPx) {
        alphaScale *= smoothstep((w - 1 - x) / edgeRightPx);
      }
      if (alphaScale > 0 && edgeTopPx > 0 && y < edgeTopPx) {
        alphaScale *= smoothstep(y / edgeTopPx);
      }

      if (alphaScale <= 0) {
        out[idx] = 0;
      } else if (alphaScale < 1) {
        out[idx] = Math.round(origA * alphaScale);
      }
    }
  }
  return { data: out, width: w, height: h };
}
export function analyzePortraitQuality(rawImgData, mattedImgData, mode, layout = 'square') {
  const w = mattedImgData.width;
  const h = mattedImgData.height;
  const raw = rawImgData.data;
  const mat = mattedImgData.data;
  const errors = [];
  const warnings = [];

  // 1. Backdrop mode enforcement on 1:1 square art (catches #FFFFFF leaks automatically)
  if (layout === 'square' && mode !== 'black-matte') {
    errors.push({
      code: 'non-black-backdrop',
      message: `1:1 square portrait must use pure #000000 black-matte backdrop (detected ${mode})`,
    });
  }

  // 2. Outer top / left / right edge-clipping detector (bottom margin excluded for natural leg crop)
  const strip = 2;
  const sideMaxY = Math.max(1, Math.floor(h * 0.85));
  let topHits = 0;
  for (let x = 0; x < w; x++) {
    let hit = false;
    for (let y = 0; y < Math.min(strip, h); y++) {
      if (mat[(y * w + x) * 4 + 3] >= 48) { hit = true; break; }
    }
    if (hit) topHits++;
  }
  let leftHits = 0;
  let rightHits = 0;
  for (let y = 0; y < sideMaxY; y++) {
    let lHit = false;
    let rHit = false;
    for (let d = 0; d < Math.min(strip, w); d++) {
      if (mat[(y * w + d) * 4 + 3] >= 48) lHit = true;
      if (mat[(y * w + (w - 1 - d)) * 4 + 3] >= 48) rHit = true;
    }
    if (lHit) leftHits++;
    if (rHit) rightHits++;
  }
  const topClip = topHits / Math.max(1, w);
  const leftClip = leftHits / Math.max(1, sideMaxY);
  const rightClip = rightHits / Math.max(1, sideMaxY);

  for (const [side, cov] of [['top', topClip], ['left', leftClip], ['right', rightClip]]) {
    if (cov >= 0.26) {
      errors.push({
        code: `edge-clip-${side}`,
        message: `Severe ${side}-edge foreground clipping (${(cov * 100).toFixed(1)}% of border)`,
      });
    } else if (cov >= 0.03) {
      warnings.push({
        code: `edge-clip-${side}`,
        message: `${side}-edge foreground/aura touch (${(cov * 100).toFixed(1)}% of border — verify no clipped limb, cape, or hair)`,
      });
    }
  }

  // 3. Baked vertical grey guide-bar detector in outer black-matte wings (catches #111 framing rectangles)
  let maxWingGreyCol = 0;
  if (mode === 'black-matte' && layout === 'square' && w >= 32 && h >= 32) {
    const y0 = Math.floor(h * 0.15);
    const y1 = Math.floor(h * 0.85);
    const yStep = Math.max(2, Math.floor(h / 200));
    const wingRanges = [
      [2, Math.max(3, Math.floor(w * 0.14))],
      [Math.min(w - 3, Math.floor(w * 0.86)), w - 2],
    ];
    for (const [xStart, xEnd] of wingRanges) {
      const xStep = Math.max(1, Math.floor((xEnd - xStart) / 24));
      for (let x = xStart; x < xEnd; x += xStep) {
        let smoothGrey = 0;
        let samples = 0;
        for (let y = y0; y < y1; y += yStep) {
          const i = (y * w + x) * 4;
          const r = raw[i], g = raw[i + 1], b = raw[i + 2];
          const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
          const sat = mx - mn;
          const lum = r * 0.299 + g * 0.587 + b * 0.114;
          samples++;
          if (sat <= 6 && lum >= 11 && lum <= 36 && mx <= 40) {
            const py = Math.max(0, y - yStep * 2);
            const pi = (py * w + x) * 4;
            const plum = raw[pi] * 0.299 + raw[pi + 1] * 0.587 + raw[pi + 2] * 0.114;
            if (Math.abs(lum - plum) <= 3.5) smoothGrey++;
          }
        }
        const frac = samples > 0 ? smoothGrey / samples : 0;
        if (frac > maxWingGreyCol) maxWingGreyCol = frac;
      }
    }
    if (maxWingGreyCol >= 0.45) {
      errors.push({
        code: 'baked-guide-bars',
        message: `Detected faint grey vertical band/guide bar in black-matte wing (${(maxWingGreyCol * 100).toFixed(0)}% column height)`,
      });
    }
  }

  // 4. Heavy black comic-book ink outline heuristic (thin dark-valley strokes sandwiched by bright foreground)
  let litFgCount = 0;
  let darkValleyCount = 0;
  const stride = Math.max(1, Math.floor(Math.min(w, h) / 256));
  const rad = Math.max(2, Math.round(Math.min(w, h) / 230));
  const axes = [
    [-rad, 0, rad, 0],
    [0, -rad, 0, rad],
    [-rad, -rad, rad, rad],
    [-rad, rad, rad, -rad],
  ];
  for (let y = rad + 1; y < h - rad - 1; y += stride) {
    for (let x = rad + 1; x < w - rad - 1; x += stride) {
      const i = (y * w + x) * 4;
      if (mat[i + 3] < 220) continue;
      const r = mat[i], g = mat[i + 1], b = mat[i + 2];
      const lum = r * 0.299 + g * 0.587 + b * 0.114;
      if (lum >= 65) {
        litFgCount++;
        continue;
      }
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum > 56 || sat > 65) continue;
      let isInkValley = false;
      for (let a = 0; a < axes.length; a++) {
        const [dx1, dy1, dx2, dy2] = axes[a];
        const i1 = ((y + dy1) * w + (x + dx1)) * 4;
        const i2 = ((y + dy2) * w + (x + dx2)) * 4;
        if (mat[i1 + 3] < 220 || mat[i2 + 3] < 220) continue;
        const l1 = mat[i1] * 0.299 + mat[i1 + 1] * 0.587 + mat[i1 + 2] * 0.114;
        const l2 = mat[i2] * 0.299 + mat[i2 + 1] * 0.587 + mat[i2 + 2] * 0.114;
        if (l1 >= lum + 42 && l2 >= lum + 42 && l1 >= 75 && l2 >= 75) {
          isInkValley = true;
          break;
        }
      }
      if (isInkValley) darkValleyCount++;
    }
  }
  const heavyInkRatio = litFgCount >= 80 ? darkValleyCount / litFgCount : 0;
  if (heavyInkRatio >= 0.08) {
    warnings.push({
      code: 'heavy-comic-ink',
      message: `Heavy comic-book ink linework detected (${(heavyInkRatio * 100).toFixed(1)}% interior dark-valley ink density — verify Tier A painterly brushwork)`,
    });
  }

  return {
    passed: errors.length === 0,
    errors,
    warnings,
    metrics: {
      mode,
      layout,
      topClip: Number(topClip.toFixed(4)),
      leftClip: Number(leftClip.toFixed(4)),
      rightClip: Number(rightClip.toFixed(4)),
      maxWingGreyCol: Number(maxWingGreyCol.toFixed(4)),
      heavyInkRatio: Number(heavyInkRatio.toFixed(4)),
    },
  };
}

const ROOT = path.resolve(__dirname, '..');
const PORTRAITS_FILE = path.join(ROOT, 'game', 'portraits.js');
const DEFAULT_MANIFEST_FILE = path.join(ROOT, 'assets', 'portraits', 'manifest.json');
const RAW_DIR = path.join(ROOT, 'assets', 'portraits', 'raw');
const ARCHIVE_DIR = path.join(ROOT, 'assets', 'portraits', 'archive');

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[k] = true;
      } else {
        args[k] = next;
        i++;
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function mimeForPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

function loadPortraitsMaps(code) {
  const ctx = {};
  vm.runInNewContext(
    code +
      '\nthis.P=FIGHTER_PHOTOS;this.H=FIGHTER_HEADSHOTS;this.PO=(typeof FIGHTER_POPOUTS!=="undefined"?FIGHTER_POPOUTS:{});',
    ctx
  );
  return { photos: ctx.P, headshots: ctx.H, popouts: ctx.PO || {} };
}

function loadManifest(manifestPath = DEFAULT_MANIFEST_FILE) {
  return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
}

function saveManifest(manifest, manifestPath = DEFAULT_MANIFEST_FILE) {
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

function parseKeyList(val) {
  if (!val || val === true) return [];
  return String(val)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseJpegDimensions(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error('Invalid JPEG magic header');
  }
  let i = 2;
  while (i + 3 < buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = buf[i + 1];
    // Standalone markers
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    if (i + 4 > buf.length) break;
    const segLen = buf.readUInt16BE(i + 2);
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (i + 9 <= buf.length) {
        const height = buf.readUInt16BE(i + 5);
        const width = buf.readUInt16BE(i + 7);
        return { width, height };
      }
    }
    i += 2 + segLen;
  }
  throw new Error('Could not find JPEG SOF dimensions');
}

const PUBLIC_PORTRAITS_DIR = path.join(ROOT, 'public', 'assets', 'portraits');

function resolvePortraitFileBuffer(val, expectedMime = 'image/jpeg') {
  if (typeof val !== 'string' || !val) {
    throw new Error('Empty portrait reference');
  }
  const dataPrefix = `data:${expectedMime};base64,`;
  if (val.startsWith(dataPrefix)) {
    return Buffer.from(val.slice(dataPrefix.length), 'base64');
  }
  if (val.startsWith('/assets/portraits/')) {
    const abs = path.join(ROOT, 'public', val.slice(1));
    if (!fs.existsSync(abs)) throw new Error(`Missing static portrait asset: ${val}`);
    return fs.readFileSync(abs);
  }
  throw new Error(`Expected ${dataPrefix}... or /assets/portraits/... reference (got ${val.slice(0, 48)})`);
}

function resolvePortraitDataUri(val, expectedMime = 'image/jpeg') {
  if (!val) return null;
  if (val.startsWith('data:')) return val;
  const buf = resolvePortraitFileBuffer(val, expectedMime);
  return `data:${expectedMime};base64,${buf.toString('base64')}`;
}

function decodeDataUriJpeg(dataUri) {
  return resolvePortraitFileBuffer(dataUri, 'image/jpeg');
}

function buildProcessorHTML(entries, currentMaps, autoSave = false) {
  const embedded = entries.map((entry) => {
    const abs = path.isAbsolute(entry.src) ? entry.src : path.join(ROOT, entry.src);
    if (!fs.existsSync(abs)) {
      throw new Error(`Missing source image: ${entry.src}`);
    }
    const b64 = fs.readFileSync(abs).toString('base64');
    return {
      key: entry.key,
      fullCrop: entry.fullCrop || null,
      crop: entry.crop || null,
      backdrop: entry.backdrop || {
        mode: 'auto',
        removeInteriorPockets: true,
        edgeDecontam: true,
        protectRects: [],
      },
      popout: entry.popout && entry.popout.enabled ? entry.popout : null,
      dataUrl: `data:${mimeForPath(abs)};base64,${b64}`,
      prevFullUrl: resolvePortraitDataUri(currentMaps.photos[entry.key], 'image/jpeg'),
      prevHeadshotUrl: resolvePortraitDataUri(currentMaps.headshots[entry.key], 'image/jpeg'),
    };
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Exceed Portrait Auto-Crop Processor</title>
<style>
  body { margin: 0; background: #08090e; color: #eef2ff; font-family: monospace; padding: 16px; }
  canvas { display: block; max-width: 100%; border: 1px solid #2b3248; }
</style>
</head>
<body>
<div id="status">processing</div>
<canvas id="contact-sheet"></canvas>
<canvas id="qa-zoom-sheet" style="margin-top: 16px;"></canvas>
<script>
const ENTRIES = ${JSON.stringify(embedded)};
const QUALITIES = [0.87, 0.86, 0.88, 0.85, 0.89, 0.84, 0.90, 0.83, 0.82, 0.81, 0.80, 0.91];

function isCheckerPixel(data, w, h, x, y, requireAlternation = false) {
  const i = (y * w + x) * 4;
  const r = data[i], g = data[i + 1], b = data[i + 2];
  if (Math.max(r, g, b) - Math.min(r, g, b) > 20) return false;
  const lum = r * 0.299 + g * 0.587 + b * 0.114;
  if (lum < 178) return false;
  let minL = 255, maxL = 0, neutral = 0, total = 0;
  const pts = requireAlternation
    ? [
        [x - 12, y], [x - 6, y], [x - 5, y], [x + 5, y], [x + 6, y], [x + 12, y],
        [x, y - 12], [x, y - 6], [x, y - 5], [x, y + 5], [x, y + 6], [x, y + 12],
      ]
    : [
        [x - 12, y], [x - 6, y], [x + 6, y], [x + 12, y],
        [x, y - 12], [x, y - 6], [x, y + 6], [x, y + 12],
        [x - 6, y - 6], [x + 6, y - 6], [x - 6, y + 6], [x + 6, y + 6],
      ];
  for (const [nx, ny] of pts) {
    if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
    const ni = (ny * w + nx) * 4;
    const nr = data[ni], ng = data[ni + 1], nb = data[ni + 2];
    total++;
    if (Math.max(nr, ng, nb) - Math.min(nr, ng, nb) <= 20) {
      neutral++;
      const nl = nr * 0.299 + ng * 0.587 + nb * 0.114;
      if (nl < minL) minL = nl;
      if (nl > maxL) maxL = nl;
    }
  }
  if (requireAlternation) {
    return total >= 4 && neutral >= total - 1 && minL <= 232 && maxL >= 242 && (maxL - minL >= 18);
  }
  return total >= 4 && neutral >= Math.ceil(total * 0.55) && (maxL - minL >= 18 || lum >= 244);
}

function detectBackdropMode(data, w, h) {
  let transparentEdge = 0, edgeSamples = 0, checkerEdge = 0, whiteEdge = 0, blackEdge = 0;
  const step = Math.max(1, Math.floor(Math.min(w, h) / 100));
  const checkPt = (x, y) => {
    const idx = (y * w + x) * 4;
    edgeSamples++;
    if (data[idx + 3] < 245) transparentEdge++;
    const mx = Math.max(data[idx], data[idx + 1], data[idx + 2]);
    const mn = Math.min(data[idx], data[idx + 1], data[idx + 2]);
    const lum = data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114;
    if (mx - mn <= 18 && lum >= 238) whiteEdge++;
    if (mx <= 16 && (mx - mn) <= 10) blackEdge++;
    if (isCheckerPixel(data, w, h, x, y, true)) checkerEdge++;
  };
  for (let x = 0; x < w; x += step) { checkPt(x, 0); checkPt(x, h - 1); }
  for (let y = 0; y < h; y += step) { checkPt(0, y); checkPt(w - 1, y); }
  if (transparentEdge / edgeSamples > 0.25) return 'alpha';
  if (checkerEdge / edgeSamples > 0.12) return 'checkerboard';
  if (whiteEdge / edgeSamples > 0.35) return 'white-matte';
  if (transparentEdge / edgeSamples > 0.03) return 'alpha';
  if (blackEdge / edgeSamples > 0.45) return 'black-matte';
  return 'opaque-dark';
}

function buildProtectedMask(w, h, protectRects) {
  const mask = new Uint8Array(w * h);
  if (!Array.isArray(protectRects)) return mask;
  for (const r of protectRects) {
    const x0 = Math.max(0, Math.floor(r.x));
    const y0 = Math.max(0, Math.floor(r.y));
    const x1 = Math.min(w, Math.ceil(r.x + r.w));
    const y1 = Math.min(h, Math.ceil(r.y + r.h));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        mask[y * w + x] = 1;
      }
    }
  }
  return mask;
}

function removeBackdrop(imgData, opts = {}) {
  const { data, width: w, height: h } = imgData;
  const reqMode = opts.mode || 'auto';
  if (reqMode === 'none') return { imgData, mode: 'none' };

  const mode = reqMode === 'auto' ? detectBackdropMode(data, w, h) : reqMode;
  if (mode === 'alpha' || mode === 'opaque-dark') return { imgData, mode };

  const removeInteriorPockets = opts.removeInteriorPockets !== false;
  const edgeDecontam = opts.edgeDecontam !== false;
  const protectedMask = buildProtectedMask(w, h, opts.protectRects);

  let hasSubtleCheckerBorder = false;
  if (mode === 'white-matte') {
    let borderNeutral = 0, borderMid = 0, borderStep = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x >= 16 && x < w - 16 && y >= 16 && y < h - 16) continue;
        const i = (y * w + x) * 4;
        const mn = Math.min(data[i], data[i + 1], data[i + 2]);
        const mx = Math.max(data[i], data[i + 1], data[i + 2]);
        if (mn >= 235 && mx - mn <= 7) {
          borderNeutral++;
          if (mn >= 236 && mn <= 249) borderMid++;
          if (x + 12 < w) {
            const j = (y * w + x + 12) * 4;
            const mn2 = Math.min(data[j], data[j + 1], data[j + 2]);
            const mx2 = Math.max(data[j], data[j + 1], data[j + 2]);
            if (mn2 >= 235 && mx2 - mn2 <= 7 && Math.abs(mn - mn2) >= 3) borderStep++;
          }
        }
      }
    }
    hasSubtleCheckerBorder =
      borderNeutral >= 500 &&
      (borderMid / borderNeutral) >= 0.25 &&
      (borderStep / borderNeutral) >= 0.25;
  }

  const total = w * h;
  const bg = new Uint8Array(total);
  const q = new Int32Array(total);
  let head = 0, tail = 0;

  const isBgPixel = (p) => {
    if (protectedMask[p]) return false;
    const i = p * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const sat = mx - mn;
    const lum = r * 0.299 + g * 0.587 + b * 0.114;
    if (mode === 'white-matte') {
      return hasSubtleCheckerBorder
        ? (mn >= 237 && sat <= 7)
        : (mn >= 243 && sat <= 8);
    }
    if (mode === 'black-matte') {
      return mx <= 16 && sat <= 9;
    }
    if (sat > 20) return false;
    const x = p % w, y = (p - x) / w;
    return lum >= 238 || (lum >= 186 && isCheckerPixel(data, w, h, x, y, false));
  };

  const trySeed = (x, y) => {
    const p = y * w + x;
    if (!bg[p] && isBgPixel(p)) {
      bg[p] = 1;
      q[tail++] = p;
    }
  };

  for (let x = 0; x < w; x++) { trySeed(x, 0); trySeed(x, h - 1); }
  for (let y = 0; y < h; y++) { trySeed(0, y); trySeed(w - 1, y); }
  if (Array.isArray(opts.seedBgPoints)) {
    for (const pt of opts.seedBgPoints) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const sx = Math.max(0, Math.min(w - 1, Math.round(pt[0] * w)));
      const sy = Math.max(0, Math.min(h - 1, Math.round(pt[1] * h)));
      trySeed(sx, sy);
    }
  }

  if (mode === 'checkerboard' && removeInteriorPockets) {
    for (let y = 12; y < h - 12; y += 12) {
      for (let x = 12; x < w - 12; x += 12) {
        const p = y * w + x;
        if (!bg[p] && !protectedMask[p]) {
          let hasGrey = false, hasWhite = false, colorPixel = false;
          for (let dy = -8; dy <= 8; dy += 4) {
            for (let dx = -8; dx <= 8; dx += 4) {
              const ni = ((y + dy) * w + (x + dx)) * 4;
              const nr = data[ni], ng = data[ni + 1], nb = data[ni + 2];
              if (Math.max(nr, ng, nb) - Math.min(nr, ng, nb) > 12) { colorPixel = true; break; }
              const nl = nr * 0.299 + ng * 0.587 + nb * 0.114;
              if (nl >= 185 && nl <= 225) hasGrey = true;
              if (nl >= 245) hasWhite = true;
            }
            if (colorPixel) break;
          }
          if (!colorPixel && hasGrey && hasWhite) trySeed(x, y);
        }
      }
    }
  }

  while (head < tail) {
    const p = q[head++];
    const x = p % w;
    const y = (p - x) / w;
    const nbrs = [
      x > 0 ? p - 1 : -1,
      x + 1 < w ? p + 1 : -1,
      y > 0 ? p - w : -1,
      y + 1 < h ? p + w : -1,
    ];
    for (const np of nbrs) {
      if (np >= 0 && !bg[np] && isBgPixel(np)) {
        bg[np] = 1;
        q[tail++] = np;
      }
    }
  }

  if (Array.isArray(opts.extraSeeds) && opts.extraSeeds.length > 0) {
    const isSeedBgPixel = (p) => {
      if (protectedMask[p]) return false;
      const i = p * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const sat = mx - mn;
      const lum = r * 0.299 + g * 0.587 + b * 0.114;
      if (mode === 'black-matte') {
        return sat <= 24 && mx <= 32;
      }
      return sat <= 45 && lum >= 218;
    };
    const eq = new Int32Array(total);
    for (const seed of opts.extraSeeds) {
      const sx = Math.max(0, Math.min(w - 1, Math.round(seed.x)));
      const sy = Math.max(0, Math.min(h - 1, Math.round(seed.y)));
      const sp = sy * w + sx;
      if (bg[sp] || !isSeedBgPixel(sp)) continue;
      let eh = 0, et = 0;
      bg[sp] = 1;
      eq[et++] = sp;
      while (eh < et) {
        const cp = eq[eh++];
        const cx = cp % w, cy = (cp - cx) / w;
        for (const np of [cx > 0 ? cp - 1 : -1, cx + 1 < w ? cp + 1 : -1, cy > 0 ? cp - w : -1, cy + 1 < h ? cp + w : -1]) {
          if (np >= 0 && !bg[np] && isSeedBgPixel(np)) {
            bg[np] = 1;
            eq[et++] = np;
          }
        }
      }
    }
  }

  if (mode === 'checkerboard' && removeInteriorPockets) {
    const isChkPx = (p) => {
      if (protectedMask[p]) return false;
      const i = p * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const lum = r * 0.299 + g * 0.587 + b * 0.114;
      return sat <= 14 && lum >= 202;
    };
    const visited = new Uint8Array(total);
    const compQ = new Int32Array(total);
    for (let startP = 0; startP < total; startP++) {
      if (bg[startP] || visited[startP] || !isChkPx(startP)) continue;
      let ch = 0, ct = 0;
      visited[startP] = 1;
      compQ[ct++] = startP;
      let hiCount = 0, loCount = 0, bt = 0, bsoft = 0;
      while (ch < ct) {
        const cp = compQ[ch++];
        const cx = cp % w, cy = (cp - cx) / w;
        const ci = cp * 4;
        const clum = data[ci] * 0.299 + data[ci + 1] * 0.587 + data[ci + 2] * 0.114;
        if (clum >= 242) hiCount++;
        else if (clum >= 202 && clum <= 236) loCount++;
        for (const np of [cx > 0 ? cp - 1 : -1, cx + 1 < w ? cp + 1 : -1, cy > 0 ? cp - w : -1, cy + 1 < h ? cp + w : -1]) {
          if (np < 0 || bg[np] || visited[np]) continue;
          if (isChkPx(np)) {
            visited[np] = 1;
            compQ[ct++] = np;
          } else {
            const nx = np % w, ny = (np - nx) / w;
            const sx = Math.max(0, Math.min(w - 1, nx + (nx - cx) * 2));
            const sy = Math.max(0, Math.min(h - 1, ny + (ny - cy) * 2));
            const bi = (sy * w + sx) * 4;
            const bsat = Math.max(data[bi], data[bi + 1], data[bi + 2]) - Math.min(data[bi], data[bi + 1], data[bi + 2]);
            const blum = data[bi] * 0.299 + data[bi + 1] * 0.587 + data[bi + 2] * 0.114;
            bt++;
            if (bsat <= 20 && blum >= 150 && blum < 202) bsoft++;
          }
        }
      }
      if (ct >= 100 && (hiCount / ct) >= 0.30 && (loCount / ct) >= 0.16 && (bt ? bsoft / bt : 0) <= 0.10) {
        for (let k = 0; k < ct; k++) bg[compQ[k]] = 1;
      }
    }
  }

  if (mode === 'white-matte' && removeInteriorPockets) {
    const minStrict = hasSubtleCheckerBorder ? 238 : 244;
    const maxStrictSat = hasSubtleCheckerBorder ? 6 : 7;
    const isStrictPocketPx = (p) => {
      if (protectedMask[p]) return false;
      const i = p * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      return Math.min(r, g, b) >= minStrict && (Math.max(r, g, b) - Math.min(r, g, b)) <= maxStrictSat;
    };
    const visited = new Uint8Array(total);
    const compQ = new Int32Array(total);
    for (let startP = 0; startP < total; startP++) {
      if (bg[startP] || visited[startP] || !isStrictPocketPx(startP)) continue;

      let ch = 0, ct = 0;
      visited[startP] = 1;
      compQ[ct++] = startP;
      let maxCompY = 0;
      let pureWhiteCount = 0;
      let midGreyCount = 0;
      let checkerStepHits = 0;
      let borderTotal = 0;
      let borderSoftNeutral = 0;
      let borderDarkOrSaturated = 0;
      let borderSaturated = 0;
      let borderDarkInk = 0;
      let borderLumSum = 0;

      while (ch < ct) {
        const cp = compQ[ch++];
        const cx = cp % w;
        const cy = (cp - cx) / w;
        if (cy > maxCompY) maxCompY = cy;
        const ci = cp * 4;
        const cr = data[ci], cg = data[ci + 1], cb = data[ci + 2];
        const clum = (cr + cg + cb) / 3;
        const cmn = Math.min(cr, cg, cb);
        if (cmn >= 250 && Math.max(cr, cg, cb) - cmn <= 5) {
          pureWhiteCount++;
        } else if (cmn >= minStrict && clum <= 249.5) {
          midGreyCount++;
        }
        if (hasSubtleCheckerBorder && cx + 8 < w) {
          const sp = cp + 8;
          if (isStrictPocketPx(sp)) {
            const si = sp * 4;
            const slum = (data[si] + data[si + 1] + data[si + 2]) / 3;
            const d = Math.abs(clum - slum);
            if (d >= 3 && d <= 16) checkerStepHits++;
          }
        }
        const nbrs = [
          cx > 0 ? cp - 1 : -1,
          cx + 1 < w ? cp + 1 : -1,
          cy > 0 ? cp - w : -1,
          cy + 1 < h ? cp + w : -1,
        ];
        for (const np of nbrs) {
          if (np < 0 || bg[np] || visited[np]) continue;
          if (isStrictPocketPx(np)) {
            visited[np] = 1;
            compQ[ct++] = np;
          } else {
            const nx = np % w, ny = (np - nx) / w;
            const sx = Math.max(0, Math.min(w - 1, nx + (nx - cx) * 2));
            const sy = Math.max(0, Math.min(h - 1, ny + (ny - cy) * 2));
            const bi = (sy * w + sx) * 4;
            const br = data[bi], bgc = data[bi + 1], bb = data[bi + 2];
            const bsat = Math.max(br, bgc, bb) - Math.min(br, bgc, bb);
            const blum = br * 0.299 + bgc * 0.587 + bb * 0.114;
            borderTotal++;
            borderLumSum += blum;
            if (bsat <= 24 && blum >= 180 && blum < minStrict) borderSoftNeutral++;
            if (bsat >= 30) borderSaturated++;
            if (blum < 165 || bsat >= 30) borderDarkOrSaturated++;
            if (blum < 120) borderDarkInk++;
          }
        }
      }

      const compArea = ct;
      const pureFrac = compArea > 0 ? pureWhiteCount / compArea : 0;
      const midFrac = compArea > 0 ? midGreyCount / compArea : 0;
      const stepFrac = compArea > 0 ? checkerStepHits / compArea : 0;
      const softNeutralFrac = borderTotal > 0 ? borderSoftNeutral / borderTotal : 0;
      const crispEdgeFrac = borderTotal > 0 ? borderDarkOrSaturated / borderTotal : 0;
      const satEdgeFrac = borderTotal > 0 ? borderSaturated / borderTotal : 0;
      const darkInkFrac = borderTotal > 0 ? borderDarkInk / borderTotal : 0;
      const avgBorderLum = borderTotal > 0 ? borderLumSum / borderTotal : 255;

      const isSubtleCheckerPocket =
        hasSubtleCheckerBorder &&
        compArea >= 250 &&
        midFrac >= 0.30 &&
        stepFrac >= 0.22;
      const isPureBackdropPocket =
        pureFrac >= 0.75 &&
        compArea >= 400 &&
        softNeutralFrac <= 0.08 &&
        crispEdgeFrac >= 0.58 &&
        (darkInkFrac >= 0.22 ||
         (satEdgeFrac >= 0.68 && avgBorderLum <= 194) ||
         (pureFrac >= 0.80 && softNeutralFrac <= 0.02 && satEdgeFrac >= 0.55 && avgBorderLum <= 232));
      const isFlatMatteInteriorPocket =
        !hasSubtleCheckerBorder &&
        compArea >= 140 &&
        pureFrac >= 0.85 &&
        softNeutralFrac <= 0.11 &&
        (darkInkFrac >= 0.18 || satEdgeFrac >= 0.28 || (pureFrac >= 0.90 && softNeutralFrac <= 0.09));
      const isHairGapPocket =
        !hasSubtleCheckerBorder &&
        maxCompY < h * 0.24 &&
        softNeutralFrac <= 0.16 &&
        satEdgeFrac <= 0.48 &&
        ((compArea >= 85 && compArea < 1400 && darkInkFrac >= 0.41 && avgBorderLum <= 160 && (pureFrac >= 0.45 || avgBorderLum <= 130)) ||
         (compArea >= 25 && compArea < 85 && darkInkFrac >= 0.55 && avgBorderLum <= 135));

      if (isSubtleCheckerPocket || isPureBackdropPocket || isFlatMatteInteriorPocket || isHairGapPocket) {
        for (let k = 0; k < ct; k++) bg[compQ[k]] = 1;
      }
    }
  }

  if (mode === 'black-matte' && removeInteriorPockets) {
    const isStrictBlackPocketPx = (p) => {
      if (protectedMask[p]) return false;
      const i = p * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      return mx <= 14 && (mx - mn) <= 8;
    };
    const visited = new Uint8Array(total);
    const compQ = new Int32Array(total);
    for (let startP = 0; startP < total; startP++) {
      if (bg[startP] || visited[startP] || !isStrictBlackPocketPx(startP)) continue;
      let ch = 0, ct = 0;
      visited[startP] = 1;
      compQ[ct++] = startP;
      let pureBlackCount = 0;
      let borderTotal = 0;
      let borderLitOrSat = 0;
      let borderDarkCount = 0;
      let borderLumSum = 0;
      while (ch < ct) {
        const cp = compQ[ch++];
        const cx = cp % w, cy = (cp - cx) / w;
        const ci = cp * 4;
        const cr = data[ci], cg = data[ci + 1], cb = data[ci + 2];
        const cmx = Math.max(cr, cg, cb), cmn = Math.min(cr, cg, cb);
        if (cmx <= 6 && (cmx - cmn) <= 4) pureBlackCount++;
        const nbrs = [
          cx > 0 ? cp - 1 : -1,
          cx + 1 < w ? cp + 1 : -1,
          cy > 0 ? cp - w : -1,
          cy + 1 < h ? cp + w : -1,
        ];
        for (const np of nbrs) {
          if (np < 0 || bg[np] || visited[np]) continue;
          if (isStrictBlackPocketPx(np)) {
            visited[np] = 1;
            compQ[ct++] = np;
          } else {
            const nx = np % w, ny = (np - nx) / w;
            const sx = Math.max(0, Math.min(w - 1, nx + (nx - cx) * 2));
            const sy = Math.max(0, Math.min(h - 1, ny + (ny - cy) * 2));
            const bi = (sy * w + sx) * 4;
            const br = data[bi], bgc = data[bi + 1], bb = data[bi + 2];
            const bsat = Math.max(br, bgc, bb) - Math.min(br, bgc, bb);
            const blum = br * 0.299 + bgc * 0.587 + bb * 0.114;
            borderTotal++;
            borderLumSum += blum;
            if (blum >= 65 || bsat >= 28) borderLitOrSat++;
            if (blum < 32 && bsat < 16) borderDarkCount++;
          }
        }
      }
      const compArea = ct;
      const pureFrac = compArea > 0 ? pureBlackCount / compArea : 0;
      const litOrSatFrac = borderTotal > 0 ? borderLitOrSat / borderTotal : 0;
      const darkBorderFrac = borderTotal > 0 ? borderDarkCount / borderTotal : 0;
      const avgBorderLum = borderTotal > 0 ? borderLumSum / borderTotal : 0;
      if (
        compArea >= 140 &&
        pureFrac >= 0.80 &&
        litOrSatFrac >= 0.55 &&
        darkBorderFrac <= 0.15 &&
        avgBorderLum >= 52
      ) {
        for (let k = 0; k < ct; k++) bg[compQ[k]] = 1;
      }
    }
  }

  const dist = new Uint8Array(total);
  if (edgeDecontam) {
    for (let p = 0; p < total; p++) {
      if (bg[p]) continue;
      const x = p % w, y = (p - x) / w;
      if (
        (x > 0 && bg[p - 1]) ||
        (x + 1 < w && bg[p + 1]) ||
        (y > 0 && bg[p - w]) ||
        (y + 1 < h && bg[p + w])
      ) {
        dist[p] = 1;
      }
    }
    for (let p = 0; p < total; p++) {
      if (bg[p] || dist[p] === 1) continue;
      const x = p % w, y = (p - x) / w;
      if (
        (x > 0 && dist[p - 1] === 1) ||
        (x + 1 < w && dist[p + 1] === 1) ||
        (y > 0 && dist[p - w] === 1) ||
        (y + 1 < h && dist[p + w] === 1)
      ) {
        dist[p] = 2;
      }
    }
  }

  for (let p = 0; p < total; p++) {
    const i = p * 4;
    if (bg[p]) {
      data[i + 3] = 0;
      continue;
    }
    if (!edgeDecontam || dist[p] === 0 || protectedMask[p]) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const sat = mx - mn;
    const lum = r * 0.299 + g * 0.587 + b * 0.114;
    const isWarmSkin = r > g && g >= b && (r - b) < 95;

    if (mode === 'white-matte') {
      if (dist[p] === 1) {
        if (sat <= 28 && lum >= 135) {
          const alpha = Math.max(0.05, Math.min(1, (234 - lum) / 99));
          data[i] = Math.max(0, Math.min(255, Math.round((r - (1 - alpha) * 255) / Math.max(alpha, 0.2))));
          data[i + 1] = Math.max(0, Math.min(255, Math.round((g - (1 - alpha) * 255) / Math.max(alpha, 0.2))));
          data[i + 2] = Math.max(0, Math.min(255, Math.round((b - (1 - alpha) * 255) / Math.max(alpha, 0.2))));
          data[i + 3] = Math.round(alpha * 255);
        } else if (mn >= 155 && !isWarmSkin) {
          const alpha = Math.max(0.12, Math.min(1, 1 - (mn - 145) / 108));
          data[i] = Math.max(0, Math.min(255, Math.round((r - (1 - alpha) * 255) / Math.max(alpha, 0.2))));
          data[i + 1] = Math.max(0, Math.min(255, Math.round((g - (1 - alpha) * 255) / Math.max(alpha, 0.2))));
          data[i + 2] = Math.max(0, Math.min(255, Math.round((b - (1 - alpha) * 255) / Math.max(alpha, 0.2))));
          data[i + 3] = Math.round(alpha * 255);
        }
      } else if (dist[p] === 2) {
        if (sat <= 22 && lum >= 190) {
          const alpha = Math.max(0.22, Math.min(1, (242 - lum) / 54));
          data[i] = Math.max(0, Math.min(255, Math.round((r - (1 - alpha) * 255) / Math.max(alpha, 0.35))));
          data[i + 1] = Math.max(0, Math.min(255, Math.round((g - (1 - alpha) * 255) / Math.max(alpha, 0.35))));
          data[i + 2] = Math.max(0, Math.min(255, Math.round((b - (1 - alpha) * 255) / Math.max(alpha, 0.35))));
          data[i + 3] = Math.round(alpha * 255);
        } else if (mn >= 195 && !isWarmSkin) {
          const alpha = Math.max(0.35, Math.min(1, 1 - (mn - 185) / 70));
          data[i] = Math.max(0, Math.min(255, Math.round((r - (1 - alpha) * 255) / Math.max(alpha, 0.35))));
          data[i + 1] = Math.max(0, Math.min(255, Math.round((g - (1 - alpha) * 255) / Math.max(alpha, 0.35))));
          data[i + 2] = Math.max(0, Math.min(255, Math.round((b - (1 - alpha) * 255) / Math.max(alpha, 0.35))));
          data[i + 3] = Math.round(alpha * 255);
        }
      }
    } else if (mode === 'black-matte') {
      if (dist[p] === 1) {
        if (sat <= 18 && mx <= 64) {
          const alpha = Math.max(0.08, Math.min(1, (mx - 12) / 52));
          const denom = Math.max(alpha, 0.25);
          data[i] = Math.min(255, Math.round(r / denom));
          data[i + 1] = Math.min(255, Math.round(g / denom));
          data[i + 2] = Math.min(255, Math.round(b / denom));
          data[i + 3] = Math.round(alpha * 255);
        } else if (mx <= 110 && sat >= 18) {
          const alpha = Math.max(0.18, Math.min(1, mx / 110));
          const denom = Math.max(alpha, 0.30);
          data[i] = Math.min(255, Math.round(r / denom));
          data[i + 1] = Math.min(255, Math.round(g / denom));
          data[i + 2] = Math.min(255, Math.round(b / denom));
          data[i + 3] = Math.round(alpha * 255);
        }
      } else if (dist[p] === 2) {
        if (sat <= 14 && mx <= 36) {
          const alpha = Math.max(0.28, Math.min(1, (mx - 8) / 28));
          const denom = Math.max(alpha, 0.40);
          data[i] = Math.min(255, Math.round(r / denom));
          data[i + 1] = Math.min(255, Math.round(g / denom));
          data[i + 2] = Math.min(255, Math.round(b / denom));
          data[i + 3] = Math.round(alpha * 255);
        } else if (mx <= 68 && sat >= 18) {
          const alpha = Math.max(0.40, Math.min(1, mx / 68));
          const denom = Math.max(alpha, 0.45);
          data[i] = Math.min(255, Math.round(r / denom));
          data[i + 1] = Math.min(255, Math.round(g / denom));
          data[i + 2] = Math.min(255, Math.round(b / denom));
          data[i + 3] = Math.round(alpha * 255);
        }
      }
    } else if (dist[p] === 1) {
      const x = p % w, y = (p - x) / w;
      let adjBg = 0;
      if (x > 0 && bg[p - 1]) adjBg++;
      if (x + 1 < w && bg[p + 1]) adjBg++;
      if (y > 0 && bg[p - w]) adjBg++;
      if (y + 1 < h && bg[p + w]) adjBg++;
      if (sat <= 26 && lum >= 185) {
        data[i + 3] = Math.max(0, 255 - adjBg * 56);
      }
    }
  }
  if (mode === 'black-matte' && Array.isArray(opts.unmultGlowRegions) && opts.unmultGlowRegions.length > 0) {
    for (const reg of opts.unmultGlowRegions) {
      const rx0 = Math.max(0, Math.floor((reg.x || 0) * w));
      const ry0 = Math.max(0, Math.floor((reg.y || 0) * h));
      const rx1 = Math.min(w, Math.ceil(((reg.x || 0) + (reg.w || 1)) * w));
      const ry1 = Math.min(h, Math.ceil(((reg.y || 0) + (reg.h || 1)) * h));
      const hue = reg.hue || 'any';
      const maxOpaque = Math.max(24, Math.min(255, reg.maxOpaque || 130));
      const blackFloor = Math.max(0, Math.min(maxOpaque - 8, reg.blackFloor ?? 6));
      const power = reg.power || 1.1;
      const visited = new Uint8Array(total);
      const gq = new Int32Array(total);
      let gh = 0, gt = 0;

      const matchesGlow = (p) => {
        if (protectedMask[p]) return false;
        const x = p % w, y = (p - x) / w;
        if (x < rx0 || x >= rx1 || y < ry0 || y >= ry1) return false;
        const i = p * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const mx = Math.max(r, g, b);
        if (mx >= maxOpaque) return false;
        if (hue === 'cool') return b >= r - 2 && b >= g - 16;
        if (hue === 'green') return g >= r + 6 && g >= b - 18;
        if (hue === 'warm') return r >= b + 4 && r >= g - 10;
        return true;
      };

      for (let y = ry0; y < ry1; y++) {
        for (let x = rx0; x < rx1; x++) {
          const p = y * w + x;
          if (bg[p]) {
            visited[p] = 1;
            gq[gt++] = p;
          }
        }
      }
      if (Array.isArray(opts.seedBgPoints)) {
        for (const pt of opts.seedBgPoints) {
          if (!Array.isArray(pt) || pt.length < 2) continue;
          const sx = Math.max(0, Math.min(w - 1, Math.round(pt[0] * w)));
          const sy = Math.max(0, Math.min(h - 1, Math.round(pt[1] * h)));
          const sp = sy * w + sx;
          if (!visited[sp] && matchesGlow(sp)) {
            visited[sp] = 1;
            gq[gt++] = sp;
          }
        }
      }

      while (gh < gt) {
        const p = gq[gh++];
        const x = p % w, y = (p - x) / w;
        const nbrs = [
          x > rx0 ? p - 1 : -1,
          x + 1 < rx1 ? p + 1 : -1,
          y > ry0 ? p - w : -1,
          y + 1 < ry1 ? p + w : -1,
        ];
        for (const np of nbrs) {
          if (np >= 0 && !visited[np] && matchesGlow(np)) {
            visited[np] = 1;
            gq[gt++] = np;
          }
        }
      }

      for (let k = 0; k < gt; k++) {
        const p = gq[k];
        if (bg[p]) continue;
        const i = p * 4;
        if (data[i + 3] === 0) continue;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        const mx = Math.max(r, g, b);
        const t = Math.max(0, Math.min(1, (mx - blackFloor) / (maxOpaque - blackFloor)));
        const alpha = Math.pow(t, power);
        const curA = data[i + 3] / 255;
        const outA = Math.min(curA, alpha);
        if (outA <= 0.01) {
          data[i + 3] = 0;
        } else {
          const denom = Math.max(outA, 0.22);
          data[i] = Math.min(255, Math.round(r / denom));
          data[i + 1] = Math.min(255, Math.round(g / denom));
          data[i + 2] = Math.min(255, Math.round(b / denom));
          data[i + 3] = Math.round(outA * 255);
        }
      }
    }
  }
  return { imgData, mode };
}

${computeFullPortraitDimensions.toString()}

${computeCoverTopCenterSrcRect.toString()}

${computeAutoHeadshotCrop.toString()}

${taperSquareEdgeEffects.toString()}

${applyOverhangMask.toString()}

${analyzePortraitQuality.toString()}

function paintRadialBackdrop(ctx, w, h) {
  const g = ctx.createRadialGradient(w * 0.5, h * 0.38, w * 0.08, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
  g.addColorStop(0, '#1c2438');
  g.addColorStop(1, '#08090e');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

function drawCropped(ctx, work, crop, dstW, dstH) {
  const sx0 = Math.max(0, crop.x);
  const sy0 = Math.max(0, crop.y);
  const sx1 = Math.min(work.width, crop.x + crop.w);
  const sy1 = Math.min(work.height, crop.y + crop.h);
  if (sx1 > sx0 && sy1 > sy0) {
    const dx = ((sx0 - crop.x) / crop.w) * dstW;
    const dy = ((sy0 - crop.y) / crop.h) * dstH;
    const dw = ((sx1 - sx0) / crop.w) * dstW;
    const dh = ((sy1 - sy0) / crop.h) * dstH;
    ctx.drawImage(work, sx0, sy0, sx1 - sx0, sy1 - sy0, dx, dy, dw, dh);
  }
}

function encodeSafeJpeg(canvas) {
  const tryCanvas = (c) => {
    for (const q of QUALITIES) {
      const url = c.toDataURL('image/jpeg', q);
      if (!url.includes('NaN') && !url.includes('undefined')) return { url, quality: q };
    }
    return null;
  };
  const direct = tryCanvas(canvas);
  if (direct) return direct;

  // Deterministic 1-LSB corner pixel nudge fallback (mirrors encodeSafeWebp) if every
  // primary quality step happens to emit 'NaN' or 'undefined' in base64.
  const scratch = document.createElement('canvas');
  scratch.width = canvas.width;
  scratch.height = canvas.height;
  const sctx = scratch.getContext('2d');
  for (let attempt = 0; attempt < 32; attempt++) {
    sctx.clearRect(0, 0, scratch.width, scratch.height);
    sctx.drawImage(canvas, 0, 0);
    const bx = (attempt % 8) * 8;
    const by = Math.floor(attempt / 8) * 8;
    const delta = (attempt % 3) + 2;
    const p = sctx.getImageData(bx, by, 4, 4);
    for (let i = 0; i < p.data.length; i += 4) {
      p.data[i] = p.data[i] < 250 ? p.data[i] + delta : p.data[i] - delta;
      p.data[i + 1] = p.data[i + 1] < 250 ? p.data[i + 1] + delta : p.data[i + 1] - delta;
      p.data[i + 2] = p.data[i + 2] < 250 ? p.data[i + 2] + delta : p.data[i + 2] - delta;
    }
    sctx.putImageData(p, bx, by);
    const res = tryCanvas(scratch);
    if (res) return res;
  }
  throw new Error('Could not encode JPEG without NaN/undefined substring');
}

const WEBP_QUALITIES = [0.90, 0.89, 0.91, 0.88, 0.87, 0.92, 0.86, 0.85, 0.84, 0.93, 0.82];
function encodeSafeWebp(canvas) {
  const tryCanvas = (c, qs = WEBP_QUALITIES) => {
    for (const q of qs) {
      const url = c.toDataURL('image/webp', q);
      if (url.startsWith('data:image/webp;base64,') && !url.includes('NaN') && !url.includes('undefined')) {
        return { url, quality: q };
      }
    }
    return null;
  };
  const direct = tryCanvas(canvas);
  if (direct) return direct;

  // WebP's ALPH chunk is losslessly compressed independent of lossy RGB quality;
  // if its base64 happens to contain 'NaN' or 'undefined', deterministically nudge
  // a single pixel alpha + RGB LSB at primary quality to shift the ALPH/VP8 bitstreams fast.
  const scratch = document.createElement('canvas');
  scratch.width = canvas.width;
  scratch.height = canvas.height;
  const sctx = scratch.getContext('2d', { willReadFrequently: true });
  const cx = Math.floor(canvas.width / 2);
  const cy = Math.floor(canvas.height / 2);
  for (let attempt = 0; attempt < 48; attempt++) {
    sctx.clearRect(0, 0, scratch.width, scratch.height);
    sctx.drawImage(canvas, 0, 0);
    const px = (cx + attempt * 17) % scratch.width;
    const py = (cy + attempt * 11) % scratch.height;
    const p = sctx.getImageData(px, py, 1, 1);
    p.data[0] = p.data[0] ^ 1;
    if (p.data[3] === 255) {
      p.data[3] = 254 - (attempt % 3);
    } else if (p.data[3] === 0) {
      p.data[3] = 1 + (attempt % 3);
    } else {
      p.data[3] = Math.max(1, p.data[3] - 1 - (attempt % 2));
    }
    sctx.putImageData(p, px, py);
    const res = tryCanvas(scratch, [0.90, 0.89]);
    if (res) return res;
  }
  throw new Error('Could not encode alpha WebP without NaN/undefined substring');
}

async function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

(async () => {
  const photos = {};
  const headshots = {};
  const popouts = {};
  const meta = [];

  const hasAnyPopout = ENTRIES.some((e) => e.popout && e.popout.enabled);
  const rowH = 260;
  const sheet = document.getElementById('contact-sheet');
  sheet.width = hasAnyPopout ? 1840 : 1320;
  sheet.height = Math.max(rowH, ENTRIES.length * rowH);
  const sctx = sheet.getContext('2d');
  sctx.fillStyle = '#08090e';
  sctx.fillRect(0, 0, sheet.width, sheet.height);

  const zoomRowH = 436;
  const zoomSheet = document.getElementById('qa-zoom-sheet');
  zoomSheet.width = 1600;
  zoomSheet.height = Math.max(zoomRowH, ENTRIES.length * zoomRowH);
  const zctx = zoomSheet.getContext('2d');
  zctx.fillStyle = '#08090e';
  zctx.fillRect(0, 0, zoomSheet.width, zoomSheet.height);

  for (let i = 0; i < ENTRIES.length; i++) {
    const entry = ENTRIES[i];
    const img = await loadImage(entry.dataUrl);
    const work = document.createElement('canvas');
    work.width = img.width;
    work.height = img.height;
    const wctx = work.getContext('2d');
    wctx.drawImage(img, 0, 0);
    const rawData = wctx.getImageData(0, 0, work.width, work.height);
    const rawCopy = new ImageData(new Uint8ClampedArray(rawData.data), rawData.width, rawData.height);
    const { imgData: matteData, mode } = removeBackdrop(rawData, entry.backdrop);
    const fullCrop = entry.fullCrop || { x: 0, y: 0, w: work.width, h: work.height };
    const fullDim = computeFullPortraitDimensions(fullCrop.w, fullCrop.h);
    const naturalEdgeCfg =
      entry.backdrop && entry.backdrop.naturalEdgeCrop !== undefined
        ? entry.backdrop.naturalEdgeCrop
        : work.width / work.height >= 0.92 || (entry.popout && entry.popout.enabled)
          ? {}
          : false;
    const tapered = taperSquareEdgeEffects(matteData, naturalEdgeCfg);
    const imgData = new ImageData(tapered.data, tapered.width, tapered.height);
    const qa = analyzePortraitQuality(rawCopy, imgData, mode, fullDim.layout);
    wctx.putImageData(imgData, 0, 0);

    // 1. Full Portrait (720x720 for 1:1 square; 480px wide for legacy 2:3 vertical)
    const fullW = fullDim.width;
    const fullH = fullDim.height;
    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = fullW;
    fullCanvas.height = fullH;
    const fctx = fullCanvas.getContext('2d');
    paintRadialBackdrop(fctx, fullW, fullH);
    drawCropped(fctx, work, fullCrop, fullW, fullH);
    const fullEnc = encodeSafeJpeg(fullCanvas);
    photos[entry.key] = fullEnc.url;

    // 2. Headshot (480x600 4:5)
    const crop = entry.crop || computeAutoHeadshotCrop(imgData);
    const hsCanvas = document.createElement('canvas');
    hsCanvas.width = 480;
    hsCanvas.height = 600;
    const hctx = hsCanvas.getContext('2d');
    paintRadialBackdrop(hctx, 480, 600);
    drawCropped(hctx, work, crop, 480, 600);
    const hsEnc = encodeSafeJpeg(hsCanvas);
    headshots[entry.key] = hsEnc.url;

    // 3. Render Raw | Prev Full | New Full (3:4 cover) | Prev Headshot | New Headshot (4:5) | HUD (1:1) | Token (5:6)
    const ry = i * rowH + 16;
    const qaTag = qa.errors.length ? 'FAIL' : qa.warnings.length ? 'WARN' : 'PASS';
    sctx.fillStyle = qa.errors.length ? '#f87171' : qa.warnings.length ? '#fbbf24' : '#4ade80';
    sctx.font = 'bold 13px monospace';
    sctx.fillText(
      entry.key + ' [' + qaTag + ' ' + mode + ' full=' + fullW + 'x' + fullH + ' (' + fullDim.layout + ') crop=' + crop.x + ',' + crop.y + ',' + crop.w + 'x' + crop.h + ' clip=T' + Math.round(qa.metrics.topClip * 100) + '%/L' + Math.round(qa.metrics.leftClip * 100) + '%/R' + Math.round(qa.metrics.rightClip * 100) + '% ink=' + Math.round(qa.metrics.heavyInkRatio * 100) + '%]',
      16,
      ry
    );

    // Raw Source (fit 150x220; for 1:1 square, show subtle dashed inner 2:3 card-band guides)
    const rawRatio = Math.min(150 / img.width, 220 / img.height);
    const rawDrawW = Math.round(img.width * rawRatio);
    const rawDrawH = Math.round(img.height * rawRatio);
    const rawDrawX = 16 + Math.round((150 - rawDrawW) / 2);
    const rawDrawY = ry + 10 + Math.round((220 - rawDrawH) / 2);
    sctx.drawImage(img, rawDrawX, rawDrawY, rawDrawW, rawDrawH);
    if (img.width / img.height >= 0.92) {
      const innerW = rawDrawH * (2 / 3);
      const gxL = Math.round(rawDrawX + (rawDrawW - innerW) / 2);
      const gxR = Math.round(rawDrawX + (rawDrawW + innerW) / 2);
      sctx.save();
      sctx.strokeStyle = 'rgba(77, 230, 209, 0.72)';
      sctx.lineWidth = 1;
      sctx.setLineDash([4, 3]);
      sctx.beginPath();
      sctx.moveTo(gxL, rawDrawY); sctx.lineTo(gxL, rawDrawY + rawDrawH);
      sctx.moveTo(gxR, rawDrawY); sctx.lineTo(gxR, rawDrawY + rawDrawH);
      sctx.stroke();
      sctx.restore();
    }

    // Prev Full (3:4 cover top-center)
    if (entry.prevFullUrl) {
      const pf = await loadImage(entry.prevFullUrl);
      const pr = computeCoverTopCenterSrcRect(pf.width, pf.height, 165, 220);
      sctx.drawImage(pf, pr.sx, pr.sy, pr.sw, pr.sh, 184, ry + 10, 165, 220);
    }
    // New Full (3:4 cover top-center — zero stretch on 1:1 square inputs)
    const nr = computeCoverTopCenterSrcRect(fullW, fullH, 165, 220);
    sctx.drawImage(fullCanvas, nr.sx, nr.sy, nr.sw, nr.sh, 365, ry + 10, 165, 220);

    // Prev Headshot
    if (entry.prevHeadshotUrl) {
      const ph = await loadImage(entry.prevHeadshotUrl);
      sctx.drawImage(ph, 0, 0, 480, 600, 550, ry + 10, 176, 220);
    }
    // New Headshot (4:5)
    sctx.drawImage(hsCanvas, 0, 0, 480, 600, 742, ry + 10, 176, 220);

    // HUD 1:1 top slice (140x140)
    sctx.drawImage(hsCanvas, 0, 0, 480, 480, 938, ry + 10, 140, 140);
    // Token 5:6 (150x180)
    sctx.drawImage(hsCanvas, 0, 0, 480, 576, 1098, ry + 10, 150, 180);

    // 4. Optional Two-Layer Transparent Pop-Out Cutout (alpha WebP base + masked overhang)
    let popoutMeta = null;
    if (entry.popout && entry.popout.enabled) {
      const baseCanvas = document.createElement('canvas');
      baseCanvas.width = fullW;
      baseCanvas.height = fullH;
      const bctx = baseCanvas.getContext('2d');
      drawCropped(bctx, work, fullCrop, fullW, fullH);
      const baseEnc = encodeSafeWebp(baseCanvas);

      const overhangCanvas = document.createElement('canvas');
      overhangCanvas.width = fullW;
      overhangCanvas.height = fullH;
      const octx = overhangCanvas.getContext('2d');
      const basePixels = bctx.getImageData(0, 0, fullW, fullH);
      const masked = applyOverhangMask(basePixels, entry.popout.overhangMask || {});
      octx.putImageData(new ImageData(masked.data, masked.width, masked.height), 0, 0);
      const overhangEnc = encodeSafeWebp(overhangCanvas);

      const panX = typeof entry.popout.panX === 'string' ? entry.popout.panX : '0%';
      const zoomHeight = typeof entry.popout.zoomHeight === 'string' ? entry.popout.zoomHeight : '114%';
      popouts[entry.key] = {
        base: baseEnc.url,
        overhang: overhangEnc.url,
        panX,
        zoomHeight,
      };
      popoutMeta = {
        size: [fullW, fullH],
        panX,
        zoomHeight,
        baseQuality: baseEnc.quality,
        overhangQuality: overhangEnc.quality,
      };

      // Draw Base, Overhang, and Live 3:4 Breakout Preview onto contact sheet
      sctx.fillStyle = '#121826';
      sctx.fillRect(1272, ry + 10, 160, 160);
      sctx.drawImage(baseCanvas, 1272, ry + 10, 160, 160);
      sctx.fillStyle = '#121826';
      sctx.fillRect(1448, ry + 10, 160, 160);
      sctx.drawImage(overhangCanvas, 1448, ry + 10, 160, 160);

      // Live 3:4 Two-Layer Sandwich Preview
      const fx = 1656, fy = ry + 36, fw = 126, fh = 168;
      const zoomNum = (parseFloat(zoomHeight) || 114) / 100;
      const panNum = (parseFloat(panX) || 0) / 100;
      const artH = fh * zoomNum;
      const artW = artH * (fullW / fullH);
      const artX = fx + fw / 2 - artW / 2 + artW * panNum;
      const artY = fy + fh - artH;
      sctx.save();
      sctx.fillStyle = '#070b14';
      sctx.fillRect(fx, fy, fw, fh);
      sctx.beginPath();
      sctx.rect(fx, fy, fw, fh);
      sctx.clip();
      sctx.drawImage(baseCanvas, artX, artY, artW, artH);
      sctx.restore();
      sctx.strokeStyle = '#4de6d1';
      sctx.lineWidth = 2;
      sctx.strokeRect(fx, fy, fw, fh);
      sctx.drawImage(overhangCanvas, artX, artY, artW, artH);
    }

    // 5. Render High-Resolution QA Zoom Inspection Sheet (Face | Left Wing/Hand | Right Wing/Hand | Lower Torso/Waist)
    const zy = i * zoomRowH;
    zctx.fillStyle = '#111625';
    zctx.fillRect(0, zy, zoomSheet.width, 38);
    const zTag = qa.errors.length ? 'FAIL' : qa.warnings.length ? 'WARN' : 'PASS';
    zctx.fillStyle = qa.errors.length ? '#f87171' : qa.warnings.length ? '#fbbf24' : '#4ade80';
    zctx.font = 'bold 14px monospace';
    const qaIssues = [...qa.errors.map((e) => 'ERR:' + e.code), ...qa.warnings.map((w) => 'WARN:' + w.code)].join(', ') || 'none';
    zctx.fillText(
      entry.key + ' [' + zTag + '] mode=' + mode + ' clip(T/L/R)=' + (qa.metrics.topClip * 100).toFixed(1) + '%/' + (qa.metrics.leftClip * 100).toFixed(1) + '%/' + (qa.metrics.rightClip * 100).toFixed(1) + '% ink=' + (qa.metrics.heavyInkRatio * 100).toFixed(1) + '% issues=[' + qaIssues + ']',
      16,
      zy + 24
    );
    const faceSize = Math.round(Math.min(img.width, img.height) * 0.44);
    const faceCx = crop.x + crop.w / 2;
    const faceCy = crop.y + crop.h * 0.36;
    const fx0 = Math.max(0, Math.min(img.width - faceSize, Math.round(faceCx - faceSize / 2)));
    const fy0 = Math.max(0, Math.min(img.height - faceSize, Math.round(faceCy - faceSize / 2)));
    const wingSize = Math.round(Math.min(img.width, img.height) * 0.56);
    const wingY = Math.max(0, Math.min(img.height - wingSize, Math.round(img.height * 0.28)));
    const lowerSize = Math.round(Math.min(img.width, img.height) * 0.54);
    const lowerX = Math.max(0, Math.round((img.width - lowerSize) / 2));
    const lowerY = Math.max(0, img.height - lowerSize);
    const zoomTiles = [
      { label: 'FACE & EYES (2x)', sx: fx0, sy: fy0, sw: faceSize, sh: faceSize },
      { label: 'LEFT ARM / HAND / WEAPON (2x)', sx: 0, sy: wingY, sw: wingSize, sh: wingSize },
      { label: 'RIGHT ARM / HAND / WEAPON (2x)', sx: Math.max(0, img.width - wingSize), sy: wingY, sw: wingSize, sh: wingSize },
      { label: 'LOWER TORSO / BELT / CROP (2x)', sx: lowerX, sy: lowerY, sw: lowerSize, sh: lowerSize },
    ];
    for (let t = 0; t < zoomTiles.length; t++) {
      const tile = zoomTiles[t];
      const tx = 16 + t * 394;
      const ty = zy + 46;
      zctx.fillStyle = '#05060a';
      zctx.fillRect(tx, ty, 380, 380);
      zctx.drawImage(img, tile.sx, tile.sy, tile.sw, tile.sh, tx, ty, 380, 380);
      zctx.strokeStyle = '#334155';
      zctx.lineWidth = 1;
      zctx.strokeRect(tx, ty, 380, 380);
      zctx.fillStyle = 'rgba(8, 9, 14, 0.78)';
      zctx.fillRect(tx + 4, ty + 4, 240, 20);
      zctx.fillStyle = '#e2e8f0';
      zctx.font = 'bold 11px monospace';
      zctx.fillText(tile.label, tx + 10, ty + 18);
    }

    meta.push({ key: entry.key, mode, layout: fullDim.layout, fullSize: [fullW, fullH], fullCrop, crop, fullQuality: fullEnc.quality, hsQuality: hsEnc.quality, taperedEdges: tapered.taperedEdges, popout: popoutMeta, qa });
  }

  window.__PORTRAIT_RESULTS = { photos, headshots, popouts, meta };
  if (${autoSave ? 'true' : 'false'}) {
    try {
      const sheetPng = sheet.toDataURL('image/png');
      await fetch('/save-sheet', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: sheetPng,
      });
    } catch {}
    try {
      const zoomPng = zoomSheet.toDataURL('image/png');
      await fetch('/save-zoom-sheet', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: zoomPng,
      });
    } catch {}
    await fetch('/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(window.__PORTRAIT_RESULTS),
    });
  }
  document.getElementById('status').textContent = 'ready:' + ENTRIES.length;
})().catch(async (err) => {
  const msg = err && err.stack ? err.stack : String(err);
  document.getElementById('status').textContent = 'error:' + msg;
  if (${autoSave ? 'true' : 'false'}) {
    try {
      await fetch('/error', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: msg,
      });
    } catch {}
  }
  console.error(err);
});
</script>
</body>
</html>`;
}

function updatePortraitsFile(results, unlockKeys = new Set(), options = {}) {
  const src = fs.readFileSync(PORTRAITS_FILE, 'utf8');
  let next = src;

  const hasManifest = fs.existsSync(DEFAULT_MANIFEST_FILE);
  const manifest = hasManifest ? loadManifest(DEFAULT_MANIFEST_FILE) : null;

  const affectedKeys = new Set([
    ...Object.keys(results.photos || {}),
    ...Object.keys(results.headshots || {}),
    ...Object.keys(results.popouts || {}),
  ]);

  if (!options.allowQaErrors && Array.isArray(results.meta)) {
    const qaFailures = [];
    for (const m of results.meta) {
      if (!m || !affectedKeys.has(m.key) || !m.qa || !Array.isArray(m.qa.errors) || !m.qa.errors.length) continue;
      qaFailures.push(`${m.key}: ${m.qa.errors.map((e) => `${e.code} (${e.message})`).join('; ')}`);
    }
    if (qaFailures.length > 0) {
      throw new Error(
        `Refusing to apply portrait(s) with blocking automated QA errors:\n  - ${qaFailures.join('\n  - ')}\nFix the raw source art or pass --allow-qa-errors to override explicitly.`
      );
    }
  }

  if (manifest) {
    const blocked = [];
    for (const k of affectedKeys) {
      const entry = manifest.fighters[k];
      if (entry && entry.locked && !unlockKeys.has(k)) {
        blocked.push(k);
      }
    }
    if (blocked.length > 0) {
      throw new Error(
        `Refusing to overwrite locked fighter(s): ${blocked.join(', ')}. Pass --unlock ${blocked.join(',')} or run --unlock first.`
      );
    }
  }

  const writeStaticPortrait = (subdir, filename, dataUri, expectedMime) => {
    const prefix = `data:${expectedMime};base64,`;
    if (typeof dataUri !== 'string' || !dataUri.startsWith(prefix) || dataUri.includes('NaN') || dataUri.includes('undefined')) {
      throw new Error(`Invalid portrait payload for ${subdir}/${filename}`);
    }
    const dir = path.join(PUBLIC_PORTRAITS_DIR, subdir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, filename), Buffer.from(dataUri.slice(prefix.length), 'base64'));
    return `/assets/portraits/${subdir}/${filename}`;
  };

  const upsertMapEntries = (text, mapName, additions, subdir) => {
    if (!additions || !Object.keys(additions).length) return text;
    const re = new RegExp(`(const\\s+${mapName}\\s*=\\s*\\{)([\\s\\S]*?)(\\n\\};)`);
    const match = text.match(re);
    if (!match) throw new Error(`Could not find ${mapName} object in game/portraits.js`);

    const lines = match[2].split('\n').filter((l) => l.trim().length > 0);
    const orderedKeys = [];
    const entryMap = new Map();
    for (const line of lines) {
      const km = line.match(/^\s*([a-z0-9_]+)\s*:/i);
      if (km) {
        orderedKeys.push(km[1]);
        entryMap.set(km[1], line);
      }
    }
    for (const [k, val] of Object.entries(additions)) {
      const urlPath = writeStaticPortrait(subdir, `${k}.jpg`, val, 'image/jpeg');
      if (!entryMap.has(k)) orderedKeys.push(k);
      entryMap.set(k, `  ${k}: '${urlPath}',`);
    }
    const rebuilt = orderedKeys.map((k) => entryMap.get(k)).join('\n');
    return text.replace(re, `$1\n${rebuilt}$3`);
  };

  const upsertPopoutEntries = (text, additions) => {
    if (!additions || !Object.keys(additions).length) return text;
    let out = text;
    const re = /(const\s+FIGHTER_POPOUTS\s*=\s*\{)([\s\S]*?)(\n\};)/;
    if (!re.test(out)) {
      out =
        out.trimEnd() +
        `\n\n// FIGHTER_POPOUTS: optional two-layer transparent alpha-WebP cutout sets (base + overhang)\n` +
        `// for 1:1 square fighters configured with out-of-bounds Fighter Preview breakouts.\n` +
        `const FIGHTER_POPOUTS = {\n};\n`;
    }
    const match = out.match(re);
    const lines = match[2].split('\n').filter((l) => l.trim().length > 0);
    const orderedKeys = [];
    const entryMap = new Map();
    for (const line of lines) {
      const km = line.match(/^\s*([a-z0-9_]+)\s*:/i);
      if (km) {
        orderedKeys.push(km[1]);
        entryMap.set(km[1], line);
      }
    }
    for (const [k, obj] of Object.entries(additions)) {
      if (!obj) throw new Error(`Invalid pop-out payload for FIGHTER_POPOUTS.${k}`);
      const baseUrl = writeStaticPortrait('popouts', `${k}_base.webp`, obj.base, 'image/webp');
      const overhangUrl = writeStaticPortrait('popouts', `${k}_overhang.webp`, obj.overhang, 'image/webp');
      const panX = typeof obj.panX === 'string' ? obj.panX : '0%';
      const zoomHeight = typeof obj.zoomHeight === 'string' ? obj.zoomHeight : '114%';
      if (!entryMap.has(k)) orderedKeys.push(k);
      entryMap.set(
        k,
        `  ${k}: { base: '${baseUrl}', overhang: '${overhangUrl}', panX: '${panX}', zoomHeight: '${zoomHeight}' },`
      );
    }
    const rebuilt = orderedKeys.map((k) => entryMap.get(k)).join('\n');
    return out.replace(re, `$1\n${rebuilt}$3`);
  };

  next = upsertMapEntries(next, 'FIGHTER_PHOTOS', results.photos, 'photos');
  next = upsertMapEntries(next, 'FIGHTER_HEADSHOTS', results.headshots, 'headshots');
  next = upsertPopoutEntries(next, results.popouts);
  new vm.Script(next, { filename: 'portraits.js' });
  fs.writeFileSync(PORTRAITS_FILE, next, 'utf8');

  if (manifest) {
    const maps = loadPortraitsMaps(next);
    for (const k of affectedKeys) {
      if (!manifest.fighters[k]) continue;
      if (unlockKeys.has(k)) {
        manifest.fighters[k].locked = false;
      }
      if (maps.photos[k]) manifest.fighters[k].fullHash = sha256(resolvePortraitDataUri(maps.photos[k], 'image/jpeg'));
      if (maps.headshots[k]) manifest.fighters[k].headshotHash = sha256(resolvePortraitDataUri(maps.headshots[k], 'image/jpeg'));
      if (maps.popouts[k] && manifest.fighters[k].popout) {
        manifest.fighters[k].popout.baseHash = sha256(resolvePortraitDataUri(maps.popouts[k].base, 'image/webp'));
        manifest.fighters[k].popout.overhangHash = sha256(resolvePortraitDataUri(maps.popouts[k].overhang, 'image/webp'));
      }
    }
    saveManifest(manifest, DEFAULT_MANIFEST_FILE);
  }
}

function resolveStageEntries(manifestArg, onlyKeys, forceStage) {
  const manifestPath =
    manifestArg === true
      ? DEFAULT_MANIFEST_FILE
      : path.resolve(process.cwd(), String(manifestArg));
  const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  if (Array.isArray(raw)) {
    const filtered = onlyKeys.length ? raw.filter((e) => onlyKeys.includes(e.key)) : raw;
    return { entries: filtered, skippedLocked: [] };
  }

  if (!raw || typeof raw !== 'object' || !raw.fighters) {
    throw new Error(`Unrecognized manifest format in ${manifestPath}`);
  }

  const entries = [];
  const skippedLocked = [];
  const blockedLocked = [];

  for (const [key, f] of Object.entries(raw.fighters)) {
    if (onlyKeys.length && !onlyKeys.includes(key)) continue;
    if (f.locked && !forceStage) {
      if (onlyKeys.length) {
        blockedLocked.push(key);
      } else {
        skippedLocked.push(key);
      }
      continue;
    }
    entries.push({
      key,
      src: f.sourcePath,
      fullCrop: f.fullCrop || null,
      crop: f.crop || null,
      backdrop: f.backdrop || undefined,
      popout: f.popout || null,
    });
  }

  if (blockedLocked.length > 0) {
    throw new Error(
      `Requested fighter(s) are locked: ${blockedLocked.join(', ')}. Run --unlock ${blockedLocked.join(',')} or pass --force-stage.`
    );
  }

  return { entries, skippedLocked };
}

function runAudit(outDir, compareRef) {
  fs.mkdirSync(path.join(outDir, 'head'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'prev'), { recursive: true });

  const headCode = fs.readFileSync(PORTRAITS_FILE, 'utf8');
  const headMaps = loadPortraitsMaps(headCode);

  let prevMaps = { photos: {}, headshots: {} };
  let hasPrev = false;
  if (compareRef) {
    try {
      const prevCode = execSync(`git show ${compareRef}:game/portraits.js`, {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 50 * 1024 * 1024,
      });
      prevMaps = loadPortraitsMaps(prevCode);
      hasPrev = true;
    } catch (err) {
      console.warn(`Warning: could not load ${compareRef}:game/portraits.js (${err.message}). Continuing without comparison ref.`);
    }
  }

  const manifest = fs.existsSync(DEFAULT_MANIFEST_FILE) ? loadManifest(DEFAULT_MANIFEST_FILE) : { fighters: {} };
  const keys = Object.keys(headMaps.photos);
  const report = {
    generatedAt: new Date().toISOString(),
    compareRef: hasPrev ? compareRef : null,
    totalFighters: keys.length,
    fighters: [],
  };

  for (const key of keys) {
    const headFullBuf = decodeDataUriJpeg(headMaps.photos[key]);
    const headHsBuf = decodeDataUriJpeg(headMaps.headshots[key]);
    const headFullDim = parseJpegDimensions(headFullBuf);
    const headHsDim = parseJpegDimensions(headHsBuf);

    fs.writeFileSync(path.join(outDir, 'head', `${key}_full.jpg`), headFullBuf);
    fs.writeFileSync(path.join(outDir, 'head', `${key}_headshot.jpg`), headHsBuf);

    let prevFullBytes = null;
    let prevHsBytes = null;
    let fullChanged = null;
    let headshotChanged = null;

    if (hasPrev && prevMaps.photos[key] && prevMaps.headshots[key]) {
      const prevFullBuf = decodeDataUriJpeg(prevMaps.photos[key]);
      const prevHsBuf = decodeDataUriJpeg(prevMaps.headshots[key]);
      prevFullBytes = prevFullBuf.length;
      prevHsBytes = prevHsBuf.length;
      fullChanged = sha256(resolvePortraitDataUri(headMaps.photos[key], 'image/jpeg')) !== sha256(resolvePortraitDataUri(prevMaps.photos[key], 'image/jpeg'));
      headshotChanged = sha256(resolvePortraitDataUri(headMaps.headshots[key], 'image/jpeg')) !== sha256(resolvePortraitDataUri(prevMaps.headshots[key], 'image/jpeg'));
      fs.writeFileSync(path.join(outDir, 'prev', `${key}_full.jpg`), prevFullBuf);
      fs.writeFileSync(path.join(outDir, 'prev', `${key}_headshot.jpg`), prevHsBuf);
    }

    const mEntry = manifest.fighters[key];
    const rawRel = mEntry ? path.relative(outDir, path.join(ROOT, mEntry.sourcePath)).replace(/\\/g, '/') : '';

    report.fighters.push({
      key,
      status: mEntry ? mEntry.status : 'unknown',
      locked: mEntry ? Boolean(mEntry.locked) : false,
      rawRel,
      headFull: { width: headFullDim.width, height: headFullDim.height, bytes: headFullBuf.length },
      headHs: { width: headHsDim.width, height: headHsDim.height, bytes: headHsBuf.length },
      prevFullBytes,
      prevHsBytes,
      fullDeltaBytes: prevFullBytes !== null ? headFullBuf.length - prevFullBytes : null,
      hsDeltaBytes: prevHsBytes !== null ? headHsBuf.length - prevHsBytes : null,
      fullChanged,
      headshotChanged,
    });
  }

  fs.writeFileSync(path.join(outDir, 'audit-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

  const rowsHtml = report.fighters
    .map((f) => {
      const changedBadge =
        f.fullChanged || f.headshotChanged
          ? `<span class="badge changed">CHANGED (${f.fullChanged ? 'Full' : ''}${f.fullChanged && f.headshotChanged ? '+' : ''}${f.headshotChanged ? 'HS' : ''})</span>`
          : `<span class="badge same">UNCHANGED</span>`;
      const prevFullCell = f.prevFullBytes !== null
        ? `<img src="prev/${f.key}_full.jpg" loading="lazy"><div class="meta">${(f.prevFullBytes / 1024).toFixed(1)} KB</div>`
        : `<div class="meta">N/A</div>`;
      const prevHsCell = f.prevHsBytes !== null
        ? `<img src="prev/${f.key}_headshot.jpg" loading="lazy"><div class="meta">${(f.prevHsBytes / 1024).toFixed(1)} KB</div>`
        : `<div class="meta">N/A</div>`;
      return `
      <div class="row">
        <div class="row-head">
          <strong>${f.key}</strong>
          ${changedBadge}
          <span class="meta">status=${f.status} | locked=${f.locked} | Full=${f.headFull.width}x${f.headFull.height} (${(f.headFull.bytes / 1024).toFixed(1)} KB${f.fullDeltaBytes !== null ? `, Δ${f.fullDeltaBytes >= 0 ? '+' : ''}${f.fullDeltaBytes}B` : ''}) | HS=${f.headHs.width}x${f.headHs.height} (${(f.headHs.bytes / 1024).toFixed(1)} KB${f.hsDeltaBytes !== null ? `, Δ${f.hsDeltaBytes >= 0 ? '+' : ''}${f.hsDeltaBytes}B` : ''})</span>
        </div>
        <div class="grid">
          <div class="cell"><div class="lbl">Raw Source</div>${f.rawRel ? `<img src="${f.rawRel}" loading="lazy">` : 'Missing'}</div>
          <div class="cell"><div class="lbl">Prev Full</div>${prevFullCell}</div>
          <div class="cell"><div class="lbl">HEAD Full</div><img src="head/${f.key}_full.jpg" loading="lazy"></div>
          <div class="cell"><div class="lbl">Prev Headshot</div>${prevHsCell}</div>
          <div class="cell"><div class="lbl">HEAD Headshot</div><img src="head/${f.key}_headshot.jpg" loading="lazy"></div>
        </div>
      </div>`;
    })
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Exceed Revival — 41-Fighter Portrait Audit</title>
<style>
  body { margin: 0; padding: 20px; background: #08090e; color: #e2e8f0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  h1 { margin: 0 0 8px; font-size: 18px; }
  .summary { color: #94a3b8; font-size: 13px; margin-bottom: 20px; }
  .row { border: 1px solid #1e293b; border-radius: 8px; padding: 12px; margin-bottom: 16px; background: #0f172a; }
  .row-head { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 10px; }
  .badge { padding: 2px 8px; border-radius: 4px; font-size: 11px; font-weight: bold; }
  .badge.changed { background: #7c2d12; color: #fed7aa; }
  .badge.same { background: #1e293b; color: #94a3b8; }
  .meta { font-size: 12px; color: #94a3b8; }
  .grid { display: grid; grid-template-columns: repeat(5, minmax(140px, 1fr)); gap: 10px; align-items: start; }
  .cell { background: #08090e; border: 1px solid #1e293b; border-radius: 6px; padding: 6px; text-align: center; }
  .lbl { font-size: 11px; color: #cbd5e1; margin-bottom: 6px; }
  img { max-width: 100%; max-height: 240px; object-fit: contain; display: block; margin: 0 auto; }
</style>
</head>
<body>
  <h1>41-Fighter Portrait Audit (${compareRef || 'HEAD only'} → HEAD)</h1>
  <div class="summary">Generated ${report.generatedAt} • Changed Full: ${report.fighters.filter((f) => f.fullChanged).length} • Changed Headshots: ${report.fighters.filter((f) => f.headshotChanged).length}</div>
  ${rowsHtml}
</body>
</html>`;

  fs.writeFileSync(path.join(outDir, 'audit.html'), html, 'utf8');
  console.log(`Audit complete: ${report.totalFighters} fighters -> ${path.relative(ROOT, path.join(outDir, 'audit.html'))}`);
}

function runCli() {
const args = parseArgs(process.argv.slice(2));

if (args.ingest) {
  const key = String(args.ingest);
  const rawSrc = args._[0];
  if (!rawSrc) {
    console.error('Usage: node scripts/import-portraits.mjs --ingest <key> <rawFilePath>');
    process.exit(1);
  }
  const absSrc = path.resolve(process.cwd(), rawSrc);
  if (!fs.existsSync(absSrc)) {
    console.error(`Missing raw file: ${absSrc}`);
    process.exit(1);
  }
  const ext = path.extname(absSrc).toLowerCase() || '.png';
  fs.mkdirSync(RAW_DIR, { recursive: true });
  const manifest = loadManifest(DEFAULT_MANIFEST_FILE);
  const existingEntry = manifest.fighters[key];
  const existingRawAbs = existingEntry && existingEntry.sourcePath ? path.join(ROOT, existingEntry.sourcePath) : null;
  if (existingRawAbs && fs.existsSync(existingRawAbs)) {
    fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
    const oldExt = path.extname(existingRawAbs).toLowerCase() || '.jpg';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupAbs = path.join(ARCHIVE_DIR, `${key}.${stamp}${oldExt}`);
    fs.copyFileSync(existingRawAbs, backupAbs);
    console.log(`Archived previous raw ${key} -> ${path.relative(ROOT, backupAbs)}`);
  }
  const destAbs = path.join(RAW_DIR, `${key}${ext}`);
  fs.copyFileSync(absSrc, destAbs);

  const prev = existingEntry || {
    backdrop: { mode: 'auto', removeInteriorPockets: true, edgeDecontam: true, protectRects: [] },
    fullCrop: null,
    crop: null,
    fullHash: '',
    headshotHash: '',
    notes: '',
  };
  manifest.fighters[key] = {
    ...prev,
    sourcePath: `assets/portraits/raw/${key}${ext}`,
    status: 'unaudited',
    locked: false,
  };
  saveManifest(manifest, DEFAULT_MANIFEST_FILE);
  console.log(`Ingested ${key} -> assets/portraits/raw/${key}${ext} (status=unaudited, locked=false)`);
} else if (args.rollback) {
  const key = String(args.rollback);
  if (!fs.existsSync(ARCHIVE_DIR)) {
    console.error(`No archive directory found at ${path.relative(ROOT, ARCHIVE_DIR)}`);
    process.exit(1);
  }
  const matches = fs.readdirSync(ARCHIVE_DIR)
    .filter((f) => f.startsWith(`${key}.`))
    .sort();
  if (!matches.length) {
    console.error(`No archived raw portrait found for "${key}" in ${path.relative(ROOT, ARCHIVE_DIR)}`);
    process.exit(1);
  }
  const latest = matches[matches.length - 1];
  const latestAbs = path.join(ARCHIVE_DIR, latest);
  const ext = path.extname(latest).toLowerCase() || '.jpg';
  const destAbs = path.join(RAW_DIR, `${key}${ext}`);
  fs.copyFileSync(latestAbs, destAbs);
  const manifest = loadManifest(DEFAULT_MANIFEST_FILE);
  if (!manifest.fighters[key]) throw new Error(`Unknown fighter key: ${key}`);
  manifest.fighters[key].sourcePath = `assets/portraits/raw/${key}${ext}`;
  manifest.fighters[key].status = 'unaudited';
  manifest.fighters[key].locked = false;
  saveManifest(manifest, DEFAULT_MANIFEST_FILE);
  console.log(`Rolled back ${key} from ${path.relative(ROOT, latestAbs)} -> assets/portraits/raw/${key}${ext} (status=unaudited, locked=false)`);
} else if (args.unlock && !args.apply) {
  const keys = parseKeyList(args.unlock);
  if (!keys.length) {
    console.error('Usage: node scripts/import-portraits.mjs --unlock <k1,k2>');
    process.exit(1);
  }
  const manifest = loadManifest(DEFAULT_MANIFEST_FILE);
  for (const k of keys) {
    if (!manifest.fighters[k]) throw new Error(`Unknown fighter key: ${k}`);
    manifest.fighters[k].locked = false;
  }
  saveManifest(manifest, DEFAULT_MANIFEST_FILE);
  console.log(`Unlocked: ${keys.join(', ')}`);
} else if (args.lock) {
  const manifest = loadManifest(DEFAULT_MANIFEST_FILE);
  const keys = args.lock === 'all' ? Object.keys(manifest.fighters) : parseKeyList(args.lock);
  if (!keys.length) {
    console.error('Usage: node scripts/import-portraits.mjs --lock <k1,k2|all>');
    process.exit(1);
  }
  const maps = loadPortraitsMaps(fs.readFileSync(PORTRAITS_FILE, 'utf8'));
  for (const k of keys) {
    if (!manifest.fighters[k]) throw new Error(`Unknown fighter key: ${k}`);
    if (!maps.photos[k] || !maps.headshots[k]) {
      throw new Error(`Missing portrait data in game/portraits.js for ${k}`);
    }
    manifest.fighters[k].fullHash = sha256(resolvePortraitDataUri(maps.photos[k], 'image/jpeg'));
    manifest.fighters[k].headshotHash = sha256(resolvePortraitDataUri(maps.headshots[k], 'image/jpeg'));
    if (manifest.fighters[k].popout && manifest.fighters[k].popout.enabled) {
      const po = maps.popouts[k];
      if (!po || !po.base || !po.overhang) {
        throw new Error(`Missing FIGHTER_POPOUTS data in game/portraits.js for ${k}`);
      }
      manifest.fighters[k].popout.baseHash = sha256(resolvePortraitDataUri(po.base, 'image/webp'));
      manifest.fighters[k].popout.overhangHash = sha256(resolvePortraitDataUri(po.overhang, 'image/webp'));
    }
    manifest.fighters[k].status = 'approved';
    manifest.fighters[k].locked = true;
  }
  saveManifest(manifest, DEFAULT_MANIFEST_FILE);
  console.log(`Locked (${keys.length}): ${keys.join(', ')}`);
} else if (args['mark-needs-source']) {
  const keys = parseKeyList(args['mark-needs-source']);
  if (!keys.length) {
    console.error('Usage: node scripts/import-portraits.mjs --mark-needs-source <k1,k2>');
    process.exit(1);
  }
  const manifest = loadManifest(DEFAULT_MANIFEST_FILE);
  for (const k of keys) {
    if (!manifest.fighters[k]) throw new Error(`Unknown fighter key: ${k}`);
    manifest.fighters[k].status = 'needs-source';
    manifest.fighters[k].locked = false;
  }
  saveManifest(manifest, DEFAULT_MANIFEST_FILE);
  console.log(`Marked needs-source: ${keys.join(', ')}`);
} else if (args.audit) {
  const outDir = path.resolve(process.cwd(), String(args.out || '../.scratch/portrait-audit'));
  const compareRef = args['compare-ref'] ? String(args['compare-ref']) : 'adc29ad~1';
  runAudit(outDir, compareRef);
} else if (args['restore-from']) {
  const gitRef = String(args['restore-from']);
  const keys = parseKeyList(args.only);
  const part = String(args.part || 'both');
  if (!keys.length || !['full', 'headshot', 'both'].includes(part)) {
    console.error('Usage: node scripts/import-portraits.mjs --restore-from <gitRef> --only <k1,k2> [--part full|headshot|both]');
    process.exit(1);
  }
  const prevCode = execSync(`git show ${gitRef}:game/portraits.js`, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
  });
  const prevMaps = loadPortraitsMaps(prevCode);
  const photos = {};
  const headshots = {};
  for (const k of keys) {
    if (part === 'full' || part === 'both') {
      if (!prevMaps.photos[k]) throw new Error(`Missing FIGHTER_PHOTOS.${k} at ${gitRef}`);
      photos[k] = prevMaps.photos[k];
    }
    if (part === 'headshot' || part === 'both') {
      if (!prevMaps.headshots[k]) throw new Error(`Missing FIGHTER_HEADSHOTS.${k} at ${gitRef}`);
      headshots[k] = prevMaps.headshots[k];
    }
  }
  const unlockKeys = new Set(parseKeyList(args.unlock));
  updatePortraitsFile({ photos, headshots }, unlockKeys);
  console.log(`Restored (${part}) from ${gitRef} for: ${keys.join(', ')}`);
} else if (args.stage || args['stage-candidate']) {
  const runHeadless = Boolean(args['run-headless']);
  let entries = [];
  if (args['stage-candidate']) {
    const pairs = [];
    const candArg = String(args['stage-candidate']);
    if (candArg.includes('=')) {
      for (const tok of candArg.split(',').map((s) => s.trim()).filter(Boolean)) {
        const eq = tok.indexOf('=');
        if (eq <= 0) throw new Error(`Invalid --stage-candidate token "${tok}" (expected key=path)`);
        pairs.push([tok.slice(0, eq), tok.slice(eq + 1)]);
      }
    } else {
      const filePath = args._[0];
      if (!filePath) {
        console.error('Usage: node scripts/import-portraits.mjs --stage-candidate <key> <candidateFile> [--out dir] [--run-headless]');
        process.exit(1);
      }
      pairs.push([candArg, filePath]);
    }
    const manifest = fs.existsSync(DEFAULT_MANIFEST_FILE) ? loadManifest(DEFAULT_MANIFEST_FILE) : { fighters: {} };
    for (const [key, srcRel] of pairs) {
      const abs = path.resolve(process.cwd(), srcRel);
      if (!fs.existsSync(abs)) throw new Error(`Missing candidate file for ${key}: ${abs}`);
      const existing = manifest.fighters[key] || {};
      entries.push({
        key,
        src: abs,
        fullCrop: null,
        crop: null,
        backdrop: { mode: 'auto', removeInteriorPockets: true, edgeDecontam: true, protectRects: [] },
        popout: existing.popout || null,
      });
    }
  } else {
    const onlyKeys = parseKeyList(args.only);
    const forceStage = Boolean(args['force-stage']);
    const resolved = resolveStageEntries(args.stage, onlyKeys, forceStage);
    entries = resolved.entries;
    if (resolved.skippedLocked.length) {
      console.log(`Skipped ${resolved.skippedLocked.length} locked fighter(s): ${resolved.skippedLocked.join(', ')}`);
    }
    if (!entries.length) {
      console.log('No unlocked fighters to stage.');
      process.exit(0);
    }
  }
  const outDir = path.resolve(process.cwd(), String(args.out || '.playwright-cli/portrait-batch'));
  fs.mkdirSync(outDir, { recursive: true });
  const htmlPath = path.join(outDir, 'processor.html');
  const currentMaps = loadPortraitsMaps(fs.readFileSync(PORTRAITS_FILE, 'utf8'));
  fs.writeFileSync(htmlPath, buildProcessorHTML(entries, currentMaps, runHeadless), 'utf8');
  console.log(`Staged ${entries.length} portrait(s) at ${path.relative(ROOT, htmlPath)}`);

  if (runHeadless) {
    const outJson = path.join(outDir, 'results.json');
    if (fs.existsSync(outJson)) fs.unlinkSync(outJson);
    const chromeCandidates = [
      '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    ];
    let browserBin = chromeCandidates.find((p) => fs.existsSync(p));
    if (!browserBin && fs.existsSync('/ms-playwright')) {
      for (const dir of fs.readdirSync('/ms-playwright')) {
        const cand = path.join('/ms-playwright', dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
        if (fs.existsSync(cand)) { browserBin = cand; break; }
      }
    }
    if (!browserBin) {
      throw new Error('No headless Chrome/Edge binary found.');
    }

    let browserProc = null;
    let timeoutId = null;
    const outSheetPng = path.join(outDir, 'contact-sheet.png');
    const outZoomPng = path.join(outDir, 'qa-zoom-sheet.png');
    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/error') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const msg = Buffer.concat(chunks).toString('utf8');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ received: true }));
          clearTimeout(timeoutId);
          console.error(`Headless processor error:\n${msg}`);
          if (browserProc && !browserProc.killed) browserProc.kill();
          server.close(() => process.exit(1));
        });
        return;
      }
      if (req.method === 'POST' && req.url === '/save-sheet') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const dataUrl = Buffer.concat(chunks).toString('utf8');
          const m = dataUrl.match(/^data:image\/png;base64,(.+)$/);
          if (m) {
            fs.writeFileSync(outSheetPng, Buffer.from(m[1], 'base64'));
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ saved: path.relative(ROOT, outSheetPng) }));
        });
        return;
      }
      if (req.method === 'POST' && req.url === '/save-zoom-sheet') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const dataUrl = Buffer.concat(chunks).toString('utf8');
          const m = dataUrl.match(/^data:image\/png;base64,(.+)$/);
          if (m) {
            fs.writeFileSync(outZoomPng, Buffer.from(m[1], 'base64'));
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ saved: path.relative(ROOT, outZoomPng) }));
        });
        return;
      }
      if (req.method === 'POST' && req.url === '/save') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          fs.writeFileSync(outJson, body, 'utf8');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ saved: path.relative(ROOT, outJson) }));
          clearTimeout(timeoutId);
          try {
            const parsed = JSON.parse(body);
            for (const m of parsed.meta || []) {
              if (!m.qa) continue;
              const tag = m.qa.errors.length ? 'FAIL' : m.qa.warnings.length ? 'WARN' : 'PASS';
              const issueList = [...m.qa.errors.map((e) => `ERR:${e.code}`), ...m.qa.warnings.map((w) => `WARN:${w.code}`)].join(', ') || 'none';
              console.log(`  QA [${tag}] ${m.key}: mode=${m.mode} clip(T/L/R)=${(m.qa.metrics.topClip * 100).toFixed(1)}%/${(m.qa.metrics.leftClip * 100).toFixed(1)}%/${(m.qa.metrics.rightClip * 100).toFixed(1)}% ink=${(m.qa.metrics.heavyInkRatio * 100).toFixed(1)}% issues=[${issueList}]`);
            }
          } catch {}
          console.log(`Headless processing complete -> ${path.relative(ROOT, outJson)} & ${path.relative(ROOT, outZoomPng)}`);
          if (browserProc && !browserProc.killed) browserProc.kill();
          server.close(() => process.exit(0));
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(htmlPath));
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const url = `http://127.0.0.1:${addr.port}/processor.html`;
      const isHeadlessShell = path.basename(browserBin).includes('headless-shell');
      const browserArgs = isHeadlessShell
        ? ['--disable-gpu', '--no-sandbox', '--dump-dom', '--virtual-time-budget=120000', url]
        : ['--headless=new', '--disable-gpu', '--no-sandbox', '--virtual-time-budget=120000', url];
      browserProc = spawn(browserBin, browserArgs, { stdio: 'ignore' });
      timeoutId = setTimeout(() => {
        console.error('Timed out waiting for headless portrait processing (120s).');
        if (browserProc && !browserProc.killed) browserProc.kill();
        server.close(() => process.exit(1));
      }, 120000);
    });
  } else if (args.serve) {
    const port = Number(args.port || 3099);
    const server = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/save') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          const outJson = path.join(outDir, 'results.json');
          fs.writeFileSync(outJson, body, 'utf8');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ saved: path.relative(ROOT, outJson) }));
        });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(htmlPath));
    });
    server.listen(port, '127.0.0.1', () => {
      console.log(`Serving processor at http://127.0.0.1:${port}/processor.html`);
    });
  }
} else if (args.apply) {
  const resultsPath = path.resolve(process.cwd(), String(args.apply));
  const results = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
  const unlockKeys = new Set(parseKeyList(args.unlock));
  updatePortraitsFile(results, unlockKeys, { allowQaErrors: Boolean(args['allow-qa-errors']) });
  console.log(
    `Updated game/portraits.js (${Object.keys(results.photos || {}).length} full, ${Object.keys(results.headshots || {}).length} headshots, ${Object.keys(results.popouts || {}).length} popouts).`
  );
} else {
  console.log(
    'Usage:\n' +
    '  node scripts/import-portraits.mjs --stage-candidate <key> <candidateFile> [--out .playwright-cli/portrait-batch] [--run-headless]\n' +
    '  node scripts/import-portraits.mjs --ingest <key> <rawFilePath>\n' +
    '  node scripts/import-portraits.mjs --rollback <key>\n' +
    '  node scripts/import-portraits.mjs --unlock <k1,k2>\n' +
    '  node scripts/import-portraits.mjs --stage [manifestPath] [--only k1,k2] [--force-stage] [--out .playwright-cli/portrait-batch] [--run-headless|--serve --port 3099]\n' +
    '  node scripts/import-portraits.mjs --apply <results.json> [--unlock k1,k2] [--allow-qa-errors]\n' +
    '  node scripts/import-portraits.mjs --lock <k1,k2|all>\n' +
    '  node scripts/import-portraits.mjs --mark-needs-source <k1,k2>\n' +
    '  node scripts/import-portraits.mjs --audit [--out ../.scratch/portrait-audit] [--compare-ref adc29ad~1]'
  );
  process.exit(1);
}
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli();
}
