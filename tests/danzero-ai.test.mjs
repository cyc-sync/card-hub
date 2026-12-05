/* Integration tests for the DanZero bridge (shared/danzero-ai.js).

   These run whole deals through the same turn flow as games/guandan.html and
   check that every decision the AI returns is legal for our engine, that the
   per-seat history survives a save/load round trip, and that the leading seat
   never gets a PASS back.
*/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const Engine = require(path.join(ROOT, 'shared/guandan-engine.js'));
const Actions = require(path.join(ROOT, 'shared/guandan-actions.js'));
const Encoder = require(path.join(ROOT, 'shared/danzero-encoder.js'));
require(path.join(ROOT, 'shared/danzero-weights.js'));
const AI = require(path.join(ROOT, 'shared/danzero-ai.js'));

const SUITS = ['S', 'H', 'C', 'D'];
const nextSeat = (s) => (s + 1) % 4;
const partnerOf = (s) => (s + 2) % 4;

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
    const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
  }
  return arr;
}

/** Play one deal; `onDecision` sees every decision that is made. */
function playDeal(seed, level, tiers) {
  const rng = makeRng(seed);
  const deck = shuffle(createDeck(), rng);
  const hands = [0, 1, 2, 3].map((s) => deck.slice(s * 27, (s + 1) * 27));
  const observers = [null, null, null, null];
  const trace = [];
  let turn = 0;
  let currentPlay = null;
  let lastPlaySeat = -1;
  let passCount = 0;
  const finishOrder = [];
  const log = [];
  const roundOver = () => (finishOrder.length >= 3)
    || (finishOrder.length === 2 && finishOrder[0] % 2 === finishOrder[1] % 2)
    || hands.filter((h) => h.length > 0).length <= 1;

  let guard = 0;
  while (!roundOver()) {
    if (guard++ > 2000) throw new Error('deal did not terminate');
    const hand = hands[turn];
    if (hand.length === 0) break;
    const isLead = !currentPlay || lastPlaySeat === turn;
    const decision = AI.decide({
      seat: turn,
      hand,
      levelRank: level,
      ourLevel: level,
      oppLevel: level,
      playTeam: 0,
      numCardsLeft: hands.map((h) => h.length),
      trace,
      target: isLead ? null : currentPlay,
      lastPlaySeat,
      observerState: observers[turn],
      tier: tiers[turn],
      rng
    });
    observers[turn] = decision.observerState;
    log.push({ seat: turn, decision, isLead, target: currentPlay });

    if (decision.play) {
      // legality: playable from the hand and beating the table
      assert.equal(Engine.analyzePlay(decision.play.cards, level) !== null, true,
        'AI returned an unanalyzable play');
      if (!isLead) {
        assert.equal(Engine.canBeat(decision.play, currentPlay), true,
          'AI returned a play that does not beat the table');
      }
      const handIds = new Set(hand.map((c) => c.id));
      for (const c of decision.play.cards) {
        assert.ok(handIds.has(c.id), 'AI played a card that is not in hand');
        handIds.delete(c.id);
      }
      hands[turn] = hand.filter((c) => !new Set(decision.play.cards.map((x) => x.id)).has(c.id));
      currentPlay = decision.play;
      lastPlaySeat = turn;
      passCount = 0;
      trace.push([turn, AI.playToAction(decision.play)]);
      if (hands[turn].length === 0) finishOrder.push(turn);
      if (roundOver()) break;
    } else {
      assert.equal(isLead, false, 'AI passed while leading');
      passCount++;
      trace.push([turn, ['PASS', 'PASS', 'PASS']]);
    }

    const active = [0, 1, 2, 3].filter((s) => hands[s].length > 0);
    if (active.length <= 1) break;
    let nxt = nextSeat(turn);
    while (hands[nxt].length === 0) nxt = nextSeat(nxt);
    if (nxt === lastPlaySeat) {
      currentPlay = null; passCount = 0; turn = nxt; continue;
    }
    if (hands[lastPlaySeat].length === 0 && passCount >= active.length) {
      const p = partnerOf(lastPlaySeat);
      const jf = hands[p].length > 0 ? p : nxt;
      currentPlay = null; lastPlaySeat = jf; passCount = 0; turn = jf; continue;
    }
    turn = nxt;
  }
  return { finishOrder, log, trace };
}

