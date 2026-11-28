export function durationText(seconds) {
  const rounded = Math.round(seconds * 10) / 10;
  const minutes = Math.floor(rounded / 60);
  const remainder = Math.round((rounded - minutes * 60) * 10) / 10;
  const minuteText = `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const secondText = `${remainder} second${remainder === 1 ? '' : 's'}`;
  if (minutes === 0) return secondText;
  return remainder === 0 ? minuteText : `${minuteText} ${secondText}`;
}

const quantity = (unit, digits = 0) => value => `${Number(value.toFixed(digits))} ${unit}`;
const metalRate = quantity('metal per second', 1);
const energyRate = quantity('energy per second');

const sliders = {
  horizon: ['Horizon', durationText],
  metalToEnergy: ['M→E Rate', quantity('energy per metal')],
  dance: ['Dance', value => value === 0 ? 'Off' : durationText(value)],
  wind: ['Wind', quantity('meters per second')],
  tidal: ['Tidal', quantity('meters per second')],
  spot: ['Metal Spot', metalRate],
  bp: ['Build Power', quantity('build power')],
  mInc: ['M-Income', metalRate],
  eInc: ['E-Income', energyRate],
  mMax: ['Metal cap', quantity('metal')],
  mStart: ['Metal fill', quantity('metal')],
  eMax: ['Energy cap', quantity('energy')],
  eStart: ['Energy fill', quantity('energy')],
  gameTime: ['Queue time', value => value == null ? 'No queue' : durationText(value)],
  front: ['Tidals for the front', quantity('tidal generators')],
  own: ['Tidals for yourself', quantity('tidal generators')],
  tidalEPerSec: ['Tidal E/s (input)', energyRate],
  metalIncome: ['Metal M/s (input)', metalRate],
  pathFactor: ['Path factor', quantity('times the straight-line distance', 2)],
};

export function sliderA11y(key, value) {
  const [label, format] = sliders[key];
  return { 'aria-label': label, 'aria-valuetext': format(value) };
}

// Keep ordinary vertical wheel gestures and scroll chaining native.
export function handleStripWheel(event) {
  if (!event.shiftKey || event.deltaX || !event.cancelable || event.ctrlKey) return;
  const strip = event.currentTarget;
  const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1;
  const delta = event.deltaY * scale;
  const maxScroll = strip.scrollWidth - strip.clientWidth;
  if (maxScroll <= 0 || delta === 0) return;
  if (delta < 0 ? strip.scrollLeft <= 0 : strip.scrollLeft >= maxScroll - 0.5) return;
  event.preventDefault();
  strip.scrollLeft += delta;
}
