#!/usr/bin/env python
"""Python-side wrapper that lets this project's JS DanZero seat play inside the
reference rlcard-guandan environment.

Why this exists: the JS arena (``scripts/arena.mjs``) can only compare the model
against agents written in this repository, which would be a self-referential
test. Driving the same JS inference from the *reference* environment lets us
play it against the independent baselines that ship with
``Choysang/rlcard-guandan`` (base1..base8 from the 1st China AI Guandan
Competition, plus RandomAgent and the original DanZero agent), and it exercises
the real deal/tribute/level flow instead of a simplified loop.

The JS side is a persistent Node process speaking NDJSON (``bridge.mjs``); the
per-seat history trackers live there, so the seat sees exactly the message
sequence a real seat would see.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys

from guandan_rlcard.constants import CARD_RANK
from guandan_rlcard.baselines.danzero import danzero_agent as dz_module
from guandan_rlcard.baselines.danzero.danzero_agent import DanzeroAgent

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
BRIDGE = os.path.join(HERE, 'bridge.mjs')


class _NoModel:
    """Stand-in for the reference `Action` object: no torch weights loaded."""

    def step(self, state):  # pragma: no cover - never called
        raise RuntimeError('js seat must not run the torch model')


class JsBridge:
    """One persistent Node process running shared/danzero-*.js inference."""

    def __init__(self, node_bin=None):
        self.node = node_bin or os.environ.get('NODE_BIN') or 'node'
        self.proc = subprocess.Popen(
            [self.node, BRIDGE],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            text=True, bufsize=1, encoding='utf-8',
        )
        self.errors = 0

    def _call(self, payload: dict) -> dict:
        self.proc.stdin.write(json.dumps(payload, separators=(',', ':')) + '\n')
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        if not line:
            raise RuntimeError('js bridge died')
        return json.loads(line)

    def reset(self, seat=None):
        payload = {'cmd': 'reset'}
        if seat is not None:
            payload['seat'] = int(seat)
        self._call(payload)

    def reset_seat(self, seat):
        self.reset(seat)

    def decide(self, seat: int, tier: int, msg: dict, rand, dump: bool = False) -> int:
        payload = {'cmd': 'decide', 'seat': seat, 'tier': tier,
                   'msg': msg, 'rand': list(rand)}
        if dump:
            payload['dump'] = True
        res = self._call(payload)
        if 'error' in res:
            self.errors += 1
            raise RuntimeError(f'js bridge error: {res["error"]}')
        return int(res['index']) if not dump else res

    def stats(self) -> dict:
        try:
            return self._call({'cmd': 'stats'})
        except Exception:
            return {}

    def close(self):
        try:
            self._call({'cmd': 'quit'})
        except Exception:
            pass
        try:
            self.proc.terminate()
        except Exception:
            pass


def build_msg(player, state) -> dict:
    """The subset of DanzeroAgent.parse() that the JS encoder consumes."""
    rank_list = state['rank_list']
    play_team = state['play_team']
    return {
        'trace': state['trace'],
        'actionList': state['actions'],
        'handCards': state['current_hand'],
        'num_cards_left': [int(x) for x in state['num_cards_left']],
        'rank_list': [int(x) for x in rank_list],
        'play_team': int(play_team),
        'curRank': CARD_RANK[rank_list[play_team]],
    }


class JsDanzeroAgent(DanzeroAgent):
    """A DanZero seat whose decisions come from this repository's JS port.

    Tribute/返贡 behaviour is inherited from the reference agent so the only
    thing under test is the inference path (encoder + network + tier choice).
    """

    def __init__(self, player_id, np_random, bridge: JsBridge, tier: int = 4):
        # The reference base class loads the torch copy of the network in
        # __init__; this seat does all inference in JS, so skip that load.
        original = dz_module.Action
        dz_module.Action = _NoModel
        try:
            super().__init__(player_id, np_random)
        finally:
            dz_module.Action = original
        self.bridge = bridge
        self.tier = tier
        self.decisions = 0

    def reset(self, result=None):
        # A new deal starts: the JS side must forget the previous deal's
        # history exactly like DanzeroAgent.reset() does for the torch agent.
        super().reset(result)
        try:
            self.bridge.reset_seat(self.player_id)
        except Exception:
            pass

    def step(self, state):
        if not state['actions']:
            return []
        msg = build_msg(self, state)
        rnd = self.np_random.uniform(0.0, 1.0, size=2)
        index = self.bridge.decide(self.player_id, self.tier, msg, rnd)
        if not (0 <= index < len(state['actions'])):
            raise IndexError(f'js bridge returned index {index} '
                             f'for {len(state["actions"])} actions')
        self.decisions += 1
        return state['actions'][index]
