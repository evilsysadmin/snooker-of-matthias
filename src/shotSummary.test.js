import test from 'node:test';
import assert from 'node:assert/strict';
import { describeShotSummary, firstCueContactId } from './shotSummary.js';

test('first cue contact comes from real contact telemetry, never aim guesses', () => {
  assert.equal(firstCueContactId([
    { type: 'contact', a: 4, b: 12 },
    { type: 'contact', a: 0, b: 9 },
    { type: 'contact', a: 0, b: 3 },
  ]), 9);
  assert.equal(firstCueContactId([{ type: 'contact', a: 2, b: 8 }]), null);
  assert.equal(firstCueContactId([{ type: 'contact', a: 0, b: 16 }]), null);
  assert.throws(() => firstCueContactId({}), TypeError);
});

test('shot summary distinguishes a clean pot, multi-pot and miss', () => {
  assert.deepEqual(describeShotSummary({ pottedIds: [4] }), {
    kind: 'pot', label: 'EMBOCADA · +1', detail: 'una bola dentro',
  });
  assert.deepEqual(describeShotSummary({ pottedIds: [4, 12] }), {
    kind: 'multi', label: 'multi', label: 'DOBLETE · +2', detail: '2 embocadas',
  });
  assert.deepEqual(describeShotSummary(), {
    kind: 'miss', label: 'SIN EMBOCAR', detail: 'ninguna bola dentro',
  });
});

test('shot summary reports the first actual cue-ball contact without inventing one', () => {
  assert.deepEqual(describeShotSummary({ pottedIds: [4], firstObjectId: 12 }), {
    kind: 'pot', label: 'EMBOCADA · +1 · TOQUE 12',
    detail: 'una bola dentro · primero: bola 12 (rayada)',
  });
  assert.deepEqual(describeShotSummary({ firstObjectId: 3 }), {
    kind: 'miss', label: 'SIN EMBOCAR · TOQUE 3',
    detail: 'ninguna bola dentro · primero: bola 3 (sólida)',
  });
});

test('shot summary identifies the black ball in first-contact feedback', () => {
  assert.deepEqual(describeShotSummary({ firstObjectId: 8 }), {
    kind: 'miss', label: 'SIN EMBOCAR · TOQUE 8',
    detail: 'ninguna bola dentro · primero: bola 8 (negra)',
  });
});

test('shot summary gives an actual scratch precedence without losing pots', () => {
  assert.deepEqual(describeShotSummary({ pottedIds: [8, 15], scratch: true }), {
    kind: 'scratch', label: 'FALTA · blanca dentro · +2', detail: '2 embocadas',
  });
});

test('shot summary rejects malformed physics event data', () => {
  assert.throws(() => describeShotSummary({ pottedIds: [3, 3] }), TypeError);
  assert.throws(() => describeShotSummary({ pottedIds: [16] }), TypeError);
  assert.throws(() => describeShotSummary({ scratch: 'yes' }), TypeError);
  assert.throws(() => describeShotSummary({ firstObjectId: 0 }), TypeError);
  assert.throws(() => describeShotSummary({ firstObjectId: 2.5 }), TypeError);
});
