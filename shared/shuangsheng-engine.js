((root, factory) => {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ShuangshengEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  const SUITS = ['S', 'H', 'C', 'D'];
  const SUIT_NAME = { S: '黑桃', H: '红桃', C: '梅花', D: '方块', NT: '无主', TRUMP: '主牌' };
  const SUIT_SYM = { S: '♠', H: '♥', C: '♣', D: '♦', J: '★', NT: '无主' };
  const SUIT_BID_RANK = { D: 1, C: 2, H: 3, S: 4, NT: 5 };
  const RANK_LABELS = {
    2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10',
    11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '小王', 16: '大王'
  };

  function cardPoints(card) {
    if (card.rank === 5) return 5;
    if (card.rank === 10 || card.rank === 13) return 10;
    return 0;
  }

  function sumPoints(cards) {
    let total = 0;
    for (const c of cards) total += cardPoints(c);
    return total;
  }

  function getNonLevelRanks(levelRank) {
    const arr = [];
    for (let r = 2; r <= 14; r++) if (r !== levelRank) arr.push(r);
    return arr;
  }

  function getLogicalSuit(card, levelRank, trumpSuit) {
    if (card.rank >= 15 || card.rank === levelRank) return 'TRUMP';
    if (trumpSuit && trumpSuit !== 'NT' && card.suit === trumpSuit) return 'TRUMP';
    return card.suit;
  }

  function isTrumpCard(card, levelRank, trumpSuit) {
    return getLogicalSuit(card, levelRank, trumpSuit) === 'TRUMP';
  }

  function getAdjIndex(card, levelRank, trumpSuit) {
    const ls = getLogicalSuit(card, levelRank, trumpSuit);
    const nonLvl = getNonLevelRanks(levelRank);
    if (ls !== 'TRUMP') {
      return nonLvl.indexOf(card.rank);
    }
    if (!trumpSuit || trumpSuit === 'NT') {
      if (card.rank === 16) return 2;
      if (card.rank === 15) return 1;
      return 0;
    }
    if (card.rank === 16) return 15;
    if (card.rank === 15) return 14;
    if (card.rank === levelRank && card.suit === trumpSuit) return 13;
    if (card.rank === levelRank) return 12;
    return nonLvl.indexOf(card.rank);
  }

  function getSuitDisplayOrder(trumpSuit) {
    const base = ['S', 'H', 'C', 'D'].filter(s => s !== trumpSuit);
    if (base.length === 3) {
      if (trumpSuit === 'H') return ['TRUMP', 'S', 'D', 'C'];
      if (trumpSuit === 'D') return ['TRUMP', 'S', 'H', 'C'];
      if (trumpSuit === 'C') return ['TRUMP', 'H', 'S', 'D'];
      if (trumpSuit === 'S') return ['TRUMP', 'H', 'C', 'D'];
    }
    return ['TRUMP', 'S', 'H', 'C', 'D'];
  }

  function sortHand(cards, levelRank, trumpSuit) {
    const suitOrder = getSuitDisplayOrder(trumpSuit);
    const suitRankMap = {};
    suitOrder.forEach((s, idx) => { suitRankMap[s] = idx; });
    const subSuitTie = { S: 0, H: 1, C: 2, D: 3, J: 4 };
    return cards.slice().sort((a, b) => {
      const sa = getLogicalSuit(a, levelRank, trumpSuit);
      const sb = getLogicalSuit(b, levelRank, trumpSuit);
      if (suitRankMap[sa] !== suitRankMap[sb]) return suitRankMap[sa] - suitRankMap[sb];
      const aa = getAdjIndex(a, levelRank, trumpSuit);
      const ab = getAdjIndex(b, levelRank, trumpSuit);
      if (aa !== ab) return ab - aa;
      if (a.suit !== b.suit) return (subSuitTie[a.suit] || 0) - (subSuitTie[b.suit] || 0);
      return a.id - b.id;
    });
  }

  function decomposeSameSuit(cards, levelRank, trumpSuit) {
    const byKey = new Map();
    for (const c of cards) {
      const k = `${c.suit}_${c.rank}`;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(c);
    }
    const pairsByAdj = new Map();
    const singles = [];

    for (const list of byKey.values()) {
      const adj = getAdjIndex(list[0], levelRank, trumpSuit);
      if (list.length === 2) {
        if (!pairsByAdj.has(adj)) pairsByAdj.set(adj, []);
        pairsByAdj.get(adj).push({ adj, cards: [list[0], list[1]] });
      } else {
        singles.push({ adj, cards: [list[0]] });
      }
    }

    const tractors = [];
    const remainingPairs = [];

    while (true) {
      const availAdjs = Array.from(pairsByAdj.keys())
        .filter(a => pairsByAdj.get(a).length > 0)
        .sort((a, b) => a - b);
      if (availAdjs.length < 2) break;

      let bestStart = -1, bestLen = 0;
      let curStart = availAdjs[0], curLen = 1;
      for (let i = 1; i < availAdjs.length; i++) {
        if (availAdjs[i] === availAdjs[i - 1] + 1) {
          curLen++;
        } else {
          if (curLen >= 2 && (curLen > bestLen || (curLen === bestLen && curStart > bestStart))) {
            bestLen = curLen; bestStart = curStart;
          }
          curStart = availAdjs[i]; curLen = 1;
        }
      }
      if (curLen >= 2 && (curLen > bestLen || (curLen === bestLen && curStart > bestStart))) {
        bestLen = curLen; bestStart = curStart;
      }
      if (bestLen < 2) break;

      const tCards = [];
      for (let a = bestStart; a < bestStart + bestLen; a++) {
        const p = pairsByAdj.get(a).shift();
        tCards.push(...p.cards);
      }
      tractors.push({
        len: bestLen,
        lowAdj: bestStart,
        highAdj: bestStart + bestLen - 1,
        cards: tCards
      });
    }

    for (const list of pairsByAdj.values()) {
      for (const p of list) remainingPairs.push(p);
    }

    tractors.sort((a, b) => b.len - a.len || b.highAdj - a.highAdj);
    remainingPairs.sort((a, b) => b.adj - a.adj);
    singles.sort((a, b) => b.adj - a.adj);

    let type = 'THROW';
    if (tractors.length === 1 && remainingPairs.length === 0 && singles.length === 0) type = 'TRACTOR';
    else if (tractors.length === 0 && remainingPairs.length === 1 && singles.length === 0) type = 'PAIR';
    else if (tractors.length === 0 && remainingPairs.length === 0 && singles.length === 1) type = 'SINGLE';

    const totalPairs = remainingPairs.length + tractors.reduce((acc, t) => acc + t.len, 0);
    return { type, tractors, pairs: remainingPairs, singles, totalPairs };
  }

  function patternLabel(type, decomp, isRuff) {
    if (isRuff) {
      if (type === 'TRACTOR') return `毙牌·${decomp.tractors[0].len}连拖`;
      if (type === 'PAIR') return '毙牌·对子';
      if (type === 'SINGLE') return '毙牌';
      return '主牌毙甩';
    }
    if (type === 'SINGLE') return '单张';
    if (type === 'PAIR') return '对子';
    if (type === 'TRACTOR') return `${decomp.tractors[0].len}连拖拉机`;
    return `甩牌(${decomp.tractors.length ? '含拖' : decomp.pairs.length ? '含对' : '多单'})`;
  }

  function matchStructure(candDecomp, leadDecomp) {
    const availTractors = candDecomp.tractors.map(t => ({ ...t }));
    const matchedTractorHighs = [];

    for (const lt of leadDecomp.tractors) {
      let bestIdx = -1;
      for (let i = 0; i < availTractors.length; i++) {
        if (availTractors[i].len >= lt.len) {
          if (bestIdx === -1 || availTractors[i].highAdj > availTractors[bestIdx].highAdj) {
            bestIdx = i;
          }
        }
      }
      if (bestIdx === -1) return { ok: false, primaryPower: -1 };
      const chosen = availTractors[bestIdx];
      matchedTractorHighs.push({ len: lt.len, highAdj: chosen.highAdj });
      if (chosen.len === lt.len) {
        availTractors.splice(bestIdx, 1);
      } else {
        chosen.len -= lt.len;
        chosen.highAdj -= lt.len;
      }
    }

    if (candDecomp.totalPairs < leadDecomp.totalPairs) {
      return { ok: false, primaryPower: -1 };
    }

    let primaryPower = -1;
    if (matchedTractorHighs.length > 0) {
      matchedTractorHighs.sort((a, b) => b.len - a.len || b.highAdj - a.highAdj);
      primaryPower = matchedTractorHighs[0].highAdj;
    } else if (leadDecomp.pairs.length > 0) {
      const allPairAdjs = [];
      for (const p of candDecomp.pairs) allPairAdjs.push(p.adj);
      for (const t of candDecomp.tractors) allPairAdjs.push(t.highAdj);
      primaryPower = Math.max(...allPairAdjs);
    } else {
      const allAdjs = [
        ...candDecomp.singles.map(s => s.adj),
        ...candDecomp.pairs.map(p => p.adj),
        ...candDecomp.tractors.map(t => t.highAdj)
      ];
      primaryPower = Math.max(...allAdjs);
    }
    return { ok: true, primaryPower };
  }

  function validateLead(seat, selected, hands, levelRank, trumpSuit) {
    if (!selected.length) return { ok: false, reason: '请选择要出的牌' };
    const suits = new Set(selected.map(c => getLogicalSuit(c, levelRank, trumpSuit)));
    if (suits.size > 1) return { ok: false, reason: '首出牌必须为同一花色（或全为主牌）' };
    const leadSuit = Array.from(suits)[0];
    const decomp = decomposeSameSuit(selected, levelRank, trumpSuit);

    if (decomp.type !== 'THROW') {
      return { ok: true, logicalSuit: leadSuit, decomp, forced: false };
    }

    const failedComponents = [];
    const otherDecomps = [];
    for (let o = 0; o < 4; o++) {
      if (o === seat) continue;
      const oCards = hands[o].filter(c => getLogicalSuit(c, levelRank, trumpSuit) === leadSuit);
      if (oCards.length) otherDecomps.push({ cards: oCards, decomp: decomposeSameSuit(oCards, levelRank, trumpSuit) });
    }

    for (const t of decomp.tractors) {
      let beaten = false;
      for (const od of otherDecomps) {
        for (const ot of od.decomp.tractors) {
          if (ot.len >= t.len && ot.highAdj > t.highAdj) { beaten = true; break; }
        }
        if (beaten) break;
      }
      if (beaten) failedComponents.push({ kind: 3, adj: t.highAdj, cards: t.cards });
    }
    for (const p of decomp.pairs) {
      let beaten = false;
      for (const od of otherDecomps) {
        const maxPairAdj = Math.max(
          -1,
          ...od.decomp.pairs.map(x => x.adj),
          ...od.decomp.tractors.map(x => x.highAdj)
        );
        if (maxPairAdj > p.adj) { beaten = true; break; }
      }
      if (beaten) failedComponents.push({ kind: 2, adj: p.adj, cards: p.cards });
    }
    for (const s of decomp.singles) {
      let beaten = false;
      for (const od of otherDecomps) {
        const maxSingleAdj = Math.max(-1, ...od.cards.map(c => getAdjIndex(c, levelRank, trumpSuit)));
        if (maxSingleAdj > s.adj) { beaten = true; break; }
      }
      if (beaten) failedComponents.push({ kind: 1, adj: s.adj, cards: s.cards });
    }

    if (failedComponents.length > 0) {
      failedComponents.sort((a, b) => a.kind - b.kind || a.adj - b.adj);
      const forcedCards = failedComponents[0].cards;
      const forcedDecomp = decomposeSameSuit(forcedCards, levelRank, trumpSuit);
      return {
        ok: true,
        logicalSuit: leadSuit,
        decomp: forcedDecomp,
        forced: true,
        forcedCards,
        reason: '甩牌失败！他人同门有更大牌，强制出最小牌型'
      };
    }

    return { ok: true, logicalSuit: leadSuit, decomp, forced: false };
  }

  function consumeTractorFromPool(pool, minLen) {
    let idx = -1;
    for (let i = 0; i < pool.length; i++) {
      if (pool[i].len >= minLen) {
        if (idx === -1 || pool[i].len < pool[idx].len) idx = i;
      }
    }
    if (idx === -1) return false;
    const t = pool[idx];
    if (t.len === minLen) {
      pool.splice(idx, 1);
    } else {
      t.len -= minLen;
      if (t.len < 2) pool.splice(idx, 1);
    }
    return true;
  }

  function validateFollow(hand, selected, leadPlay, levelRank, trumpSuit) {
    const N = leadPlay.cards.length;
    if (selected.length !== N) {
      return { ok: false, reason: `必须跟出 ${N} 张牌（当前已选 ${selected.length} 张）` };
    }
    const leadSuit = leadPlay.logicalSuit;
    const handSuit = hand.filter(c => getLogicalSuit(c, levelRank, trumpSuit) === leadSuit);
    const selSuit = selected.filter(c => getLogicalSuit(c, levelRank, trumpSuit) === leadSuit);

    if (handSuit.length <= N) {
      if (selSuit.length < handSuit.length) {
        return { ok: false, reason: `手中有 ${handSuit.length} 张${SUIT_NAME[leadSuit]}，必须全部跟出` };
      }
      return { ok: true };
    }

    if (selSuit.length < N) {
      return { ok: false, reason: `必须全部跟出${SUIT_NAME[leadSuit]}` };
    }

    const handDecomp = decomposeSameSuit(handSuit, levelRank, trumpSuit);
    const selDecomp = decomposeSameSuit(selSuit, levelRank, trumpSuit);
    const leadDecomp = leadPlay.decomp;

    // 1. Mandatory pair count
    const reqPairs = Math.min(handDecomp.totalPairs, leadDecomp.totalPairs);
    if (selDecomp.totalPairs < reqPairs) {
      return { ok: false, reason: `手中该门有对子，必须至少跟出 ${reqPairs} 对` };
    }

    // 2. Mandatory tractor matching with pool consumption (handles multi-tractor throws & shorter-tractor fallback)
    const handTractors = handDecomp.tractors.map(t => ({ ...t }));
    const selTractors = selDecomp.tractors.map(t => ({ ...t }));
    const sortedLeadTractors = leadDecomp.tractors.slice().sort((a, b) => b.len - a.len);

    for (const lt of sortedLeadTractors) {
      if (consumeTractorFromPool(handTractors, lt.len)) {
        if (!consumeTractorFromPool(selTractors, lt.len)) {
          return { ok: false, reason: `手中该门有 ${lt.len} 连拖拉机，必须跟拖拉机` };
        }
      } else if (handTractors.length > 0) {
        // Follower lacks a tractor of length lt.len, but has a shorter tractor (len >= 2)
        handTractors.sort((a, b) => b.len - a.len);
        const reqLen = Math.min(lt.len, handTractors[0].len);
        consumeTractorFromPool(handTractors, reqLen);
        if (!consumeTractorFromPool(selTractors, reqLen)) {
          return { ok: false, reason: `手中该门有 ${reqLen} 连拖拉机，必须跟出` };
        }
      }
    }

    return { ok: true };
  }

  function evaluateTrickWinner(plays, levelRank, trumpSuit) {
    const lead = plays[0];
    const leadSuit = lead.logicalSuit;
    const leadDecomp = lead.decomp;
    const leadPower = matchStructure(leadDecomp, leadDecomp).primaryPower;

    let winIdx = 0;
    let winIsRuff = false;
    let winPower = leadPower;

    for (let i = 1; i < plays.length; i++) {
      const p = plays[i];
      const pSuits = new Set(p.cards.map(c => getLogicalSuit(c, levelRank, trumpSuit)));
      if (pSuits.size !== 1) continue;
      const pSuit = Array.from(pSuits)[0];

      if (pSuit === leadSuit) {
        if (winIsRuff) continue;
        const pDecomp = decomposeSameSuit(p.cards, levelRank, trumpSuit);
        const m = matchStructure(pDecomp, leadDecomp);
        if (m.ok && m.primaryPower > winPower) {
          winIdx = i;
          winPower = m.primaryPower;
        }
      } else if (leadSuit !== 'TRUMP' && pSuit === 'TRUMP') {
        const pDecomp = decomposeSameSuit(p.cards, levelRank, trumpSuit);
        const m = matchStructure(pDecomp, leadDecomp);
        if (m.ok) {
          if (!winIsRuff || m.primaryPower > winPower) {
            winIdx = i;
            winIsRuff = true;
            winPower = m.primaryPower;
          }
        }
      }
    }
    return { winIdx, winnerSeat: plays[winIdx].seat, winIsRuff };
  }

  function isPlayARuff(play, leadPlay, levelRank, trumpSuit) {
    if (leadPlay.logicalSuit === 'TRUMP') return false;
    const pSuits = new Set(play.cards.map(c => getLogicalSuit(c, levelRank, trumpSuit)));
    if (pSuits.size !== 1 || !pSuits.has('TRUMP')) return false;
    const pDecomp = decomposeSameSuit(play.cards, levelRank, trumpSuit);
    return matchStructure(pDecomp, leadPlay.decomp).ok;
  }

  /**
   * Bid object: { seat, suit: 'S'|'H'|'C'|'D'|'NT', strength: 1..4, suitRank: 1..5, cards, label }
   * Strength 2 supports counter-bidding when suitRank > currentBid.suitRank (♠ > ♥ > ♣ > ♦).
   */
  function getAvailableBids(hand, seat, levelRank, currentBid) {
    const bids = [];
    const curStr = currentBid ? currentBid.strength : 0;
    const curSuitRank = currentBid ? (currentBid.suitRank || SUIT_BID_RANK[currentBid.suit] || 0) : 0;

    if (curStr < 1) {
      for (const s of SUITS) {
        const found = hand.filter(c => c.rank === levelRank && c.suit === s);
        if (found.length >= 1) {
          bids.push({
            seat, suit: s, strength: 1, suitRank: SUIT_BID_RANK[s],
            cards: [found[0]], label: `亮 ${SUIT_SYM[s]}${RANK_LABELS[levelRank]}`
          });
        }
      }
    }

    for (const s of SUITS) {
      const sRank = SUIT_BID_RANK[s];
      const canBeatStr2 = curStr < 2 || (curStr === 2 && currentBid && currentBid.suit !== s && sRank > curSuitRank);
      if (!canBeatStr2) continue;
      const found = hand.filter(c => c.rank === levelRank && c.suit === s);
      if (found.length === 2) {
        const isSelf = currentBid && currentBid.seat === seat && currentBid.suit === s;
        bids.push({
          seat, suit: s, strength: 2, suitRank: sRank,
          cards: found.slice(0, 2),
          label: `${isSelf ? '加固' : '反主'} ${SUIT_SYM[s]}${RANK_LABELS[levelRank]}对`
        });
      }
    }

    if (curStr < 3) {
      const sj = hand.filter(c => c.rank === 15);
      if (sj.length === 2) {
        bids.push({ seat, suit: 'NT', strength: 3, suitRank: 5, cards: sj.slice(0, 2), label: '反无主 · 双小王' });
      }
    }

    if (curStr < 4) {
      const bj = hand.filter(c => c.rank === 16);
      if (bj.length === 2) {
        bids.push({ seat, suit: 'NT', strength: 4, suitRank: 5, cards: bj.slice(0, 2), label: '反无主 · 双大王' });
      }
    }

    return bids;
  }

  /**
   * Computes kitty capture multiplier strictly from the matched lead play structure.
   */
  function computeKoudiMultiplier(leadDecomp) {
    if (!leadDecomp) return 2;
    if (leadDecomp.tractors && leadDecomp.tractors.length > 0) {
      return Math.pow(2, leadDecomp.tractors[0].len + 1);
    }
    if (leadDecomp.pairs && leadDecomp.pairs.length > 0) {
      return 4;
    }
    return 2;
  }

  /**
   * Computes next level after gaining `levelGain`, optionally enforcing 必打 5/10/K.
   */
  function computeNextLevel(prevLevel, levelGain, mustPlay510K = false) {
    if (levelGain <= 0) return prevLevel;
    let target = Math.min(14, prevLevel + levelGain);
    if (mustPlay510K) {
      const milestones = [5, 10, 13];
      for (const m of milestones) {
        if (prevLevel < m && target > m) {
          target = m;
          break;
        }
      }
    }
    return target;
  }

  return {
    SUITS,
    SUIT_NAME,
    SUIT_SYM,
    SUIT_BID_RANK,
    RANK_LABELS,
    cardPoints,
    sumPoints,
    getNonLevelRanks,
    getLogicalSuit,
    isTrumpCard,
    getAdjIndex,
    getSuitDisplayOrder,
    sortHand,
    decomposeSameSuit,
    patternLabel,
    matchStructure,
    validateLead,
    validateFollow,
    evaluateTrickWinner,
    isPlayARuff,
    getAvailableBids,
    computeKoudiMultiplier,
    computeNextLevel
  };
});
