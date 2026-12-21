((root, factory) => {
  const Engine = typeof require === 'function' ? require('./guandan-engine.js') : root.GuandanEngine;
  const Actions = typeof require === 'function' ? require('./guandan-actions.js') : root.GuandanActions;
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(Engine, Actions);
  } else {
    root.GuandanEndgame = factory(root.GuandanEngine, root.GuandanActions);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, (Engine, Actions) => {
  'use strict';

  const SUITS = ['H', 'S', 'C', 'D'];
  const RANK_CHARS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];

  /**
   * Convert an engine card object to a DanZero card string.
   * Engine uses numeric ranks (2..14, 15=small joker, 16=big joker)
   * and suit chars (S, H, C, D).
   */
  function cardToStr(card) {
    if (card.rank === 15) return 'SB';
    if (card.rank === 16) return 'HR';
    const rankChar = RANK_CHARS[card.rank - 2];
    return card.suit + rankChar;
  }

  /**
   * Remove played cards from hand, returning a new array.
   * Matches by card.id when present, otherwise by rank+'_'+suit.
   */
  function removeCards(hand, playedCards) {
    const playedIds = new Set();
    const playedKeyCounts = new Map();
    for (const pc of playedCards) {
      if (pc.id !== undefined) {
        playedIds.add(pc.id);
      } else {
        const key = pc.rank + '_' + pc.suit;
        playedKeyCounts.set(key, (playedKeyCounts.get(key) || 0) + 1);
      }
    }
    const result = [];
    for (const c of hand) {
      if (c.id !== undefined) {
        if (!playedIds.has(c.id)) result.push(c);
      } else {
        const key = c.rank + '_' + c.suit;
        const left = playedKeyCounts.get(key) || 0;
        if (left > 0) {
          playedKeyCounts.set(key, left - 1);
        } else {
          result.push(c);
        }
      }
    }
    return result;
  }

  /** Engine bombTier scale: 4-bomb=1, 5-bomb=2, STRAIGHT_FLUSH=3, n-bomb(n>=6)=n-2, TIANWANG=99 */
  function bombSizeToTier(n) {
    if (n < 4) return 0;
    if (n === 4) return 1;
    if (n === 5) return 2;
    return n - 2;
  }

  function hasSeqWindowInSuit(suitCounts13, start, wildCount) {
    // start in 1..10: 1=A2345 (rankIdx 12,0,1,2,3), 2..10=2..10 (rankIdx start-2..start+2)
    let missing = 0;
    for (let i = 0; i < 5; i++) {
      const r = start === 1 ? (i === 0 ? 14 : i + 1) : (start + i);
      const rIdx = r - 2;
      if (suitCounts13[rIdx] === 0) missing++;
    }
    return missing <= wildCount;
  }

  function hasSeqWindowAnySuit(suitRankCounts, start, wildCount) {
    let missing = 0;
    for (let i = 0; i < 5; i++) {
      const r = start === 1 ? (i === 0 ? 14 : i + 1) : (start + i);
      const rIdx = r - 2;
      let found = false;
      for (let s = 0; s < 4; s++) {
        if (suitRankCounts[s][rIdx] > 0) { found = true; break; }
      }
      if (!found) missing++;
    }
    return missing <= wildCount;
  }

  /**
   * Build unseen-card statistics from DanZero's 54-dim otherLeftHands array.
   *
   * unseen54 layout (matches DanzeroEncoder.CardToNum / DanzeroObserver.otherLeftHands):
   *   index 0..51  = suitIdx*13 + rankIdx  (suitIdx 0..3 for H,S,C,D; rankIdx 0..12 for ranks 2..14)
   *   index 52     = small joker (rank 15)
   *   index 53     = big joker  (rank 16)
   *
   * Returns { rankCount, wildCount, suitRankCounts, maxBombTier }.
   */
  function buildUnseenStats(unseen54, levelRank) {
    const rankCount = {};
    for (let r = 2; r <= 16; r++) rankCount[r] = 0;

    const suitRankCounts = [];
    for (let s = 0; s < 4; s++) {
      suitRankCounts.push(new Array(13).fill(0));
    }

    // Populate rankCount and suitRankCounts from unseen54 (suit-major)
    for (let sIdx = 0; sIdx < 4; sIdx++) {
      for (let rIdx = 0; rIdx < 13; rIdx++) {
        const rank = rIdx + 2;
        const idx = sIdx * 13 + rIdx;
        const count = Math.max(0, unseen54[idx] | 0);
        rankCount[rank] += count;
        suitRankCounts[sIdx][rIdx] = count;
      }
    }
    rankCount[15] = Math.max(0, unseen54[52] | 0);
    rankCount[16] = Math.max(0, unseen54[53] | 0);

    // Wildcard count: unseen heart level card (Hearts is sIdx = 0)
    const wildRankIdx = levelRank - 2;
    const wildCount = (wildRankIdx >= 0 && wildRankIdx < 13)
      ? Math.max(0, unseen54[wildRankIdx] | 0)
      : 0;
    // Exclude Heart wildcards from natural sequence counts so wildCount is not double-counted
    if (wildRankIdx >= 0 && wildRankIdx < 13) {
      suitRankCounts[0][wildRankIdx] = 0;
    }

    // Compute maxBombTier
    let maxBombTier = 0;

    // Tianwang bomb: 2 small jokers + 2 big jokers (bombTier = 99)
    if (rankCount[15] + rankCount[16] >= 4) {
      maxBombTier = 99;
    }

    // Regular bombs (4+ cards of same rank, wildcards can substitute)
    for (let r = 2; r <= 14; r++) {
      const avail = r === levelRank ? rankCount[r] : (rankCount[r] + wildCount);
      if (avail >= 4) {
        const tier = bombSizeToTier(avail);
        if (tier > maxBombTier) maxBombTier = tier;
      }
    }

    // Straight flush check: bombTier = 3
    for (let s = 0; s < 4; s++) {
      for (let start = 1; start <= 10; start++) {
        if (hasSeqWindowInSuit(suitRankCounts[s], start, wildCount)) {
          if (3 > maxBombTier) maxBombTier = 3;
        }
      }
    }

    return { rankCount, wildCount, suitRankCounts, maxBombTier };
  }

  /**
   * Determine whether a play is a "boss" play (cannot be beaten by any opponent).
   */
  function isBossPlay(play, unseen54, levelRank) {
    if (!play || typeof play !== 'object' || typeof play.bombTier !== 'number') return false;

    const stats = buildUnseenStats(unseen54, levelRank);

    // Tianwang bomb is always boss
    if (play.type === 'TIANWANG') return true;

    // Check if opponents can form a strictly higher bomb
    if (stats.maxBombTier > play.bombTier) return false;

    // If same-tier bomb exists, check if opponent can match with higher power
    if (play.bombTier > 0 && stats.maxBombTier === play.bombTier) {
      if (play.type === 'STRAIGHT_FLUSH') {
        for (let s = 0; s < 4; s++) {
          for (let start = 1; start <= 10; start++) {
            if (start > play.power && hasSeqWindowInSuit(stats.suitRankCounts[s], start, stats.wildCount)) {
              return false;
            }
          }
        }
      } else {
        const needSize = play.bombTier === 1 ? 4 : play.bombTier === 2 ? 5 : (play.bombTier + 2);
        for (let r = 2; r <= 14; r++) {
          const avail = r === levelRank ? stats.rankCount[r] : (stats.rankCount[r] + stats.wildCount);
          if (avail >= needSize) {
            const power = Engine.getPower ? Engine.getPower(r, levelRank) : r;
            if (power > play.power) return false;
          }
        }
      }
    }

    // Non-bomb plays: check if any opponent can bomb
    if (play.bombTier === 0) {
      if (stats.maxBombTier > 0) return false;

      // For SINGLE, PAIR, TRIPLE: check if any higher rank is available
      if (play.type === 'SINGLE' || play.type === 'PAIR' || play.type === 'TRIPLE') {
        const need = play.type === 'SINGLE' ? 1 : play.type === 'PAIR' ? 2 : 3;
        for (let r = 2; r <= 16; r++) {
          let avail;
          if (r >= 15) {
            // Jokers: cannot use wildcards, and triple of jokers is impossible
            if (need >= 3) continue;
            avail = stats.rankCount[r];
          } else if (r === levelRank) {
            avail = stats.rankCount[r];
          } else {
            avail = stats.rankCount[r] + stats.wildCount;
          }
          if (avail >= need) {
            const power = Engine.getPower ? Engine.getPower(r, levelRank) : r;
            if (power > play.power) return false;
          }
        }
      }

      // For STRAIGHT, TUBE, PLATE, FULLHOUSE: check higher sequences/combos
      if (play.type === 'STRAIGHT') {
        for (let start = 1; start <= 10; start++) {
          if (start > play.power && hasSeqWindowAnySuit(stats.suitRankCounts, start, stats.wildCount)) {
            return false;
          }
        }
      }

      if (play.type === 'FULLHOUSE') {
        // Check if any higher triple is available
        for (let r = 2; r <= 14; r++) {
          let avail;
          if (r === levelRank) {
            avail = stats.rankCount[r];
          } else {
            avail = stats.rankCount[r] + stats.wildCount;
          }
          if (avail >= 3) {
            const power = Engine.getPower ? Engine.getPower(r, levelRank) : r;
            if (power > play.power) return false;
          }
        }
      }

      // TUBE and PLATE sequence dominance is not yet modeled; fail conservative
      if (play.type === 'TUBE' || play.type === 'PLATE') {
        return false;
      }
    }

    return true;
  }

  /**
   * Same-type dominance check (mirrors guandan.html tracker.isBossPlay):
   * checks whether any unseen cards can beat `play` within its own combo type
   * (or by higher bomb if `play` itself is a bomb), without assuming all 3
   * other players' unseen cards sit in one hand to form a bomb against non-bombs.
   */
  function isDominantPlay(play, unseen54, levelRank) {
    if (!play) return false;
    if (play.type === 'TIANWANG' || play.type === 'STRAIGHT_FLUSH' || play.bombTier >= 3) return true;

    const stats = buildUnseenStats(unseen54, levelRank);
    if (play.bombTier > 0) {
      if (stats.rankCount[15] >= 2 && stats.rankCount[16] >= 2) return false;
      const myLen = play.cards.length;
      for (let r = 2; r <= 14; r++) {
        const avail = r === levelRank ? stats.rankCount[r] : (stats.rankCount[r] + stats.wildCount);
        if (avail > myLen) return false;
        if (avail === myLen) {
          const power = Engine.getPower ? Engine.getPower(r, levelRank) : r;
          if (power > play.power) return false;
        }
      }
      return true;
    }

    if (play.type === 'SINGLE' || play.type === 'PAIR' || play.type === 'TRIPLE' || play.type === 'FULLHOUSE') {
      const need = play.type === 'SINGLE' ? 1 : play.type === 'PAIR' ? 2 : 3;
      for (let r = 2; r <= 16; r++) {
        if (r >= 15 && need >= 3) continue;
        const avail = r >= 15
          ? stats.rankCount[r]
          : (r === levelRank ? stats.rankCount[r] : (stats.rankCount[r] + stats.wildCount));
        if (avail >= need) {
          const power = Engine.getPower ? Engine.getPower(r, levelRank) : r;
          if (power > play.power) return false;
        }
      }
      return true;
    }

    if (play.type === 'STRAIGHT') {
      for (let start = 1; start <= 10; start++) {
        if (start > play.power && hasSeqWindowAnySuit(stats.suitRankCounts, start, stats.wildCount)) {
          return false;
        }
      }
      return true;
    }

    return false;
  }

  /**
   * Find the best endgame move given hand, legal plays, and unseen card info.
   */
  function findEndgameMove({
    hand,
    legalPlays,
    unseen54,
    levelRank,
    target,
    tier,
    teammateLeading = false,
    maxHandLead = 15,
    maxHand3 = 13,
    maxHandRespond = 12
  }) {
    // Priority 1: one-shot win (play all remaining cards)
    for (const { idx, play } of legalPlays) {
      if (play.cards.length === hand.length) {
        return { idx, play, thought: '走啦！', kind: 'one-shot' };
      }
    }

    // Only proceed with complex endgame analysis for tier >= 4
    if (tier < 4) return null;

    // Priority 2: leading 2-hand (no target, small hand)
    if (!target && hand.length <= maxHandLead) {
      let bestTwoHand = null;

      for (const { idx, play } of legalPlays) {
        if (play.cards.length >= hand.length) continue;

        const rem = removeCards(hand, play.cards);
        const remPlay = Engine.analyzePlay ? Engine.analyzePlay(rem, levelRank) : null;
        if (!remPlay) continue;

        const cIsBoss = isDominantPlay(play, unseen54, levelRank);
        const remIsBoss = isDominantPlay(remPlay, unseen54, levelRank);

        if (cIsBoss && remIsBoss) {
          if (!bestTwoHand || bestTwoHand.priority > 1 ||
              (bestTwoHand.priority === 1 && play.bombTier < bestTwoHand.play.bombTier)) {
            bestTwoHand = { idx, play, thought: '两手必胜清场！', kind: 'two-hand-lead', priority: 1 };
          }
        } else if (cIsBoss && !remIsBoss) {
          if (!bestTwoHand || bestTwoHand.priority > 2 ||
              (bestTwoHand.priority === 2 && play.bombTier < bestTwoHand.play.bombTier)) {
            bestTwoHand = { idx, play, thought: '顶天收官！', kind: 'two-hand-lead', priority: 2 };
          }
        } else if (!cIsBoss && remIsBoss) {
          if (!bestTwoHand || bestTwoHand.priority > 3 ||
              (bestTwoHand.priority === 3 && (play.bombTier < bestTwoHand.play.bombTier ||
                (play.bombTier === bestTwoHand.play.bombTier && play.power < bestTwoHand.play.power)))) {
            bestTwoHand = { idx, play, thought: '先走小牌留大权', kind: 'two-hand-setup', priority: 3 };
          }
        }
      }

      if (bestTwoHand) {
        return { idx: bestTwoHand.idx, play: bestTwoHand.play, thought: bestTwoHand.thought, kind: bestTwoHand.kind };
      }
    }

    // Priority 3: responding 2-hand (has target, small hand)
    if (target != null && hand.length <= maxHandRespond) {
      let bestRespond = null;

      for (const { idx, play } of legalPlays) {
        if (play.cards.length >= hand.length) continue;
        if (teammateLeading && play.bombTier > 0) continue;

        const rem = removeCards(hand, play.cards);
        const remPlay = Engine.analyzePlay ? Engine.analyzePlay(rem, levelRank) : null;
        if (!remPlay) continue;

        if (isDominantPlay(play, unseen54, levelRank)) {
          // Pick lowest bombTier, then lowest power
          if (!bestRespond ||
              play.bombTier < bestRespond.play.bombTier ||
              (play.bombTier === bestRespond.play.bombTier && play.power < bestRespond.play.power)) {
            bestRespond = { idx, play };
          }
        }
      }

      if (bestRespond) {
        return { idx: bestRespond.idx, play: bestRespond.play, thought: '抢权必胜！', kind: 'two-hand-respond' };
      }
    }

    // Priority 4: leading 3-hand (no target, medium hand)
    if (!target && hand.length <= maxHand3) {
      // Filter to boss leads
      const bossLeads = [];
      for (const { idx, play } of legalPlays) {
        if (play.cards.length < hand.length && isDominantPlay(play, unseen54, levelRank)) {
          bossLeads.push({ idx, play });
        }
      }

      // Sort by cards.length desc, then bombTier asc
      bossLeads.sort((a, b) => {
        if (b.play.cards.length !== a.play.cards.length) {
          return b.play.cards.length - a.play.cards.length;
        }
        return a.play.bombTier - b.play.bombTier;
      });

      // Take top 10 candidates
      const topLeads = bossLeads.slice(0, 10);

      for (const c1 of topLeads) {
        const rem1 = removeCards(hand, c1.play.cards);
        const rem1Strs = rem1.map(cardToStr);
        const levelRankChar = RANK_CHARS[levelRank - 2];

        // Get legal actions for remaining hand
        let actions = [];
        if (Actions && Actions.legalActions) {
          actions = Actions.legalActions(rem1Strs, levelRankChar, null) || [];
        }

        // Deduplicate actions
        const seen = new Set();
        const uniqueActions = [];
        for (const action of actions) {
          const key = action[0] + '|' + action[1] + '|' + (action[2] ? action[2].length : 0);
          if (!seen.has(key)) {
            seen.add(key);
            uniqueActions.push(action);
          }
        }

        // Map back to engine plays (up to 20 candidates), consuming 1 card per wanted string
        const remPool = new Map();
        for (const c of rem1) {
          const k = cardToStr(c);
          if (!remPool.has(k)) remPool.set(k, []);
          remPool.get(k).push(c);
        }
        const candidates = [];
        for (const action of uniqueActions.slice(0, 20)) {
          if (action[0] === 'PASS') continue;
          const actionCards = action[2] || [];
          if (actionCards.length === 0 || actionCards.length >= rem1.length) continue;

          const matchedCards = [];
          const used = new Map();
          let ok = true;
          for (const k of actionCards) {
            const list = remPool.get(k);
            const n = used.get(k) || 0;
            if (!list || n >= list.length) { ok = false; break; }
            used.set(k, n + 1);
            matchedCards.push(list[n]);
          }
          if (!ok) continue;

          const play2 = Engine.analyzePlay ? Engine.analyzePlay(matchedCards, levelRank) : null;
          if (!play2 || play2.cards.length >= rem1.length) continue;

          candidates.push({ play: play2, cards: matchedCards });
        }

        // Check each candidate
        for (const c2 of candidates) {
          const rem2 = removeCards(rem1, c2.cards);
          if (rem2.length === 0) continue;

          const p3 = Engine.analyzePlay ? Engine.analyzePlay(rem2, levelRank) : null;
          if (p3 && (isDominantPlay(c2.play, unseen54, levelRank) || isDominantPlay(p3, unseen54, levelRank))) {
            return { idx: c1.idx, play: c1.play, thought: '三手必胜收官！', kind: 'three-hand-lead' };
          }
        }
      }
    }

    return null;
  }

  return {
    removeCards,
    buildUnseenStats,
    isBossPlay,
    isDominantPlay,
    findEndgameMove
  };
});
