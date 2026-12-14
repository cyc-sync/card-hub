#!/usr/bin/env node
/* Headless Guandan arena: plays deals with DanZero seats and reports win rates.

   The turn flow mirrors games/guandan.html (advanceTurn / checkRoundOver) so
   the numbers transfer to the real game:
     - a trick closes when the round comes back to the player holding the table
     - 接风: if the retired player's trick is not beaten, their partner leads
     - the deal ends on 双上 (both winners on one team) or when three players
       are out; the team of the first finisher wins.

   Usage
   -----
     node scripts/arena.mjs --a 3 --b 4 --games 200 --seed 1
     node scripts/arena.mjs --a master --b legacy --games 100 --json
     node scripts/arena.mjs --a 2 --b 4 --games 200 --shard 1/4 --json

   Tiers are 1..4 (新手/普通/老手/大师), 'legacy' for the *real* rule-based AI
   extracted from games/guandan.html (skill 4, i.e. the shipped 大师档), or
   'greedy' for the small greedy proxy used earlier.
*/
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const Engine = require(path.join(ROOT, 'shared/guandan-engine.js'));
const { loadLegacyAI } = await import(
  pathToFileURL(path.join(ROOT, 'tools/legacy-ai-loader.mjs')).href);
const LegacyAI = loadLegacyAI(ROOT);
const Actions = require(path.join(ROOT, 'shared/guandan-actions.js'));
require(path.join(ROOT, 'shared/danzero-weights.js'));   // sets globalThis.DanzeroWeights
const AI = require(path.join(ROOT, 'shared/danzero-ai.js'));

const SUITS = ['S', 'H', 'C', 'D'];
const TIER_ARG = { novice: 1, easy: 1, normal: 2, veteran: 3, master: 4 };

function parseArgs(argv) {
  const out = { a: 4, b: 4, games: 100, seed: 1, level: 2, json: false, shard: null, swap: true,
    aTau: undefined, aK: undefined, aEps: undefined,
    bTau: undefined, bK: undefined, bEps: undefined };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const next = () => argv[++i];
    if (key === '--a') out.a = next();
    else if (key === '--b') out.b = next();
    else if (key === '--games') out.games = Number(next());
    else if (key === '--seed') out.seed = Number(next());
    else if (key === '--level') out.level = Number(next());
    else if (key === '--json') out.json = true;
    else if (key === '--shard') out.shard = next();
    else if (key === '--no-swap') out.swap = false;
    else if (key === '--a-tau') out.aTau = Number(next());
    else if (key === '--a-k') out.aK = Number(next());
    else if (key === '--a-eps') out.aEps = Number(next());
    else if (key === '--b-tau') out.bTau = Number(next());
    else if (key === '--b-k') out.bK = Number(next());
    else if (key === '--b-eps') out.bEps = Number(next());
    else throw new Error(`unknown argument ${key}`);
  }
  return out;
}

function tierValue(v) {
  if (v === 'legacy' || v === 'v12' || v === 'dz4') return v === 'dz4' ? 'v12' : v;
  if (TIER_ARG[v]) return TIER_ARG[v];
  const n = Number(v);
  if (n >= 1 && n <= 4) return n;
  throw new Error(`bad tier: ${v}`);
}

/** Deterministic RNG (mulberry32). */
function makeRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createDeck() {
  const deck = [];
  let id = 1;
  for (let d = 0; d < 2; d++) {
    for (const suit of SUITS) {
      for (let r = 2; r <= 14; r++) deck.push({ id: id++, rank: r, suit });
    }
    deck.push({ id: id++, rank: 15, suit: 'J' });
    deck.push({ id: id++, rank: 16, suit: 'J' });
  }
  return deck;
}

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

const nextSeat = (s) => (s + 1) % 4;
const partnerOf = (s) => (s + 2) % 4;
const teamOf = (s) => s % 2;

/** Greedy rule baseline: cheapest legal play, pass on partner, bomb last. */
function legacyDecide({ hand, target, levelRank, seat, lastPlaySeat, hands }) {
  const levelChar = AI.RANK_CHAR[levelRank];
  const targetDz = target ? AI.playToAction(target, levelRank) : null;
  const list = Actions.legalActions(hand.map(AI.cardToStr), levelChar, targetDz);
  const options = [];
  for (const action of list) {
    if (action[0] === 'PASS') continue;
    const mapped = AI.actionToPlay(action, hand, levelRank);
    if (!mapped.play) continue;
    if (target && !Engine.canBeat(mapped.play, target)) continue;
    options.push(mapped.play);
  }
  const finishing = options.find((p) => p.cards.length === hand.length);
  if (finishing) return { play: finishing, thought: '' };

  const partner = (seat + 2) % 4;
  const partnerLeading = !!target && lastPlaySeat === partner;
  const partnerCards = hands ? hands[partner].length : 99;

  // teammate respect: let the partner run, never overtake a strong partner play
  if (partnerLeading) {
    if (partnerCards <= 6) return { play: null, thought: '' };
    if (target.bombTier > 0 || target.power >= 11) return { play: null, thought: '' };
  }

  const plain = options.filter((p) => p.bombTier === 0)
    .sort((x, y) => x.power - y.power || x.len - y.len);
  if (plain.length) return { play: plain[0], thought: '' };

  // bombs are held back unless they win the trick outright or we are close to out
  const bombs = options.filter((p) => p.bombTier > 0)
    .sort((x, y) => x.bombTier - y.bombTier || x.power - y.power);
  if (bombs.length && (hand.length <= 8 || !target)) {
    return { play: bombs[0], thought: '' };
  }
  return { play: null, thought: '' };
}

