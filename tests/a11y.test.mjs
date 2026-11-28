import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleStripWheel, sliderA11y } from '../src/manifold/accessibility.js';

test('every slider has a name and a readable value', () => {
  const sliders = {
    horizon: [300, '5 minutes'],
    metalToEnergy: [70, '70 energy per metal'],
    dance: [0, 'Off'],
    wind: [9, '9 meters per second'],
    tidal: [20, '20 meters per second'],
    spot: [1.8, '1.8 metal per second'],
    bp: [300, '300 build power'],
    mInc: [2.5, '2.5 metal per second'],
    eInc: [85, '85 energy per second'],
    mMax: [1000, '1000 metal'],
    mStart: [500, '500 metal'],
    eMax: [2000, '2000 energy'],
    eStart: [600, '600 energy'],
    gameTime: [61, '1 minute 1 second'],
    front: [2, '2 tidal generators'],
    own: [3, '3 tidal generators'],
    tidalEPerSec: [20, '20 energy per second'],
    metalIncome: [4, '4 metal per second'],
    pathFactor: [1.05, '1.05 times the straight-line distance'],
  };
  const labels = new Set();
  for (const [key, [value, valueText]] of Object.entries(sliders)) {
    const attrs = sliderA11y(key, value);
    assert.ok(attrs['aria-label'].trim(), key);
    assert.equal(attrs['aria-valuetext'], valueText, key);
    labels.add(attrs['aria-label']);
  }
  assert.equal(labels.size, Object.keys(sliders).length);
  assert.equal(sliderA11y('gameTime', null)['aria-valuetext'], 'No queue');
});

test('queue strip leaves vertical and native horizontal wheel gestures alone', () => {
  const strip = { clientWidth: 100, scrollWidth: 200, scrollLeft: 20 };
  let prevented = false;
  const event = {
    currentTarget: strip, deltaY: 15, deltaX: 0, deltaMode: 0, cancelable: true,
    preventDefault() { prevented = true; },
  };
  handleStripWheel(event);
  handleStripWheel({ ...event, deltaX: 30, shiftKey: true });
  assert.equal(strip.scrollLeft, 20);
  assert.equal(prevented, false);

  handleStripWheel({ ...event, shiftKey: true });
  assert.equal(strip.scrollLeft, 35);
  assert.equal(prevented, true);

  strip.scrollLeft = 100;
  prevented = false;
  handleStripWheel({ ...event, shiftKey: true });
  assert.equal(strip.scrollLeft, 100);
  assert.equal(prevented, false);
});
