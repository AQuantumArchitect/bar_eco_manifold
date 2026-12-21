import React, { useState, useMemo, useRef, useEffect, lazy, Suspense } from 'react';
import { Waves, Wind, Hammer, Zap, Move, Activity, Pickaxe,
         GitCommit, Trash2, TrendingUp, AlertTriangle, LayoutList, Info, Link2, Map as MapIcon } from 'lucide-react';

import { BAR_STATS, TAGS } from '../data/barStats.js';
import { simulateBuildQueue } from '../econ/simulateBuildQueue.js';
import { correctedSimpleROI } from '../econ/debugLegacyROI.js';
import { evaluateCandidates } from '../econ/evaluateCandidate.js';
import { getIncomeStreams } from '../bar/income.js';
import { computeROI } from '../bar/computeROI.js';
import { classifyEvaluation } from '../bar/classify.js';
import { BAR_AXES } from '../bar/driver.js';
import EconCandidateTable from '../components/EconCandidateTable.jsx';
import ScenarioPanel from '../components/ScenarioPanel.jsx';
import { UNIT_CATALOG, resolveQueue } from '../scenarios/catalog.js';
import { pondTurtleQueue, pondTurtleEconomy, POND_DEFAULTS, POND_ENV } from '../scenarios/pondTurtle.js';
import IntroPanel, { introDismissed } from '../components/IntroPanel.jsx';

import SliceChart  from './views/SliceChart.jsx';
import PathChart   from './views/PathChart.jsx';
import { durationText, handleStripWheel, sliderA11y } from './accessibility.js';
import { RESET_FILTERS } from './filters.js';
import { useCursor } from './hooks/useCursor.js';
import { defaultState, decodeState, encodeState } from './urlState.js';

// Three.js is ~half the bundle; load it only when the 3D view is opened.
const Surface3D = lazy(() => import('./views/Surface3D.jsx'));
const MapView   = lazy(() => import('./views/MapView.jsx'));

// ─── Constants ────────────────────────────────────────────────────────────────

const CYCLE = { null: 'yes', yes: 'no', no: null };

const passesFilter = (unit, tagFilters) =>
  Object.entries(tagFilters).every(([tag, state]) => {
    if (!state) return true;
    return state === 'yes' ? unit.tags.includes(tag) : !unit.tags.includes(tag);
  });

const MIN_BP = 80;
const MAX_BP = 40000;

const M_INC_MIN = 0.1,  M_INC_MAX = 1000;
const E_INC_MIN = 1,    E_INC_MAX = 100000;
const logToMInc = v => v <= 0 ? 0 : Math.exp(Math.log(M_INC_MIN) + (v/100)*(Math.log(M_INC_MAX)-Math.log(M_INC_MIN)));
const mIncToLog = v => v <= 0 ? 0 : 100*(Math.log(Math.max(M_INC_MIN,v))-Math.log(M_INC_MIN))/(Math.log(M_INC_MAX)-Math.log(M_INC_MIN));
const logToEInc = v => v <= 0 ? 0 : Math.exp(Math.log(E_INC_MIN) + (v/100)*(Math.log(E_INC_MAX)-Math.log(E_INC_MIN)));
const eIncToLog = v => v <= 0 ? 0 : 100*(Math.log(Math.max(E_INC_MIN,v))-Math.log(E_INC_MIN))/(Math.log(E_INC_MAX)-Math.log(E_INC_MIN));

const M_STORE_MIN = 100,  M_STORE_MAX = 50000;
const E_STORE_MIN = 100,  E_STORE_MAX = 1000000;
const logToMStore = v => v <= 0 ? 0 : Math.exp(Math.log(M_STORE_MIN) + (v/100)*(Math.log(M_STORE_MAX)-Math.log(M_STORE_MIN)));
const mStoreToLog = v => v <= 0 ? 0 : 100*(Math.log(Math.max(M_STORE_MIN,v))-Math.log(M_STORE_MIN))/(Math.log(M_STORE_MAX)-Math.log(M_STORE_MIN));
const logToEStore = v => v <= 0 ? 0 : Math.exp(Math.log(E_STORE_MIN) + (v/100)*(Math.log(E_STORE_MAX)-Math.log(E_STORE_MIN)));
const eStoreToLog = v => v <= 0 ? 0 : 100*(Math.log(Math.max(E_STORE_MIN,v))-Math.log(E_STORE_MIN))/(Math.log(E_STORE_MAX)-Math.log(E_STORE_MIN));

const H_MIN = 30, H_MAX = 1200;
const logToHorizon = v => Math.round(Math.exp(Math.log(H_MIN) + (v/100)*(Math.log(H_MAX)-Math.log(H_MIN))));
const horizonToLog = v => Math.round(100*(Math.log(Math.max(H_MIN,v))-Math.log(H_MIN))/(Math.log(H_MAX)-Math.log(H_MIN)));

const logToBp = val => Math.exp(Math.log(MIN_BP) + (val / 100) * (Math.log(MAX_BP) - Math.log(MIN_BP)));
const bpToLog = bp  => 100 * (Math.log(Math.max(MIN_BP, bp)) - Math.log(MIN_BP)) / (Math.log(MAX_BP) - Math.log(MIN_BP));

const LABEL_COLORS = {
  eco:             'text-emerald-400',
  'build-power':   'text-purple-400',
  'factory-bp':    'text-orange-400',
  storage:         'text-blue-400',
  'geo-transition':'text-red-400',
  dance:           'text-indigo-400',
  strategic:       'text-slate-500',
  infeasible:      'text-slate-700',
};

const TAG_STYLES = {
  yes:  'bg-emerald-500/20 border-emerald-500/50 text-emerald-300',
  no:   'bg-red-500/20 border-red-500/40 text-red-400 line-through',
  null: 'bg-slate-800/60 border-white/10 text-slate-500',
};

const labelUnit = (unit, env) => {
  if (unit.tags?.includes('dance')) return 'dance';
  const { metalIncome, energyIncome } = getIncomeStreams(unit, env);
  if (energyIncome > 0 || metalIncome > 0) return 'eco';
  if ((unit.bp ?? 0) > 0) return unit.tags?.includes('factory') ? 'factory-bp' : 'build-power';
  if ((unit.mStore ?? 0) > 0 || (unit.eStore ?? 0) > 0) return 'storage';
  if (unit.tags?.includes('georeq')) return 'geo-transition';
  return 'strategic';
};

// ─── Shareable link (URL hash) ────────────────────────────────────────────────

const HASH_SAVE_DELAY_MS = 300;

/** First-visit defaults overridden by whatever the page's hash carries (never throws). */
const initialState = () => {
  let fromHash = {};
  try { fromHash = decodeState(window.location.hash); } catch { /* bad hash: use defaults */ }
  return { ...defaultState(), ...fromHash };
};