function playDeal(dealSeed, level, tiers, rng) {
  const deck = shuffle(createDeck(), rng);
  const hands = [0, 1, 2, 3].map((s) => deck.slice(s * 27, (s + 1) * 27));
  const observers = [null, null, null, null];
  const tracker = LegacyAI.createCardTracker(level);
  const trace = [];
  let turn = 0;
  let currentPlay = null;
  let lastPlaySeat = -1;
  let passCount = 0;
  const finishOrder = [];

  const stats = { decisions: 0, ms: 0, rejected: 0, fallbacks: 0, candidates: 0, teammateBombs: 0, endgameTriggers: 0 };
  let guard = 0;

  const roundOver = () => {
    if (finishOrder.length === 2 && teamOf(finishOrder[0]) === teamOf(finishOrder[1])) return true;
    if (finishOrder.length >= 3) return true;
    return hands.filter((h) => h.length > 0).length <= 1;
  };

  while (!roundOver()) {
    if (guard++ > 2000) throw new Error('arena: deal did not terminate');
    const hand = hands[turn];
    if (hand.length === 0) {
      // finished seats are skipped by advanceTurn; guard against a stuck state
      break;
    }
    const tierSpec = tiers[turn];
    const tier = (tierSpec && typeof tierSpec === 'object') ? tierSpec.tier : tierSpec;
    const tierOverride = (tierSpec && typeof tierSpec === 'object') ? tierSpec.override : null;
    const stepStart = Date.now();
    let decision;
    if (tier === 'legacy') {
      // the rule AI exactly as shipped in games/guandan.html (大师档)
      const legacyState = {
        skills: { 0: 4, 1: 4, 2: 4, 3: 4 },
        hands,
        levelRank: level,
        currentPlay,
        lastPlaySeat,
        tracker
      };
      const savedRandom = Math.random;
      Math.random = rng;
      try {
        decision = LegacyAI.decideAIMove(legacyState, turn);
      } finally {
        Math.random = savedRandom;
      }
      decision.observerState = null;
      decision.action = decision.play ? AI.playToAction(decision.play, level) : Actions.passAction();
    } else if (tier === 'greedy') {
      decision = legacyDecide({
        hand, target: currentPlay, levelRank: level, seat: turn,
        lastPlaySeat, hands
      });
      decision.observerState = null;
      decision.action = decision.play ? AI.playToAction(decision.play, level) : Actions.passAction();
    } else {
      const numCardsLeft = hands.map((h) => h.length);
      const isV12 = tier === 'v12';
      const numericTier = isV12 ? 4 : tier;
      decision = AI.decide({
        seat: turn,
        hand,
        levelRank: level,
        ourLevel: level,
        oppLevel: level,
        playTeam: 0,
        numCardsLeft,
        trace,
        target: currentPlay,
        lastPlaySeat,
        observerState: observers[turn],
        tier: numericTier,
        tierOverride,
        v14: !isV12,
        rng
      });
      observers[turn] = decision.observerState;
      if (decision.debug) {
        if (decision.debug.rejected) stats.rejected += decision.debug.rejected;
        if (decision.debug.noCandidates) stats.fallbacks++;
        if (decision.debug.candidates) stats.candidates += decision.debug.candidates;
        if (decision.debug.teammateBomb) stats.teammateBombs++;
        if (decision.debug.endgame) stats.endgameTriggers++;
      }
    }
    stats.ms += Date.now() - stepStart;
    stats.decisions++;

    if (decision.play) {
      const wasLead = !currentPlay || lastPlaySeat === turn;
      if (wasLead) tracker.recordLead(turn, decision.play);
      const ids = new Set(decision.play.cards.map((c) => c.id));
      const before = hands[turn].length;
      hands[turn] = hands[turn].filter((c) => !ids.has(c.id));
      if (hands[turn].length !== before - decision.play.cards.length) {
        throw new Error('arena: played cards were not all in hand');
      }
      tracker.recordPlayed(decision.play.cards);
      currentPlay = decision.play;
      lastPlaySeat = turn;
      passCount = 0;
      trace.push([turn, AI.playToAction(decision.play, level)]);
      if (hands[turn].length === 0 && !finishOrder.includes(turn)) finishOrder.push(turn);
      if (roundOver()) break;
    } else {
      if (currentPlay) tracker.recordPass(turn, currentPlay);
      passCount++;
      trace.push([turn, ['PASS', 'PASS', 'PASS']]);
    }

    // ---- advanceTurn, copied from games/guandan.html ----
    const activeSeats = [0, 1, 2, 3].filter((s) => hands[s].length > 0);
    if (activeSeats.length <= 1) break;
    let nxt = nextSeat(turn);
    while (hands[nxt].length === 0) nxt = nextSeat(nxt);
    if (nxt === lastPlaySeat) {
      currentPlay = null;
      passCount = 0;
      turn = nxt;
      continue;
    }
    if (hands[lastPlaySeat].length === 0 && passCount >= activeSeats.length) {
      const p = partnerOf(lastPlaySeat);
      const jiefeng = hands[p].length > 0 ? p : nxt;
      currentPlay = null;
      lastPlaySeat = jiefeng;
      passCount = 0;
      turn = jiefeng;
      continue;
    }
    turn = nxt;
  }

  return {
    winnerTeam: finishOrder.length ? teamOf(finishOrder[0]) : -1,
    finishOrder,
    stats
  };
}

