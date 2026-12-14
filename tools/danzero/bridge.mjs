#!/usr/bin/env node
/* NDJSON bridge: lets the Python reference environment drive this project's
   DanZero inference (shared/danzero-encoder.js + shared/danzero-net.js).

   The Python side spawns this once per match and streams one JSON request per
   line on stdin; each reply is one JSON line on stdout. Keeping the bridge
   stateless per call except for the per-seat history trackers means the JS
   agent sees exactly the same message sequence as a real seat.

   Protocol
   --------
   -> {"cmd":"reset"}                                    <- {"ok":true}
   -> {"cmd":"decide","seat":1,"tier":4,"msg":{...},"rand":[0.42]}
                                                          <- {"index":7,"ms":12.3}
   -> {"cmd":"stats"}    <- {"decisions":123,"rejected":0,"p50":..,"p95":..}
   -> {"cmd":"quit"}
*/
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..', '..');
require(path.join(ROOT, 'shared/danzero-weights.js'));
const Encoder = require(path.join(ROOT, 'shared/danzero-encoder.js'));
const Net = require(path.join(ROOT, 'shared/danzero-net.js'));
const AI = require(path.join(ROOT, 'shared/danzero-ai.js'));

AI.loadWeights();

const observers = new Map();
const times = [];
let decisions = 0;

function pick(q, tier, rand) {
  const cfg = AI.DANZERO_TIERS[tier] || AI.DANZERO_TIERS[4];
  const pool = q.map((_, i) => i);
  if (cfg.topK <= 1) {
    let best = 0;
    for (let i = 1; i < q.length; i++) if (q[i] > q[best]) best = i;
    return best;
  }
  // deterministic-ish sampling from the two supplied random numbers
  let state = 0;
  for (const r of rand) state = (state * 1103515245 + Math.floor(r * 1e9)) >>> 0;
  const rng = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const ranked = pool.slice().sort((a, b) => q[b] - q[a]);
  const top = ranked.slice(0, Math.min(cfg.topK, ranked.length));
  if (cfg.epsilon > 0 && rng() < cfg.epsilon) return top[Math.floor(rng() * top.length)];
  const maxQ = q[top[0]];
  const weights = top.map((i) => Math.exp((q[i] - maxQ) / Math.max(cfg.tau, 1e-6)));
  const sum = weights.reduce((a, b) => a + b, 0);
  let r = rng() * sum;
  for (let i = 0; i < top.length; i++) {
    r -= weights[i];
    if (r <= 0) return top[i];
  }
  return top[top.length - 1];
}

function decide(req) {
  const seat = req.seat;
  const msg = req.msg;
  if (!observers.has(seat)) observers.set(seat, new Encoder.DanzeroObserver(seat));
  const observer = observers.get(seat);
  observer.observe(msg);
  const enc = observer.encode(msg);
  const q = Net.scoreActions(enc.state513, enc.actions54);
  const index = pick(q, req.tier || 4, req.rand || [0.5, 0.5]);
  if (req.dump) {
    return {
      index,
      q: Array.from(q),
      state513: Array.from(enc.state513),
      actions54: enc.actions54.map((a) => Array.from(a))
    };
  }
  return { index };
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', (line) => {
  const text = line.trim();
  if (!text) return;
  let req;
  try {
    req = JSON.parse(text);
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: 'bad-json' }) + '\n');
    return;
  }
  try {
    if (req.cmd === 'reset') {
      if (typeof req.seat === 'number') observers.delete(req.seat);
      else observers.clear();
      process.stdout.write(JSON.stringify({ ok: true }) + '\n');
    } else if (req.cmd === 'decide') {
      const t0 = process.hrtime.bigint();
      const res = decide(req);
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      times.push(ms);
      decisions++;
      res.ms = +ms.toFixed(2);
      process.stdout.write(JSON.stringify(res) + '\n');
    } else if (req.cmd === 'stats') {
      times.sort((a, b) => a - b);
      const pick2 = (p) => (times.length ? times[Math.min(times.length - 1, Math.floor(p * times.length))] : 0);
      process.stdout.write(JSON.stringify({
        decisions, p50: +pick2(0.5).toFixed(2), p95: +pick2(0.95).toFixed(2),
        max: +(times[times.length - 1] || 0).toFixed(2)
      }) + '\n');
    } else if (req.cmd === 'quit') {
      process.stdout.write(JSON.stringify({ ok: true }) + '\n');
      process.exit(0);
    } else {
      process.stdout.write(JSON.stringify({ error: 'unknown-cmd' }) + '\n');
    }
  } catch (e) {
    process.stdout.write(JSON.stringify({ error: String(e && e.message || e) }) + '\n');
  }
});
