/* Guandan legal-action enumeration, ported from rlcard-guandan (MIT).

   Mirrors `guandan_rlcard/game/judger.py` (playable_actions_from_hand) and
   `guandan_rlcard/game/action_compare.py` (get_gt_actions), so the action list
   fed to the DanZero network is exactly the one the reference environment
   produces.

   Card strings: '<suit><rank>' with suits H,S,C,D and ranks 2-9,T,J,Q,K,A;
   jokers are 'SB' (small/black) and 'HR' (big/red). The heart level card
   ('H'+levelRank) is the wildcard (逢人配).

   Action format: [comboType, keyRank, [card strings]]; passing is
   ['PASS','PASS','PASS'].
*/
((root, factory) => {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GuandanActions = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  const CARD_RANK = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A', 'B', 'R'];
  const CARD_RANK_INDEX = {};
  CARD_RANK.forEach((r, i) => { CARD_RANK_INDEX[r] = i; });
  const SMALL_JOKER = 'SB';
  const BIG_JOKER = 'HR';
  const MAX_BOMB_SIZE = 10;
  const STRAIGHT_LENGTH = 5;
  const STRAIGHT_FLUSH_BOMB_LENGTH = 5;

  const GREATER_TYPES = {
    Single: ['PASS', 'Single', 'Bomb', 'StraightFlush'],
    Pair: ['PASS', 'Pair', 'Bomb', 'StraightFlush'],
    Trips: ['PASS', 'Trips', 'Bomb', 'StraightFlush'],
    ThreePair: ['PASS', 'ThreePair', 'Bomb', 'StraightFlush'],
    ThreeWithTwo: ['PASS', 'ThreeWithTwo', 'Bomb', 'StraightFlush'],
    TwoTrips: ['PASS', 'TwoTrips', 'Bomb', 'StraightFlush'],
    Straight: ['PASS', 'Straight', 'Bomb', 'StraightFlush'],
    StraightFlush: ['PASS', 'Bomb', 'StraightFlush'],
    Bomb: ['PASS', 'Bomb', 'StraightFlush']
  };
  const SEQUENCE_TYPES = { Straight: 1, ThreePair: 1, TwoTrips: 1 };
  const NATURAL_SEQ_VALUE = {
    A: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, T: 10, J: 11, Q: 12, K: 13
  };

  function passAction() { return ['PASS', 'PASS', 'PASS']; }
  function makeCardValues(levelRank) {
    const values = {
      2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9,
      T: 10, J: 11, Q: 12, K: 13, A: 14, B: 16, R: 17
    };
    values[levelRank] = 15;
    return values;
  }
  function isJokerBomb(action) {
    return action[0] === 'Bomb' && action[1] === 'R';
  }
  function countWildcards(cardStrs, levelRankIndex) {
    const wild = 'H' + CARD_RANK[levelRankIndex];
    let n = 0;
    for (const c of cardStrs) if (c === wild) n++;
    return n;
  }

  /** All k-length combinations, in lexicographic index order. */
  function combinations(arr, k) {
    const out = [];
    const idx = [];
    const walk = (start) => {
      if (idx.length === k) {
        out.push(idx.map((i) => arr[i]));
        return;
      }
      for (let i = start; i < arr.length; i++) {
        idx.push(i);
        walk(i + 1);
        idx.pop();
      }
    };
    if (k <= arr.length) walk(0);
    return out;
  }

  /** sorted(tuple(c)) with duplicate removal, like the reference's set(). */
  function dedupeSorted(combs) {
    const seen = new Set();
    const out = [];
    for (const comb of combs) {
      const sorted = comb.slice().sort();
      const key = sorted.join('\u0001');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(sorted);
    }
    return out;
  }

  class HandStats {
    constructor(hand, levelRankIndex) {
      this.levelRankIndex = levelRankIndex;
      this.wildcard = 'H' + CARD_RANK[levelRankIndex];
      this.cardCounts = new Map();
      const rankCounts = { B: 0, R: 0 };
      this.suitCards = {};
      for (const rank of CARD_RANK.slice(0, 13)) this.suitCards[rank] = [];
      for (const rank of CARD_RANK.slice(0, 13)) rankCounts[rank] = 0;

      for (const card of hand) {
        if (card === SMALL_JOKER) {
          this.cardCounts.set(card, (this.cardCounts.get(card) || 0) + 1);
          rankCounts.B += 1;
        } else if (card === BIG_JOKER) {
          this.cardCounts.set(card, (this.cardCounts.get(card) || 0) + 1);
          rankCounts.R += 1;
        } else {
          const rank = card[1];
          this.cardCounts.set(card, (this.cardCounts.get(card) || 0) + 1);
          rankCounts[rank] += 1;
          if (card !== this.wildcard) this.suitCards[rank].push(card);
        }
      }
      this.rankCounts = CARD_RANK.map((r) => rankCounts[r] || 0);
      this.wildcardCount = this.cardCounts.get(this.wildcard) || 0;
    }

    rankPool(rankIndex, maxWildcards) {
      const rank = CARD_RANK[rankIndex];
      let pool = this.suitCards[rank].slice();
      if (this.wildcardCount >= 1) {
        if (rank === CARD_RANK[this.levelRankIndex]) {
          for (let i = 0; i < this.wildcardCount; i++) pool.push(this.wildcard);
        } else {
          const take = Math.min(maxWildcards, this.wildcardCount);
          for (let i = 0; i < take; i++) pool.push(this.wildcard);
        }
      }
      return pool;
    }
  }

  function genSingles(stats) {
    const actions = [];
    for (const [cardStr, num] of stats.cardCounts) {
      if (num === 0) continue;
      if (cardStr === SMALL_JOKER) actions.push(['Single', 'B', [SMALL_JOKER]]);
      else if (cardStr === BIG_JOKER) actions.push(['Single', 'R', [BIG_JOKER]]);
      else actions.push(['Single', cardStr[cardStr.length - 1], [cardStr]]);
    }
    return actions;
  }

  function genPairs(stats) {
    const actions = [];
    const pairCombs = {};
    const jokerPairs = {};
    stats.rankCounts.forEach((count, i) => {
      if (i < 13 && count + stats.wildcardCount >= 2) {
        const pool = stats.rankPool(i, 1);
        const combs = dedupeSorted(combinations(pool, 2));
        const rank = CARD_RANK[i];
        if (!pairCombs[rank]) pairCombs[rank] = [];
        for (const comb of combs) {
          actions.push(['Pair', rank, comb]);
          pairCombs[rank].push(comb);
        }
      } else if (i >= 13 && count === 2) {
        const cardStr = i === 13 ? SMALL_JOKER : BIG_JOKER;
        const rank = CARD_RANK[i];
        actions.push(['Pair', rank, [cardStr, cardStr]]);
        jokerPairs[rank] = [[cardStr, cardStr]];
      }
    });
    return { actions, pairCombs, jokerPairs };
  }

  function genTrips(stats) {
    const actions = [];
    const tripsCombs = {};
    stats.rankCounts.forEach((count, i) => {
      if (i < 13 && count + stats.wildcardCount >= 3) {
        const pool = stats.rankPool(i, stats.wildcardCount);
        const combs = dedupeSorted(combinations(pool, 3));
        const rank = CARD_RANK[i];
        if (!tripsCombs[rank]) tripsCombs[rank] = [];
        for (const comb of combs) {
          actions.push(['Trips', rank, comb]);
          tripsCombs[rank].push(comb);
        }
      }
    });
    return { actions, tripsCombs };
  }

  function genThreePairs(stats, pairCombs) {
    const actions = [];
    for (const key of Object.keys(pairCombs)) {
      if (key === 'K') continue;   // RULE: K cannot start a three-pair
      const index = CARD_RANK_INDEX[key];
      const rank1 = CARD_RANK[(index + 1) % 13];
      const rank2 = CARD_RANK[(index + 2) % 13];
      if (!pairCombs[rank1] || !pairCombs[rank2]) continue;
      for (const base of pairCombs[key]) {
        const used = countWildcards(base, stats.levelRankIndex);
        for (const second of pairCombs[rank1]) {
          const used2 = used + countWildcards(second, stats.levelRankIndex);
          if (used2 > stats.wildcardCount) continue;
          for (const third of pairCombs[rank2]) {
            const used3 = used2 + countWildcards(third, stats.levelRankIndex);
            if (used3 > stats.wildcardCount) continue;
            actions.push(['ThreePair', key, base.concat(second, third)]);
          }
        }
      }
    }
    return actions;
  }

  function genThreeWithTwo(stats, tripsCombs, pairCombs, jokerPairs) {
    const actions = [];
    const keys = Object.keys(tripsCombs);
    if (keys.length === 0) return actions;
    const pairPool = {};
    for (const k of Object.keys(pairCombs)) pairPool[k] = pairCombs[k];
    for (const k of Object.keys(jokerPairs)) pairPool[k] = jokerPairs[k];
    for (const key of keys) {
      for (const triple of tripsCombs[key]) {
        const used = countWildcards(triple, stats.levelRankIndex);
        for (const pairRank of Object.keys(pairPool)) {
          if (pairRank === key) continue;    // same rank would be a bomb
          for (const pair of pairPool[pairRank]) {
            if (used + countWildcards(pair, stats.levelRankIndex) > stats.wildcardCount) continue;
            actions.push(['ThreeWithTwo', key, triple.concat(pair)]);
          }
        }
      }
    }
    return actions;
  }

  function genTwoTrips(stats, tripsCombs) {
    const actions = [];
    for (const key of Object.keys(tripsCombs)) {
      const index = CARD_RANK_INDEX[key];
      const nextRank = CARD_RANK[(index + 1) % 13];   // AAA222 wraps
      if (!tripsCombs[nextRank]) continue;
      for (const base of tripsCombs[key]) {
        const used = countWildcards(base, stats.levelRankIndex);
        for (const second of tripsCombs[nextRank]) {
          if (used + countWildcards(second, stats.levelRankIndex) > stats.wildcardCount) continue;
          actions.push(['TwoTrips', key, base.concat(second)]);
        }
      }
    }
    return actions;
  }

  function genBombs(stats) {
    const actions = [];
    stats.rankCounts.forEach((count, i) => {
      if (i < 13 && count + stats.wildcardCount >= 4) {
        const pool = stats.rankPool(i, stats.wildcardCount);
        const rank = CARD_RANK[i];
        const max = Math.min(pool.length, MAX_BOMB_SIZE);
        for (let size = 4; size <= max; size++) {
          for (const comb of dedupeSorted(combinations(pool, size))) {
            actions.push(['Bomb', rank, comb]);
          }
        }
      }
    });
    if (stats.rankCounts[13] === 2 && stats.rankCounts[14] === 2) {
      actions.push(['Bomb', 'R', [BIG_JOKER, BIG_JOKER, SMALL_JOKER, SMALL_JOKER]]);
    }
    return actions;
  }

  function genStraights(stats) {
    const straights = [];
    const straightFlushes = [];
    const suitCards = {};
    for (const rank of CARD_RANK.slice(0, 13)) suitCards[rank] = stats.suitCards[rank].slice();
    if (stats.wildcardCount > 0) {
      for (const rank of CARD_RANK.slice(0, 13)) suitCards[rank].push(stats.wildcard);
    }

    for (let start = -1; start < 9; start++) {
      const required = [];
      for (let r = start; r < start + 5; r++) required.push(r === -1 ? 12 : r);
      const candidates = required.map((r) => {
        const list = suitCards[CARD_RANK[r]];
        return list.length ? list : [stats.wildcard];
      });
      let missing = 0;
      let total = 0;
      for (const r of required) {
        const natural = stats.suitCards[CARD_RANK[r]];
        if (natural.length === 0) missing++;
        total += natural.length;
      }
      if (missing > stats.wildcardCount || total + stats.wildcardCount < STRAIGHT_LENGTH) continue;

      const keyRank = start === -1 ? 'A' : CARD_RANK[start];
      const seen = new Set();
      const product = [];
      const walk = (pos) => {
        if (pos === 5) {
          const key = product.join('\u0001');
          if (seen.has(key)) return;
          seen.add(key);
          const cards = [];
          const suits = new Set();
          let usedWildcards = 0;
          for (const card of product) {
            if (card === stats.wildcard) {
              usedWildcards++;
              if (usedWildcards > stats.wildcardCount) return;
            } else {
              suits.add(card[0]);
            }
            cards.push(card);
          }
          if (cards.length !== STRAIGHT_LENGTH) return;
          if (suits.size > 1) straights.push(['Straight', keyRank, cards]);
          else straightFlushes.push(['StraightFlush', keyRank, cards]);
          return;
        }
        for (const card of candidates[pos]) {
          product.push(card);
          walk(pos + 1);
          product.pop();
        }
      };
      walk(0);
    }
    return { straights, straightFlushes };
  }

  /** judger.playable_actions_from_hand: every combo the hand can play. */
  function playableActionsFromHand(hand, levelRank) {
    const levelRankIndex = CARD_RANK_INDEX[levelRank];
    const stats = new HandStats(hand, levelRankIndex);
    const actions = [];
    actions.push.apply(actions, genSingles(stats));
    const { actions: pairs, pairCombs, jokerPairs } = genPairs(stats);
    actions.push.apply(actions, pairs);
    const { actions: trips, tripsCombs } = genTrips(stats);
    actions.push.apply(actions, trips);
    actions.push.apply(actions, genThreePairs(stats, pairCombs));
    actions.push.apply(actions, genThreeWithTwo(stats, tripsCombs, pairCombs, jokerPairs));
    actions.push.apply(actions, genTwoTrips(stats, tripsCombs));
    actions.push.apply(actions, genBombs(stats));
    const { straights, straightFlushes } = genStraights(stats);
    actions.push.apply(actions, straights);
    actions.push.apply(actions, straightFlushes);
    return actions;
  }

  function bombBeats(action, current, currentBombLength, cardValues) {
    if (isJokerBomb(action)) return true;
    const length = action[2].length;
    if (length < currentBombLength) return false;
    if (length === currentBombLength) {
      if (current[0] === 'StraightFlush') return false;
      return cardValues[action[1]] > cardValues[current[1]];
    }
    return true;
  }

  function straightFlushBeats(action, current) {
    if (current[0] !== 'StraightFlush') return true;
    return NATURAL_SEQ_VALUE[action[1]] > NATURAL_SEQ_VALUE[current[1]];
  }

  function sameTypeBeats(action, current, cardValues) {
    if (SEQUENCE_TYPES[current[0]]) {
      return NATURAL_SEQ_VALUE[action[1]] > NATURAL_SEQ_VALUE[current[1]];
    }
    return cardValues[action[1]] > cardValues[current[1]];
  }

  /** action_compare.get_gt_actions: PASS plus every action that beats the table. */
  function greaterActions(levelRank, current, availableActions) {
    const out = [passAction()];
    if (!current || current.length === 0 || current[0] === 'PASS') {
      // Leading: everything is legal and PASS is not allowed.
      return availableActions.slice();
    }
    if (isJokerBomb(current)) return out;
    const cardValues = makeCardValues(levelRank);
    const targetTypes = GREATER_TYPES[current[0]].slice();
    let currentBombLength = -1;
    if (current[0] === 'Bomb') {
      currentBombLength = current[2].length;
      if (currentBombLength >= 6) {
        const idx = targetTypes.indexOf('StraightFlush');
        if (idx >= 0) targetTypes.splice(idx, 1);
      }
    } else if (current[0] === 'StraightFlush') {
      currentBombLength = STRAIGHT_FLUSH_BOMB_LENGTH;
    }
    for (const action of availableActions) {
      if (targetTypes.indexOf(action[0]) < 0) continue;
      if (action[0] === 'Bomb') {
        if (bombBeats(action, current, currentBombLength, cardValues)) out.push(action);
      } else if (action[0] === 'StraightFlush') {
        if (straightFlushBeats(action, current)) out.push(action);
      } else if (sameTypeBeats(action, current, cardValues)) {
        out.push(action);
      }
    }
    return out;
  }

  /**
   * Full legal action list for a decision.
   * @param {string[]} hand card strings
   * @param {string} levelRank e.g. '2'
   * @param {Array|null} current the action to beat, null when leading
   */
  function legalActions(hand, levelRank, current) {
    const playable = playableActionsFromHand(hand, levelRank);
    if (!current) return playable;
    return greaterActions(levelRank, current, playable);
  }

  return {
    CARD_RANK,
    CARD_RANK_INDEX,
    GREATER_TYPES,
    passAction,
    makeCardValues,
    isJokerBomb,
    countWildcards,
    playableActionsFromHand,
    greaterActions,
    legalActions
  };
});
