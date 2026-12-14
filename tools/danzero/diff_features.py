#!/usr/bin/env python
"""Locate where this project's encoder diverges from the reference in live play.

Runs reference DanZero agents, and for every decision also asks the JS bridge
for its feature batch (``dump`` mode). When the two feature batches differ the
report names the offending 567-dim segment, which is the difference between a
"porting bug" and "the model simply disagrees".

    python tools/danzero/diff_features.py --deals 2 --seed 5
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
VENDOR = os.path.join(HERE, 'vendor', 'rlcard-guandan')
sys.path.insert(0, VENDOR)
sys.path.insert(0, HERE)

import guandan_rlcard  # noqa: E402
from guandan_rlcard.baselines.danzero.danzero_agent import DanzeroAgent  # noqa: E402
from guandan_rlcard.constants import CARD_RANK  # noqa: E402
from js_agent import JsBridge  # noqa: E402

SEGMENTS = [
    ('my_handcards', 54), ('universal_card_flag', 12), ('other_handcards', 54),
    ('last_action', 54), ('last_teammate_action', 54), ('down_played_cards', 54),
    ('teammate_played_cards', 54), ('up_played_cards', 54),
    ('down_num_cards_left', 28), ('teammate_num_cards_left', 28),
    ('up_num_cards_left', 28), ('self_rank', 13), ('oppo_rank', 13),
    ('cur_rank', 13), ('my_action', 54),
]


def build_msg(state):
    rank_list = state['rank_list']
    play_team = state['play_team']
    return {
        'trace': copy.deepcopy(state['trace']),
        'actionList': copy.deepcopy(state['actions']),
        'handCards': list(state['current_hand']),
        'num_cards_left': [int(x) for x in state['num_cards_left']],
        'rank_list': [int(x) for x in rank_list],
        'play_team': int(play_team),
        'curRank': CARD_RANK[rank_list[play_team]],
    }


def segment_of(col: int) -> str:
    acc = 0
    for name, size in SEGMENTS:
        if col < acc + size:
            return f'{name}[+{col - acc}]'
        acc += size
    return f'col{col}'


class DumpAgent(DanzeroAgent):
    def __init__(self, player_id, np_random, bridge, sink):
        super().__init__(player_id, np_random)
        self.bridge = bridge
        self.sink = sink
        self._last_x = None

    def prepare(self, message):
        obs = super().prepare(message)
        self._last_x = obs['x_batch'].copy()
        return obs

    def step(self, state):
        if not state['actions']:
            return []
        msg = build_msg(state)
        self._last_x = None
        action = super().step(state)
        ref_x = self._last_x
        dumped = self.bridge.decide(self.player_id, 4, msg, [0.5, 0.5], dump=True)
        if ref_x is None:
            return action
        js_x = np.hstack([
            np.asarray(dumped['state513'], dtype=np.int8)[None, :].repeat(len(ref_x), 0),
            np.asarray(dumped['actions54'], dtype=np.int8),
        ])
        ref_x = ref_x.astype(np.int16)
        diff = np.abs(ref_x - js_x.astype(np.int16))
        if diff.any():
            rows, cols = np.nonzero(diff)
            self.sink.append({
                'seat': int(self.player_id),
                'actions': int(len(ref_x)),
                'traceLen': len(msg['trace']),
                'badRows': int(len(set(rows.tolist()))),
                'badCols': int(len(set(cols.tolist()))),
                'firstCols': [segment_of(int(c)) for c in sorted(set(cols.tolist()))[:8]],
                'row0Ref': ref_x[0][sorted(set(cols.tolist()))[:4]].tolist(),
                'row0Js': js_x[0][sorted(set(cols.tolist()))[:4]].tolist(),
                'ref': int(dumped['index']),
                'hand': msg['handCards'],
                'curRank': msg['curRank'],
                'numCards': msg['num_cards_left'],
            })
        return action


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--deals', type=int, default=2)
    ap.add_argument('--seed', type=int, default=5)
    ap.add_argument('--max-report', type=int, default=6)
    args = ap.parse_args()

    bridge = JsBridge()
    sink = []
    env = guandan_rlcard.make({'seed': args.seed, 'perfect_info': False})
    agents = [DumpAgent(pid, np.random.RandomState(args.seed + pid), bridge, sink)
              for pid in range(4)]
    env.set_agents(agents)

    state, player_id = env.reset()
    deals, guard, decisions = 0, 0, 0
    while deals < args.deals and not env.is_over():
        guard += 1
        if guard > 50000:
            raise SystemExit('match did not terminate')
        decisions += 1
        action = env.agents[player_id].step(state)
        state, player_id = env.step(action)
        deals = sum(env.game.gwin)

    bridge.close()
    print(json.dumps({
        'deals': deals,
        'decisions': decisions,
        'featureMismatches': len(sink),
        'examples': sink[:args.max_report],
    }, indent=2, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())
