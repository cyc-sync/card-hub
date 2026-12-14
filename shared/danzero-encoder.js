/* DanZero observation encoder.

   Line-by-line port of the reference implementation in
   `guandan_rlcard/baselines/danzero/` (MIT):
     - danutil.card2num / card2array
     - DanzeroAgent.proc_universal / _get_one_hot_array
     - DanzeroAgent.received_message (the history tracking half)
     - DanzeroAgent.prepare  (the 567-dim feature batch)

   The quirks of the reference code are reproduced on purpose, because the
   network was trained with them; tests/danzero-golden.test.mjs checks the
   result against Python bit for bit.

   Message shape expected by `observe`/`encode`
   --------------------------------------------
   {
     trace:        [[seat, [type, rank, cards]], ...],   // every action, in order
     actionList:   [[type, rank, cards], ...],
     handCards:    ['H3', 'ST', 'SB', ...],
     num_cards_left: [27, 27, 27, 27],
     rank_list:    [team0LevelIndex, team1LevelIndex],   // 0 = level 2, 12 = A
     play_team:    0 | 1,
     curRank:      '2' .. 'A'
   }
*/
((root, factory) => {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.DanzeroEncoder = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  // rank char -> 1..13 (danutil.RANK / danzero_agent.RANK)
  const RANK = {
    2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 7: 6, 8: 7, 9: 8,
    T: 9, J: 10, Q: 11, K: 12, A: 13
  };
  const CARD_RANK = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
  const SUITS = ['H', 'S', 'C', 'D'];

  const STATE_DIM = 513;
  const FULL_DIM = 567;

  // danutil.CardToNum
  const CardToNum = {};
  for (let s = 0; s < 4; s++) {
    for (let r = 0; r < 13; r++) {
      CardToNum[SUITS[s] + CARD_RANK[r]] = s * 13 + r;
    }
  }
  CardToNum.SB = 52;
  CardToNum.HR = 53;

  /** danutil.card2num: card strings -> card numbers, PASS (-1) preserved. */
  function card2num(listCards) {
    const res = [];
    if (listCards === null || listCards === undefined) return res;
    if (listCards === -1) return [-1];
    for (const ele of listCards) {
      if (Object.prototype.hasOwnProperty.call(CardToNum, ele)) res.push(CardToNum[ele]);
    }
    return res;
  }

  /**
   * danutil.card2array: card numbers -> 54-dim one-hot-ish count vector.
   * Column-major flatten of the [4,13] count matrix, so index = rank*4 + suit,
   * followed by the two jokers. `[-1]` alone means "PASS" and maps to all -1.
   */
  function card2array(listCards) {
    const out = new Int8Array(54);
    const len = listCards === -1 ? 0 : listCards.length;
    if (len === 0 && listCards !== -1) return out;               // []
    if (listCards === -1) { out.fill(-1); return out; }
    if (len === 1 && listCards[0] === -1) { out.fill(-1); return out; }

    const counts = new Map();
    for (const card of listCards) {
      if (card === -1) continue;
      counts.set(card, (counts.get(card) || 0) + 1);
    }
    for (const [card, times] of counts) {
      if (card >= 0 && card < 52) {
        out[(card % 13) * 4 + Math.floor(card / 13)] = times;
      } else if (card === 52) {
        out[52] = times;
      } else if (card === 53) {
        out[53] = times;
      }
    }
    return out;
  }

  /** DanzeroAgent._get_one_hot_array */
  function oneHot(numLeftCards, maxNumCards, flag) {
    const size = flag === 0 ? maxNumCards : maxNumCards + 1;
    const oneHotArr = new Int8Array(size);
    const idx = flag === 0 ? numLeftCards - 1 : numLeftCards;
    if (idx >= 0 && idx < size) oneHotArr[idx] = 1;
    return oneHotArr;
  }

  /** DanzeroAgent.proc_universal: 12 flags describing wildcard usefulness. */
  function procUniversal(handCards, curRank) {
    const res = new Int8Array(12);
    const wildcardIndex = (curRank - 1) * 4;   // hearts of the level rank
    if (handCards[wildcardIndex] === 0) return res;  // no wildcard in hand

    res[0] = 1;
    let rockFlag = 0;
    for (let i = 0; i < 4; i++) {
      let right = 5;
      const temp = [];
      for (let j = 0; j < 5; j++) {
        const idx = i + j * 4;
        temp.push(idx !== wildcardIndex ? handCards[idx] : 0);
      }
      while (right <= 12) {
        let zeroNum = 0;
        for (const v of temp) if (v === 0) zeroNum++;
        if (zeroNum <= 1) { rockFlag = 1; break; }
        const idx = i + right * 4;
        temp.push(idx !== wildcardIndex ? handCards[idx] : 0);
        temp.shift();
        right++;
      }
      if (rockFlag === 1) break;
    }
    res[1] = rockFlag;

    const numCount = new Array(13).fill(0);
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 13; j++) {
        const idx = i + j * 4;
        if (handCards[idx] !== 0 && idx !== wildcardIndex) numCount[j]++;
      }
    }
    let numMax = 0;
    for (const v of numCount) if (v > numMax) numMax = v;
    if (numMax >= 6) res.fill(1, 2, 8);
    else if (numMax === 5) res.fill(1, 3, 8);
    else if (numMax === 4) res.fill(1, 4, 8);
    else if (numMax === 3) res.fill(1, 5, 8);
    else if (numMax === 2) res.fill(1, 6, 8);
    else res[7] = 1;

    let temp = 0;
    for (let i = 0; i < 13; i++) {
      if (numCount[i] !== 0) {
        temp++;
        if (i >= 1) {
          if ((numCount[i] === 2 && numCount[i - 1] >= 3)
            || (numCount[i] >= 3 && numCount[i - 1] === 2)) res[9] = 1;
          else if (numCount[i] === 2 && numCount[i - 1] === 2) res[11] = 1;
        }
        if (i >= 2) {
          if ((numCount[i - 2] === 1 && numCount[i - 1] >= 2 && numCount[i] >= 2)
            || (numCount[i - 2] >= 2 && numCount[i - 1] === 1 && numCount[i] >= 2)
            || (numCount[i - 2] >= 2 && numCount[i - 1] >= 2 && numCount[i] === 1)) res[10] = 1;
        }
      } else {
        temp = 0;
      }
    }
    if (temp >= 4) res[8] = 1;
    return res;
  }

  function isPassAction(action) {
    return !action || action[0] === 'PASS';
  }

  /**
   * Per-seat DanZero history tracker. Equivalent to one DanzeroAgent, minus
   * the Q-network call: call `observe(msg)` on that seat's own turns, then
   * `encode(msg)` to build the features.
   */
  class DanzeroObserver {
    constructor(seat) {
      this.seat = seat;
      this.reset();
    }

    reset() {
      this.begin = true;
      this.historyAction = { 0: [], 1: [], 2: [], 3: [] };
      this.actionOrder = [];
      this.actionSeq = [];
      this.remaining = { 0: 27, 1: 27, 2: 27, 3: 27 };
      this.otherLeftHands = new Int8Array(54).fill(2);
      this.over = [];
      this.oppoList = [];
      this.countA = 0;
      this.countASelf = 0;
      this.countAOppo = 0;
      this.lastTraceLen = 0;
    }

    /** Serializable snapshot (used by save / undo). */
    toJSON() {
      return {
        seat: this.seat,
        begin: this.begin,
        historyAction: this.historyAction,
        actionOrder: this.actionOrder,
        actionSeq: this.actionSeq,
        remaining: this.remaining,
        otherLeftHands: Array.from(this.otherLeftHands),
        over: this.over,
        oppoList: this.oppoList,
        countA: this.countA,
        countASelf: this.countASelf,
        countAOppo: this.countAOppo,
        lastTraceLen: this.lastTraceLen
      };
    }

    static fromJSON(obj) {
      const o = new DanzeroObserver(obj.seat);
      o.begin = obj.begin;
      o.historyAction = {
        0: (obj.historyAction && obj.historyAction[0]) ? obj.historyAction[0].slice() : [],
        1: (obj.historyAction && obj.historyAction[1]) ? obj.historyAction[1].slice() : [],
        2: (obj.historyAction && obj.historyAction[2]) ? obj.historyAction[2].slice() : [],
        3: (obj.historyAction && obj.historyAction[3]) ? obj.historyAction[3].slice() : []
      };
      o.actionOrder = Array.isArray(obj.actionOrder) ? obj.actionOrder.slice() : [];
      o.actionSeq = Array.isArray(obj.actionSeq) ? obj.actionSeq.slice() : [];
      o.remaining = obj.remaining ? Object.assign({}, obj.remaining) : { 0: 27, 1: 27, 2: 27, 3: 27 };
      o.otherLeftHands = Int8Array.from(obj.otherLeftHands);
      o.over = Array.isArray(obj.over) ? obj.over.slice() : [];
      o.oppoList = Array.isArray(obj.oppoList) ? obj.oppoList.slice() : [];
      o.countA = obj.countA;
      o.countASelf = obj.countASelf;
      o.countAOppo = obj.countAOppo;
      o.lastTraceLen = typeof obj.lastTraceLen === 'number' ? obj.lastTraceLen : 0;
      return o;
    }

    /**
     * DanzeroAgent.received_message, history half. Mutates the observer the
     * same way the reference agent mutates itself.
     */
    observe(message) {
      const mypos = this.seat;
      const traceLen = Array.isArray(message.trace) ? message.trace.length : 0;
      if (!this.begin && traceLen === this.lastTraceLen) {
        this.remaining = {
          0: message.num_cards_left[0],
          1: message.num_cards_left[1],
          2: message.num_cards_left[2],
          3: message.num_cards_left[3]
        };
        return this;
      }

      if (this.begin) {
        this.begin = false;
        const initHand = card2num(message.handCards);
        for (const ele of initHand) {
          if (ele >= 0 && ele < 54) this.otherLeftHands[ele] -= 1;
        }
        this.oppoList = [];
        for (let i = 1; i < 4; i++) this.oppoList.push((mypos + i) % 4);
        this.countA += (message.rank_list[message.play_team] === 12) ? 1 : 0;
        this.countASelf += (message.rank_list[mypos % 2] === 12) ? 1 : 0;
        this.countAOppo += (message.rank_list[(mypos + 1) % 2] === 12) ? 1 : 0;
      }

      const leftPlayers = 3 - this.over.length;
      let trace = message.trace.length >= leftPlayers
        ? message.trace.slice(-leftPlayers)
        : message.trace.slice();

      // Finished players are detected after the trace window is taken, so
      // their final action still counts. (The reference code appends without
      // de-duplicating; kept literal on purpose.)
      for (const actPair of trace) {
        if (message.num_cards_left[actPair[0]] === 0 && !this.over.includes(actPair[0])) {
          this.over.push(actPair[0]);
        }
      }

      if (this.over.length === 1 && trace.length > 0 && trace[0][0] === mypos) {
        trace = [trace[trace.length - 1]];
      } else if (this.over.length === 2 && trace.length > 0 && trace[0][0] === mypos) {
        trace = [message.trace[message.trace.length - 2]];
      }

      if (trace.length > 0) {
        for (const actPair of trace) {
          const justAction = actPair[1];
          let cards = justAction[2];
          if (justAction[0] === 'PASS') cards = -1;
          const action = card2num(cards);
          if (!(action.length === 1 && action[0] === -1)) {
            for (const ele of action) {
              if (ele >= 0 && ele < 54) this.otherLeftHands[ele] -= 1;
            }
          }

          if (this.over.length === 0) {
            this.actionOrder.push(actPair[0]);
            this.actionSeq.push(action);
            this.historyAction[actPair[0]].push(action);
          } else if (this.over.length === 1) {
            const outPlayer = this.over[0];
            if (this.oppoList.indexOf(outPlayer) - this.oppoList.indexOf(actPair[0]) === 1) {
              this.actionOrder.push(outPlayer);
              this.actionSeq.push([-1]);
              this.historyAction[outPlayer].push([-1]);
            }
            this.actionOrder.push(actPair[0]);
            this.actionSeq.push(action);
            this.historyAction[actPair[0]].push(action);
          } else if (this.over.length === 2) {
            if (this.oppoList.indexOf(this.over[0]) > this.oppoList.indexOf(actPair[0])) {
              this.actionOrder.push(actPair[0]);
              this.actionSeq.push(action);
              this.historyAction[actPair[0]].push(action);
              this.actionOrder.push((actPair[0] + 1) % 4);
              this.actionSeq.push([-1]);
              this.historyAction[(actPair[0] + 1) % 4].push([-1]);
              this.actionOrder.push((actPair[0] + 2) % 4);
              this.actionSeq.push([-1]);
              this.historyAction[(actPair[0] + 2) % 4].push([-1]);
            } else {
              this.actionOrder.push((actPair[0] + 2) % 4);
              this.actionSeq.push([-1]);
              this.historyAction[(actPair[0] + 2) % 4].push([-1]);
              this.actionOrder.push((actPair[0] + 3) % 4);
              this.actionSeq.push([-1]);
              this.historyAction[(actPair[0] + 3) % 4].push([-1]);
              this.actionOrder.push(actPair[0]);
              this.actionSeq.push(action);
              this.historyAction[actPair[0]].push(action);
            }
          } else {
            // The reference agent plays randomly here; following the plan we
            // simply keep tracking so the decision can still be scored.
            this.actionOrder.push(actPair[0]);
            this.actionSeq.push(action);
            this.historyAction[actPair[0]].push(action);
          }
        }
      }

      this.remaining = {
        0: message.num_cards_left[0],
        1: message.num_cards_left[1],
        2: message.num_cards_left[2],
        3: message.num_cards_left[3]
      };
      this.lastTraceLen = traceLen;
      return this;
    }

    /** DanzeroAgent.prepare: 513-dim state block + one 54-dim block per action. */
    encode(message) {
      const mypos = this.seat;
      const legalActions = message.actionList.map((a) => card2num(a[2]));
      const numLegal = message.actionList.length;

      const myHandcards = card2array(card2num(message.handCards));
      const universalFlag = procUniversal(myHandcards, RANK[message.curRank]);

      // Cards still unseen from this seat's point of view.
      const otherHands = [];
      for (let i = 0; i < 54; i++) {
        if (this.otherLeftHands[i] === 1) otherHands.push(i);
        else if (this.otherLeftHands[i] === 2) { otherHands.push(i); otherHands.push(i); }
      }
      const otherHandcards = card2array(otherHands);

      let lastAction;
      if (this.actionSeq.length > 0) {
        const last = this.actionSeq[this.actionSeq.length - 1];
        lastAction = (last.length === 1 && last[0] === -1) ? card2array([]) : card2array(last);
      } else {
        lastAction = card2array([-1]);
      }

      const teammate = (mypos + 2) % 4;
      let lastTeammateAction;
      if (this.historyAction[teammate].length > 0 && this.over.indexOf(teammate) === -1) {
        lastTeammateAction = card2array(this.historyAction[teammate][this.historyAction[teammate].length - 1]);
      } else {
        lastTeammateAction = card2array([-1]);
      }

      const downCards = playedCards(this.historyAction[(mypos + 1) % 4]);
      const mateCards = playedCards(this.historyAction[teammate]);
      const upCards = playedCards(this.historyAction[(mypos + 3) % 4]);

      const downLeft = oneHot(this.remaining[(mypos + 1) % 4], 27, 1);
      const mateLeft = oneHot(this.remaining[teammate], 27, 1);
      const upLeft = oneHot(this.remaining[(mypos + 3) % 4], 27, 1);

      const selfRank = oneHot(message.rank_list[mypos % 2] + 1, 13, 0);
      const oppoRank = oneHot(message.rank_list[(mypos + 1) % 2] + 1, 13, 0);
      const curRank = oneHot(RANK[message.curRank], 13, 0);

      const state = new Int8Array(STATE_DIM);
      let off = 0;
      const put = (arr) => { state.set(arr, off); off += arr.length; };
      put(myHandcards);          // 54
      put(universalFlag);        // 12
      put(otherHandcards);       // 54
      put(lastAction);           // 54
      put(lastTeammateAction);   // 54
      put(downCards);            // 54
      put(mateCards);            // 54
      put(upCards);              // 54
      put(downLeft);             // 28
      put(mateLeft);             // 28
      put(upLeft);               // 28
      put(selfRank);             // 13
      put(oppoRank);             // 13
      put(curRank);              // 13
      if (off !== STATE_DIM) throw new Error(`danzero-encoder: state is ${off} dims`);

      const actions = new Array(numLegal);
      for (let i = 0; i < numLegal; i++) actions[i] = card2array(legalActions[i]);

      return { state513: state, actions54: actions };
    }
  }

  /** card2array(reduce(add, list)) as in prepare() for the played-card blocks. */
  function playedCards(actions) {
    if (actions.length === 0) return card2array([]);
    let flat = [];
    for (const a of actions) flat = flat.concat(a);
    return card2array(flat);
  }

  return {
    RANK,
    CARD_RANK,
    SUITS,
    CardToNum,
    card2num,
    card2array,
    oneHot,
    procUniversal,
    isPassAction,
    DanzeroObserver,
    STATE_DIM,
    FULL_DIM
  };
});
