#!/usr/bin/env node
/* Loads the *real* rule-based AI straight out of games/guandan.html.

   The arena needs an honest "before" opponent, so instead of re-implementing
   the old heuristics it extracts the shipped code (the AI sections of the
   game's inline script) and evaluates it with a stub `window`. Whatever the
   page uses is what the arena uses - if the game's AI changes, this changes
   with it, and the slice boundaries are asserted so a refactor fails loudly
   rather than silently loading something else.
*/

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export function loadLegacyAI(root = path.resolve(import.meta.dirname, '..')) {
  const file = path.join(root, 'games', 'guandan.html');
  const html = fs.readFileSync(file, 'utf8');

  const startMatch = /const \{\r?\n    SUITS, RANK_LABELS/.exec(html);
  if (!startMatch) {
    throw new Error('legacy-ai-loader: could not find the constants block in guandan.html');
  }
  const start = startMatch.index;
  const endMatch = /\r?\n  const state = \{/.exec(html.slice(start));
  if (!endMatch) {
    throw new Error('legacy-ai-loader: could not find the game state block in guandan.html');
  }
  const end = start + endMatch.index;
  const src = html.slice(start, end);
  for (const forbidden of ['document.', 'localStorage', 'navigator.', 'requestAnimationFrame']) {
    if (src.includes(forbidden)) {
      throw new Error(`legacy-ai-loader: extracted AI slice references ${forbidden}; `
        + 'the slice boundaries need updating');
    }
  }

  const Engine = require(path.join(root, 'shared', 'guandan-engine.js'));
  const silentSound = {
    play() {}, bomb() {}, pass() {}, select() {}, deal() {}, win() {}, lose() {}
  };
  const factory = new Function('window', `${src}
  return {
    decideAIMove, createCardTracker, generateCandidates, evaluateRemainingHand,
    analyzeAllPlays, canBeat, RANK_LABELS, TYPE_LABELS, SKILL_NAMES
  };`);
  const api = factory({ GuandanEngine: Engine, CardHubSound: silentSound });
  api.byteLength = src.length;
  return api;
}