function wilson(p, n) {
  if (n === 0) return [0, 0];
  const z = 1.96;
  const denom = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [((centre - spread) / denom) * 100, ((centre + spread) / denom) * 100];
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const tierA = tierValue(args.a);
  const tierB = tierValue(args.b);
  let shardIdx = 0;
  let shardCount = 1;
  if (args.shard) {
    const [i, n] = args.shard.split('/').map(Number);
    shardIdx = i - 1;
    shardCount = n;
  }
  const games = args.games;
  const pick = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  const aOverride = pick({ tau: args.aTau, topK: args.aK, epsilon: args.aEps });
  const bOverride = pick({ tau: args.bTau, topK: args.bK, epsilon: args.bEps });

  AI.loadWeights();
  const samples = [];
  let wins = 0;
  let steps = 0;
  let rejected = 0;
  let fallbacks = 0;
  let totalCandidates = 0;
  let teammateBombs = 0;
  let endgameTriggers = 0;
  const t0 = Date.now();

  for (let g = 0; g < games; g++) {
    const seed = (args.seed * 1000003 + shardIdx * 7919 + g * 104729) >>> 0;
    const rng = makeRng(seed);
    // Alternate seats every deal so positional bias cancels out.
    const teamAIsEven = !args.swap || (g % 2 === 0);
    const tiers = [0, 0, 0, 0];
    for (let s = 0; s < 4; s++) {
      const isA = (teamOf(s) === 0) === teamAIsEven;
      const tier = isA ? tierA : tierB;
      const base = (tier === 'legacy' || tier === 'v12') ? null : (AI.DANZERO_TIERS[tier] || AI.DANZERO_TIERS[4]);
      const ov = isA ? aOverride : bOverride;
      tiers[s] = (tier === 'legacy' || tier === 'v12' || !ov) ? tier : { tier, override: Object.assign({}, base, ov) };
    }
    const res = playDeal(seed, args.level, tiers, rng);
    const aTeam = teamAIsEven ? 0 : 1;
    const won = res.winnerTeam === aTeam;
    if (won) wins++;
    steps += res.stats.decisions;
    rejected += res.stats.rejected;
    fallbacks += res.stats.fallbacks;
    totalCandidates += res.stats.candidates;
    teammateBombs += res.stats.teammateBombs;
    endgameTriggers += res.stats.endgameTriggers;
    samples.push(won ? 1 : 0);
  }

  const elapsed = Date.now() - t0;
  const rate = wins / games;
  const [lo, hi] = wilson(rate, games);
  const rejectedRate = totalCandidates > 0 ? +((rejected / totalCandidates) * 100).toFixed(3) : 0;
  const out = {
    a: tierA,
    b: tierB,
    games,
    shard: args.shard || '1/1',
    aWins: wins,
    winRate: +(rate * 100).toFixed(2),
    ci95: [+lo.toFixed(2), +hi.toFixed(2)],
    decisions: steps,
    avgStepMs: +(elapsed / Math.max(1, steps)).toFixed(2),
    dealMs: +(elapsed / Math.max(1, games)).toFixed(1),
    rejectedCandidates: rejected,
    totalCandidates,
    rejectedRate,
    teammateBombs,
    endgameTriggers,
    noCandidateFallbacks: fallbacks,
    level: args.level,
    seed: args.seed
  };

  if (args.json) {
    console.log(JSON.stringify(out));
  } else {
    console.log(`arena: tier ${tierA} (team A) vs tier ${tierB} (team B)`);
    console.log(`  games           : ${games}`);
    console.log(`  team A wins     : ${wins}/${games} = ${out.winRate}%  (95% CI ${out.ci95[0]}%..${out.ci95[1]}%)`);
    console.log(`  decisions       : ${steps}`);
    console.log(`  avg step        : ${out.avgStepMs} ms   (deal ${out.dealMs} ms)`);
    console.log(`  rejected        : ${rejected}/${totalCandidates} (${rejectedRate}%)`);
    console.log(`  teammate bombs  : ${teammateBombs}`);
    console.log(`  endgame hits    : ${endgameTriggers}`);
    console.log(`  fallbacks       : ${fallbacks}`);
  }
}

main();
