#!/usr/bin/env python
"""Run many arena_py.py matchups in parallel and merge the results.

Each (opponent x shard) pair is a separate process so all cores stay busy; the
merged rate is recomputed from the summed wins/deals so the confidence interval
reflects the real sample size.

    python tools/danzero/batch.py --opponents base1,base2,base5 --matches 40 --shards 4
    python tools/danzero/batch.py --a js:3 --opponents base5 --matches 20
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
ARENA = os.path.join(HERE, 'arena_py.py')
OUT = os.path.join(HERE, 'out')


def wilson(p, n):
    if n == 0:
        return [0.0, 0.0]
    z = 1.96
    denom = 1 + z * z / n
    centre = p + z * z / (2 * n)
    spread = z * ((p * (1 - p) / n + z * z / (4 * n * n)) ** 0.5)
    return [100 * (centre - spread) / denom, 100 * (centre + spread) / denom]


def run_one(a_spec, opponent, matches, shard, seed):
    cmd = [sys.executable, ARENA, '--a', a_spec, '--b', opponent,
           '--matches', str(matches), '--seed', str(seed),
           '--shard', shard, '--json']
    proc = subprocess.run(cmd, capture_output=True, text=True, cwd=ROOT)
    if proc.returncode != 0:
        return {'error': proc.stderr[-500:], 'b': opponent, 'shard': shard}
    line = [l for l in proc.stdout.splitlines() if l.startswith('{')]
    if not line:
        return {'error': 'no json', 'b': opponent, 'shard': shard}
    return json.loads(line[-1])


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--a', default='js')
    ap.add_argument('--opponents', default='base1,base2,base3,base4,base5,base6,base7,base8,random,danzero')
    ap.add_argument('--matches', type=int, default=40)
    ap.add_argument('--shards', type=int, default=4)
    ap.add_argument('--concurrency', type=int, default=12)
    ap.add_argument('--seed', type=int, default=1000)
    args = ap.parse_args()

    opponents = [o.strip() for o in args.opponents.split(',') if o.strip()]
    tasks = []
    for oi, opponent in enumerate(opponents):
        for shard in range(1, args.shards + 1):
            tasks.append((opponent, f'{shard}/{args.shards}', args.seed + oi * 13))

    started = time.time()
    results = []
    with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
        futures = [pool.submit(run_one, args.a, o, args.matches, s, seed)
                   for o, s, seed in tasks]
        for idx, fut in enumerate(futures):
            res = fut.result()
            results.append(res)
            print(f'  [{idx + 1}/{len(futures)}] {res.get("b")} '
                  f'shard {res.get("shard")}: '
                  + (f'{res.get("dealWinRate")}% of {res.get("deals")} deals'
                     if 'error' not in res else f'ERROR {res["error"]}'),
                  flush=True)

    merged = {}
    for res in results:
        o = res.get('b')
        if 'error' in res:
            merged.setdefault(o, {'error': 0})['error'] += 1
            continue
        m = merged.setdefault(o, {
            'opponent': o, 'matches': 0, 'matchWins': 0, 'deals': 0,
            'dealWins': 0, 'doubleDowns': 0, 'jsDecisions': 0, 'errors': 0, 'error': 0,
        })
        m['matches'] += res['matches']
        m['matchWins'] += res['aMatchWins']
        m['deals'] += res['deals']
        m['dealWins'] += res['aDealWins']
        m['doubleDowns'] += res['aDoubleDowns']
        m['jsDecisions'] += res['jsDecisions']
        m['errors'] += res['errors']

    rows = []
    for o in opponents:
        m = merged.get(o)
        if not m or not m['deals']:
            rows.append({'opponent': o, 'deals': 0, 'error': (m or {}).get('error', 1)})
            continue
        p = m['dealWins'] / m['deals']
        lo, hi = wilson(p, m['deals'])
        rows.append({
            'opponent': o,
            'matches': m['matches'],
            'matchWinRate': round(100 * m['matchWins'] / max(1, m['matches']), 2),
            'deals': m['deals'],
            'dealWinRate': round(100 * p, 2),
            'dealCI95': [round(lo, 2), round(hi, 2)],
            'doubleDownRate': round(100 * m['doubleDowns'] / max(1, m['dealWins']), 2),
            'jsDecisions': m['jsDecisions'],
            'errors': m['errors'] + (m['error'] * 1),
        })

    print(f'\n{args.a} vs external baselines (deal = team of first finisher):')
    print(f"{'opponent':10} {'matches':>7} {'match%':>7} {'deals':>6} "
          f"{'deal%':>7} {'95% CI':>14} {'dd%':>6}")
    for r in rows:
        if not r['deals']:
            print(f"{r['opponent']:10} {'-':>7} {'-':>7} {'-':>6} {'-':>7} {'-':>14} {'-':>6}")
            continue
        print(f"{r['opponent']:10} {r['matches']:>7} {r['matchWinRate']:>7} "
              f"{r['deals']:>6} {r['dealWinRate']:>7} "
              f"{str(r['dealCI95'][0]) + '..' + str(r['dealCI95'][1]):>14} "
              f"{r['doubleDownRate']:>6}")
    print(f'\nwall {time.time() - started:.0f}s')

    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, f'external_{args.a.replace(":", "_")}.json')
    with open(path, 'w', encoding='utf-8') as fh:
        json.dump({'a': args.a, 'matchesPerOpponent': args.matches,
                   'shards': args.shards, 'seed': args.seed,
                   'rows': rows,
                   'raw': [r for r in results if 'error' not in r]}, fh,
                  indent=2, ensure_ascii=False)
    print(f'written {os.path.relpath(path, ROOT)}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
