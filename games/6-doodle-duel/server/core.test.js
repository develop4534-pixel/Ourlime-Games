'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const D = require('../js/core.js');

function drawTemplate(promptId) {
  return D.DOODLES[promptId].map((points, index) => ({
    c: D.COLORS[index % D.COLORS.length],
    p: points.map(([x, y]) => [x * 7 + 220, y * 7 + 180])
  }));
}

function drawingSession() {
  const session = new D.PracticeSession({ rounds: 2, rng: D.mulberry32(31) });
  const guess = session.next();
  session.submitGuess(guess.correctIndex, guess.totalMs);
  return session;
}

test('outline accuracy tolerates canvas position and scale but rejects an unrelated line', () => {
  const accurate = drawTemplate('fish');
  const line = [{ c: D.COLORS[0], p: [[100, 500], [900, 500]] }];

  assert.ok(D.drawingQuality(accurate, 'fish') > 0.95);
  assert.ok(D.drawingQuality(line, 'fish') < 0.3);
  assert.equal(D.drawingQuality([], 'fish'), 0);
});

test('practice drawing points follow outline accuracy deterministically', () => {
  const accurateSession = drawingSession();
  const accurateRound = accurateSession.next();
  const strokes = drawTemplate(accurateRound.promptId);
  const accurate = accurateSession.finishDraw({
    count: () => strokes.length,
    strokes,
    colorsUsed: () => 1
  });

  const lineSession = drawingSession();
  const lineRound = lineSession.next();
  const line = lineSession.finishDraw({
    count: () => 1,
    strokes: [{ c: D.COLORS[0], p: [[100, 500], [900, 500]] }],
    colorsUsed: () => 1
  });

  assert.equal(accurateRound.promptId, lineRound.promptId);
  assert.equal(accurate.result, 'identified');
  assert.equal(line.result, 'missed');
  assert.ok(accurate.points > line.points);
  assert.equal(line.clearPoints, 0);
});

test('save validation supports four cosmetic characters without trusting invalid ids', () => {
  const save = D.defaultSave();
  save.character = 3;
  assert.equal(D.sanitizeSave(save).character, 3);
  save.character = 4;
  assert.equal(D.sanitizeSave(save).character, 0);
});
