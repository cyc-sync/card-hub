#!/usr/bin/env python
"""Decision-by-decision A/B: this repository's JS port vs the reference agent.

Both sides get the *same* message at the *same* moment: the reference agent
(torch, inside the reference environment) keeps playing while a shadow JS
inference on the same state reports what the port would have chosen. If the
port is behaviourally faithful the two indices agree almost always; any
disagreement is a porting bug rather than luck.

    python tools/danzero/fidelity_check.py --deals 6 --seed 5

Only reference DanZero agents sit at the table, so the game itself is a pure
"DanZero vs DanZero" match and the comparison is not polluted by other styles.
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import sys

import numpy as np
import torch

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
VENDOR = os.path.join(HERE, 'vendor', 'rlcard-guandan')
sys.path.insert(0, VENDOR)
sys.path.insert(0, HERE)

import guandan_rlcard  # noqa: E402
from guandan_rlcard.baselines.danzero.danzero_agent import DanzeroAgent  # noqa: E402
from guandan_rlcard.constants import CARD_RANK  # noqa: E402
from js_agent import JsBridge  # noqa: E402


def build_msg(agent, state):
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


class DualAgent(DanzeroAgent):
    """Reference agent that also asks the JS bridge about the same state."""

    def __init__(self, player_id, np_random, bridge, sink):
        super().__init__(player_id, np_random)
        self.bridge = bridge
        self.sink = sink
        self._last_x = None

    def reset(self, result=None):
        super().reset(result)
        try:
            self.bridge.reset_seat(self.player_id)
        except Exception:
            pass

    def prepare(self, message):
        obs = super().prepare(message)
        self._last_x = obs['x_batch'].copy()
        return obs

    def step(self, state):
        if not state['actions']:
            return []
        msg = build_msg(self, state)
        self._last_x = None
        action = super().step(state)
        try:
            ref_index = state['actions'].index(action)
        except ValueError:
            ref_index = -1
        dump = self._last_x is not None
        js_res = self.bridge.decide(self.player_id, 4, msg, [0.5, 0.5], dump=dump)
        if not isinstance(js_res, dict):
            js_res = {'index': js_res}
        js_index = int(js_res['index'])
        torch_argmax = None
        q_gap = None
        q_delta = None
        if dump:
            with torch.no_grad():
                q = self.action.model_q.q(torch.tensor(self._last_x).float()).numpy().reshape(-1)
            torch_argmax = int(np.argmax(q))
            order = np.argsort(q)[::-1]
            q_gap = float(q[order[0]] - q[order[1]]) if len(order) > 1 else None
            jsq = np.asarray(js_res['q'], dtype=np.float64)
            q_delta = float(np.max(np.abs(jsq - q)))
        self.sink.append({
            'seat': int(self.player_id),
            'actions': len(state['actions']),
            'trace': len(msg['trace']),
            'ref': int(ref_index),
            'js': int(js_index),
            'argmax': torch_argmax,
            'qGap': q_gap,
            'qDelta': q_delta,
            'over': list(self.over),
        })
        return action


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--deals', type=int, default=6)
    ap.add_argument('--seed', type=int, default=5)
    ap.add_argument('--out', default=os.path.join(HERE, 'out', 'fidelity.json'))
    args = ap.parse_args()

    bridge = JsBridge()
    sink = []
    env = guandan_rlcard.make({'seed': args.seed, 'perfect_info': False})
    agents = [DualAgent(pid, np.random.RandomState(args.seed + pid), bridge, sink)
              for pid in range(4)]
    env.set_agents(agents)

    state, player_id = env.reset()
    deals = 0
    guard = 0
    while deals < args.deals and not env.is_over():
        if guard > 50000:
            raise SystemExit('match did not terminate')
        guard += 1
        action = env.agents[player_id].step(state)
        state, player_id = env.step(action)
        deals = sum(env.game.gwin)

    stats = bridge.stats()
    bridge.close()

    mism = [r for r in sink if r['ref'] != r['js']]
    big = [r for r in mism if r['actions'] > 20]
    ref_not_argmax = [r for r in sink if r['argmax'] is not None and r['ref'] != r['argmax']]
    js_vs_argmax = [r for r in sink if r['argmax'] is not None and r['js'] != r['argmax']]
    report = {
        'deals': deals,
        'decisions': len(sink),
        'mismatch': len(mism),
        'mismatchPct': round(100 * len(mism) / max(1, len(sink)), 3),
        'mismatchOnLargeLists': len(big),
        'refTookRandomPath': len(ref_not_argmax),
        'jsDiffersFromTorchArgmax': len(js_vs_argmax),
        'randomExamples': ref_not_argmax[:8],
        'jsDiffExamples': js_vs_argmax[:8],
        'qAgreement': {
            'maxDelta': max((r['qDelta'] or 0) for r in sink) if sink else None,
            'meanDelta': (sum((r['qDelta'] or 0) for r in sink) / len(sink)) if sink else None,
            'gapsOnMismatch': sorted(round(r['qGap'], 8) for r in js_vs_argmax if r['qGap'] is not None)[:12],
        },
        'bridgeMs': stats,
        'examples': mism[:12],
    }
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, 'w', encoding='utf-8') as fh:
        json.dump(report, fh, indent=2, ensure_ascii=False)
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())
