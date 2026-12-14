#!/usr/bin/env node
/* Difficulty-tier calibration for the DanZero AI.

   Every tier runs the same Q network; the tiers differ only in how the action
   index is sampled from the Q values (softmax temperature tau over the top-K
   actions, plus an epsilon chance of a uniform pick inside that top-K).

   This script runs the arena for a grid of (tau, K, epsilon) points against
   the greedy "master" seat and reports the win rate of each point, so the
   constants in shared/danzero-ai.js can be tuned to the targets in
   docs/DANZERO_INTEGRATION_PLAN.md (15% / 30% / 42%).

   Usage
   -----
     node scripts/calibrate.mjs --games 80 --concurrency 12
     node scripts/calibrate.mjs --verify --games 400 --concurrency 12
     node scripts/calibrate.mjs --grid "1:0.25:8:0.25,2:0.15:5:0.10"

   Result lines are printed as CSV-ish rows and (with --out) written to JSON.
*/
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const ARENA = path.join(ROOT, 'scripts/arena.mjs');

function parseArgs(argv) {
  const out = {
    games: 80, concurrency: Math.max(2, Math.min(14, os.cpus().length - 2)),
    verify: false, grid: null, out: path.join(ROOT, 'tools/danzero/out/calibration.json'),
    seed: 11, shards: 0, versus: null
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const next = () => argv[++i];
    if (k === '--games') out.games = Number(next());
    else if (k === '--concurrency') out.concurrency = Number(next());
    else if (k === '--verify') out.verify = true;
    else if (k === '--grid') out.grid = next();
    else if (k === '--out') out.out = next();
    else if (k === '--seed') out.seed = Number(next());
    else if (k === '--shards') out.shards = Number(next());
    else if (k === '--versus') out.versus = next();
    else throw new Error(`unknown argument ${k}`);
  }
  return out;
}

/** [tier, tau, topK, epsilon] points probed around the reference values. */
const SEARCH_GRID = [
  [1, 0.15, 8, 0.25], [1, 0.25, 8, 0.25], [1, 0.35, 8, 0.25], [1, 0.5, 8, 0.25],
  [2, 0.08, 5, 0.10], [2, 0.12, 5, 0.10], [2, 0.18, 5, 0.10], [2, 0.28, 5, 0.10],
  [3, 0.04, 3, 0.03], [3, 0.07, 3, 0.03], [3, 0.11, 3, 0.03], [3, 0.18, 3, 0.03]
];

function finalPoints() {
  // filled in after calibration; kept here so --verify reproduces the shipped tiers
  const fs2 = fs.readFileSync(path.join(ROOT, 'shared/danzero-ai.js'), 'utf8');
  const points = [];
  const re = /(\d): \{ name: '[^']+', tau: ([\d.]+), topK: (\d+), epsilon: ([\d.]+)/g;
  let m;
  while ((m = re.exec(fs2)) !== null) {
    const tier = Number(m[1]);
    if (tier < 4) points.push([tier, Number(m[2]), Number(m[3]), Number(m[4])]);
  }
  return points;
}

function runPoint([tier, tau, k, eps], games, seed, shard) {
  return new Promise((resolve, reject) => {
    const args = [
      ARENA, '--a', String(tier), '--b', '4', '--games', String(games),
      '--seed', String(seed), '--json',
      '--a-tau', String(tau), '--a-k', String(k), '--a-eps', String(eps)
    ];
    if (shard) args.push('--shard', shard);
    const child = spawn(process.execPath, args, { cwd: ROOT });
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; });
    child.stderr.on('data', (d) => { process.stderr.write(d); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`arena exited ${code}`));
      const line = buf.trim().split('\n').filter((l) => l.startsWith('{')).pop();
      if (!line) return reject(new Error(`no JSON from arena: ${buf.slice(0, 200)}`));
      resolve(JSON.parse(line));
    });
  });
}