test('the fp16 weights load once and score actions', () => {
  AI.loadWeights();
  assert.ok(AI.Net.isReady());
  const state = new Int8Array(513);
  const q = AI.Net.scoreActions(state, [new Int8Array(54), new Int8Array(54)]);
  assert.equal(q.length, 2);
  assert.ok(Number.isFinite(q[0]) && Number.isFinite(q[1]));
});

test('a full deal with four DanZero seats only plays legal cards', () => {
  const res = playDeal(20251205, 2, [4, 3, 2, 1]);
  assert.ok(res.log.length > 30, `only ${res.log.length} decisions`);
  assert.ok(res.finishOrder.length >= 3);
});

test('per-seat history survives a serialise/restore round trip', () => {
  const rng = makeRng(7);
  const deck = shuffle(createDeck(), rng);
  const hand = deck.slice(0, 27);
  const msg = {
    trace: [],
    actionList: Actions.legalActions(hand.map(AI.cardToStr), '2', null),
    handCards: hand.map(AI.cardToStr),
    num_cards_left: [27, 27, 27, 27],
    rank_list: [0, 0],
    play_team: 0,
    curRank: '2'
  };
  const a = new Encoder.DanzeroObserver(1);
  a.observe(msg);
  const restored = Encoder.DanzeroObserver.fromJSON(JSON.parse(JSON.stringify(a.toJSON())));
  const encA = a.encode(msg);
  const encB = restored.encode(msg);
  assert.deepEqual(Array.from(encB.state513), Array.from(encA.state513));
  assert.equal(encB.actions54.length, encA.actions54.length);
});

test('every tier returns a legal action, and master is deterministic given rng', () => {
  const rng = makeRng(99);
  const deck = shuffle(createDeck(), rng);
  const hand = deck.slice(0, 27);
  const params = {
    seat: 2,
    hand,
    levelRank: 5,
    ourLevel: 5,
    oppLevel: 3,
    playTeam: 0,
    numCardsLeft: [27, 27, 27, 27],
    trace: [],
    target: null,
    lastPlaySeat: -1,
    observerState: null
  };
  for (const tier of [1, 2, 3, 4]) {
    const d1 = AI.decide(Object.assign({}, params, { tier, rng: makeRng(5) }));
    assert.ok(d1.play, `tier ${tier} should lead something`);
    const d2 = AI.decide(Object.assign({}, params, { tier: 4, rng: makeRng(5) }));
    const d3 = AI.decide(Object.assign({}, params, { tier: 4, rng: makeRng(5) }));
    assert.equal(AI.playToAction(d2.play).join('|'), AI.playToAction(d3.play).join('|'));
  }
});

test('a leading seat never gets PASS and PASS is offered when responding', () => {
  const rng = makeRng(123);
  const deck = shuffle(createDeck(), rng);
  const hand = deck.slice(0, 27);
  const handStrs = hand.map(AI.cardToStr);
  const lead = Actions.legalActions(handStrs, '2', null);
  assert.ok(lead.every((a) => a[0] !== 'PASS'), 'PASS must not be offered when leading');
  const target = ['Single', 'A', [
    handStrs.find((c) => c[0] === 'H') || 'S2'
  ]];
  // a single ace is always beatable or not, but PASS must be present
  const resp = Actions.legalActions(handStrs, '2', ['Single', 'A', ['SA']]);
  assert.equal(resp[0][0], 'PASS', 'PASS must be the first option when responding');
});
