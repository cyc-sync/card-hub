/* Golden-vector tests for the DanZero JavaScript port.

   The fixtures under tests/fixtures/danzero/ were produced by the reference
   implementation (Python + torch, see tools/danzero/dump_golden.py) and hold,
   for every decision of ten real deals:

     - the message the agent received (trace window, hand, legal actions, ...)
     - a sha256 of the int8 feature batch `x_batch` that `prepare()` produced
     - for a sampled subset, the raw `x_batch` and Q values

   T1 checks that shared/danzero-encoder.js rebuilds `x_batch` bit for bit.
   T2 checks that shared/danzero-net.js reproduces the Q values and argmax.
*/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const Encoder = require(path.join(ROOT, 'shared/danzero-encoder.js'));
const Net = require(path.join(ROOT, 'shared/danzero-net.js'));
const Actions = require(path.join(ROOT, 'shared/guandan-actions.js'));

const FIXTURE_DIR = path.join(ROOT, 'tests/fixtures/danzero');
const FILES = fs.existsSync(FIXTURE_DIR)
  ? fs.readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.json')).sort()
  : [];

/** 'PASS' or 'type|rank|card,card' -> action array. */
function decodeAction(str) {
  if (str === 'PASS') return ['PASS', 'PASS', 'PASS'];
  const [type, rank, cards] = str.split('|');
  return [type, rank, cards ? cards.split(',') : []];
}

function loadDeal(file) {
  const doc = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, file), 'utf8'));
  doc.events = doc.events.map((ev) => {
    const i = ev.indexOf(':');
    return [Number(ev.slice(0, i)), decodeAction(ev.slice(i + 1))];
  });
  return doc;
}

/** Rebuild the message object the reference agent's parse() produced. */
function buildMessage(deal, decision) {
  const trace = deal.events.slice(0, decision.eventCount).map(([seat, action]) => {
    // deep copy: the encoder must not mutate the recorded deal
    return [seat, action[0] === 'PASS' ? ['PASS', 'PASS', 'PASS'] : [action[0], action[1], action[2].slice()]];
  });
  return {
    trace,
    actionList: decision.actionList.map(decodeAction),
    handCards: decision.handCards.slice(),
    num_cards_left: decision.num_cards_left.slice(),
    rank_list: decision.rank_list.slice(),
    play_team: decision.play_team,
    curRank: decision.curRank,
    greaterPos: decision.greaterPos,
    greaterAction: decodeAction(decision.greaterAction)
  };
}

const DEALS = FILES.map(loadDeal);

test('golden fixtures are present', () => {
  assert.ok(DEALS.length >= 5, `expected >= 5 deals, found ${DEALS.length}`);
  const decisions = DEALS.reduce((n, d) => n + d.decisions.length, 0);
  assert.ok(decisions > 200, `expected > 200 decisions, found ${decisions}`);
});

