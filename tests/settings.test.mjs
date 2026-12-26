import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULTS, settingsFrom, keepSaved } from '../web/decode.js';

test('a missing or broken settings file gives the defaults', () => {
  assert.deepEqual(settingsFrom(null), DEFAULTS);
  assert.deepEqual(settingsFrom('nonsense'), DEFAULTS);
  assert.deepEqual(settingsFrom({}), DEFAULTS);
  assert.equal(settingsFrom({ level: 'x' }).level, DEFAULTS.level); // a bad value is ignored
});
test('settings.json overrides only the numbers it sets', () => {
  const s = settingsFrom({ level: 0.5, looksPerSecondNeeded: 4 });
  assert.equal(s.level, 0.5);
  assert.equal(s.looksPerSecondNeeded, 4);
  assert.equal(s.faintSec, DEFAULTS.faintSec);
});
test('web/settings.json matches the built-in defaults', () => {
  const j = JSON.parse(readFileSync(new URL('../web/settings.json', import.meta.url)));
  assert.deepEqual(settingsFrom(j), DEFAULTS);
});
test('old saved choices cannot change the level or the model; only conveniences survive', () => {
  const kept = keepSaved({ level: 0.1, model: 'tiny', turned: true, tilted: true, faint: false, sound: true, mail1: 'a@b.c' });
  assert.deepEqual(kept, { sound: true, mail1: 'a@b.c' });
  assert.equal('level' in kept, false);
  assert.equal('model' in kept, false);
});
