#!/usr/bin/env python
"""Dump golden DanZero fixtures from the reference rlcard-guandan implementation.

Runs 4 ``DanzeroAgent`` seats against each other, records every decision the
agents make (the ``parse()`` message fields, the ``prepare()`` feature batch,
the raw Q values and the argmax), and writes compact JSON fixtures used by the
JavaScript port's bit-exactness tests.

Fixture layout (one file per deal)
----------------------------------
    {
      "deal": 3, "seed": 42,
      "events": ["0:PASS", "1:Pair|3|H3,S3", ...],        # the whole deal trace
      "decisions": [
        {"seat": 0, "eventCount": 11,
         "handCards": ["H3", ...],
         "num_cards_left": [27, 26, 27, 27],
         "rank_list": [0, 0], "play_team": 0, "curRank": "2",
         "greaterPos": 1, "greaterAction": "Pair|3|H3,S3",
         "actionList": ["Single|3|H3", ...],
         "chosen": "Pair|3|H3,S3", "argmax": 4, "nActions": 30,
         "traceHash": "...",            # sha256 of the actionList multiset
         "xHash": "..." | null,         # sha256 of the int8 x_batch bytes
         "x_batch_b64": "...", "q_b64": "..."}   # only on sampled decisions
      ]
    }

``eventCount`` means the message trace at that decision was
``events[:eventCount]``, so the trace is stored once per deal instead of being
repeated for every decision. Actions are encoded as ``type|rank|card,card`` and
``PASS``; see ``decode_action`` in ``tests/danzero-golden.test.mjs``.

Usage
-----
    python tools/danzero/dump_golden.py --deals 30 --keep 10 --seed 42
"""

from __future__ import annotations

import argparse
import base64
import copy
import hashlib
import json
import os
import sys
from collections import Counter

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
VENDOR = os.path.join(HERE, 'vendor', 'rlcard-guandan')
sys.path.insert(0, VENDOR)

import guandan_rlcard  # noqa: E402
from guandan_rlcard.baselines.danzero.danzero_agent import DanzeroAgent  # noqa: E402

FIXTURES = os.path.join(ROOT, 'tests', 'fixtures', 'danzero')
OUT = os.path.join(HERE, 'out')


def b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode('ascii')


