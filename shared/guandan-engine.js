((root, factory) => {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GuandanEngine = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  const SUITS = ['S', 'H', 'C', 'D'];
  const RANK_LABELS = {
    2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10',
    11: 'J', 12: 'Q', 13: 'K', 14: 'A', 15: '小王', 16: '大王'
  };

  function getPower(rank, levelRank) {
    if (rank === 16) return 17;
    if (rank === 15) return 16;
    if (rank === levelRank) return 15;
    return rank;
  }

  function isWildcard(card, levelRank) {
    return card.suit === 'H' && card.rank === levelRank;
  }

  function rankInSeqWindow(rank, start, len) {
    if (rank >= start && rank <= start + len - 1) return rank;
    if (rank === 14 && start === 1) return 1;
    return -1;
  }

  const TYPE_PRIORITY = {
    TIANWANG: 10,
    STRAIGHT_FLUSH: 9,
    BOMB: 8,
    PLATE: 6,
    FULLHOUSE: 5,
    TUBE: 4,
    STRAIGHT: 3,
    TRIPLE: 2,
    PAIR: 1,
    SINGLE: 0
  };

  /**
   * Returns all valid Guandan play interpretations for a set of cards.
   * Needed because wildcard combos (e.g. 7788 + 2 wildcards) can validly form
   * both PLATE (777888) and TUBE (778899).
   */
  function analyzeAllPlays(cards, levelRank) {
    const n = cards.length;
    if (n === 0) return [];

    const wilds = [];
    const normals = [];
    let hasJoker = false;
    for (const c of cards) {
      if (isWildcard(c, levelRank)) wilds.push(c);
      else {
        normals.push(c);
        if (c.rank >= 15) hasJoker = true;
      }
    }
    const w = wilds.length;

    // 1. Plays containing jokers (wildcards cannot pair with jokers)
    if (hasJoker) {
      if (w > 0) return [];
      if (n === 1) {
        return [{ type: 'SINGLE', power: getPower(normals[0].rank, levelRank), bombTier: 0, len: 1, label: RANK_LABELS[normals[0].rank], cards }];
      }
      if (n === 2 && normals[0].rank === normals[1].rank) {
        return [{ type: 'PAIR', power: getPower(normals[0].rank, levelRank), bombTier: 0, len: 2, label: '对' + RANK_LABELS[normals[0].rank], cards }];
      }
      if (n === 4 && normals.filter(c => c.rank === 15).length === 2 && normals.filter(c => c.rank === 16).length === 2) {
        return [{ type: 'TIANWANG', power: 100, bombTier: 99, len: 4, label: '天王炸!', cards }];
      }
      // Full House with pair of same-rank jokers (e.g. 777 + 小王小王 or 大王大王)
      if (n === 5) {
        const jokers = normals.filter(c => c.rank >= 15);
        const nonJokers = normals.filter(c => c.rank < 15);
        if (jokers.length === 2 && jokers[0].rank === jokers[1].rank && nonJokers.length === 3) {
          const r = nonJokers[0].rank;
          if (nonJokers.every(c => c.rank === r)) {
            return [{
              type: 'FULLHOUSE',
              power: getPower(r, levelRank),
              bombTier: 0,
              len: 5,
              label: `三带二(${RANK_LABELS[r]})`,
              cards
            }];
          }
        }
      }
      return [];
    }

    const counts = new Map();
    const suits = new Set();
    for (const c of normals) {
      counts.set(c.rank, (counts.get(c.rank) || 0) + 1);
      suits.add(c.suit);
    }
    const distinctRanks = Array.from(counts.keys());

    if (n === 1) {
      const r = cards[0].rank;
      return [{ type: 'SINGLE', power: getPower(r, levelRank), bombTier: 0, len: 1, label: RANK_LABELS[r], cards }];
    }

    if (n === 2) {
      if (distinctRanks.length <= 1) {
        const r = distinctRanks[0] || levelRank;
        return [{ type: 'PAIR', power: getPower(r, levelRank), bombTier: 0, len: 2, label: '对' + RANK_LABELS[r], cards }];
      }
      return [];
    }

    if (n === 3) {
      if (distinctRanks.length <= 1) {
        const r = distinctRanks[0] || levelRank;
        return [{ type: 'TRIPLE', power: getPower(r, levelRank), bombTier: 0, len: 3, label: '三个' + RANK_LABELS[r], cards }];
      }
      return [];
    }

    if (n >= 4 && distinctRanks.length <= 1) {
      const r = distinctRanks[0] || levelRank;
      const tier = n === 4 ? 1 : n === 5 ? 2 : (n - 2);
      return [{
        type: 'BOMB',
        power: getPower(r, levelRank),
        bombTier: tier,
        len: n,
        label: `${n}炸(${RANK_LABELS[r]})`,
        cards
      }];
    }

    const results = [];

    // 5-card patterns: Straight Flush, Full House, Straight
    if (n === 5) {
      for (let start = 10; start >= 1; start--) {
        const usedSlots = new Set();
        let ok = true;
        for (const c of normals) {
          const slot = rankInSeqWindow(c.rank, start, 5);
          if (slot === -1 || usedSlots.has(slot)) { ok = false; break; }
          usedSlots.add(slot);
        }
        if (ok && (5 - usedSlots.size) === w) {
          const isFlush = suits.size <= 1;
          results.push({
            type: isFlush ? 'STRAIGHT_FLUSH' : 'STRAIGHT',
            power: start,
            bombTier: isFlush ? 3 : 0,
            len: 5,
            label: isFlush
              ? `同花顺(${start === 1 ? 'A' : RANK_LABELS[start]}~${RANK_LABELS[start + 4]})`
              : `顺子(${start === 1 ? 'A' : RANK_LABELS[start]}~${RANK_LABELS[start + 4]})`,
            cards
          });
          break;
        }
      }

      if (distinctRanks.length === 2) {
        const [r1, r2] = distinctRanks;
        const c1 = counts.get(r1), c2 = counts.get(r2);
        const fhCandidates = [];
        if (c1 <= 3 && c2 <= 2 && (3 - c1) + (2 - c2) === w) {
          fhCandidates.push({ r: r1, p: getPower(r1, levelRank) });
        }
        if (c2 <= 3 && c1 <= 2 && (3 - c2) + (2 - c1) === w) {
          fhCandidates.push({ r: r2, p: getPower(r2, levelRank) });
        }
        if (fhCandidates.length > 0) {
          fhCandidates.sort((a, b) => b.p - a.p);
          results.push({
            type: 'FULLHOUSE',
            power: fhCandidates[0].p,
            bombTier: 0,
            len: 5,
            label: `三带二(${RANK_LABELS[fhCandidates[0].r]})`,
            cards
          });
        }
      }
    }

    // 6-card patterns: Plate AND Tube (both collected if wildcards allow both)
    if (n === 6) {
      for (let start = 13; start >= 1; start--) {
        const slotCnt = new Map();
        let ok = true;
        for (const c of normals) {
          const slot = rankInSeqWindow(c.rank, start, 2);
          if (slot === -1) { ok = false; break; }
          const nv = (slotCnt.get(slot) || 0) + 1;
          if (nv > 3) { ok = false; break; }
          slotCnt.set(slot, nv);
        }
        if (ok) {
          const need = (3 - (slotCnt.get(start) || 0)) + (3 - (slotCnt.get(start + 1) || 0));
          if (need === w) {
            results.push({
              type: 'PLATE',
              power: start,
              bombTier: 0,
              len: 6,
              label: `钢板(${start === 1 ? 'A' : RANK_LABELS[start]}${RANK_LABELS[start + 1]})`,
              cards
            });
            break;
          }
        }
      }

      for (let start = 12; start >= 1; start--) {
        const slotCnt = new Map();
        let ok = true;
        for (const c of normals) {
          const slot = rankInSeqWindow(c.rank, start, 3);
          if (slot === -1) { ok = false; break; }
          const nv = (slotCnt.get(slot) || 0) + 1;
          if (nv > 2) { ok = false; break; }
          slotCnt.set(slot, nv);
        }
        if (ok) {
          const need = (2 - (slotCnt.get(start) || 0)) + (2 - (slotCnt.get(start + 1) || 0)) + (2 - (slotCnt.get(start + 2) || 0));
          if (need === w) {
            results.push({
              type: 'TUBE',
              power: start,
              bombTier: 0,
              len: 6,
              label: `三连对(${start === 1 ? 'A' : RANK_LABELS[start]}~${RANK_LABELS[start + 2]})`,
              cards
            });
            break;
          }
        }
      }
    }

    return results;
  }

  function analyzePlay(cards, levelRank, preferredType = null) {
    const all = analyzeAllPlays(cards, levelRank);
    if (all.length === 0) return null;
    if (preferredType) {
      const matched = all.filter(p => p.type === preferredType);
      if (matched.length > 0) {
        matched.sort((a, b) => b.bombTier - a.bombTier || b.power - a.power);
        return matched[0];
      }
    }
    all.sort((a, b) => {
      if (b.bombTier !== a.bombTier) return b.bombTier - a.bombTier;
      const pa = TYPE_PRIORITY[a.type] || 0;
      const pb = TYPE_PRIORITY[b.type] || 0;
      if (pb !== pa) return pb - pa;
      return b.power - a.power;
    });
    return all[0];
  }

  function canBeat(challenger, target) {
    if (!challenger) return false;
    if (!target) return true;
    if (challenger.bombTier > 0) {
      if (target.bombTier === 0) return true;
      if (challenger.bombTier !== target.bombTier) return challenger.bombTier > target.bombTier;
      return challenger.power > target.power;
    }
    if (target.bombTier > 0) return false;
    return challenger.type === target.type && challenger.power > target.power;
  }

  function pickHighestTributeCard(hand, levelRank) {
    const eligible = hand.filter(c => !isWildcard(c, levelRank));
    const pool = eligible.length > 0 ? eligible : hand;
    return pool.slice().sort((a, b) => getPower(b.rank, levelRank) - getPower(a.rank, levelRank))[0];
  }

  function pickAIReturnCard(hand, levelRank) {
    const nonLevelLow = hand.filter(c => !isWildcard(c, levelRank) && c.rank <= 10 && c.rank !== levelRank);
    const low = nonLevelLow.length > 0
      ? nonLevelLow
      : hand.filter(c => !isWildcard(c, levelRank) && c.rank <= 10);
    if (low.length === 0) {
      const nonWild = hand.filter(c => !isWildcard(c, levelRank));
      return (nonWild.length > 0 ? nonWild : hand)[Math.max(0, (nonWild.length > 0 ? nonWild : hand).length - 1)];
    }

    const cnt = new Map();
    for (const c of hand) cnt.set(c.rank, (cnt.get(c.rank) || 0) + 1);
    const hasRank = (r) => (cnt.get(r) || 0) > 0;

    function partOfStraight(rank) {
      for (let start = 1; start <= 10; start++) {
        let inWin = false, have = 0;
        for (let k = 0; k < 5; k++) {
          const r = (start + k === 1) ? 14 : (start + k);
          if (r === rank) inWin = true;
          if (hasRank(r)) have++;
        }
        if (inWin && have === 5) return true;
      }
      return false;
    }

    function returnPenalty(c) {
      let pen = getPower(c.rank, levelRank);
      if (c.rank === levelRank) pen += 100;
      const rc = cnt.get(c.rank) || 1;
      if (rc >= 4) pen += 60;
      else if (rc === 3) pen += 30;
      else if (rc === 2) pen += 16;
      if (partOfStraight(c.rank) && rc === 1) pen += 18;
      if (c.rank === 5 || c.rank === 10) pen += 5;
      return pen;
    }

    return low.slice().sort((a, b) => returnPenalty(a) - returnPenalty(b))[0];
  }

  /**
   * Standard Guandan Anti-Tribute (抗贡):
   * - Double-down (双下): losing team collectively holds both Big Jokers (2 total).
   * - Single-down (单下): ONLY the 4th-place player alone holding both Big Jokers resists tribute.
   */
  function checkAntiTribute(hands, finishOrder) {
    const first = finishOrder[0];
    const second = finishOrder[1];
    const winTeam = first % 2;
    const isDoubleDown = (second % 2) === winTeam;
    const losers = [0, 1, 2, 3].filter(s => (s % 2) !== winTeam);

    if (isDoubleDown) {
      const totalBJ = losers.reduce(
        (sum, s) => sum + (hands[s] || []).filter(c => c.rank === 16).length,
        0
      );
      return { antiTribute: totalBJ === 2, isDoubleDown, winTeam, first, second, losers };
    }

    const lastSeat = [0, 1, 2, 3].find(s => !finishOrder.slice(0, 3).includes(s));
    const lastBJ = lastSeat !== undefined
      ? (hands[lastSeat] || []).filter(c => c.rank === 16).length
      : 0;
    return { antiTribute: lastBJ === 2, isDoubleDown, winTeam, first, second, losers, lastSeat };
  }

  /**
   * Computes round upgrade, matchWon, and optional "三不过 A 降回打 2" rule.
   */
  function computeRoundUpgrade({
    ourLevel,
    oppLevel,
    defendingTeam,
    levelRank,
    finishOrder,
    aFailCount = [0, 0],
    dropOnThreeAFails = false
  }) {
    const winTeam = finishOrder[0] % 2;
    const partnerRankIdx = finishOrder.findIndex(s => s !== finishOrder[0] && (s % 2) === winTeam);

    let levelGain = 1;
    let outcomeText = '平局升 1 级';
    if (partnerRankIdx === 1) { levelGain = 3; outcomeText = '双下！连升 3 级'; }
    else if (partnerRankIdx === 2) { levelGain = 2; outcomeText = '单下！升 2 级'; }

    const nextAFail = [aFailCount[0] || 0, aFailCount[1] || 0];
    let newOurLevel = ourLevel;
    let newOppLevel = oppLevel;
    let matchWon = false;
    let droppedToTwo = false;

    const wasDefendingA = levelRank === 14;
    if (wasDefendingA && winTeam === defendingTeam) {
      // Defending team was playing their A round and finished 1st
      if (partnerRankIdx <= 2) {
        // Partner is 2nd or 3rd -> Pass A victory!
        matchWon = true;
        nextAFail[defendingTeam] = 0;
        if (winTeam === 0) newOurLevel = 14; else newOppLevel = 14;
      } else {
        // Head + Tail (头游+末游) does NOT pass A!
        nextAFail[defendingTeam]++;
        if (dropOnThreeAFails && nextAFail[defendingTeam] >= 3) {
          droppedToTwo = true;
          nextAFail[defendingTeam] = 0;
          if (defendingTeam === 0) newOurLevel = 2; else newOppLevel = 2;
          outcomeText = '头游带末游过 A 失败，已满 3 次降回打 2';
        } else {
          outcomeText = '头游带末游，本局守 A 未过（仍打 A）';
        }
      }
    } else {
      // Standard upgrade (or defending team failed their A round)
      if (wasDefendingA && winTeam !== defendingTeam) {
        nextAFail[defendingTeam]++;
        if (dropOnThreeAFails && nextAFail[defendingTeam] >= 3) {
          droppedToTwo = true;
          nextAFail[defendingTeam] = 0;
          if (defendingTeam === 0) newOurLevel = 2; else newOppLevel = 2;
        }
      }
      const prevLvl = winTeam === 0 ? newOurLevel : newOppLevel;
      const upgraded = Math.min(14, prevLvl + levelGain);
      if (winTeam === 0) newOurLevel = upgraded;
      else newOppLevel = upgraded;
      if (droppedToTwo) {
        outcomeText += `（${defendingTeam === 0 ? '我方' : '敌方'}三不过 A 降回打 2）`;
      }
    }

    return {
      winTeam,
      partnerRankIdx,
      levelGain,
      outcomeText,
      newOurLevel,
      newOppLevel,
      newDefendingTeam: winTeam,
      matchWon,
      droppedToTwo,
      nextAFailCount: nextAFail
    };
  }

  return {
    SUITS,
    RANK_LABELS,
    getPower,
    isWildcard,
    rankInSeqWindow,
    analyzeAllPlays,
    analyzePlay,
    canBeat,
    pickHighestTributeCard,
    pickAIReturnCard,
    checkAntiTribute,
    computeRoundUpgrade
  };
});
