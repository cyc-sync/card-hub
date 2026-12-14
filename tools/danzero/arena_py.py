#!/usr/bin/env python
"""Match runner for the reference guandan environment with mixed agents.

Plays full matches (deals + tribute + level progression, exactly like the
reference implementation) with this project's JS DanZero seat against the
independent baselines that ship with Choysang/rlcard-guandan.

Specs accepted by --a / --b (one per team, both seats):

    js        this repository's DanZero port, master tier
    js1..js4  this repository's DanZero port at that tier
    danzero   the reference DanZero agent (torch)
    base1..base8  rule agents from the 1st China AI Guandan Competition
    random    uniform random baseline

Examples
--------
    python tools/danzero/arena_py.py --a js --b base5 --matches 20 --seed 7
    python tools/danzero/arena_py.py --a js --b danzero --matches 20 --seed 7
    python tools/danzero/arena_py.py --a base1 --b base2 --matches 5
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
VENDOR = os.path.join(HERE, 'vendor', 'rlcard-guandan')
sys.path.insert(0, VENDOR)
sys.path.insert(0, HERE)

import guandan_rlcard  # noqa: E402
from guandan_rlcard.baselines import get_agent_class  # noqa: E402
from js_agent import JsBridge, JsDanzeroAgent  # noqa: E402


def make_agent(spec: str, seat: int, rng, bridge):
    if spec == 'js':
        return JsDanzeroAgent(seat, rng, bridge, tier=4)
    if spec.startswith('js') and spec[2:].isdigit():
        return JsDanzeroAgent(seat, rng, bridge, tier=int(spec[2:]))
    if spec == 'danzero':
        return get_agent_class('danzero')(seat, rng)
    if spec == 'random':
        return get_agent_class('random')(seat, rng)
    if spec.startswith('base'):
        return get_agent_class(spec)(seat, rng)
    raise SystemExit(f'unknown agent spec {spec!r}')


def wilson(p, n):
    if n == 0:
        return [0.0, 0.0]
    z = 1.96
    denom = 1 + z * z / n
    centre = p + z * z / (2 * n)
    spread = z * ((p * (1 - p) / n + z * z / (4 * n * n)) ** 0.5)
    return [100 * (centre - spread) / denom, 100 * (centre + spread) / denom]


def play_match(a_spec, b_spec, seed, a_on_team0, bridge_factory, level_start=0):
    """Play one match; returns per-deal records and the match winner team."""
    env = guandan_rlcard.make({'seed': seed, 'perfect_info': False})
    bridge = bridge_factory()
    seats = []
    for seat in range(4):
        is_a = ((seat % 2) == 0) == a_on_team0
        rng = np.random.RandomState(seed * 10 + seat)
        seats.append(make_agent(a_spec if is_a else b_spec, seat, rng, bridge))
    env.set_agents(seats)

    recorded = []
    original = env.game.rank_update

    def wrapped():
        result = list(env.game.round.result)
        recorded.append(result)
        return original()

    env.game.rank_update = wrapped

    state, player_id = env.reset()
    guard = 0
    while not env.is_over():
        if guard > 20000:
            raise RuntimeError('match did not terminate')
        guard += 1
        agent = env.agents[player_id]
        action = agent.step(state)
        state, player_id = env.step(action)

    winner_team = env.game.winner_team
    stats = bridge.stats() if bridge else {}
    if bridge:
        bridge.close()
    return {
        'result': recorded,
        'winnerTeam': winner_team,
        'deals': len(recorded),
        'gwin': list(env.game.gwin),
        'bridge': stats,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--a', default='js')
    ap.add_argument('--b', default='base5')
    ap.add_argument('--matches', type=int, default=10)
    ap.add_argument('--seed', type=int, default=7)
    ap.add_argument('--json', action='store_true')
    ap.add_argument('--shard', default=None, help='i/n')
    ap.add_argument('--no-swap', action='store_true')
    args = ap.parse_args()

    shard_idx, shard_count = 0, 1
    if args.shard:
        i, n = args.shard.split('/')
        shard_idx, shard_count = int(i) - 1, int(n)

    started = time.time()
    deal_rows = []
    match_wins = 0
    matches = 0
    deals = 0
    steps = 0
    bridge_stats = {'decisions': 0}
    errors = 0

    for m in range(args.matches):
        if m % shard_count != shard_idx:
            continue
        a_on_team0 = args.no_swap or (m % 2 == 0)
        seed = args.seed * 100003 + m * 7919 + shard_idx
        try:
            res = play_match(args.a, args.b, seed, a_on_team0, JsBridge)
        except Exception as exc:  # pragma: no cover - diagnostics
            errors += 1
            print(f'  match {m} failed: {exc!r}', file=sys.stderr)
            continue
        matches += 1
        deals += res['deals']
        steps += res['bridge'].get('decisions', 0)
        bridge_stats['decisions'] += res['bridge'].get('decisions', 0)
        a_team = 0 if a_on_team0 else 1
        if res['winnerTeam'] == a_team:
            match_wins += 1
        for idx, order in enumerate(res['result']):
            if not order or order[0] < 0:
                continue
            deal_rows.append({
                'winnerTeam': order[0] % 2,
                'aTeam': a_team,
                'doubleDown': (len(order) > 1 and order[1] % 2 == order[0] % 2),
                'order': order,
            })

    a_deal_wins = sum(1 for r in deal_rows if r['winnerTeam'] == r['aTeam'])
    deals_n = len(deal_rows)
    double_downs = sum(1 for r in deal_rows if r['doubleDown'] and r['winnerTeam'] == r['aTeam'])
    elapsed = time.time() - started

    p = a_deal_wins / deals_n if deals_n else 0.0
    out = {
        'a': args.a, 'b': args.b,
        'shard': args.shard or '1/1',
        'matches': matches,
        'aMatchWins': match_wins,
        'matchWinRate': round(100 * match_wins / matches, 2) if matches else 0.0,
        'deals': deals_n,
        'aDeals': deals,
        'aDealWins': a_deal_wins,
        'dealWinRate': round(100 * p, 2),
        'dealCI95': [round(x, 2) for x in wilson(p, deals_n)],
        'aDoubleDowns': double_downs,
        'doubleDownRate': round(100 * double_downs / max(1, a_deal_wins), 2),
        'jsDecisions': bridge_stats['decisions'],
        'errors': errors,
        'wallSec': round(elapsed, 1),
    }
    if args.json:
        print(json.dumps(out))
    else:
        print(f"{args.a} vs {args.b}: {matches} matches / {deals_n} deals")
        print(f"  match win   : {out['matchWinRate']}%  ({match_wins}/{matches})")
        print(f"  deal win    : {out['dealWinRate']}%  "
              f"(CI {out['dealCI95'][0]}..{out['dealCI95'][1]}, {a_deal_wins}/{deals_n})")
        print(f"  double-downs: {out['aDoubleDowns']}  "
              f"({out['doubleDownRate']}% of won deals)")
        print(f"  js decisions: {out['jsDecisions']}  errors {errors}")
        print(f"  wall        : {out['wallSec']}s")
    return 0


if __name__ == '__main__':
    sys.exit(main())
