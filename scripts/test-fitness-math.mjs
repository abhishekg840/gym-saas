import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  recommendDoubleProgression,
  selectWorkoutSplit,
} = require('../.tmp-test/fitness-math.js');

test('Rule 1: 40kg x 15 across 4 working sets (12-15) recommends 42.5kg x 12', () => {
  const sets = [
    { weight_kg: 40, reps: 15 },
    { weight_kg: 40, reps: 15 },
    { weight_kg: 40, reps: 15 },
    { weight_kg: 40, reps: 15 },
  ];
  const res = recommendDoubleProgression(sets, 12, 15, 2.5, 1, { targetSets: 4 });
  assert.equal(res.action, 'increase_weight');
  assert.equal(res.next_weight_kg, 42.5);
  assert.equal(res.target_reps, 12);
  assert.match(res.reason, /Increase to 42\.5 kg/i);
});

test('Rule 2: Some sets below rep maximum keeps 40kg and increases reps', () => {
  const sets = [
    { weight_kg: 40, reps: 15 },
    { weight_kg: 40, reps: 14 },
    { weight_kg: 40, reps: 13 },
    { weight_kg: 40, reps: 12 },
  ];
  const res = recommendDoubleProgression(sets, 12, 15, 2.5, 1, { targetSets: 4 });
  assert.equal(res.action, 'add_reps');
  assert.equal(res.next_weight_kg, 40);
  assert.equal(res.target_reps, 13);
});

test('Rule 4: Missing previous history returns safe hold', () => {
  const res = recommendDoubleProgression([], 12, 15, 2.5, 1);
  assert.equal(res.action, 'hold');
  assert.equal(res.next_weight_kg, 0);
  assert.equal(res.target_reps, 12);
});

test('Rule 4: Warm-up sets are excluded from progression', () => {
  const sets = [
    { weight_kg: 20, reps: 15, is_warmup: true },
    { weight_kg: 40, reps: 15, is_warmup: false },
    { weight_kg: 40, reps: 15, is_warmup: false },
    { weight_kg: 40, reps: 15, is_warmup: false },
    { weight_kg: 40, reps: 15, is_warmup: false },
  ];
  const res = recommendDoubleProgression(sets, 12, 15, 2.5, 1, { targetSets: 4 });
  assert.equal(res.action, 'increase_weight');
  assert.equal(res.next_weight_kg, 42.5);
  assert.equal(res.target_reps, 12);
});

test('Rule 4: Lighter ramp/stale set never averages down successful 40kg working weight', () => {
  const sets = [
    { weight_kg: 30, reps: 15 },
    { weight_kg: 40, reps: 15 },
    { weight_kg: 40, reps: 15 },
    { weight_kg: 40, reps: 15 },
    { weight_kg: 40, reps: 15 },
  ];
  const res = recommendDoubleProgression(sets, 12, 15, 2.5, 1, { targetSets: 4 });
  assert.equal(res.action, 'increase_weight');
  assert.equal(res.next_weight_kg, 42.5);
});

test('Rule 3: User-requested deload reduces weight intentionally', () => {
  const sets = [
    { weight_kg: 40, reps: 12 },
    { weight_kg: 40, reps: 12 },
  ];
  const res = recommendDoubleProgression(sets, 12, 15, 2.5, 1, { deloadRequested: true });
  assert.equal(res.action, 'deload');
  assert.ok(res.next_weight_kg < 40);
});

test('Rule 5: Configurable increments for dumbbells (1kg) and machines (5kg)', () => {
  const dbSets = [
    { weight_kg: 12, reps: 15 },
    { weight_kg: 12, reps: 15 },
    { weight_kg: 12, reps: 15 },
  ];
  const dbRes = recommendDoubleProgression(dbSets, 12, 15, 1.0, 1, { targetSets: 3 });
  assert.equal(dbRes.next_weight_kg, 13);

  const machSets = [
    { weight_kg: 80, reps: 12 },
    { weight_kg: 80, reps: 12 },
    { weight_kg: 80, reps: 12 },
  ];
  const machRes = recommendDoubleProgression(machSets, 8, 12, 5.0, 1, { targetSets: 3 });
  assert.equal(machRes.next_weight_kg, 85);
});

test('Split selector: supports all 6 splits + Auto with trainer_note', () => {
  const fb = selectWorkoutSplit(3, 'muscle_gain', 'beginner', 'full_body');
  assert.equal(fb.key, 'full_body');
  assert.equal(fb.day_labels.length, 3);
  assert.ok(fb.trainer_note.length > 10);

  const ul = selectWorkoutSplit(4, 'strength', 'intermediate', 'upper_lower');
  assert.equal(ul.key, 'upper_lower');
  assert.deepEqual(ul.day_labels, ['Upper A', 'Lower A', 'Upper B', 'Lower B']);

  const ppl3 = selectWorkoutSplit(3, 'muscle_gain', 'intermediate', 'ppl');
  assert.equal(ppl3.key, 'ppl');
  assert.deepEqual(ppl3.day_labels, ['Push', 'Pull', 'Legs']);

  const ppl6 = selectWorkoutSplit(6, 'muscle_gain', 'intermediate', 'ppl');
  assert.equal(ppl6.key, 'ppl');
  assert.equal(ppl6.day_labels.length, 6);

  const bro = selectWorkoutSplit(5, 'bodybuilding', 'intermediate', 'bro_split');
  assert.equal(bro.key, 'bro_split');
  assert.deepEqual(bro.day_labels, ['Chest', 'Back', 'Shoulders', 'Arms', 'Legs']);

  const arnold = selectWorkoutSplit(6, 'bodybuilding', 'advanced', 'arnold_split');
  assert.equal(arnold.key, 'arnold_split');
  assert.deepEqual(arnold.day_labels, [
    'Chest & Back A',
    'Shoulders & Arms A',
    'Legs A',
    'Chest & Back B',
    'Shoulders & Arms B',
    'Legs B',
  ]);

  const custom = selectWorkoutSplit(3, 'muscle_gain', 'intermediate', 'custom', [
    'chest',
    'back',
    'legs',
  ]);
  assert.equal(custom.key, 'custom');
  assert.deepEqual(custom.day_labels, ['Chest', 'Back', 'Legs']);

  const auto4 = selectWorkoutSplit(4, 'muscle_gain', 'intermediate', 'auto');
  assert.equal(auto4.key, 'upper_lower');
  assert.match(auto4.trainer_note, /Recommended/i);
});