async function runAll(points, games, concurrency, seed, shards) {
  // Flatten (point x shard) so every core stays busy, then merge per point.
  const tasks = [];
  const perShard = Math.max(1, Math.ceil(games / shards));
  for (const point of points) {
    for (let i = 0; i < shards; i++) tasks.push({ point, shard: `${i + 1}/${shards}`, games: perShard });
  }
  const parts = [];
  let cursor = 0;
  let done = 0;
  const workers = new Array(Math.min(concurrency, tasks.length)).fill(0).map(async () => {
    while (cursor < tasks.length) {
      const task = tasks[cursor++];
      const res = await runPoint(task.point, task.games, seed, shards > 1 ? task.shard : null);
      res.point = { tier: task.point[0], tau: task.point[1], topK: task.point[2], epsilon: task.point[3] };
      parts.push(res);
      done++;
      console.log(`  [${done}/${tasks.length}] tier ${res.point.tier} shard ${task.shard}`
        + ` -> ${res.winRate}% of ${res.games}`);
    }
  });
  await Promise.all(workers);

  const merged = new Map();
  for (const p of parts) {
    const key = `${p.point.tier}:${p.point.tau}:${p.point.topK}:${p.point.epsilon}`;
    if (!merged.has(key)) {
      merged.set(key, { point: p.point, games: 0, aWins: 0, decisions: 0, ms: 0,
        rejectedCandidates: 0, noCandidateFallbacks: 0 });
    }
    const m = merged.get(key);
    m.games += p.games;
    m.aWins += p.aWins;
    m.decisions += p.decisions;
    m.ms += p.avgStepMs * p.decisions;
    m.rejectedCandidates += p.rejectedCandidates;
    m.noCandidateFallbacks += p.noCandidateFallbacks;
  }
  const results = [];
  for (const m of merged.values()) {
    const rate = m.aWins / m.games;
    const [lo, hi] = wilson(rate, m.games);
    results.push({
      point: m.point,
      games: m.games,
      aWins: m.aWins,
      winRate: +(rate * 100).toFixed(2),
      ci95: [+lo.toFixed(2), +hi.toFixed(2)],
      decisions: m.decisions,
      avgStepMs: +(m.ms / Math.max(1, m.decisions)).toFixed(2),
      rejectedCandidates: m.rejectedCandidates,
      noCandidateFallbacks: m.noCandidateFallbacks
    });
  }
  results.sort((a, b) => a.point.tier - b.point.tier || b.point.tau - a.point.tau);
  return results;
}

function wilson(p, n) {
  if (n === 0) return [0, 0];
  const z = 1.96;
  const denom = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [((centre - spread) / denom) * 100, ((centre + spread) / denom) * 100];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let points;
  if (args.grid) {
    points = args.grid.split(',').map((p) => p.split(':').map(Number));
  } else if (args.verify) {
    points = finalPoints();
  } else {
    points = SEARCH_GRID;
  }
  const shards = args.shards || Math.max(1, Math.floor(args.concurrency / points.length));
  console.log(`calibrating ${points.length} points, ${args.games} deals each, `
    + `${shards} shard(s) per point (concurrency ${args.concurrency})`);

  const started = Date.now();
  const results = await runAll(points, args.games, args.concurrency, args.seed, shards);

  console.log('\ntier  tau    K   eps    win%   ci95            n    steps');
  for (const r of results) {
    const p = r.point;
    console.log(`${p.tier}     ${String(p.tau).padEnd(6)} ${String(p.topK).padEnd(3)} `
      + `${String(p.epsilon).padEnd(6)} ${String(r.winRate).padEnd(6)} `
      + `${r.ci95[0].toFixed(1)}..${r.ci95[1].toFixed(1)}`.padEnd(16)
      + ` ${String(r.games).padEnd(4)} ${r.decisions}`);
  }

  const target = { 1: 15, 2: 30, 3: 42 };
  const best = {};
  for (const r of results) {
    const t = r.point.tier;
    const err = Math.abs(r.winRate - target[t]);
    if (!best[t] || err < best[t].err) best[t] = { err, r };
  }
  console.log('\nclosest to target per tier:');
  for (const t of Object.keys(best).sort()) {
    const r = best[t].r;
    console.log(`  tier ${t}: tau=${r.point.tau} K=${r.point.topK} eps=${r.point.epsilon}`
      + ` -> ${r.winRate}% (target ${target[t]}%)`);
  }
  console.log(`\ntotal wall time ${((Date.now() - started) / 1000).toFixed(0)}s`);

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify({
    games: args.games, seed: args.seed,
    ranAt: new Date().toISOString(), results
  }, null, 2));
  console.log(`written ${path.relative(ROOT, args.out)}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
