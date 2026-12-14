import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GD = require('../shared/guandan-engine.js');
const SS = require('../shared/shuangsheng-engine.js');

const c = (rank, suit = 'S', id = Math.floor(Math.random() * 1e6)) => ({ id, rank, suit });

describe('Guandan Rules Engine', () => {
  it('supports Full House with pair of Small or Big Jokers, while rejecting wildcard + joker', () => {
    const cardsSJ = [c(7, 'S', 1), c(7, 'D', 2), c(7, 'C', 3), c(15, 'J', 4), c(15, 'J', 5)];
    const resSJ = GD.analyzePlay(cardsSJ, 2);
    assert.equal(resSJ?.type, 'FULLHOUSE');
    assert.equal(resSJ?.power, 7);

    const cardsBJ = [c(9, 'S', 1), c(9, 'H', 2), c(9, 'C', 3), c(16, 'J', 4), c(16, 'J', 5)];
    const resBJ = GD.analyzePlay(cardsBJ, 2);
    assert.equal(resBJ?.type, 'FULLHOUSE');
    assert.equal(resBJ?.power, 9);

    // Wildcard (♥2 when level=2) cannot pair with Joker
    const invalid = [c(7, 'S', 1), c(7, 'D', 2), c(2, 'H', 3), c(16, 'J', 4), c(16, 'J', 5)];
    assert.equal(GD.analyzePlay(invalid, 2), null);
  });

  it('recognizes ambiguous 6-card wildcard combos as both PLATE and TUBE based on preferredType', () => {
    // 7,7,8,8 + two ♥2 wildcards when playing 2
    const cards = [
      c(7, 'S', 1), c(7, 'D', 2),
      c(8, 'S', 3), c(8, 'C', 4),
      c(2, 'H', 5), c(2, 'H', 6)
    ];
    const all = GD.analyzeAllPlays(cards, 2);
    const types = all.map(x => x.type);
    assert.ok(types.includes('PLATE'));
    assert.ok(types.includes('TUBE'));

    const def = GD.analyzePlay(cards, 2);
    assert.equal(def?.type, 'PLATE');

    const asTube = GD.analyzePlay(cards, 2, 'TUBE');
    assert.equal(asTube?.type, 'TUBE');
    assert.equal(asTube?.power, 7); // 778899 beats 556677

    const targetTube = GD.analyzePlay([
      c(5, 'S', 11), c(5, 'D', 12), c(6, 'S', 13), c(6, 'C', 14), c(7, 'C', 15), c(7, 'H', 16)
    ], 2);
    assert.equal(GD.canBeat(asTube, targetTube), true);
  });

  it('enforces single-down vs double-down Anti-Tribute (抗贡) rules', () => {
    // Finish order: 0 (1st, Us), 1 (2nd, Opp), 2 (3rd, Us), 3 (4th, Opp) -> single down!
    const singleDownOrder = [0, 1, 2, 3];
    // Split Big Jokers (seat 1 has 1, seat 3 has 1) -> CANNOT resist tribute
    const splitHands = [
      [c(3, 'S', 1)],
      [c(16, 'J', 2)],
      [c(4, 'S', 3)],
      [c(16, 'J', 4)]
    ];
    assert.equal(GD.checkAntiTribute(splitHands, singleDownOrder).antiTribute, false);

    // 4th place (seat 3) holds both Big Jokers -> CAN resist tribute
    const fourthBothHands = [
      [c(3, 'S', 1)],
      [c(5, 'S', 2)],
      [c(4, 'S', 3)],
      [c(16, 'J', 4), c(16, 'J', 5)]
    ];
    assert.equal(GD.checkAntiTribute(fourthBothHands, singleDownOrder).antiTribute, true);

    // Double-down (0 & 2 finish 1st & 2nd) -> split Big Jokers between losers 1 & 3 CAN resist
    const doubleDownOrder = [0, 2, 1, 3];
    assert.equal(GD.checkAntiTribute(splitHands, doubleDownOrder).antiTribute, true);
  });

  it('never picks non-heart level card in pickAIReturnCard when other <=10 cards exist', () => {
    // Level is 2; hand has pair of 3s and a spade 2 (level card)
    const hand = [
      c(2, 'S', 1), // non-heart level card (rank <= 10, should NOT be returned!)
      c(3, 'S', 2), c(3, 'D', 3),
      c(14, 'S', 4)
    ];
    const ret = GD.pickAIReturnCard(hand, 2);
    assert.notEqual(ret.rank, 2);
    assert.equal(ret.rank, 3);
  });

  it('requires defending A round with non-4th partner to win match, and supports dropOnThreeAFails', () => {
    // Us at A, Opp defending 5, Us wins -> should NOT win match yet
    const r1 = GD.computeRoundUpgrade({
      ourLevel: 14, oppLevel: 5, defendingTeam: 1, levelRank: 5,
      finishOrder: [0, 2, 1, 3]
    });
    assert.equal(r1.matchWon, false);
    assert.equal(r1.newDefendingTeam, 0);
    assert.equal(r1.newOurLevel, 14);

    // Defending A, head + tail (0 & 3) -> does NOT pass A
    const r2 = GD.computeRoundUpgrade({
      ourLevel: 14, oppLevel: 5, defendingTeam: 0, levelRank: 14,
      finishOrder: [0, 1, 3, 2], aFailCount: [2, 0], dropOnThreeAFails: true
    });
    assert.equal(r2.matchWon, false);
    assert.equal(r2.droppedToTwo, true);
    assert.equal(r2.newOurLevel, 2);

    // Defending A, single-down (0 & 2 finish 1st & 3rd) -> Pass A victory!
    const r3 = GD.computeRoundUpgrade({
      ourLevel: 14, oppLevel: 5, defendingTeam: 0, levelRank: 14,
      finishOrder: [0, 1, 2, 3], aFailCount: [1, 0], dropOnThreeAFails: true
    });
    assert.equal(r3.matchWon, true);
  });
});