def sha(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def enc_action(action) -> str:
    """Compact action encoding: ``PASS`` or ``type|rank|card,card``."""
    if not action or action[0] == 'PASS':
        return 'PASS'
    return f'{action[0]}|{action[1]}|' + ','.join(action[2])


class Recorder:
    def __init__(self):
        self.decisions = []


class RecordingAgent(DanzeroAgent):
    """DanzeroAgent that snapshots every decision it makes."""

    def __init__(self, player_id, np_random, rec):
        super().__init__(player_id, np_random)
        self.rec = rec

    def prepare(self, message):
        obs = super().prepare(message)
        self._last_x = obs['x_batch']
        return obs

    def step(self, state):
        if not state['actions']:
            return []
        msg = self.parse(state)
        entry = {
            'seat': int(self.player_id),
            'eventCount': len(msg['trace']),
            'handCards': list(msg['handCards']),
            'num_cards_left': [int(msg['num_cards_left'][i]) for i in range(4)],
            'rank_list': [int(x) for x in msg['rank_list']],
            'play_team': int(msg['play_team']),
            'curRank': msg['curRank'],
            'greaterPos': int(msg['greaterPos']),
            'greaterAction': enc_action(msg['greaterAction']),
        }
        msg_copy = copy.deepcopy(msg)

        self._last_x = None
        index = self.received_message(msg_copy)
        action = state['actions'][index]

        entry['actionList'] = [enc_action(a) for a in msg_copy['actionList']]
        entry['chosen'] = enc_action(action)
        entry['argmax'] = int(index)

        x_batch = self._last_x
        if x_batch is not None:
            x_batch = np.ascontiguousarray(x_batch, dtype=np.int8)
            entry['nActions'] = int(x_batch.shape[0])
            entry['xHash'] = sha(x_batch.tobytes())
            try:
                indexs, q_list = self.action.model_q.get_max_n_index_q(x_batch, 1)
                entry['torch_argmax'] = int(indexs[0])
                entry['_q'] = np.asarray(q_list, dtype=np.float32).reshape(-1)
            except Exception as exc:  # pragma: no cover - diagnostics only
                entry['torch_error'] = repr(exc)
            entry['_x'] = x_batch
        else:
            entry['nActions'] = len(msg_copy['actionList'])
            entry['xHash'] = None

        level = 'H' + msg['curRank']
        entry['_wild'] = level in msg['handCards']
        entry['_finished'] = any(v == 0 for v in entry['num_cards_left'])
        self.rec.decisions.append(entry)
        return action


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--deals', type=int, default=30)
    ap.add_argument('--seed', type=int, default=42)
    ap.add_argument('--keep', type=int, default=10, help='deals written to tests/fixtures')
    ap.add_argument('--max-encode-bytes', type=int, default=2_500_000,
                    help='budget for stored x_batch/q payloads')
    args = ap.parse_args()

    os.makedirs(FIXTURES, exist_ok=True)
    os.makedirs(OUT, exist_ok=True)
    for name in os.listdir(FIXTURES):
        if name.endswith('.json'):
            os.remove(os.path.join(FIXTURES, name))

    env = guandan_rlcard.make({'seed': args.seed, 'perfect_info': True})
    rec = Recorder()
    agents = [RecordingAgent(pid, np.random.RandomState(args.seed + pid + 1), rec)
              for pid in range(4)]
    env.set_agents(agents)

    state, player_id = env.reset()
    deals_done = 0
    all_deals = []
    event_log = []
    trace_seen = 0

    while deals_done < args.deals and not env.is_over():
        player = env.game.players[player_id]
        agent = env.agents[player_id]
        action = agent.step(state)

        # Predict the trace entry this step will append (round.trace is reset
        # when a deal ends, so it cannot be read afterwards).
        recorded = bool(action) and bool(player.current_hand)
        nxt, nxt_pid = env.step(action)
        if recorded:
            event_log.append(f'{player_id}:' + enc_action(action))

        if sum(env.game.gwin) > deals_done:
            deals_done += 1
            all_deals.append({
                'deal': deals_done,
                'events': event_log,
                'decisions': rec.decisions,
            })
            rec.decisions = []
            for a in env.agents:
                a.rec.decisions = rec.decisions
            event_log = []
            trace_seen = 0

        state, player_id = nxt, nxt_pid

    kept = all_deals[:args.keep]

    # ---- choose which decisions carry the heavy x_batch/q payloads -------
    # Goal: many moderately sized samples spread over deals and seats (for
    # element-wise debugging) plus Q values, while staying inside a small
    # byte budget. Everything else is still verified through xHash.
    pool = [d for deal in kept for d in deal['decisions'] if d.get('_x') is not None]
    chosen = []
    budget = args.max_encode_bytes

    def take(d):
        nonlocal budget
        if d.get('x_batch_b64'):
            return True
        xbytes = d['_x'].tobytes()
        cost = len(xbytes) + 4 * d['nActions'] + len(xbytes) // 3 + 16
        if cost > budget:
            return False
        budget -= cost
        d['x_batch_b64'] = b64(xbytes)
        d['q_b64'] = b64(d['_q'].tobytes())
        chosen.append(d)
        return True

    # stratify by action-list size so both cheap and wide decisions are kept
    buckets = [(2, 4), (5, 15), (16, 50), (51, 200), (201, 700)]
    for deal in kept:
        pool = [d for d in deal['decisions'] if d.get('_x') is not None]
        for lo, hi in buckets:
            picked_here = 0
            for d in pool:
                if not (lo <= d['nActions'] <= hi):
                    continue
                if picked_here >= 2:
                    break
                if take(d):
                    picked_here += 1
    # a couple of widest action lists for performance coverage
    for d in sorted(pool, key=lambda d: -d['nActions'])[:2]:
        take(d)

    # ---- write fixtures --------------------------------------------------
    total_bytes = 0
    hist = Counter()
    for deal in kept:
        doc = {
            'deal': deal['deal'],
            'seed': args.seed,
            'events': deal['events'],
            'decisions': [
                {k: v for k, v in d.items() if not k.startswith('_')}
                for d in deal['decisions']
            ],
        }
        path = os.path.join(FIXTURES, f'deal_{deal["deal"]:02d}.json')
        raw = json.dumps(doc, separators=(',', ':')).encode('utf-8')
        with open(path, 'wb') as fh:
            fh.write(raw)
        total_bytes += len(raw)
        for d in deal['decisions']:
            hist[d['nActions']] += 1

    counts = sorted(hist.items())
    meta = {
        'seed': args.seed,
        'dealsRun': len(all_deals),
        'dealsWritten': len(kept),
        'decisions': sum(len(d['decisions']) for d in kept),
        'decisionsWithXBatch': len(chosen),
        'fixtureBytes': total_bytes,
        'actionCountHistogram': {str(k): v for k, v in counts},
        'maxActions': counts[-1][0] if counts else 0,
        'meanActions': round(sum(k * v for k, v in counts) / max(1, sum(v for _, v in counts)), 2),
        'finishedPlayerSamples': sum(1 for dl in kept for d in dl['decisions'] if d.get('_finished')),
        'wildcardSamples': sum(1 for dl in kept for d in dl['decisions'] if d.get('_wild')),
        'passSamples': sum(1 for dl in kept for d in dl['decisions'] if d['chosen'] == 'PASS'),
        'randomPlaySamples': sum(1 for dl in kept for d in dl['decisions']
                                 if d['xHash'] is None and d['nActions'] > 1),
        'argmaxMismatch': sum(1 for dl in kept for d in dl['decisions']
                              if 'torch_argmax' in d and d['torch_argmax'] != d['argmax']),
    }
    with open(os.path.join(OUT, 'golden_stats.json'), 'w', encoding='utf-8') as fh:
        json.dump(meta, fh, indent=2)
    print(json.dumps(meta, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