/** Replace the hash in place: no history entry, no scroll, no hashchange event. */
const writeHash = (hash) => {
  try {
    const { pathname, search, hash: current } = window.location;
    if (current.replace(/^#/, '') === hash) return;
    window.history.replaceState(window.history.state, '', pathname + search + (hash ? '#' + hash : ''));
  } catch { /* history unavailable (sandboxed frame): sharing just won't persist */ }
};

// ─── Sub-components ───────────────────────────────────────────────────────────

const TagFilter = ({ tagFilters, onToggle }) => (
  <div className="p-3 bg-slate-800/40 rounded-xl border border-white/5">
    <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-2">Unit Filter</p>
    <div className="flex gap-1.5 overflow-x-auto p-1 lg:flex-wrap lg:overflow-visible" style={{ scrollbarWidth: 'none' }}>
      {Object.entries(TAGS).map(([tag, { label, desc }]) => {
        const state = tagFilters[tag] ?? null;
        const filterState = state === 'yes' ? 'Include matching units' : state === 'no' ? 'Exclude matching units' : 'Any unit';
        return (
          <button key={tag} title={desc} onClick={() => onToggle(tag)}
            aria-pressed={state !== null}
            aria-description={`${filterState}. ${desc}`}
            aria-label={label}
            className={`shrink-0 px-2 py-0.5 rounded-md border text-[9px] font-black uppercase tracking-wider transition-all duration-150 ${TAG_STYLES[state ?? 'null']}`}>
            {state === 'yes' && '✓ '}{state === 'no' && '✗ '}{label}
          </button>
        );
      })}
    </div>
  </div>
);

const ConstructionPicker = ({ activeKeys, wind, tidal, spotValue, bp, horizonSeconds, metalToEnergy, buildOrder, addToBuildOrder, setBuildOrder, cursorLabel, danceSeconds, tapeResetKey }) => {
  const stripRef = useRef(null);
  useEffect(() => { if (stripRef.current) stripRef.current.scrollLeft = 0; }, [tapeResetKey]);
  useEffect(() => {
    const strip = stripRef.current;
    strip.addEventListener('wheel', handleStripWheel, { passive: false });
    return () => strip.removeEventListener('wheel', handleStripWheel);
  }, []);
  const sorted = useMemo(() => {
    const env = { wind, tidal, spotValue };
    const vm = { metalToEnergy, horizonSeconds };
    return [...activeKeys].map(key => {
      const s = BAR_STATS[key];
      const isDance = s.tags?.includes('dance');
      const buildTime = isDance ? danceSeconds : s.l / Math.max(1, bp);
      const feasible = isDance || buildTime <= horizonSeconds;
      const label = feasible ? labelUnit(s, env) : 'infeasible';
      const payback = isDance ? Infinity : correctedSimpleROI(s, env, bp, vm);
      return { key, ...s, buildTime, feasible, label, payback, isDance };
    }).sort((a, b) => {
      if (a.isDance && !b.isDance) return 1;
      if (!a.isDance && b.isDance) return -1;
      return (isFinite(a.payback) ? a.payback : Infinity) - (isFinite(b.payback) ? b.payback : Infinity);
    });
  }, [activeKeys, wind, tidal, spotValue, bp, metalToEnergy, horizonSeconds, danceSeconds]);

  const shortName = name => name
    .replace(/^(?:Arm\.|Cor\.|Leg\.)\s*/, '')
    .replace(/^Adv\.\s*/, '+ ');

  return (
    <div className="shrink-0 border-b border-white/5 bg-slate-950 backdrop-blur">
      <div className="flex items-center justify-between px-4 pt-2 pb-0.5">
        <span className="text-[8px] font-black text-slate-600 uppercase tracking-widest flex items-center gap-1.5">
          <Zap size={8} className="text-yellow-700" />
          {cursorLabel
            ? <><span className="text-blue-400">@ {cursorLabel}</span><span className="text-slate-700"> · payback</span></>
            : 'Build Queue · Payback Sort'}
        </span>
        {buildOrder.length > 0 && (
          <button onClick={() => setBuildOrder([])}
            className="text-[8px] font-black uppercase tracking-widest text-slate-600 hover:text-red-400 flex items-center gap-1 transition-colors">
            <Trash2 size={8} /> Clear ({buildOrder.length})
          </button>
        )}
      </div>
      <div ref={stripRef} className="flex gap-1.5 overflow-x-auto pb-2 px-4 pt-1" style={{ scrollbarWidth: 'none' }}>
        {sorted.length === 0 ? (
          <p className="text-[9px] text-slate-700 py-2">No units match filters.</p>
        ) : sorted.map((item, i) => {
          const isTop = i === 0 && item.feasible && isFinite(item.payback);
          const labelColor = LABEL_COLORS[item.label] ?? 'text-slate-600';
          const paybackStr = !item.feasible ? '> horizon'
            : item.isDance ? danceSeconds + 's wait'
            : !isFinite(item.payback) ? '∞'
            : Math.round(item.payback) + 's';
          const paybackText = !item.feasible ? 'Payback beyond the horizon'
            : item.isDance ? `Wait ${durationText(danceSeconds)}`
            : !Number.isFinite(item.payback) ? 'No finite payback'
            : `Payback ${durationText(item.payback)}`;
          return (
            <button key={item.key}
              aria-label={`Queue ${item.name}, ${item.label}, ${paybackText}`}
              onClick={() => addToBuildOrder(item.key)}
              title={`${item.name} · ${item.label} · ${paybackStr} · click to queue`}
              className={`flex-shrink-0 w-[80px] rounded-lg px-2 py-1.5 border text-left transition-all hover:scale-105 active:scale-95
                ${isTop
                  ? 'border-emerald-500/50 bg-emerald-500/10 shadow-[0_0_10px_rgba(16,185,129,0.15)]'
                  : item.feasible
                    ? 'border-white/8 bg-slate-900/60 hover:border-white/20 hover:bg-slate-800/60'
                    : 'border-white/5 bg-slate-950/60 opacity-40 focus-visible:opacity-100'}`}>
              <div className="flex items-center gap-1 mb-0.5">
                <div className="w-1.5 h-1.5 rounded-full shrink-0 mt-px" style={{ backgroundColor: item.hex }} />
                <span className="text-[7px] font-black uppercase truncate leading-tight"
                  style={{ color: isTop ? item.hex : '#64748b' }}>
                  {shortName(item.name)}
                </span>
              </div>
              <span className={`text-[7px] font-bold uppercase tracking-wide block leading-tight ${labelColor}`}>
                {item.label}
              </span>
              <span className={`font-mono text-[9px] font-bold block ${isTop ? 'text-emerald-400' : item.feasible ? 'text-slate-500' : 'text-slate-700'}`}>
                {paybackStr}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

// ─── Navigator ────────────────────────────────────────────────────────────────

export default function Navigator() {
  // Defaults (src/manifold/urlState.js), overridden by a shared link's hash.
  const [init] = useState(initialState);

  // ── Game / environment state ──
  const [wind, setWind]           = useState(init.wind);
  const [bp, setBP]               = useState(init.bp);
  const [tidal, setTidal]         = useState(init.tidal);
  const [spotValue, setSpotValue] = useState(init.spotValue);
  const [mInc, setMInc]           = useState(init.mInc);
  const [eInc, setEInc]           = useState(init.eInc);
  const [mMax, setMMax]           = useState(init.mMax);
  const [eMax, setEMax]           = useState(init.eMax);
  const [mStart, setMStart]       = useState(init.mStart);
  const [eStart, setEStart]       = useState(init.eStart);

  // ── View / strategy state ──
  const [viewMode, setViewMode]           = useState(init.viewMode);
  const [roiFrame, setRoiFrame]           = useState(init.roiFrame);
  const [freeAxis3d, setFreeAxis3d]       = useState(init.freeAxis3d);
  const [sliceAxis, setSliceAxis]         = useState(init.sliceAxis);
  const [horizonSeconds, setHorizonSeconds] = useState(init.horizonSeconds);
  const [metalToEnergy, setMetalToEnergy] = useState(init.metalToEnergy);
  const [danceSeconds, setDanceSeconds]         = useState(init.danceSeconds);
  const [danceSecondsLive, setDanceSecondsLive] = useState(init.danceSeconds);
  const [tagFilters, setTagFilters]       = useState(init.tagFilters);

  const [showIntro, setShowIntro] = useState(() => !introDismissed());

  // ── Showcase scenario ──
  const [scenario, setScenario] = useState(init.scenario);

  // ── Build queue ──
  const nextBOId = useRef(0);
  const [buildOrder, setBuildOrder] = useState(() => init.buildOrder.map(step => ({ ...step, id: nextBOId.current++ })));

  const addMoveToBuildOrder = (move) =>
    setBuildOrder(prev => [...prev, { type: 'move', id: nextBOId.current++, ...move }]);
  const addToBuildOrder = (key) => {
    const extra = key === 'dance' ? { l: Math.round(danceSeconds * Math.max(1, Math.round(bp))) } : {};
    setBuildOrder(prev => [...prev, { key, id: nextBOId.current++, ...extra }]);
  };
  const removeFromBuildOrder = (idx) => setBuildOrder(prev => prev.filter((_, i) => i !== idx));
  const reorderBuildOrder    = (newOrder) => setBuildOrder(newOrder);

  // Bumped to send gameTime and both bottom strips back to the start of the tape.
  const [tapeResetKey, setTapeResetKey] = useState(0);
  const snapToStart = () => { setGameTime(0); setTapeResetKey(k => k + 1); };

  const loadPondTurtle = (next = { ...POND_DEFAULTS }) => {
    const eco = pondTurtleEconomy(next);
    setScenario(next);
    setBP(eco.bp); setMInc(eco.mInc); setEInc(eco.eInc); setTidal(eco.tidal);
    setMStart(eco.mStart); setEStart(eco.eStart); setMMax(eco.mMax); setEMax(eco.eMax);
    setDanceSeconds(0); setDanceSecondsLive(0);
    setBuildOrder(pondTurtleQueue(next).map(step => ({ ...step, id: nextBOId.current++ })));
    setShowIntro(false);
    setViewMode('waterfall');
    snapToStart();
  };

  const toggleTag = (tag) => setTagFilters(prev => ({ ...prev, [tag]: CYCLE[prev[tag] ?? 'null'] }));

  // ── Shareable link: mirror state into the URL hash (debounced replaceState) ──
  const shareHash = useMemo(() => encodeState({
    viewMode, roiFrame, sliceAxis, freeAxis3d, wind, tidal, spotValue, bp, mInc, eInc,
    mMax, eMax, mStart, eStart, horizonSeconds, metalToEnergy, danceSeconds, tagFilters, scenario, buildOrder,
  }), [viewMode, roiFrame, sliceAxis, freeAxis3d, wind, tidal, spotValue, bp, mInc, eInc,
       mMax, eMax, mStart, eStart, horizonSeconds, metalToEnergy, danceSeconds, tagFilters, scenario, buildOrder]);
  const hashTimer = useRef(null);
  // Reset clears the hash; this holds the post-Reset hash so it is not written straight back.
  const hashClearedFor = useRef(null);
  useEffect(() => {
    if (shareHash === hashClearedFor.current) return;
    hashClearedFor.current = null;
    clearTimeout(hashTimer.current);
    hashTimer.current = setTimeout(() => writeHash(shareHash), HASH_SAVE_DELAY_MS);
    return () => clearTimeout(hashTimer.current);
  }, [shareHash]);
  // A link pasted into this tab only changes the hash: reload so it is read like a fresh visit.
  useEffect(() => {
    const onHashChange = () => window.location.reload();
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const [copyStatus, setCopyStatus] = useState('');
  const copyTimer = useRef(null);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  const copyLink = async () => {
    clearTimeout(hashTimer.current);
    clearTimeout(copyTimer.current);
    writeHash(shareHash);
    setCopyStatus(''); // empty first so a repeat copy is announced again
    let message = 'Link copied';
    try {
      await navigator.clipboard.writeText(window.location.href);
    } catch {
      message = 'Copy failed: copy the address bar';
    }
    copyTimer.current = setTimeout(() => {
      setCopyStatus(message);
      copyTimer.current = setTimeout(() => setCopyStatus(''), 2500);
    }, 50);
  };

  const resetAll = () => {
    const d = defaultState();
    setScenario(null);
    setWind(d.wind); setTidal(d.tidal); setSpotValue(d.spotValue); setBP(d.bp);
    setRoiFrame(d.roiFrame); setFreeAxis3d(d.freeAxis3d); setSliceAxis(d.sliceAxis);
    setTagFilters({ ...RESET_FILTERS });
    snapToStart();
    setBuildOrder([]);
    setMInc(d.mInc); setEInc(d.eInc); setMMax(d.mMax); setEMax(d.eMax); setMStart(d.mStart); setEStart(d.eStart);
    setHorizonSeconds(d.horizonSeconds); setMetalToEnergy(d.metalToEnergy);
    setDanceSeconds(d.danceSeconds); setDanceSecondsLive(d.danceSeconds);
    // Reset leaves the view alone, so the post-Reset hash is the defaults + Reset filters + view.
    clearTimeout(hashTimer.current);
    hashClearedFor.current = encodeState({ ...d, viewMode, tagFilters: RESET_FILTERS });
    writeHash('');
  };

  // ── Active unit set ──
  const activeKeys = useMemo(() =>
    new Set(Object.keys(BAR_STATS).filter(k => passesFilter(BAR_STATS[k], tagFilters))),
    [tagFilters]
  );

  // ── Simulation ──
  const simulation = useMemo(() => {
    if (buildOrder.length === 0) return null;
    const initialState = {
      buildPower: bp, metalIncome: mInc, energyIncome: eInc,
      metalStored: Math.min(mStart, mMax), energyStored: Math.min(eStart, eMax),
      metalStorage: mMax, energyStorage: eMax,
    };
    const queue = resolveQueue(buildOrder);
    if (danceSeconds > 0) {
      queue.push({ key: 'dance', ...BAR_STATS.dance, l: Math.round(danceSeconds * Math.max(1, bp)) });
    }
    const sim = simulateBuildQueue(initialState, queue, { wind, tidal, spotValue, ...(scenario ? POND_ENV : {}) }, { horizonSeconds: 1800, timeStep: 1 });
    const lastCompletion = sim.completed.length > 0 ? sim.completed[sim.completed.length - 1].completedAt : 0;
    return {
      points: sim.timeline.filter(t => t.event !== 'coast').map(t => ({
        time: parseFloat(t.atTime.toFixed(1)),
        metal: parseFloat(t.metalStored.toFixed(1)),
        energy: parseFloat(t.energyStored.toFixed(1)),
      })),
      hadStall: sim.hadStall,
      metalStallSeconds: sim.metalStallSeconds,
      energyStallSeconds: sim.energyStallSeconds,
      events: sim.events,
      totalTime: Math.ceil(lastCompletion),
      econSnapshots: sim.econSnapshots.map(s => ({
        atTime: s.atTime, bp: s.buildPower, mInc: s.metalIncome, eInc: s.energyIncome, key: s.unitKey ?? null,
      })),
      finalBP:  sim.finalState.buildPower,
      finalMMax: sim.finalState.metalStorage,
      finalEMax: sim.finalState.energyStorage,
      finalM:   sim.finalState.metalStored,
      finalE:   sim.finalState.energyStored,
      finalPM:  sim.finalState.metalIncome,
      finalPE:  sim.finalState.energyIncome,
    };
  }, [buildOrder, wind, tidal, bp, spotValue, mInc, eInc, mMax, eMax, mStart, eStart, danceSeconds, scenario]);

  // ── Live economy (end of queue, or initial conditions if no queue) ──
  const liveBP      = simulation?.finalBP  ?? bp;
  const liveMInc    = simulation?.finalPM  ?? mInc;
  const liveEInc    = simulation?.finalPE  ?? eInc;
  const liveMMax    = simulation?.finalMMax ?? mMax;
  const liveEMax    = simulation?.finalEMax ?? eMax;
  const liveMStored = simulation?.finalM   ?? Math.min(mStart, mMax);
  const liveEStored = simulation?.finalE   ?? Math.min(eStart, eMax);

  const valueModel = useMemo(() => ({ metalToEnergy, horizonSeconds }), [metalToEnergy, horizonSeconds]);

  const evalState = useMemo(() => ({
    buildPower: liveBP, metalIncome: liveMInc, energyIncome: liveEInc,
    metalStored: liveMStored, energyStored: liveEStored,
    metalStorage: liveMMax, energyStorage: liveEMax,
  }), [liveBP, liveMInc, liveEInc, liveMStored, liveEStored, liveMMax, liveEMax]);

  // ── Cursor hook ──
  const {
    cursorState, setCursorState,
    gameTime, setGameTime,
    effectiveSliceAxis,
    pickerBP, pickerWind, pickerTidal, pickerSpot, pickerMInc, pickerEInc,
    cursorLabel,
  } = useCursor({
    simulation, sliceAxis, buildOrder,
    liveState: { bp: liveBP, mInc: liveMInc, eInc: liveEInc, wind, tidal, spotValue },
    axesByKey: BAR_AXES,
  });

  // Reset cursor also when switching view modes.
  useEffect(() => { setCursorState(null); snapToStart(); }, [viewMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Stored resources at cursor/gameTime position ──
  const simStoredAt = useMemo(() => {
    if (!simulation || simulation.points.length === 0) return null;
    let m = simulation.points[0].metal;
    let e = simulation.points[0].energy;
    for (const pt of simulation.points) {
      if (pt.time <= gameTime) { m = pt.metal; e = pt.energy; }
      else break;
    }
    return { m, e };
  }, [simulation, gameTime]);

  const hasStoredCursor = Boolean(simStoredAt) && (
    cursorState?.axis === 'time' || cursorState?.axis === 'queue' ||
    (effectiveSliceAxis === 'time' && gameTime > 0)
  );
  const pickerMStored = hasStoredCursor ? simStoredAt.m : Math.min(mStart, mMax);
  const pickerEStored = hasStoredCursor ? simStoredAt.e : Math.min(eStart, eMax);

  // ── Commit queue end-state as new initial conditions ──
  const applyToManifold = () => {
    if (!simulation) return;
    setBP(simulation.finalBP);
    setMInc(parseFloat(simulation.finalPM.toFixed(2)));
    setEInc(parseFloat(simulation.finalPE.toFixed(1)));
    setMMax(simulation.finalMMax);
    setEMax(simulation.finalEMax);
    setMStart(Math.round(simulation.finalM));
    setEStart(Math.round(simulation.finalE));
    setBuildOrder([]);
    setRoiFrame('economy');
    setViewMode('2d');
    setSliceAxis('bp');
  };

  // ── Snap gameTime to queue end whenever a building is added/removed or dance changes ──
  // Skipped when the same render also asked for a snap to the start (showcase load, Reset).
  // A queue loaded from a shared link starts at the tape start, like a showcase load.
  const seenResetKey = useRef(init.buildOrder.length > 0 ? -1 : 0);
  useEffect(() => {
    const startRequested = seenResetKey.current !== tapeResetKey;
    seenResetKey.current = tapeResetKey;
    if (simulation && !startRequested) setGameTime(simulation.totalTime);
  }, [buildOrder.length, danceSeconds]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Trailing dance chip shown in PathChart (not part of buildOrder) ──
  const trailingDanceStep = danceSeconds > 0 && buildOrder.length > 0
    ? { key: 'dance', id: '__trailing__', l: Math.round(danceSeconds * Math.max(1, bp)) }
    : null;

  // ── Sidebar stats (follows cursor) ──
  const currentStats = useMemo(() => {
    const env = { wind: pickerWind, tidal: pickerTidal, spotValue: pickerSpot };
    return [...activeKeys].map(key => {
      const s = BAR_STATS[key];
      const roi = computeROI(s, pickerWind, pickerTidal, pickerSpot, pickerBP, roiFrame, pickerMInc, pickerEInc);
      const label = labelUnit(s, env);
      return { key, ...s, roi, label };
    }).sort((a, b) => (isFinite(a.roi) ? a.roi : Infinity) - (isFinite(b.roi) ? b.roi : Infinity));
  }, [activeKeys, pickerWind, pickerTidal, pickerSpot, pickerBP, roiFrame, pickerMInc, pickerEInc]);

  // ── Full evaluations (expensive, only on Analysis tab) ──
  const evaluations = useMemo(() => {
    if (viewMode !== 'table') return [];
    return evaluateCandidates(BAR_STATS, [...activeKeys], evalState, { wind, tidal, spotValue }, valueModel, 'netHorizonEV');
  }, [viewMode, activeKeys, evalState, wind, tidal, spotValue, valueModel]);

  const markers = [
    { label: 'T1 Bot', val: 80 }, { label: 'Commander', val: 300 },
    { label: '4 Nanos', val: 800 }, { label: 'T2 Trans', val: 3000 },
    { label: 'Peak Ind.', val: 20000 },
  ];

  const header = (
    <div className="flex items-center justify-between gap-2">
      <div>
        <h1 className="text-lg font-black italic tracking-tighter bg-gradient-to-br from-white to-slate-500 bg-clip-text text-transparent uppercase">
          ROI Manifold
        </h1>
        <p className="text-[8px] text-slate-600 uppercase tracking-widest font-bold">Industrial Analysis v8.0</p>
      </div>
      <div className="flex gap-1.5 items-center">
        <span role="status" className="text-[8px] font-bold uppercase tracking-widest text-emerald-400">{copyStatus}</span>
        <button onClick={() => setShowIntro(true)} aria-label="About this tool"
          className="text-[8px] font-black uppercase tracking-widest text-slate-500 hover:text-slate-300 border border-white/10 px-2 py-1 rounded-lg transition-colors flex items-center gap-1">
          <Info size={9} /> About
        </button>
        <button onClick={copyLink} title="Copy a link to this exact view, sliders, filters and build queue"
          className="text-[8px] font-black uppercase tracking-widest text-slate-500 hover:text-slate-300 border border-white/10 px-2 py-1 rounded-lg transition-colors flex items-center gap-1">
          <Link2 size={9} /> Copy link
        </button>
        <button onClick={resetAll}
          className="text-[8px] font-black uppercase tracking-widest text-slate-500 hover:text-slate-300 border border-white/10 px-2 py-1 rounded-lg transition-colors">
          Reset
        </button>
      </div>
    </div>
  );

  // ── Render ────────────────────────────────────────────────────────────────
  // Desktop: fixed-height two-pane layout. Mobile: chart viewport first at
  // screen height, controls stacked below in normal page scroll.
  return (
    <div className="flex flex-col min-h-screen bg-black text-slate-100 font-sans">
      {showIntro && <IntroPanel onClose={() => setShowIntro(false)} onLoadPreset={() => loadPondTurtle()} />}
      <div className="flex flex-col lg:flex-row lg:h-screen lg:overflow-hidden">

        {/* ── Sidebar ── */}
        <div className="order-2 lg:order-none w-full lg:w-80 shrink-0 bg-slate-900 border-t lg:border-t-0 lg:border-r border-white/10 px-4 py-4 flex flex-col gap-3 lg:overflow-y-auto z-20 shadow-2xl">

          <div className="hidden lg:block">{header}</div>

          <ScenarioPanel scenario={scenario} simulation={simulation} onLoad={loadPondTurtle} onChange={loadPondTurtle} />

          {/* View Selection */}
          <div className="p-3 bg-slate-800/40 rounded-xl border border-white/5">
            <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-2">View Selection</p>
            <div className="bg-slate-900/60 border border-white/5 p-1 rounded-lg flex flex-wrap gap-1">
              {[
                { id: '2d',        icon: <Activity size={12} />,   label: '2D Slice' },
                { id: 'waterfall', icon: <GitCommit size={12} />,  label: 'Waterfall' },
                { id: '3d',        icon: <Move size={12} />,       label: '3D Manifold' },
                { id: 'map',       icon: <MapIcon size={12} />,    label: 'Map' },
                { id: 'table',     icon: <LayoutList size={12} />, label: 'Analysis' },
              ].map(({ id, icon, label }) => (
                <button key={id} onClick={() => setViewMode(id)} aria-pressed={viewMode === id}
                  className={`flex-1 min-w-[30%] flex items-center justify-center gap-1.5 py-1.5 rounded-md transition-all text-[9px] font-black uppercase tracking-wider
                    ${viewMode === id ? 'bg-white/10 text-white' : 'text-slate-500 hover:text-slate-300'}`}>
                  {icon}<span>{label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* ROI Frame + Axis */}
          <div className="p-3 bg-slate-800/40 rounded-xl border border-white/5 space-y-3">
            <div>
              <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1.5">ROI Frame</p>
              <div className="grid grid-cols-4 gap-1">
                {[
                  { id: 'unified', label: 'Infinite' }, { id: 'energy', label: 'E∞' },
                  { id: 'metal',   label: 'M∞' },       { id: 'economy', label: 'Economy' },
                ].map(({ id, label }) => (
                  <button key={id} onClick={() => setRoiFrame(id)} aria-pressed={roiFrame === id}
                    className={`py-1 rounded-md text-[9px] font-black uppercase tracking-wider border transition-all
                      ${roiFrame === id ? 'bg-white/10 border-white/20 text-white' : 'border-white/5 text-slate-500 hover:text-slate-300'}`}
                  >{label}</button>
                ))}
              </div>
            </div>
            <div>
              <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest mb-1.5">
                {viewMode === '3d' ? '3D Free Axis' : viewMode === '2d' ? '2D X Axis' : 'Axis'}
              </p>
              <div className="flex flex-wrap gap-1">
                {(viewMode === '3d'
                  ? [
                      { id: 'wind', l: 'Wind' }, { id: 'tidal', l: 'Tidal' }, { id: 'spot', l: 'Spot' },
                      { id: 'mInc', l: 'M/s' },  { id: 'eInc', l: 'E/s' },
                      ...(simulation ? [{ id: 'time', l: 'Time' }] : []),
                    ]
                  : [
                      { id: 'bp',   l: 'BP' },  { id: 'wind',  l: 'Wind' }, { id: 'tidal', l: 'Tidal' },
                      { id: 'spot', l: 'Spot' }, { id: 'mInc',  l: 'M/s' }, { id: 'eInc',  l: 'E/s' },
                      { id: 'time', l: 'Time' }, { id: 'horizon', l: '⌚' },
                      ...(buildOrder.length > 0 ? [{ id: 'queue', l: 'Queue' }] : []),
                    ]
                ).map(({ id, l }) => {
                  const cur = viewMode === '3d' ? freeAxis3d : effectiveSliceAxis;
                  const set = viewMode === '3d' ? setFreeAxis3d : setSliceAxis;
                  return (
                    <button key={id} onClick={() => set(id)} aria-pressed={cur === id}
                      aria-label={id === 'horizon' ? 'Horizon' : undefined}
                      title={id === 'queue' ? 'ROI trajectory along your planned build order' : undefined}
                      className={`flex-1 py-1 rounded-md text-[9px] font-black uppercase tracking-wider border transition-all
                        ${cur === id
                          ? id === 'queue'
                            ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                            : 'bg-blue-500/20 border-blue-500/40 text-blue-300'
                          : 'border-white/5 text-slate-500 hover:text-slate-300'}`}
                    >{l}</button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Current Economy */}
          {simulation && (
            <div className="p-3 bg-emerald-950/40 rounded-xl border border-emerald-500/20 space-y-2">
              <p className="text-[9px] font-black text-emerald-700 uppercase tracking-widest">Current Economy</p>
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { label: 'BP',  val: Math.round(liveBP),                                                color: 'text-purple-400' },
                  { label: 'M/s', val: liveMInc >= 10 ? Math.round(liveMInc) : liveMInc.toFixed(1),      color: 'text-amber-400' },
                  { label: 'E/s', val: liveEInc >= 1000 ? (liveEInc/1000).toFixed(1)+'k' : Math.round(liveEInc), color: 'text-yellow-400' },
                ].map(({ label, val, color }) => (
                  <div key={label} className="bg-slate-900/60 rounded-lg p-1.5 text-center">
                    <p className="text-[7px] text-slate-600 uppercase tracking-widest">{label}</p>
                    <p className={`font-mono text-[11px] font-bold ${color}`}>{val}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Strategy Parameters */}
          <div className="p-3 bg-slate-800/40 rounded-xl border border-white/5 space-y-3">
            <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest">Strategy Parameters</p>
            <div>
              <div className="flex justify-between items-center mb-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Horizon</span>
                <span className="font-mono text-[11px] text-white">{horizonSeconds >= 60 ? (horizonSeconds/60).toFixed(0)+'m' : horizonSeconds+'s'}</span>
              </div>
              <input type="range" min="0" max="100" step="1" value={horizonToLog(horizonSeconds)}
                {...sliderA11y('horizon', horizonSeconds)}
                onChange={e => setHorizonSeconds(logToHorizon(Number(e.target.value)))}
                className="w-full h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-blue-500" />
            </div>
            <div>
              <div className="flex justify-between items-center mb-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">M→E Rate</span>
                <span className="font-mono text-[11px] text-white">{metalToEnergy} E/M</span>
              </div>
              <div className="relative h-5 flex items-center mb-4">
                <input type="range" min="10" max="200" step="5" value={metalToEnergy} {...sliderA11y('metalToEnergy', metalToEnergy)}
                  onChange={e => setMetalToEnergy(Number(e.target.value))}
                  className="w-full h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-blue-500 relative z-10" />
                {[{val:58,l:'T2 Makr'},{val:70,l:'T1 Makr'}].map(m => (
                  <div key={m.val} className="absolute top-0 bottom-0 pointer-events-none" style={{ left: `${(m.val-10)/190*100}%` }}>
                    <div className="w-px h-full bg-white/20" />
                    <span className="absolute -bottom-4 left-0 -translate-x-1/2 text-[5px] text-slate-600 whitespace-nowrap">{m.l}</span>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <div className="flex justify-between items-center mb-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-400">Dance</span>
                <span className="font-mono text-[11px] text-white">{danceSecondsLive === 0 ? 'off' : danceSecondsLive >= 60 ? (danceSecondsLive/60).toFixed(1)+'m' : danceSecondsLive+'s'}</span>
              </div>
              <input type="range" min="0" max="600" step="5" value={danceSecondsLive} {...sliderA11y('dance', danceSecondsLive)}
                onChange={e => setDanceSecondsLive(Number(e.target.value))}
                onMouseUp={e => setDanceSeconds(Number(e.target.value))}
                onTouchEnd={e => setDanceSeconds(Number(e.currentTarget.value))}
                onKeyUp={e => setDanceSeconds(Number(e.currentTarget.value))}
                className="w-full h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-indigo-500" />
            </div>
          </div>

          {/* Map Conditions */}
          <div className="p-3 bg-slate-800/40 rounded-xl border border-white/5 space-y-3">
            <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest">Map Conditions</p>
            {[
              { sliderKey: 'wind', label: 'Wind',       icon: <Wind size={11}/>,    val: wind,      pickerVal: pickerWind,  set: setWind,      min:0, max:20, step:1,   fmt: v => v+' m/s',            color:'text-emerald-400', accent:'accent-emerald-500',
                marks: [{val:0,l:'no wind'},{val:9,l:'Mariposa'},{val:10,l:'Isthmus'}] },
              { sliderKey: 'tidal', label: 'Tidal',      icon: <Waves size={11}/>,   val: tidal,     pickerVal: pickerTidal, set: setTidal,     min:0, max:30, step:1,   fmt: v => v+' m/s',            color:'text-cyan-400',    accent:'accent-cyan-500',
                marks: [{val:15,l:'Mariposa'},{val:20,l:'20'},{val:21,l:'Isthmus'}] },
              { sliderKey: 'spot', label: 'Metal Spot', icon: <Pickaxe size={11}/>, val: spotValue, pickerVal: pickerSpot,  set: setSpotValue, min:0, max:10, step:0.1, fmt: v => v.toFixed(1)+' M/s', color:'text-amber-400',   accent:'accent-amber-500',
                marks: [{val:1.0,l:'1.0'},{val:1.8,l:'1.8'},{val:2.0,l:'2.0'},{val:10,l:'10.0'}] },
            ].map(({ sliderKey, label, icon, val, pickerVal, set, min, max, step, fmt, color, accent, marks }) => {
              const isCursor = Math.abs(pickerVal - val) > 0.01;
              const initPct  = ((val - min) / (max - min)) * 100;
              return (
                <div key={label}>
                  <div className="flex justify-between items-center mb-1.5">
                    <div className={`flex items-center gap-1.5 ${color}`}>{icon}<span className="text-[10px] font-bold uppercase tracking-wider">{label}</span></div>
                    <span className={`font-mono text-[11px] ${isCursor ? 'text-blue-300' : 'text-white'}`}>{fmt(pickerVal)}</span>
                  </div>
                  <div className="relative h-5 flex items-center mb-4">
                    <input type="range" min={min} max={max} step={step} value={pickerVal} {...sliderA11y(sliderKey, pickerVal)}
                      onChange={e => { set(Number(e.target.value)); setCursorState(null); }}
                      className={`w-full h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer ${accent} relative z-10`} />
                    <div className="absolute inset-y-0 pointer-events-none" style={{ left: `${initPct}%` }}>
                      <div className={`w-px h-full transition-colors ${isCursor ? 'bg-white/50' : 'bg-white/20'}`} />
                    </div>
                    {marks.map(m => {
                      const pct = ((m.val - min) / (max - min)) * 100;
                      return (
                        <div key={m.val} className="absolute top-0 bottom-0 pointer-events-none" style={{ left: `${pct}%` }}>
                          <div className="w-px h-full bg-white/12" />
                          <span className="absolute -bottom-4 left-0 -translate-x-1/2 text-[5px] text-slate-600 whitespace-nowrap">{m.l}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Player Economy */}
          <div className="p-3 bg-slate-800/40 rounded-xl border border-white/5 space-y-3">
            <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest">Player Economy</p>
            <div>
              <div className="flex justify-between items-center mb-1.5 text-purple-400">
                <div className="flex items-center gap-1.5"><Hammer size={11}/><span className="text-[10px] font-bold uppercase tracking-wider">Build Power</span></div>
                <span className={`font-mono text-[11px] ${cursorState?.axis === 'bp' ? 'text-blue-300' : 'text-white'}`}>{Math.round(pickerBP)} BP</span>
              </div>
              <div className="relative h-5 flex items-center mb-5 mt-2">
                <input type="range" min="0" max="100" step="0.1"
                  value={bpToLog(pickerBP)} {...sliderA11y('bp', pickerBP)}
                  onChange={e => { setBP(logToBp(Number(e.target.value))); setCursorState(null); }}
                  className="w-full h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-purple-500 z-10 relative" />
                {markers.map(m => (
                  <div key={m.label} className="absolute top-0 bottom-0 pointer-events-none" style={{ left: `${bpToLog(m.val)}%` }}>
                    <div className="w-px h-full bg-white/20" />
                    <span className="absolute -bottom-4 left-0 -translate-x-1/2 text-[6px] text-slate-600 font-bold whitespace-nowrap">{m.label}</span>
                  </div>
                ))}
                <div className="absolute inset-y-0 pointer-events-none" style={{ left: `${bpToLog(bp)}%` }}>
                  <div className={`w-0.5 h-full transition-colors ${cursorState?.axis === 'bp' ? 'bg-purple-400/80' : 'bg-purple-500/30'}`} />
                </div>
              </div>
            </div>
            <div>
              <div className="flex justify-between items-center mb-1.5">
                <div className="flex items-center gap-1.5 text-amber-400"><Pickaxe size={11}/><span className="text-[10px] font-bold uppercase tracking-wider">M-Income</span></div>
                <span className={`font-mono text-[11px] ${cursorState?.axis === 'mInc' ? 'text-blue-300' : 'text-white'}`}>{pickerMInc <= 0 ? '0' : pickerMInc >= 10 ? Math.round(pickerMInc) : pickerMInc.toFixed(1)} M/s</span>
              </div>
              <div className="relative h-5 flex items-center">
                <input type="range" min="0" max="100" step="0.5" value={mIncToLog(pickerMInc)} {...sliderA11y('mInc', pickerMInc)}
                  onChange={e => { setMInc(logToMInc(Number(e.target.value))); setCursorState(null); }}
                  className="w-full h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-amber-500 relative z-10" />
                <div className="absolute inset-y-0 pointer-events-none" style={{ left: `${mIncToLog(mInc)}%` }}>
                  <div className={`w-px h-full transition-colors ${cursorState?.axis === 'mInc' ? 'bg-amber-400/70' : 'bg-amber-500/30'}`} />
                </div>
              </div>
            </div>
            <div>
              <div className="flex justify-between items-center mb-1.5">
                <div className="flex items-center gap-1.5 text-yellow-400"><Zap size={11}/><span className="text-[10px] font-bold uppercase tracking-wider">E-Income</span></div>
                <span className={`font-mono text-[11px] ${cursorState?.axis === 'eInc' ? 'text-blue-300' : 'text-white'}`}>{pickerEInc <= 0 ? '0' : pickerEInc >= 1000 ? (pickerEInc/1000).toFixed(1)+'k' : Math.round(pickerEInc)} E/s</span>
              </div>
              <div className="relative h-5 flex items-center mb-4">
                <input type="range" min="0" max="100" step="0.5" value={eIncToLog(pickerEInc)} {...sliderA11y('eInc', pickerEInc)}
                  onChange={e => { setEInc(logToEInc(Number(e.target.value))); setCursorState(null); }}
                  className="w-full h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-yellow-500 relative z-10" />
                <div className="absolute inset-y-0 pointer-events-none" style={{ left: `${eIncToLog(eInc)}%` }}>
                  <div className={`w-px h-full transition-colors ${cursorState?.axis === 'eInc' ? 'bg-yellow-400/70' : 'bg-yellow-500/25'}`} />
                </div>
                {[
                  {val:25,   l:'cmd'},
                  {val:85,   l:'+3sol'},
                  {val:149,  l:'+8wind'},
                  {val:445,  l:'4advsol'},
                  {val:750,  l:'fus'},
                  {val:3000, l:'afus'},
                  {val:3750, l:'5fus'},
                  {val:12000,l:'4afus'},
                ].map(m => (
                  <div key={m.val} className="absolute top-0 bottom-0 pointer-events-none" style={{ left: `${eIncToLog(m.val)}%` }}>
                    <div className="w-px h-full bg-yellow-400/15" />
                    <span className="absolute -bottom-4 left-0 -translate-x-1/2 text-[5px] text-slate-600 whitespace-nowrap">{m.l}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Starting Resources */}
          <div className="p-3 bg-slate-800/40 rounded-xl border border-white/5 space-y-3">
            <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest">Starting Resources</p>
            <div className="space-y-1.5">
              <div className="flex justify-between items-center">
                <div className="flex items-center gap-1.5 text-amber-300"><Pickaxe size={10}/><span className="text-[9px] font-bold uppercase tracking-wider">Metal</span></div>
                <span className={`font-mono text-[10px] ${hasStoredCursor ? 'text-blue-300' : 'text-white'}`}>
                  {pickerMStored >= 1000 ? (pickerMStored/1000).toFixed(1)+'k' : Math.round(pickerMStored)} / {mMax >= 1000 ? (mMax/1000).toFixed(1)+'k' : mMax} M
                </span>
              </div>
              <div className="flex gap-1.5 items-center">
                <span className="text-[7px] text-slate-600 uppercase w-6 shrink-0">cap</span>
                <input type="range" min="0" max="100" step="0.5" value={mStoreToLog(mMax)} {...sliderA11y('mMax', mMax)}
                  onChange={e => { const v = Math.round(logToMStore(Number(e.target.value))); setMMax(v); setMStart(s => Math.min(s, v)); }}
                  className="flex-1 h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-amber-400" />
              </div>
              <div className="flex gap-1.5 items-center">
                <span className="text-[7px] text-slate-600 uppercase w-6 shrink-0">fill</span>
                <div className="flex-1 relative h-5 flex items-center mb-4">
                  <input type="range" min="0" max="100" step="0.5" value={mStoreToLog(Math.max(0, pickerMStored))} {...sliderA11y('mStart', Math.max(0, pickerMStored))}
                    onChange={e => { setMStart(Math.min(Math.round(logToMStore(Number(e.target.value))), mMax)); setCursorState(null); }}
                    className="w-full h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-amber-300 relative z-10" />
                  <div className="absolute inset-y-0 pointer-events-none" style={{ left: `${mStoreToLog(Math.min(mStart, mMax))}%` }}>
                    <div className={`w-px h-full transition-colors ${hasStoredCursor ? 'bg-amber-300/60' : 'bg-amber-300/25'}`} />
                  </div>
                  {[{val:1000,l:'start'},{val:2800,l:'3×Moho'},{val:4000,l:'+T1 stor'}].map(m => (
                    <div key={m.val} className="absolute top-0 bottom-0 pointer-events-none" style={{ left: `${mStoreToLog(m.val)}%` }}>
                      <div className="w-px h-full bg-amber-300/15" />
                      <span className="absolute -bottom-4 left-0 -translate-x-1/2 text-[5px] text-slate-600 whitespace-nowrap">{m.l}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="space-y-1.5">
              <div className="flex justify-between items-center">
                <div className="flex items-center gap-1.5 text-yellow-300"><Zap size={10}/><span className="text-[9px] font-bold uppercase tracking-wider">Energy</span></div>
                <span className={`font-mono text-[10px] ${hasStoredCursor ? 'text-blue-300' : 'text-white'}`}>
                  {pickerEStored >= 1000 ? (pickerEStored/1000).toFixed(1)+'k' : Math.round(pickerEStored)} / {eMax >= 1000 ? (eMax/1000).toFixed(1)+'k' : eMax} E
                </span>
              </div>
              <div className="flex gap-1.5 items-center">
                <span className="text-[7px] text-slate-600 uppercase w-6 shrink-0">cap</span>
                <input type="range" min="0" max="100" step="0.5" value={eStoreToLog(eMax)} {...sliderA11y('eMax', eMax)}
                  onChange={e => { const v = Math.round(logToEStore(Number(e.target.value))); setEMax(v); setEStart(s => Math.min(s, v)); }}
                  className="flex-1 h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-yellow-400" />
              </div>
              <div className="flex gap-1.5 items-center">
                <span className="text-[7px] text-slate-600 uppercase w-6 shrink-0">fill</span>
                <div className="flex-1 relative h-5 flex items-center">
                  <input type="range" min="0" max="100" step="0.5" value={eStoreToLog(Math.max(0, pickerEStored))} {...sliderA11y('eStart', Math.max(0, pickerEStored))}
                    onChange={e => { setEStart(Math.min(Math.round(logToEStore(Number(e.target.value))), eMax)); setCursorState(null); }}
                    className="w-full h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-yellow-300 relative z-10" />
                  <div className="absolute inset-y-0 pointer-events-none" style={{ left: `${eStoreToLog(Math.min(eStart, eMax))}%` }}>
                    <div className={`w-px h-full transition-colors ${hasStoredCursor ? 'bg-yellow-300/60' : 'bg-yellow-300/25'}`} />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Dance · Timeline */}
          <div className={`p-3 rounded-xl border space-y-2 transition-colors ${simulation ? 'bg-indigo-950/30 border-indigo-500/20' : 'bg-slate-800/20 border-white/5'}`}>
            <p className={`text-[9px] font-black uppercase tracking-widest ${simulation ? 'text-indigo-700' : 'text-slate-700'}`}>Dance</p>
            <div>
              <div className="flex justify-between items-center mb-1">
                <span className={`text-[10px] font-bold uppercase tracking-wider ${simulation ? 'text-indigo-400' : 'text-slate-600'}`}>Queue time</span>
                <span className={`font-mono text-[11px] transition-colors ${!simulation ? 'text-slate-700' : (cursorState?.axis === 'time' || cursorState?.axis === 'queue') ? 'text-blue-300' : 'text-white'}`}>
                  {simulation ? `${Math.round(gameTime)}s / ${simulation.totalTime}s` : 'no queue'}
                </span>
              </div>
              <div className="relative h-5 flex items-center mb-1">
                <input type="range" min="0" max={simulation?.totalTime ?? 100} step="1"
                  value={simulation ? Math.min(gameTime, simulation.totalTime) : 0}
                  {...sliderA11y('gameTime', simulation ? Math.min(gameTime, simulation.totalTime) : null)}
                  disabled={!simulation}
                  onChange={e => setGameTime(Number(e.target.value))}
                  className={`w-full h-1 rounded-lg appearance-none relative z-10 ${simulation ? 'bg-slate-700 cursor-pointer accent-indigo-500' : 'bg-slate-800 cursor-not-allowed opacity-30'}`} />
                {simulation?.econSnapshots.map((snap, i) => {
                  if (!snap.atTime || snap.atTime <= 0) return null;
                  const pct = (snap.atTime / simulation.totalTime) * 100;
                  return (
                    <div key={i} className="absolute inset-y-0 pointer-events-none" style={{ left: `${pct}%` }}>
                      <div className="w-px h-full bg-indigo-400/35" />
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Payback Velocity */}
          <div className="p-3 bg-slate-800/40 rounded-xl border border-white/5 space-y-1.5">
            <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest flex items-center gap-1.5">
              <Zap size={9} className="text-yellow-700" /> Payback Velocity
            </p>
            {currentStats.length === 0 ? (
              <p className="text-[10px] text-slate-700">No units match filters.</p>
            ) : currentStats.map((item, i) => {
              const finite = isFinite(item.roi);
              const isTop = i === 0 && finite;
              return (
                <div key={item.key}
                  className={`flex items-center gap-2 rounded-lg border transition-all
                    ${isTop ? 'bg-white/5 border-emerald-500/30 shadow-[0_0_10px_rgba(16,185,129,0.06)]' : 'border-white/5 opacity-60'}`}>
                  <div className="flex-1 flex items-center gap-1.5 min-w-0 px-2 py-1.5">
                    <div className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: item.hex }} />
                    <div className="min-w-0 flex-1">
                      <span className={`text-[10px] font-bold truncate block leading-tight ${isTop ? 'text-white' : 'text-slate-500'}`}>{item.name}</span>
                      <span className={`text-[7px] font-bold uppercase tracking-wide ${LABEL_COLORS[item.label] ?? 'text-slate-600'}`}>{item.label}</span>
                    </div>
                  </div>
                  <span className={`font-mono text-[10px] shrink-0 pr-2 ${finite ? (isTop ? 'text-emerald-400' : 'text-slate-500') : 'text-slate-700'}`}>
                    {finite ? Math.round(item.roi)+'s' : '∞'}
                  </span>
                </div>
              );
            })}
          </div>

        </div>

        {/* ── Viewport ── */}
        <div className="order-1 lg:order-none flex-none lg:flex-1 min-w-0 flex flex-col overflow-hidden h-[100svh] min-h-[600px] lg:h-auto lg:min-h-0">

          <div className="lg:hidden shrink-0 px-4 pt-3 bg-slate-950">{header}</div>

          <div className="shrink-0 px-4 pt-3 pb-2 bg-slate-950/90 border-b border-white/5 backdrop-blur">
            <TagFilter tagFilters={tagFilters} onToggle={toggleTag} />
          </div>

          <ConstructionPicker
            activeKeys={activeKeys} wind={pickerWind} tidal={pickerTidal} spotValue={pickerSpot}
            bp={pickerBP} horizonSeconds={horizonSeconds} metalToEnergy={metalToEnergy}
            buildOrder={buildOrder} addToBuildOrder={addToBuildOrder} setBuildOrder={setBuildOrder}
            cursorLabel={cursorLabel} danceSeconds={danceSeconds} tapeResetKey={tapeResetKey}
          />

          <div className="flex-1 overflow-hidden">
            {viewMode === '3d' && (
              <Suspense fallback={<div className="w-full h-full flex items-center justify-center text-[10px] uppercase tracking-widest text-slate-600">Loading 3D…</div>}>
              <Surface3D
                unitsByKey={BAR_STATS} evaluateFast={computeROI} axesByKey={BAR_AXES}
                wind={pickerWind} tidal={pickerTidal} bp={pickerBP} spotValue={pickerSpot}
                mInc={pickerMInc} eInc={pickerEInc} activeKeys={activeKeys}
                roiFrame={roiFrame} freeAxis={freeAxis3d}
                simulation={simulation} gameTime={gameTime}
              />
              </Suspense>
            )}
            {viewMode === '2d' && (
              <SliceChart
                unitsByKey={BAR_STATS} evaluateFast={computeROI} axesByKey={BAR_AXES}
                wind={pickerWind} tidal={pickerTidal} bp={pickerBP} spotValue={pickerSpot}
                mInc={pickerMInc} eInc={pickerEInc} activeKeys={activeKeys}
                markers={markers} roiFrame={roiFrame} sliceAxis={effectiveSliceAxis}
                bestUnit={currentStats.find(unit => Number.isFinite(unit.roi) && !unit.tags?.includes('dance'))}
                initialBP={simulation ? bp : null}
                simulation={simulation} gameTime={gameTime}
                horizonSeconds={horizonSeconds}
                onCursorChange={setCursorState}
              />
            )}
            {viewMode === 'waterfall' && (
              <PathChart
                unitsByKey={UNIT_CATALOG} buildOrder={buildOrder} simulation={simulation} bp={bp}
                removeStep={removeFromBuildOrder} reorderBuildOrder={reorderBuildOrder}
                onApplyToManifold={applyToManifold}
                tapeResetKey={tapeResetKey}
                trailingStep={trailingDanceStep}
              />
            )}
            {viewMode === 'map' && (
              <Suspense fallback={<div className="w-full h-full flex items-center justify-center text-[10px] uppercase tracking-widest text-slate-600">Loading map…</div>}>
                <MapView
                  unitsByKey={BAR_STATS} events={simulation?.events ?? []}
                  onQueueMove={addMoveToBuildOrder}
                />
              </Suspense>
            )}
            {viewMode === 'table' && (
              <div className="w-full h-full overflow-auto p-4 bg-slate-950">
                <EconCandidateTable
                  evaluations={evaluations} onPick={addToBuildOrder}
                  horizonSeconds={horizonSeconds} metalToEnergy={metalToEnergy}
                />
              </div>
            )}
          </div>

        </div>
      </div>
    </div>
  );
}
