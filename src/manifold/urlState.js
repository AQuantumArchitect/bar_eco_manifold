/**
 * Shareable build links: Navigator state <-> URL hash. Pure (no DOM, no React).
 *
 * Schema, version 1
 * -----------------
 * The hash is `&`-separated `key=value` pairs, for example
 *
 *   #v=1&view=waterfall&bp=450&wind=12&f=cortex,t1,-georeq&q=CorWind,CorWind,CorMex,CorT1Lab
 *
 * Only fields that differ from DEFAULT_STATE are written (a fresh visit has no hash at all).
 * `v` comes first whenever anything else is written.
 *
 *   key      state            value
 *   v        (version)        1. A hash with any other version is ignored as a whole.
 *   view     viewMode         2d | waterfall | 3d | map | table
 *   frame    roiFrame         unified | energy | metal | economy
 *   axis     sliceAxis        bp | wind | tidal | spot | mInc | eInc | time | horizon | queue
 *   axis3d   freeAxis3d       wind | tidal | spot | mInc | eInc | time
 *   wind     wind             number 0..20
 *   tidal    tidal            number 0..40
 *   spot     spotValue        number 0..10
 *   bp       bp               number 1..1e6
 *   minc     mInc             number 0..1e5
 *   einc     eInc             number 0..1e7
 *   mmax     mMax             number 0..1e7
 *   emax     eMax             number 0..1e8
 *   mstart   mStart           number 0..1e7
 *   estart   eStart           number 0..1e8
 *   horizon  horizonSeconds   integer 30..1200
 *   m2e      metalToEnergy    number 10..200
 *   dance    danceSeconds     number 0..600
 *   f        tagFilters       comma list of tags: `tag` = include ('yes'), `-tag` = exclude ('no').
 *                            Unlisted tags are 'any' (null); an empty value means all 'any'.
 *   sc       scenario         `pond[:seat:front:own:tidalEPerSec:metalIncome:pathFactor]`,
 *                            positional; empty or trailing positions take POND_DEFAULTS.
 *   q        buildOrder       comma list of steps (below).
 *
 * Integers are written exactly; other numbers with at most 6 significant digits.
 *
 * A build-order step is `[t.]Key` followed by optional `<marker><value>` parts:
 *   t.   type prefix: `b.` build, `r.` reclaim, `m.` move (none = plain queued unit)
 *   @    at (seat or waypoint)        -  from (seat or waypoint)
 *   ~    path waypoint (repeatable)   !  to (seat or waypoint)
 *   *    pathFactor 1..5              ;  count 1..20
 *   :    l (build time override, e.g. the dance step)
 * e.g. `CorWind`, `dance:3000`, `b.Tidal@pond`, `m.armcroc@pond-pond~seaEntry~midSea!enemyBeach*1.15`.
 * Every character used is legal in a URL fragment, so nothing needs percent-escaping.
 *
 * Decoding never throws. Each field is validated on its own; an unknown key, a malformed or
 * out-of-range value is skipped and the default stays. In `q`, steps with an unknown unit key or
 * location (or a move without a mobile unit, `from` and `to`) are dropped, and reading stops
 * once the steps (a move counts `count` times) would pass MAX_QUEUE_STEPS.
 */
import { TAGS } from '../data/barStats.js';
import { BAR_MOBILITY } from '../data/barMobility.js';
import { UNIT_CATALOG } from '../scenarios/catalog.js';
import { POND_DEFAULTS, POND_SEAT_CHOICES } from '../scenarios/pondTurtle.js';
import { supremeIsthmus } from '../maps/index.js';

export const URL_STATE_VERSION = 1;
export const MAX_QUEUE_STEPS = 200;

const has = (obj, key) => obj != null && Object.hasOwn(obj, key);

/** First-visit tag filters (Cortex only). Reset uses RESET_FILTERS from filters.js instead. */
const defaultFilters = () => ({
  ...Object.fromEntries(Object.keys(TAGS).map(k => [k, null])),
  cortex: 'yes',
});

