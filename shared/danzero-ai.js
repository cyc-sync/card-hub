/* DanZero bridge: turns the card-hub game state into a DanZero decision.

   Responsibilities
   ----------------
   - map this project's cards/plays to DanZero strings and back
   - keep one DanzeroObserver per seat (the reference agent's per-seat
     history), serialised as plain JSON so save / undo stay exact
   - enumerate the legal actions with guandan-actions.js, score them with
     danzero-net.js and pick one according to the difficulty tier
   - double-check every candidate against the real engine rules

   Difficulty tiers all use the same Q network; only the action *choice*
   differs (see DANZERO_TIERS), so the tiers are calibrated by win rate
   against the greedy "master" seat.
*/
((root, factory) => {
  if (typeof module === 'object' && module.exports) {
    let endgameMod = null;
    try { endgameMod = require('./guandan-endgame.js'); } catch (_) {}
    module.exports = factory(
      require('./guandan-engine.js'),
      require('./danzero-encoder.js'),
      require('./guandan-actions.js'),
      require('./danzero-net.js'),
      endgameMod
    );
  } else {
    root.DanzeroAI = factory(
      root.GuandanEngine, root.DanzeroEncoder, root.GuandanActions, root.DanzeroNet, root.GuandanEndgame || null);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this,
  (Engine, Encoder, Actions, Net, Endgame) => {
    'use strict';

    const RANK_CHAR = {
      2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9',
      10: 'T', 11: 'J', 12: 'Q', 13: 'K', 14: 'A'
    };
    // this project's combo types -> the reference implementation's names
    const TYPE_TO_DZ = {
      SINGLE: 'Single', PAIR: 'Pair', TRIPLE: 'Trips', FULLHOUSE: 'ThreeWithTwo',
      STRAIGHT: 'Straight', TUBE: 'ThreePair', PLATE: 'TwoTrips',
      BOMB: 'Bomb', STRAIGHT_FLUSH: 'StraightFlush', TIANWANG: 'Bomb'
    };
    const DZ_TO_TYPE = {
      Single: 'SINGLE', Pair: 'PAIR', Trips: 'TRIPLE', ThreeWithTwo: 'FULLHOUSE',
      Straight: 'STRAIGHT', ThreePair: 'TUBE', TwoTrips: 'PLATE',
      Bomb: 'BOMB', StraightFlush: 'STRAIGHT_FLUSH'
    };

    /**
     * Tier choice parameters. "master" is greedy; the others sample among the
     * top-K actions with a softmax temperature tau and an epsilon chance of a
     * plain random pick inside that top-K (calibrated win rate vs master).
     */
    const DANZERO_TIERS = {
      // Tier strength comes from the combination, not from tau alone: a wide
      // top-K plus a big epsilon mistake rate is what makes 新手 weaker than
      // 普通 even though 新手 uses the lower temperature.
      1: { name: '新手', tau: 0.16, topK: 6, epsilon: 0.15, winRate: 0.195 },
      2: { name: '普通', tau: 0.12, topK: 5, epsilon: 0.10, winRate: 0.2875 },
      3: { name: '老手', tau: 0.11, topK: 3, epsilon: 0.03, winRate: 0.4025 },
      4: { name: '大师', tau: 0, topK: 1, epsilon: 0, winRate: 0.5 }
    };
    // Measured 2026-12-14 (v14 hybrid) with scripts/calibrate.mjs (see the table in README).
    const CALIBRATION_NOTE = 'calibrated 2026-12-05, 400 deals per tier vs master';

    /** Engine card -> DanZero card string. */
    function cardToStr(card) {
      if (card.rank === 15) return 'SB';
      if (card.rank === 16) return 'HR';
      return card.suit + RANK_CHAR[card.rank];
    }

    /** Engine play -> DanZero action [type, keyRank, cards]. */
    function playToAction(play, levelRank) {
      if (!play) return null;
      const type = TYPE_TO_DZ[play.type] || 'Single';
      const cards = play.cards.map(cardToStr);
      if (play.type === 'TIANWANG') return ['Bomb', 'R', cards.slice().sort()];
      let keyRank;
      if (play.type === 'STRAIGHT' || play.type === 'STRAIGHT_FLUSH') {
        // key rank = lowest rank of the run; the engine stores it as `power`
        keyRank = RANK_CHAR[play.power] || 'A';
        if (play.power === 1) keyRank = 'A';
      } else if (play.type === 'TUBE' || play.type === 'PLATE') {
        keyRank = RANK_CHAR[play.power] || 'A';
      } else {
        // Derive canonical keyRank from play.power + levelRank so card ordering
        // (e.g. leading wildcard or pair-before-triple in FullHouse) never skews it.
        if (play.power === 17) keyRank = 'R';
        else if (play.power === 16) keyRank = 'B';
        else if (play.power === 15 && levelRank != null && RANK_CHAR[levelRank]) {
          keyRank = RANK_CHAR[levelRank];
        } else if (RANK_CHAR[play.power]) {
          keyRank = RANK_CHAR[play.power];
        } else {
          keyRank = cards[0][cards[0].length - 1];
          if (cards[0] === 'SB') keyRank = 'B';
          else if (cards[0] === 'HR') keyRank = 'R';
        }
      }
      return [type, keyRank, cards];
    }

    /** DanZero action -> engine play object (null when not representable). */
    function actionToPlay(action, hand, levelRank) {
      const wanted = action[2];
      const pool = new Map();
      for (const card of hand) {
        const key = cardToStr(card);
        if (!pool.has(key)) pool.set(key, []);
        pool.get(key).push(card);
      }
      const cards = [];
      const used = new Map();
      for (const key of wanted) {
        const list = pool.get(key);
        const n = used.get(key) || 0;
        if (!list || n >= list.length) return { play: null, reason: 'missing-card' };
        used.set(key, n + 1);
        cards.push(list[n]);
      }
      const preferred = DZ_TO_TYPE[action[0]] || null;
      let play = Engine.analyzePlay(cards, levelRank, preferred);
      if (!play) play = Engine.analyzePlay(cards, levelRank);
      if (!play) return { play: null, reason: 'illegal-combo' };
      return { play, reason: null };
    }

    /** Load the fp16 weights once (globalThis.DanzeroWeights from the build). */
    function loadWeights(weightsObj) {
      const g = typeof globalThis !== 'undefined' ? globalThis : {};
      const w = weightsObj || g.DanzeroWeights;
      if (!w) throw new Error('danzero-ai: DanzeroWeights is not loaded');
      Net.loadWeights(w);
      Net.warmup();
      return Net;
    }

    function ensureReady() {
      if (!Net.isReady()) loadWeights();
      return Net.isReady();
    }

    /**
     * Pick an action index from the Q values according to the tier.
     * @param {Float64Array} q
     * @param {number[]} pool candidate indices that are legal
     * @param {object} cfg {tau, topK, epsilon}
     */
    function chooseIndex(q, pool, cfg, rng) {
      cfg = cfg || DANZERO_TIERS[4];
      let best = pool[0];
      for (const i of pool) if (q[i] > q[best]) best = i;
      if (cfg.topK <= 1 || pool.length === 1) return best;

      const ranked = pool.slice().sort((a, b) => q[b] - q[a]);
      const top = ranked.slice(0, Math.min(cfg.topK, ranked.length));
      if (cfg.epsilon > 0 && rng() < cfg.epsilon) {
        return top[Math.floor(rng() * top.length)];
      }
      const maxQ = q[top[0]];
      const weights = top.map((i) => Math.exp((q[i] - maxQ) / Math.max(cfg.tau, 1e-6)));
      let sum = 0;
      for (const w of weights) sum += w;
      let r = rng() * sum;
      for (let i = 0; i < top.length; i++) {
        r -= weights[i];
        if (r <= 0) return top[i];
      }
      return top[top.length - 1];
    }

    /**
     * v14 non-master action selection:
     * 1) Deduplicate equivalent combos by (type, power, len), keeping highest-Q variant.
     * 2) Top-K truncation + safe-pool epsilon sampling + temperature softmax.
     */
    function chooseIndexV14(q, pool, playByIdx, ctx, cfg, rng) {
      cfg = cfg || DANZERO_TIERS[4];
      let best = pool[0];
      for (const i of pool) if (q[i] > q[best]) best = i;
      if (cfg.topK <= 1 || pool.length === 1) return best;

      // 1) Deduplicate equivalent combos, keeping highest-Q index per signature
      const bestBySig = new Map();
      for (const i of pool) {
        const p = playByIdx[i];
        const sig = p ? `${p.type}|${p.power}|${p.cards.length}` : 'PASS';
        const prev = bestBySig.get(sig);
        if (prev === undefined || q[i] > q[prev]) {
          bestBySig.set(sig, i);
        }
      }
      const deduped = Array.from(bestBySig.values()).sort((a, b) => q[b] - q[a]);
      const top = deduped.slice(0, Math.min(cfg.topK, deduped.length));
      if (top.length === 1) return top[0];

      // 2) Epsilon branch with safe-pool filtering
      if (cfg.epsilon > 0 && rng() < cfg.epsilon) {
        const { hand, levelRank, target, teammateLeading } = ctx;
        const hasNonBombSingle = !teammateLeading && target && target.type === 'SINGLE' && target.power <= 9
          && top.some((j) => {
            const p = playByIdx[j];
            return p && p.type === 'SINGLE' && p.bombTier === 0;
          });

        const safePool = top.filter((j) => {
          const p = playByIdx[j];
          // Exclude bombing teammate unless 1-shot win
          if (teammateLeading && p && p.bombTier > 0 && p.cards.length < hand.length) return false;
          // Exclude empty lead bomb unless remainder clears in 1 play
          if (!target && p && p.bombTier > 0) {
            const rem = Endgame
              ? Endgame.removeCards(hand, p.cards)
              : hand.filter((c) => !p.cards.some((pc) => pc.id !== undefined ? pc.id === c.id : (pc.rank === c.rank && pc.suit === c.suit)));
            if (!Engine.analyzePlay(rem, levelRank)) return false;
          }
          // Exclude epsilon-PASS against opponent's small single (<= 9) when a non-bomb single can beat it
          if (hasNonBombSingle && !p) return false;
          return true;
        });

        if (safePool.length > 0) {
          return safePool[Math.floor(rng() * safePool.length)];
        }
      }

      // 3) Temperature softmax over deduplicated top-K
      const maxQ = q[top[0]];
      const weights = top.map((i) => Math.exp((q[i] - maxQ) / Math.max(cfg.tau, 1e-6)));
      let sum = 0;
      for (const w of weights) sum += w;
      let r = rng() * sum;
      for (let i = 0; i < top.length; i++) {
        r -= weights[i];
        if (r <= 0) return top[i];
      }
      return top[top.length - 1];
    }

    function makeThought(ctx) {
      const { play, tier, maxQ, remainAfter, teammateLeading } = ctx;
      if (play) {
        if (play.type === 'TIANWANG') return '天王炸！';
        if (play.type === 'STRAIGHT_FLUSH') return '同花顺！';
        if (play.bombTier > 0) return '炸了！';
        if (remainAfter === 0) return '走啦！';
        if (remainAfter <= 3) return `报牌！剩${remainAfter}张`;
        if (tier === 4 && maxQ > 2.0) return '稳了';
        return '';
      }
      if (teammateLeading) return '让你走';
      if (remainAfter <= 3) return `报牌！剩${remainAfter}张`;
      return '';
    }

    /**
     * One DanZero decision.
     *
     * @param {object} p
     * @param {number} p.seat
     * @param {Array} p.hand engine card objects
     * @param {number} p.levelRank 2..14 (the level being played)
     * @param {number} p.ourLevel 2..14
     * @param {number} p.oppLevel 2..14
     * @param {number} p.playTeam 0|1 team whose level is being played
     * @param {number[]} p.numCardsLeft
     * @param {Array} p.trace [[seat, danzeroAction]]
     * @param {object|null} p.target engine play to beat, null when leading
     * @param {object|null} p.observerState serialised DanzeroObserver
     * @param {number} p.tier 1..4
     * @param {Function} [p.rng]
     * @returns {{play: object|null, thought: string, observerState: object,
     *            action: Array|null, debug: object}}
     */
    function decide(p) {
      const rng = p.rng || Math.random;
      const tier = p.tier || 4;
      const levelRank = p.levelRank;
      const levelChar = RANK_CHAR[levelRank];
      if (!levelChar) throw new Error(`danzero-ai: bad levelRank ${levelRank}`);
      if (!ensureReady()) throw new Error('danzero-ai: weights not loaded');

      const handStrs = p.hand.map(cardToStr);
      const targetDz = p.target ? playToAction(p.target, levelRank) : null;

      // Empty hand (wind-follow turn): nothing to decide.
      if (p.hand.length === 0) {
        return { play: null, thought: '', observerState: p.observerState || null, action: null,
          debug: { pass: true, emptyHand: true } };
      }

      const actionList = Actions.legalActions(handStrs, levelChar, targetDz);
      const msg = {
        trace: p.trace || [],
        actionList,
        handCards: handStrs,
        num_cards_left: p.numCardsLeft,
        rank_list: [p.ourLevel - 2, p.oppLevel - 2],
        play_team: p.playTeam,
        curRank: levelChar
      };

      const observer = p.observerState && p.observerState.seat === p.seat
        ? Encoder.DanzeroObserver.fromJSON(p.observerState)
        : new Encoder.DanzeroObserver(p.seat);
      observer.observe(msg);

      const observerState = observer.toJSON();
      const teammate = (p.seat + 2) % 4;
      const teammateLeading = !!p.target && p.lastPlaySeat === teammate;

      if (actionList.length === 1) {
        const only = actionList[0];
        if (only[0] === 'PASS') {
          return {
            play: null, thought: '', observerState, action: only,
            debug: { pass: true, single: true }
          };
        }
        const mapped = actionToPlay(only, p.hand, levelRank);
        if (mapped.play) {
          return {
            play: mapped.play,
            thought: makeThought({ play: mapped.play, tier, maxQ: 0, remainAfter: p.hand.length - mapped.play.cards.length, teammateLeading }),
            observerState, action: only, debug: { single: true, rejected: 0 }
          };
        }
      }

      // ---- legality double check against this project's rules ----
      const pool = [];
      const playByIdx = new Array(actionList.length).fill(null);
      const legalPlays = [];
      let rejected = 0;
      for (let i = 0; i < actionList.length; i++) {
        const action = actionList[i];
        if (action[0] === 'PASS') {
          if (!p.target) { rejected++; continue; }   // cannot pass when leading
          pool.push(i);
          continue;
        }
        const mapped = actionToPlay(action, p.hand, levelRank);
        if (!mapped.play) { rejected++; continue; }
        if (p.target && !Engine.canBeat(mapped.play, p.target)) { rejected++; continue; }
        playByIdx[i] = mapped.play;
        legalPlays.push({ idx: i, play: mapped.play });
        pool.push(i);
      }

      if (pool.length === 0) {
        // Nothing legal: pass when responding, otherwise fall back to the
        // first action so the game keeps moving.
        if (p.target) {
          return {
            play: null, thought: '', observerState, action: Actions.passAction(),
            debug: { pass: true, rejected, noCandidates: true }
          };
        }
        const mapped = actionToPlay(actionList[0], p.hand, levelRank);
        return {
          play: mapped.play || null, thought: '', observerState, action: actionList[0],
          debug: { rejected, forced: true }
        };
      }

      const useV14 = p.v14 !== false;

      // ---- v14: one-shot win (all tiers) + Master endgame search ----
      if (useV14 && Endgame) {
        const eg = Endgame.findEndgameMove({
          hand: p.hand,
          legalPlays,
          unseen54: observer.otherLeftHands,
          levelRank,
          target: p.target,
          tier
        });
        if (eg) {
          return {
            play: eg.play,
            thought: eg.thought,
            observerState,
            action: actionList[eg.idx],
            debug: { chosenIdx: eg.idx, rejected, candidates: actionList.length, endgame: eg.kind, teammateBomb: false }
          };
        }
      }

      const enc = observer.encode(msg);
      const q = Net.scoreActions(enc.state513, enc.actions54);

      let effectivePool = pool;
      if (useV14 && tier === 4 && teammateLeading && p.target) {
        const nonBombPool = pool.filter((i) => !playByIdx[i] || playByIdx[i].bombTier === 0);
        if (nonBombPool.length > 0) effectivePool = nonBombPool;
      }

      const cfg = p.tierOverride || DANZERO_TIERS[tier] || DANZERO_TIERS[4];
      const chosenIdx = (useV14 && cfg.topK > 1)
        ? chooseIndexV14(q, effectivePool, playByIdx, { hand: p.hand, levelRank, target: p.target, teammateLeading }, cfg, rng)
        : chooseIndex(q, effectivePool, cfg, rng);
      const action = actionList[chosenIdx];
      let maxQ = -Infinity;
      for (const i of effectivePool) if (q[i] > maxQ) maxQ = q[i];

      if (action[0] === 'PASS') {
        const thought = makeThought({ play: null, tier, maxQ, remainAfter: p.hand.length, teammateLeading });
        return { play: null, thought, observerState, action, debug: { q, chosenIdx, rejected, maxQ, candidates: actionList.length, endgame: null, teammateBomb: false } };
      }
      const chosenPlay = playByIdx[chosenIdx] || actionToPlay(action, p.hand, levelRank).play;
      const remainAfter = p.hand.length - chosenPlay.cards.length;
      return {
        play: chosenPlay,
        thought: makeThought({ play: chosenPlay, tier, maxQ, remainAfter, teammateLeading }),
        observerState,
        action,
        debug: {
          q,
          chosenIdx,
          rejected,
          maxQ,
          candidates: actionList.length,
          endgame: null,
          teammateBomb: !!(teammateLeading && chosenPlay && chosenPlay.bombTier > 0)
        }
      };
    }

    return {
      RANK_CHAR,
      TYPE_TO_DZ,
      DZ_TO_TYPE,
      DANZERO_TIERS,
      CALIBRATION_NOTE,
      cardToStr,
      playToAction,
      actionToPlay,
      loadWeights,
      ensureReady,
      chooseIndex,
      decide,
      Net
    };
  });
