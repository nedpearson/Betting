import React, { useMemo } from 'react';
import { CloudSun, ExternalLink, ShieldCheck } from 'lucide-react';
import type { Market } from '../types';
import { isWeatherTicker } from '../weatheredge';

interface Props { markets: Market[] }

// The external workspace enforces its own authentication. No cross-origin data
// fetch, iframe, token forwarding, or licensed provider payload enters Betting OS.
export const WeatherEdgeWorkspace: React.FC<Props> = ({ markets }) => {
  const weather = useMemo(() => markets.filter(m => isWeatherTicker(m.ticker)), [markets]);
  return (
    <section className="space-y-4" aria-labelledby="weatheredge-title">
      <div className="bg-[#0c1114] border border-sky-500/30 rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-bold tracking-wider text-sky-400">SPECIALIZED RESEARCH MODULE</p>
            <h3 id="weatheredge-title" className="text-xl font-bold text-white flex items-center gap-2">
              <CloudSun className="w-5 h-5 shrink-0 text-sky-400" /> WeatherEdge AI
            </h3>
            <p className="mt-2 text-sm text-zinc-300">Independent meteorological research, station observations, forecast comparisons and settlement corroboration in the private workspace.</p>
          </div>
          <a href="https://weatheredge.bridgebox.ai/" target="_blank" rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-sky-500/40 bg-sky-500/15 px-4 py-2 text-sm font-bold text-sky-200">
            Open private WeatherEdge <ExternalLink className="w-4 h-4" />
          </a>
        </div>
        <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-amber-200">
          Independent weather probability calibration is not certified. Weather recommendations are withheld in Betting OS until an independent validation gate passes. Market quotes are not forecast probabilities.
        </div>
        <div className="mt-4 rounded-xl border border-sky-500/25 bg-sky-500/5 p-4">
          <h4 className="font-bold text-white">minuteTemp evidence &amp; independent accuracy</h4>
          <p className="mt-2 text-sm text-zinc-300">The private subscriber workspace compares day-ahead forecast history against quality-screened NOAA observations in four cities. Missing dates, conflicting observations, and incomplete coverage are shown explicitly.</p>
          <a href="https://weatheredge.bridgebox.ai/#mt-audit" target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-lg border border-sky-500/40 px-3 py-2 text-sm font-bold text-sky-200">Open minuteTemp accuracy audit <ExternalLink className="w-4 h-4" /></a>
          <p className="mt-2 text-xs text-zinc-400">Historical temperature error is not a calibrated contract probability. Provider data remains within the private WeatherEdge service.</p>
        </div>
        <p className="mt-3 flex gap-2 text-xs text-zinc-400">
          <ShieldCheck className="w-4 h-4 shrink-0" /> Separate authorization required. No API keys, provider observations, or proprietary models are shared with this application.
        </p>
      </div>
      <div className="bg-[#0c1114] border border-zinc-800 rounded-2xl p-5">
        <h4 className="font-bold text-white">Weather contracts in Betting OS</h4>
        <p className="text-sm text-zinc-400 mt-1">Existing market snapshot only. No additional Kalshi requests, probability rankings, or order controls are created by this module.</p>
        {weather.length === 0 ? <p className="mt-4 text-zinc-400" role="status">No weather contracts in the current snapshot.</p> : (
          <ul className="mt-4 divide-y divide-zinc-800">
            {weather.slice(0, 40).map(m => (
              <li key={m.ticker} className="py-3 break-words">
                <div className="text-sm font-medium text-zinc-200">{m.title || m.ticker}</div>
                <div className="text-xs text-zinc-400 mt-1">{m.ticker} · {m.status || 'Unknown status'} · {m.is_stale ? 'Stale' : 'Snapshot; verify current exchange state'}</div>
              </li>
            ))}
          </ul>
        )}
        {weather.length > 40 && <p className="text-xs text-zinc-400 mt-2">First 40 of {weather.length} tracked weather contracts.</p>}
      </div>
    </section>
  );
};