/** First-visit Navigator state (fresh objects on every call). */
export const defaultState = () => ({
  viewMode: '2d',
  roiFrame: 'unified',
  sliceAxis: 'bp',
  freeAxis3d: 'wind',
  wind: 8,
  tidal: 20,
  spotValue: 1.8,
  bp: 300,
  mInc: 2.0,
  eInc: 25,
  mMax: 1000,
  eMax: 1000,
  mStart: 1000,
  eStart: 1000,
  horizonSeconds: 300,
  metalToEnergy: 70,
  danceSeconds: 0,
  tagFilters: defaultFilters(),
  scenario: null,
  buildOrder: [],
});

// ─── Value codecs: { format(value) -> string | undefined, parse(string) -> value | undefined } ───

const NUMBER_RE = /^-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i;

// Integers are exact; other numbers keep 6 significant digits (far finer than any slider step).
const formatNumber = n => {
  if (typeof n !== 'number' || !Number.isFinite(n)) return undefined;
  return String(Number.isInteger(n) ? n : Number(n.toPrecision(6)));
};

const parseNumber = (s, min, max, integer = false) => {
  if (typeof s !== 'string' || !NUMBER_RE.test(s)) return undefined;
  const n = Number(s);
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  if (integer && !Number.isInteger(n)) return undefined;
  return n;
};

// format only emits text that parse accepts, so encode -> decode never silently drops a value.
const numeric = (min, max, integer) => {
  const parse = s => parseNumber(s, min, max, integer);
  const format = n => {
    const text = integer ? (Number.isInteger(n) ? String(n) : undefined) : formatNumber(n);
    return text !== undefined && parse(text) !== undefined ? text : undefined;
  };
  return { format, parse };
};
const num = (min, max) => numeric(min, max, false);
const int = (min, max) => numeric(min, max, true);
const oneOf = values => ({
  format: v => (values.includes(v) ? v : undefined),
  parse: s => (values.includes(s) ? s : undefined),
});

const TAG_STATES = { yes: '', no: '-' };

const filtersCodec = {
  format(filters) {
    if (!filters || typeof filters !== 'object') return undefined;
    return Object.keys(TAGS)
      .filter(tag => has(TAG_STATES, filters[tag]))
      .map(tag => TAG_STATES[filters[tag]] + tag)
      .join(',');
  },
  parse(s) {
    const out = Object.fromEntries(Object.keys(TAGS).map(k => [k, null]));
    if (s === '') return out;
    let valid = 0;
    for (const token of s.split(',')) {
      const no = token.startsWith('-');
      const tag = no ? token.slice(1) : token;
      if (!has(TAGS, tag)) continue;
      out[tag] = no ? 'no' : 'yes';
      valid += 1;
    }
    return valid > 0 ? out : undefined;
  },
};

// Scenario params in positional order, each with its own validator.
const POND_PARAMS = [
  ['seat', oneOf(POND_SEAT_CHOICES)],
  ['front', int(0, 12)],
  ['own', int(0, 12)],
  ['tidalEPerSec', num(5, 40)],
  ['metalIncome', num(0, 40)],
  ['pathFactor', num(1, 2)],
];

const scenarioCodec = {
  format(scenario) {
    if (scenario == null) return undefined;
    const parts = POND_PARAMS.map(([key, codec]) => {
      const value = codec.format(scenario[key] ?? POND_DEFAULTS[key]);
      return value === codec.format(POND_DEFAULTS[key]) ? '' : (value ?? '');
    });
    while (parts.length && parts[parts.length - 1] === '') parts.pop();
    return ['pond', ...parts].join(':');
  },
  parse(s) {
    const [name, ...parts] = s.split(':');
    if (name !== 'pond') return undefined;
    const scenario = { ...POND_DEFAULTS };
    POND_PARAMS.forEach(([key, codec], i) => {
      const value = parts[i] ? codec.parse(parts[i]) : undefined;
      if (value !== undefined) scenario[key] = value;
    });
    return scenario;
  },
};