describe('Shuangsheng Rules Engine', () => {
  it('computes Koudi multiplier strictly from leadPlay decomposition', () => {
    // Lead is a 2-card single throw (A + Q of clubs); challenger ruffs with a trump pair (77)
    const leadDecomp = SS.decomposeSameSuit([c(14, 'C', 1), c(12, 'C', 2)], 2, 'S');
    assert.equal(leadDecomp.type, 'THROW');
    assert.equal(SS.computeKoudiMultiplier(leadDecomp), 2);

    const pairDecomp = SS.decomposeSameSuit([c(14, 'C', 1), c(14, 'C', 2)], 2, 'S');
    assert.equal(SS.computeKoudiMultiplier(pairDecomp), 4);

    const tractor2 = SS.decomposeSameSuit([c(13, 'C', 1), c(13, 'C', 2), c(14, 'C', 3), c(14, 'C', 4)], 2, 'S');
    assert.equal(SS.computeKoudiMultiplier(tractor2), 8);

    const tractor3 = SS.decomposeSameSuit([
      c(11, 'C', 1), c(11, 'C', 2), c(12, 'C', 3), c(12, 'C', 4), c(13, 'C', 5), c(13, 'C', 6)
    ], 2, 'S');
    assert.equal(SS.computeKoudiMultiplier(tractor3), 16);
  });

  it('enforces multi-tractor follow and shorter-tractor fallback in validateFollow', () => {
    const levelRank = 2;
    const trumpSuit = 'S';
    // Lead: two 2-tractors thrown in Hearts (JJQQ + KKAA = 8 cards)
    const leadCards = [
      c(11, 'H', 1), c(11, 'H', 2), c(12, 'H', 3), c(12, 'H', 4),
      c(13, 'H', 5), c(13, 'H', 6), c(14, 'H', 7), c(14, 'H', 8)
    ];
    const leadPlay = {
      seat: 1,
      cards: leadCards,
      logicalSuit: 'H',
      decomp: SS.decomposeSameSuit(leadCards, levelRank, trumpSuit)
    };

    // Follower holds two 2-tractors in Hearts (3344 + 6677) + extra singles (9, 10)
    const hand = [
      c(3, 'H', 101), c(3, 'H', 102), c(4, 'H', 103), c(4, 'H', 104),
      c(6, 'H', 105), c(6, 'H', 106), c(7, 'H', 107), c(7, 'H', 108),
      c(9, 'H', 109), c(10, 'H', 110)
    ];
    // Selecting only 3344 + 66 + 7 + 9 (only 1 tractor, 3 pairs instead of 4) must fail
    const badSel = [
      hand[0], hand[1], hand[2], hand[3],
      hand[4], hand[5], hand[6], hand[8]
    ];
    assert.equal(SS.validateFollow(hand, badSel, leadPlay, levelRank, trumpSuit).ok, false);

    // Selecting 3344 + 6677 passes
    const goodSel = hand.slice(0, 8);
    assert.equal(SS.validateFollow(hand, goodSel, leadPlay, levelRank, trumpSuit).ok, true);

    // 3-tractor lead vs follower with only a 2-tractor + extra pairs
    const lead3Cards = [
      c(12, 'D', 201), c(12, 'D', 202),
      c(13, 'D', 203), c(13, 'D', 204),
      c(14, 'D', 205), c(14, 'D', 206)
    ];
    const lead3 = {
      seat: 1,
      cards: lead3Cards,
      logicalSuit: 'D',
      decomp: SS.decomposeSameSuit(lead3Cards, levelRank, trumpSuit)
    };
    const folHand = [
      c(3, 'D', 301), c(3, 'D', 302), c(4, 'D', 303), c(4, 'D', 304),
      c(7, 'D', 305), c(7, 'D', 306), c(9, 'D', 307), c(9, 'D', 308)
    ];
    // Playing 3 pairs without a 2-tractor (e.g. 33 + 77 + 99) must fail
    const skipTractorSel = [folHand[0], folHand[1], folHand[4], folHand[5], folHand[6], folHand[7]];
    assert.equal(SS.validateFollow(folHand, skipTractorSel, lead3, levelRank, trumpSuit).ok, false);
  });

  it('allows higher-suit level pair to counter-bid lower-suit level pair', () => {
    const curBid = { seat: 1, suit: 'H', strength: 2, suitRank: 3 };
    const hand = [c(2, 'S', 1), c(2, 'S', 2), c(2, 'D', 3), c(2, 'D', 4)];
    const bids = SS.getAvailableBids(hand, 0, 2, curBid);
    assert.equal(bids.length, 1);
    assert.equal(bids[0].suit, 'S');
    assert.equal(bids[0].strength, 2);
  });

  it('caps level progression at 5, 10, K when mustPlay510K is enabled', () => {
    assert.equal(SS.computeNextLevel(4, 2, true), 5);
    assert.equal(SS.computeNextLevel(8, 3, true), 10);
    assert.equal(SS.computeNextLevel(11, 3, true), 13);
    assert.equal(SS.computeNextLevel(13, 3, true), 14);
    assert.equal(SS.computeNextLevel(4, 2, false), 6);
  });

  it('handles NT tractors (level cards + Small Joker + Big Joker) and side-suit ruffing', () => {
    const levelRank = 7;
    const ntCards = [c(7, 'S', 1), c(7, 'S', 2), c(15, 'J', 3), c(15, 'J', 4)];
    const ntDecomp = SS.decomposeSameSuit(ntCards, levelRank, 'NT');
    assert.equal(ntDecomp.type, 'TRACTOR');
    assert.equal(ntDecomp.tractors[0].len, 2);

    // Side suit A beaten by trump 3
    const trick = [
      { seat: 0, cards: [c(14, 'C', 10)], logicalSuit: 'C', decomp: SS.decomposeSameSuit([c(14, 'C', 10)], 2, 'S') },
      { seat: 1, cards: [c(3, 'S', 11)], logicalSuit: 'TRUMP', decomp: SS.decomposeSameSuit([c(3, 'S', 11)], 2, 'S') },
      { seat: 2, cards: [c(10, 'C', 12)], logicalSuit: 'C', decomp: SS.decomposeSameSuit([c(10, 'C', 12)], 2, 'S') },
      { seat: 3, cards: [c(5, 'H', 13)], logicalSuit: 'H', decomp: SS.decomposeSameSuit([c(5, 'H', 13)], 2, 'S') }
    ];
    const win = SS.evaluateTrickWinner(trick, 2, 'S');
    assert.equal(win.winnerSeat, 1);
    assert.equal(win.winIsRuff, true);
  });
});