test('T1: encoder reproduces the reference x_batch bit for bit', () => {
  let checked = 0;
  let withPayload = 0;
  for (const deal of DEALS) {
    const observers = new Map();
    const observerFor = (seat) => {
      if (!observers.has(seat)) observers.set(seat, new Encoder.DanzeroObserver(seat));
      return observers.get(seat);
    };
    for (const decision of deal.decisions) {
      const msg = buildMessage(deal, decision);
      const obs = observerFor(decision.seat);
      obs.observe(msg);
      const enc = obs.encode(msg);

      assert.equal(enc.state513.length, 513);
      assert.equal(enc.actions54.length, decision.actionList.length);

      // sha256 over the exact int8 bytes the reference prepare() produced
      if (decision.xHash) {
        const buf = Buffer.alloc(decision.actionList.length * 567);
        for (let i = 0; i < decision.actionList.length; i++) {
          buf.set(enc.state513, i * 567);
          buf.set(enc.actions54[i], i * 567 + 513);
        }
        const hash = crypto.createHash('sha256').update(buf).digest('hex');
        assert.equal(hash, decision.xHash,
          `x_batch mismatch in ${deal.deal}/${decision.seat} at decision `
          + `${decision.eventCount} (${decision.curRank})`);
        checked++;
      }

      if (decision.x_batch_b64) {
        withPayload++;
        const raw = Buffer.from(decision.x_batch_b64, 'base64');
        const x = new Int8Array(raw.buffer, raw.byteOffset, raw.byteLength);
        for (let i = 0; i < decision.actionList.length; i++) {
          for (let j = 0; j < 513; j++) {
            if (enc.state513[j] !== x[i * 567 + j]) {
              assert.fail(`state[${j}] = ${enc.state513[j]} but reference has ${x[i * 567 + j]}`
                + ` (deal ${deal.deal}, seat ${decision.seat}, row ${i})`);
            }
          }
          for (let j = 0; j < 54; j++) {
            if (enc.actions54[i][j] !== x[i * 567 + 513 + j]) {
              assert.fail(`action[${i}][${j}] = ${enc.actions54[i][j]} but reference has `
                + `${x[i * 567 + 513 + j]} (deal ${deal.deal}, seat ${decision.seat})`);
            }
          }
        }
      }
    }
  }
  assert.ok(checked > 200, `hashed ${checked} decisions`);
  assert.ok(withPayload > 10, `element-wise checked ${withPayload} decisions`);
});

test('T2: network reproduces reference Q values (fp32) and argmax', () => {
  const weightsMetaPath = path.join(ROOT, 'tools/danzero/out/weights_meta.json');
  const f32Path = path.join(ROOT, 'tools/danzero/out/weights_f32.bin');
  if (!fs.existsSync(f32Path)) {
    // The fp32 reference blob is a build artefact; regenerate it with
    // `python tools/danzero/export_weights.py` when missing.
    assert.ok(fs.existsSync(path.join(ROOT, 'shared/danzero-weights.js')),
      'need either the fp32 reference blob or the fp16 weights');
    return;
  }
  const meta = JSON.parse(fs.readFileSync(weightsMetaPath, 'utf8'));
  Net.loadWeights({
    version: 'f32-ref',
    dtype: 'f32',
    layers: meta.layers,
    b64: fs.readFileSync(f32Path).toString('base64')
  });

  let checked = 0;
  let maxErr = 0;
  let argmaxOk = 0;
  for (const deal of DEALS) {
    for (const decision of deal.decisions) {
      if (!decision.x_batch_b64 || !decision.q_b64) continue;
      const raw = Buffer.from(decision.x_batch_b64, 'base64');
      const x = new Int8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      const n = decision.actionList.length;
      const state = x.slice(0, 513);
      const actions = [];
      for (let i = 0; i < n; i++) actions.push(x.subarray(i * 567 + 513, (i + 1) * 567));
      const q = Net.scoreActions(state, actions);
      const qRaw = Buffer.from(decision.q_b64, 'base64');
      const qRef = new Float32Array(qRaw.buffer, qRaw.byteOffset, qRaw.byteLength / 4);

      let best = 0;
      let bestRef = 0;
      for (let i = 0; i < n; i++) {
        const err = Math.abs(q[i] - qRef[i]);
        if (err > maxErr) maxErr = err;
        if (q[i] > q[best]) best = i;
        if (qRef[i] > qRef[bestRef]) bestRef = i;
      }
      if (best === bestRef) argmaxOk++;
      checked++;
    }
  }
  assert.ok(checked >= 10, `checked ${checked} feature batches`);
  assert.ok(maxErr < 1e-4, `max |q - q_ref| = ${maxErr}`);
  assert.equal(argmaxOk, checked, 'argmax must match the reference for every sample');
});