// ─── Build-order steps ────────────────────────────────────────────────────────

const STEP_TYPES = { b: 'build', r: 'reclaim', m: 'move' };
const TYPE_PREFIX = Object.fromEntries(Object.entries(STEP_TYPES).map(([p, t]) => [t, p]));
const KEY_RE = /^[A-Za-z0-9_]+$/;

const isLocation = loc =>
  typeof loc === 'string' && KEY_RE.test(loc) && (has(supremeIsthmus.waypoints, loc) || has(supremeIsthmus.seats, loc));
const isMobile = key => UNIT_CATALOG[key]?.speed > 0 || (has(BAR_MOBILITY, key) && BAR_MOBILITY[key].speed > 0);

const location = {
  format: v => (isLocation(v) ? v : undefined),
  parse: s => (isLocation(s) ? s : undefined),
};

// Inside a step, `-` is the `from` marker, so numbers must not use exponent notation.
const plain = codec => ({ ...codec, format: v => { const t = codec.format(v); return t && /e/i.test(t) ? undefined : t; } });

// Step markers in encode order. `path` is the only repeatable one (one `~` per waypoint).
const STEP_FIELDS = [
  ['at', '@', location],
  ['from', '-', location],
  ['path', '~', location],
  ['to', '!', location],
  ['pathFactor', '*', plain(num(1, 5))],
  ['count', ';', int(1, 20)],
  ['l', ':', plain(num(0, 1e9))],
];
const FIELD_BY_MARKER = Object.fromEntries(STEP_FIELDS.map(([field, marker, codec]) => [marker, [field, codec]]));

/** One build-order step -> token, or undefined if it cannot be represented. */
export function encodeStep(step) {
  if (!step || typeof step.key !== 'string' || !KEY_RE.test(step.key) || !has(UNIT_CATALOG, step.key)) return undefined;
  if (step.type != null && !has(TYPE_PREFIX, step.type)) return undefined;
  let token = step.type != null ? `${TYPE_PREFIX[step.type]}.${step.key}` : step.key;
  for (const [field, marker, codec] of STEP_FIELDS) {
    if (step[field] == null) continue;
    const values = field === 'path' ? step.path : [step[field]];
    if (!Array.isArray(values)) return undefined;
    for (const value of values) {
      const text = codec.format(value);
      if (text === undefined) return undefined;
      token += marker + text;
    }
  }
  return token;
}

/** Token -> build-order step (no id), or undefined if invalid. */
export function decodeStep(token) {
  if (typeof token !== 'string') return undefined;
  const typed = /^([brm])\.(.*)$/.exec(token);
  const type = typed ? STEP_TYPES[typed[1]] : undefined;
  const body = typed ? typed[2] : token;
  const m = /^([A-Za-z0-9_]+)(.*)$/.exec(body);
  if (!m || !has(UNIT_CATALOG, m[1])) return undefined;
  const step = { key: m[1] };
  if (type) step.type = type;

  const tail = m[2];
  const partRe = /([@\-~!*;:])([^@\-~!*;:]*)/gy;
  let consumed = 0;
  for (let part; (part = partRe.exec(tail)); ) {
    consumed = partRe.lastIndex;
    const [, marker, value] = part;
    const [field, codec] = FIELD_BY_MARKER[marker];
    const parsed = codec.parse(value);
    if (parsed === undefined) return undefined;
    if (field === 'path') {
      (step.path ??= []).push(parsed);
    } else {
      if (has(step, field)) return undefined;
      step[field] = parsed;
    }
  }
  if (consumed !== tail.length) return undefined;
  if (type === 'move' && (!isMobile(step.key) || !step.from || !step.to)) return undefined;
  return step;
}