describe('Service Worker Fetch Routing', () => {
  it('returns cached game HTML for iframe navigations instead of hijacking to index.html', async () => {
    const swCode = fs.readFileSync(path.resolve(__dirname, '../sw.js'), 'utf8');
    const cacheStore = new Map([
      ['https://cyc-sync.github.io/card-hub/index.html', 'HUB_HTML'],
      ['https://cyc-sync.github.io/card-hub/', 'HUB_HTML'],
      ['https://cyc-sync.github.io/card-hub/games/guandan.html', 'GUANDAN_HTML'],
      ['https://cyc-sync.github.io/card-hub/games/shuangsheng.html', 'SHUANGSHENG_HTML']
    ]);

    const listeners = {};
    const context = {
      URL,
      Request: class MockRequest {
        constructor(url) { this.url = url; }
      },
      Response: { error: () => 'NETWORK_ERROR' },
      AbortController,
      setTimeout,
      clearTimeout,
      fetch: async () => { throw new Error('offline'); },
      caches: {
        match: async (req) => {
          const rawUrl = typeof req === 'string' ? req : req.url;
          const resolved = new URL(rawUrl, 'https://cyc-sync.github.io/card-hub/').href;
          return cacheStore.get(resolved) || undefined;
        },
        open: async () => ({ put: async () => {}, addAll: async () => {} }),
        keys: async () => []
      },
      self: {
        location: { origin: 'https://cyc-sync.github.io', href: 'https://cyc-sync.github.io/card-hub/sw.js' },
        addEventListener: (type, fn) => { listeners[type] = fn; },
        skipWaiting: () => {},
        clients: { claim: async () => {} }
      }
    };
    vm.runInNewContext(swCode, context);

    async function simulateFetch(url, mode, destination) {
      let resultPromise = null;
      listeners.fetch({
        request: { url, method: 'GET', mode, destination },
        respondWith: (p) => { resultPromise = p; }
      });
      return resultPromise;
    }

    assert.equal(
      await simulateFetch('https://cyc-sync.github.io/card-hub/games/guandan.html', 'navigate', 'iframe'),
      'GUANDAN_HTML'
    );
    assert.equal(
      await simulateFetch('https://cyc-sync.github.io/card-hub/games/shuangsheng.html', 'navigate', 'iframe'),
      'SHUANGSHENG_HTML'
    );
    assert.equal(
      await simulateFetch('https://cyc-sync.github.io/card-hub/', 'navigate', 'document'),
      'HUB_HTML'
    );
    // Uncached iframe navigation offline must NOT fall back to HUB_HTML (which caused recursive 404)
    assert.equal(
      await simulateFetch('https://cyc-sync.github.io/card-hub/games/unknown.html', 'navigate', 'iframe'),
      'NETWORK_ERROR'
    );
    // Uncached top-level document navigation offline falls back to HUB_HTML
    assert.equal(
      await simulateFetch('https://cyc-sync.github.io/card-hub/deep-link', 'navigate', 'document'),
      'HUB_HTML'
    );
  });
});