test('T3: legal action enumeration matches the reference multiset', () => {
  let checked = 0;
  let totalActions = 0;
  const failures = [];
  for (const deal of DEALS) {
    for (const decision of deal.decisions) {
      // A player leads when nobody holds the table, when they hold it
      // themselves, or when the trick already closed with three passes (which
      // includes the wind-follow hand-off to the retired player's teammate).
      const last3 = deal.events.slice(Math.max(0, decision.eventCount - 3), decision.eventCount);
      const trickOver = last3.length === 3 && last3.every((e) => e[1][0] === 'PASS');
      const leading = decision.greaterAction === 'PASS'
        || decision.greaterPos === -1
        || decision.greaterPos === decision.seat
        || trickOver;
      const current = leading ? null : decodeAction(decision.greaterAction);
      const mine = Actions.legalActions(decision.handCards, decision.curRank, current);
      const ref = decision.actionList.map(decodeAction);

      const canon = (a) => (a[0] === 'PASS'
        ? 'PASS'
        : `${a[0]}|${a[1]}|${a[2].slice().sort().join(',')}`);
      const mineKeys = mine.map(canon).sort();
      const refKeys = ref.map(canon).sort();

      if (mineKeys.length !== refKeys.length || mineKeys.some((v, i) => v !== refKeys[i])) {
        const missing = refKeys.filter((k) => !mineKeys.includes(k)).slice(0, 6);
        const extra = mineKeys.filter((k) => !refKeys.includes(k)).slice(0, 6);
        failures.push({
          deal: deal.deal, seat: decision.seat, curRank: decision.curRank,
          mine: mineKeys.length, ref: refKeys.length, missing, extra
        });
        continue;
      }
      checked++;
      totalActions += ref.length;
    }
  }
  if (failures.length) {
    const shown = failures.slice(0, 5)
      .map((f) => `deal ${f.deal} seat ${f.seat} lvl ${f.curRank}: `
        + `mine=${f.mine} ref=${f.ref} missing=${JSON.stringify(f.missing)} `
        + `extra=${JSON.stringify(f.extra)}`)
      .join('\n');
    assert.fail(`${failures.length} of ${failures.length + checked} decisions differ\n${shown}`);
  }
  assert.ok(checked > 200, `checked ${checked} decisions (${totalActions} actions)`);
});

test('T2b: fp16 weights keep the argmax (>= 99% of sampled decisions)', () => {
  const weightsPath = path.join(ROOT, 'shared/danzero-weights.js');
  if (!fs.existsSync(weightsPath)) return;
  require(weightsPath);
  const fp16 = globalThis.DanzeroWeights;
  assert.ok(fp16 && fp16.b64, 'shared/danzero-weights.js must expose globalThis.DanzeroWeights');
  Net.loadWeights(fp16);

  let checked = 0;
  let agree = 0;
  let maxErr = 0;
  for (const deal of DEALS) {
    for (const decision of deal.decisions) {
      if (!decision.x_batch_b64 || !decision.q_b64) continue;
      const raw = Buffer.from(decision.x_batch_b64, 'base64');
      const x = new Int8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      const n = decision.actionList.length;
      const actions = [];
      for (let i = 0; i < n; i++) actions.push(x.subarray(i * 567 + 513, (i + 1) * 567));
      const q = Net.scoreActions(x.slice(0, 513), actions);

      const qRaw = Buffer.from(decision.q_b64, 'base64');
      const qRef = new Float32Array(qRaw.buffer, qRaw.byteOffset, qRaw.byteLength / 4);
      let best = 0;
      let bestRef = 0;
      for (let i = 0; i < n; i++) {
        const err = Math.abs(q[i] - qRef[i]);
        if (err > maxErr) maxErr = err;
        if (q[i] > q[best]) best = i;
        if (qRef[i] > qRef[bestRef]) bestRef = i;
      }
      if (best === bestRef) agree++;
      checked++;
    }
  }
  assert.ok(checked >= 10, `checked ${checked} batches`);
  assert.ok(maxErr < 0.02, `fp16 max |q - q_ref| = ${maxErr}`);
  assert.ok(agree / checked >= 0.99,
    `fp16 argmax agreement ${agree}/${checked} below 99% (fp32 fallback required)`);
});