const queueCodec = {
  format(buildOrder) {
    if (!Array.isArray(buildOrder)) return undefined;
    return buildOrder.map(encodeStep).filter(t => t !== undefined).join(',');
  },
  parse(s) {
    // Cap the simulated steps (a move's count expands it), so a hand-made link can't stall the sim.
    const steps = [];
    let total = 0;
    for (const token of s ? s.split(',') : []) {
      const step = decodeStep(token);
      if (!step) continue;
      total += step.count ?? 1;
      if (total > MAX_QUEUE_STEPS) break;
      steps.push(step);
    }
    return steps;
  },
};

// ─── Field table: [hash key, state key, codec] in write order ──────────────────

const FIELDS = [
  ['view', 'viewMode', oneOf(['2d', 'waterfall', '3d', 'map', 'table'])],
  ['frame', 'roiFrame', oneOf(['unified', 'energy', 'metal', 'economy'])],
  ['axis', 'sliceAxis', oneOf(['bp', 'wind', 'tidal', 'spot', 'mInc', 'eInc', 'time', 'horizon', 'queue'])],
  ['axis3d', 'freeAxis3d', oneOf(['wind', 'tidal', 'spot', 'mInc', 'eInc', 'time'])],
  ['wind', 'wind', num(0, 20)],
  ['tidal', 'tidal', num(0, 40)],
  ['spot', 'spotValue', num(0, 10)],
  ['bp', 'bp', num(1, 1e6)],
  ['minc', 'mInc', num(0, 1e5)],
  ['einc', 'eInc', num(0, 1e7)],
  ['mmax', 'mMax', num(0, 1e7)],
  ['emax', 'eMax', num(0, 1e8)],
  ['mstart', 'mStart', num(0, 1e7)],
  ['estart', 'eStart', num(0, 1e8)],
  ['horizon', 'horizonSeconds', int(30, 1200)],
  ['m2e', 'metalToEnergy', num(10, 200)],
  ['dance', 'danceSeconds', num(0, 600)],
  ['f', 'tagFilters', filtersCodec],
  ['sc', 'scenario', scenarioCodec],
  ['q', 'buildOrder', queueCodec],
];
const FIELD_BY_KEY = new Map(FIELDS.map(([key, stateKey, codec]) => [key, [stateKey, codec]]));

// Hash values only ever contain fragment-safe characters; escape anything else defensively.
const escapeValue = v => encodeURIComponent(v).replace(/%(2C|3A|3B|40|21|2A|7E)/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
const unescapeValue = v => { try { return decodeURIComponent(v); } catch { return v; } };

/** State (any subset of DEFAULT_STATE's keys) -> hash string without '#'. '' when all default. */
export function encodeState(state = {}) {
  const defaults = defaultState();
  const pairs = [];
  for (const [key, stateKey, codec] of FIELDS) {
    if (!has(state, stateKey)) continue;
    const text = codec.format(state[stateKey]);
    if (text === undefined || text === codec.format(defaults[stateKey])) continue;
    pairs.push(`${key}=${escapeValue(text)}`);
  }
  return pairs.length ? [`v=${URL_STATE_VERSION}`, ...pairs].join('&') : '';
}

/**
 * Hash (with or without '#') -> object holding only the valid, recognised fields.
 * Merge over defaultState() to get a full state. Never throws.
 */
export function decodeState(hash) {
  const out = {};
  try {
    if (typeof hash !== 'string') return out;
    const params = new Map();
    for (const pair of hash.replace(/^#/, '').split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      if (eq < 0) continue;
      params.set(unescapeValue(pair.slice(0, eq)), unescapeValue(pair.slice(eq + 1)));
    }
    if (params.has('v') && params.get('v') !== String(URL_STATE_VERSION)) return out;
    for (const [key, value] of params) {
      const field = FIELD_BY_KEY.get(key);
      if (!field) continue;
      const [stateKey, codec] = field;
      const parsed = codec.parse(value);
      if (parsed !== undefined) out[stateKey] = parsed;
    }
  } catch {
    // A bad hash must never break the app: fall through with whatever parsed cleanly.
  }
  return out;
}