describe('Card Selection CSS Stacking Regressions', () => {
  it('selected or hovered hand cards do not override z-index and occlude stacked/adjacent cards', () => {
    const gdHtml = fs.readFileSync(path.resolve(__dirname, '../games/guandan.html'), 'utf8');
    const ssHtml = fs.readFileSync(path.resolve(__dirname, '../games/shuangsheng.html'), 'utf8');

    const gdColSel = gdHtml.match(/\.card-col-stack\s+\.pcard\.selected\s*\{([^}]*)\}/);
    assert.ok(gdColSel, 'Guandan .card-col-stack .pcard.selected rule exists');
    assert.equal(/z-index\s*:/.test(gdColSel[1]), false, 'Guandan stacked selected card must not override z-index');

    assert.equal(
      /\.hand-cards\s+\.pcard:hover\s*\{[^}]*z-index\s*:/.test(gdHtml),
      false,
      'Guandan flat hover must not override z-index'
    );

    const ssSel = ssHtml.match(/\.hand-cards\s+\.pcard\.selected\s*\{([^}]*)\}/);
    assert.ok(ssSel, 'Shuangsheng .hand-cards .pcard.selected rule exists');
    assert.equal(/z-index\s*:/.test(ssSel[1]), false, 'Shuangsheng selected card must not override z-index');
  });
});

