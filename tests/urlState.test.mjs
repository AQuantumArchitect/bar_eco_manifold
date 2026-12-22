import assert from 'node:assert/strict';
import test from 'node:test';
import { BAR_STATS, TAGS } from '../src/data/barStats.js';
import { RESET_FILTERS } from '../src/manifold/filters.js';
import {
  defaultState, encodeState, decodeState, encodeStep, decodeStep, MAX_QUEUE_STEPS, URL_STATE_VERSION,
} from '../src/manifold/urlState.js';
import { pondTurtleQueue, pondTurtleEconomy, POND_DEFAULTS } from '../src/scenarios/pondTurtle.js';

const roundTrip = state => ({ ...defaultState(), ...decodeState('#' + encodeState(state)) });

test('defaults encode to an empty hash, and an empty hash decodes to nothing', () => {
  assert.equal(encodeState(defaultState()), '');
  assert.equal(encodeState({}), '');
  assert.deepEqual(decodeState(''), {});
  assert.deepEqual(decodeState('#'), {});
});

test('only non-default fields are written, with v first', () => {
  const hash = encodeState({ ...defaultState(), bp: 450, viewMode: 'waterfall' });
  assert.equal(hash, `v=${URL_STATE_VERSION}&view=waterfall&bp=450`);
});

test('every field round-trips', () => {
  const state = {
    ...defaultState(),
    viewMode: '3d', roiFrame: 'economy', sliceAxis: 'queue', freeAxis3d: 'tidal',
    wind: 12, tidal: 6.67, spotValue: 2.5, bp: 1250, mInc: 3.5, eInc: 0,
    mMax: 4000, eMax: 25000, mStart: 800, eStart: 0,
    horizonSeconds: 600, metalToEnergy: 55, danceSeconds: 45,
    tagFilters: { ...RESET_FILTERS, legion: 'no' },
    scenario: null,
    buildOrder: [
      { key: 'CorWind' }, { key: 'CorMex' }, { key: 'dance', l: 13500 },
      { type: 'move', key: 'ConV', from: 'P5', to: 'P13', pathFactor: 1.15 },
      { type: 'build', key: 'Tidal', at: 'pond' }, { type: 'reclaim', key: 'armsy', at: 'pond' },
      { type: 'move', key: 'armcroc', count: 3, from: 'pond', path: ['seaEntry', 'midSea'], to: 'enemyBeach' },
    ],
  };
  assert.deepEqual(roundTrip(state), state);
});

test('build-order ids are not serialised', () => {
  const hash = encodeState({ buildOrder: [{ key: 'Wind', id: 7 }, { key: 'Solar', id: 8 }] });
  assert.equal(hash, 'v=1&q=Wind,Solar');
  assert.deepEqual(decodeState(hash).buildOrder, [{ key: 'Wind' }, { key: 'Solar' }]);
});

test('log-slider values keep 6 significant digits and re-encode identically', () => {
  const state = { ...defaultState(), bp: 301.23456789, mInc: 3.16227766017 };
  const once = roundTrip(state);
  assert.equal(once.bp, 301.235);
  assert.equal(once.mInc, 3.16228);
  assert.equal(encodeState(once), encodeState(state));
  assert.deepEqual(roundTrip({ buildOrder: [{ key: 'dance', l: 1234567 }] }).buildOrder, [{ key: 'dance', l: 1234567 }]);
});

test('tag filters: all-any and Reset filters are distinct from the first-visit default', () => {
  const none = Object.fromEntries(Object.keys(TAGS).map(k => [k, null]));
  assert.equal(encodeState({ tagFilters: none }), 'v=1&f=');
  assert.deepEqual(decodeState('v=1&f=').tagFilters, none);
  assert.equal(encodeState({ tagFilters: RESET_FILTERS }), 'v=1&f=cortex,t1,-georeq');
  assert.deepEqual(decodeState('v=1&f=cortex,t1,-georeq').tagFilters, RESET_FILTERS);
});

test('the Pond Turtle scenario round-trips (scenario, economy, view and queue)', () => {
  for (const scenario of [{ ...POND_DEFAULTS }, { ...POND_DEFAULTS, seat: 'P7', front: 4, metalIncome: 22, pathFactor: 1.3 }]) {
    const state = {
      ...defaultState(), ...pondTurtleEconomy(scenario), scenario, viewMode: 'waterfall',
      buildOrder: pondTurtleQueue(scenario),
    };
    const hash = encodeState(state);
    assert.ok(hash.length < 1000, `pond hash is ${hash.length} chars`);
    assert.deepEqual(roundTrip(state), state);
  }
  assert.match(encodeState({ scenario: { ...POND_DEFAULTS } }), /sc=pond(&|$)/);
  assert.match(encodeState({ scenario: { ...POND_DEFAULTS, front: 4 } }), /sc=pond::4(&|$)/);
});

test('a 40-step queue stays under about 1000 characters', () => {
  const keys = Object.keys(BAR_STATS).filter(k => k !== 'dance');
  const longest = [...keys].sort((a, b) => b.length - a.length)[0];
  const buildOrder = Array.from({ length: 40 }, () => ({ key: longest }));
  const hash = encodeState({ ...defaultState(), buildOrder, bp: 450, wind: 12, viewMode: 'waterfall' });
  assert.ok(hash.length < 1000, `40-step hash is ${hash.length} chars`);
  assert.equal(decodeState(hash).buildOrder.length, 40);
});

test('hashes only use characters that are legal in a URL fragment', () => {
  const state = {
    ...defaultState(), ...pondTurtleEconomy(POND_DEFAULTS), scenario: { ...POND_DEFAULTS },
    buildOrder: [...pondTurtleQueue(), { key: 'dance', l: 900 }], tagFilters: RESET_FILTERS,
  };
  assert.match(encodeState(state), /^[A-Za-z0-9\-._~!$&'()*+,;=:@/?]*$/);
});

test('invalid, malformed and out-of-range values are ignored per field', () => {
  const got = decodeState('#v=1&bp=abc&wind=99&spot=-1&tidal=0x10&horizon=45.5&view=4d&frame=&axis=bp&einc=1e3&dance=Infinity');
  assert.deepEqual(got, { sliceAxis: 'bp', eInc: 1000 });
});

test('unknown keys, unknown tags and unknown units are dropped, never thrown', () => {
  const got = decodeState('#v=1&zzz=1&__proto__=x&constructor=1&f=zzz,-t1,constructor&q=Nope,CorWind,__proto__,toString,constructor,Wind');
  assert.deepEqual(got.buildOrder, [{ key: 'CorWind' }, { key: 'Wind' }]);
  assert.equal(got.tagFilters.t1, 'no');
  assert.equal(got.tagFilters.constructor, 'yes');
  assert.equal(Object.keys(got).sort().join(), 'buildOrder,tagFilters');
  assert.equal(decodeState('f=zzz').tagFilters, undefined);
});

test('bad steps are dropped individually', () => {
  for (const token of [
    'm.armcroc', 'm.armcroc-pond', 'm.Wind-P1!P2', 'b.Tidal@nowhere', 'b.Tidal@pond@pond',
    'x.Wind', 'Wind:abc', 'Wind;0', 'Wind*9', 'm.armcroc-pond~nowhere!P1', 'Wind#', 'Wind%', '',
  ]) assert.equal(decodeStep(token), undefined, token);
  assert.deepEqual(decodeStep('m.armcroc-pond!P1'), { type: 'move', key: 'armcroc', from: 'pond', to: 'P1' });
  assert.equal(encodeStep({ key: 'Nope' }), undefined);
  assert.equal(encodeStep({ key: 'Wind', type: 'teleport' }), undefined);
});

test('a future version or garbage hash never breaks decoding', () => {
  assert.deepEqual(decodeState('#v=2&bp=450'), {});
  for (const junk of ['%E0%A4%A', '&&&==', '#=1', 'v=1&q=,,,', 'v=1&sc=moon', 'q=' + 'Wind,'.repeat(5000), null, undefined, 42]) {
    assert.doesNotThrow(() => decodeState(junk));
  }
  assert.equal(decodeState('v=1&q=' + 'Wind,'.repeat(5000)).buildOrder.length, MAX_QUEUE_STEPS);
  const moves = decodeState('v=1&q=' + 'm.armcroc-P1!P13;20,'.repeat(60)).buildOrder;
  assert.equal(moves.reduce((n, s) => n + s.count, 0), MAX_QUEUE_STEPS, 'move counts share the step cap');
  assert.equal(decodeStep('m.armcroc-P1!P13;99'), undefined);
  assert.equal(encodeStep({ key: 'dance', l: 1e-7 }), undefined, 'no exponent inside a step');
  assert.deepEqual(decodeState('v=1&q=,,,').buildOrder, []);
  assert.equal(decodeState('v=1&sc=moon').scenario, undefined);
  assert.deepEqual(decodeState('v=1&sc=pond:P9:99:2').scenario, { ...POND_DEFAULTS, own: 2 });
  assert.deepEqual(decodeState('bp=450'), { bp: 450 }, 'a hand-typed hash without v is read as v=1');
});

test('percent-escaped values decode', () => {
  assert.deepEqual(decodeState('v=1&q=CorWind%2CWind&f=cortex%2C-t1').buildOrder, [{ key: 'CorWind' }, { key: 'Wind' }]);
});
