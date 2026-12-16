import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff } from 'lucide-react';
import { parseVoiceCommand, type VoiceCommand } from '../voice/commands';

type Recognition = {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives: number;
  start(): void; stop(): void; abort(): void;
  onresult: ((e: any) => void) | null; onerror: ((e: any) => void) | null; onend: (() => void) | null;
};

function recognitionCtor(): (new () => Recognition) | null {
  if (typeof window === 'undefined') return null;
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

// Commands that are complete as soon as they are recognized; act on interim
// results for these instead of waiting for the browser's end-of-speech pause.
const instant = (c: VoiceCommand) => ['navigate', 'refresh', 'clear', 'help', 'account', 'blocked'].includes(c.type);

export function VoiceButton({ onCommand }: { onCommand: (command: VoiceCommand, heard: string) => void }) {
  const Ctor = recognitionCtor();
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState('');
  const rec = useRef<Recognition | null>(null);
  const handled = useRef(false);
  const commandRef = useRef(onCommand);
  commandRef.current = onCommand;

  const stop = useCallback(() => { rec.current?.abort(); rec.current = null; setListening(false); }, []);

  const start = useCallback(() => {
    if (!Ctor) return;
    if (rec.current) { stop(); return; }
    const r = new Ctor();
    r.lang = navigator.language || 'en-US';
    r.continuous = false;
    r.interimResults = true;
    r.maxAlternatives = 3;
    handled.current = false;
    setHeard('');
    r.onresult = (e: any) => {
      if (handled.current) return;
      const result = e.results[e.results.length - 1];
      const alternatives: string[] = Array.from({ length: result.length }, (_, i) => result[i].transcript);
      setHeard(alternatives[0] || '');
      // Prefer the first alternative that parses to a real command.
      const parsed = alternatives.map(t => ({ t, c: parseVoiceCommand(t) }));
      const hit = parsed.find(x => x.c.type !== 'unknown');
      if (result.isFinal || (hit && instant(hit.c))) {
        handled.current = true;
        const chosen = hit || parsed[0];
        commandRef.current(chosen.c, chosen.t);
        stop();
      }
    };
    r.onerror = (e: any) => {
      if (!handled.current && e?.error && e.error !== 'aborted' && e.error !== 'no-speech') {
        handled.current = true;
        commandRef.current({ type: 'unknown', heard: e.error === 'not-allowed' ? 'Microphone permission was denied.' : 'Voice input failed. Try again.' }, '');
      }
      setListening(false); rec.current = null;
    };
    r.onend = () => { setListening(false); rec.current = null; };
    rec.current = r;
    try { r.start(); setListening(true); } catch { rec.current = null; setListening(false); }
  }, [Ctor, stop]);

  // Press "v" anywhere outside a text field to start or stop listening.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key.toLowerCase() !== 'v' || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      e.preventDefault(); start();
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); rec.current?.abort(); };
  }, [start]);

  if (!Ctor) return null;
  return <div className="relative">
    <button type="button" onClick={start} aria-pressed={listening} aria-label={listening ? 'Stop voice command' : 'Voice command (press V)'} title={listening ? 'Listening… tap to stop' : 'Voice command (press V)'}
      className={`flex h-11 w-11 items-center justify-center rounded-xl transition-colors ${listening ? 'bg-emerald-400 text-zinc-950 animate-pulse' : 'text-zinc-400 hover:bg-zinc-800 hover:text-white'}`}>
      {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
    </button>
    {listening && <div role="status" aria-live="polite" className="absolute right-0 top-12 z-50 w-64 rounded-xl border border-zinc-700 bg-zinc-900/95 px-3 py-2 text-xs text-zinc-200 shadow-xl">
      {heard ? <>“{heard}”</> : 'Listening… say "my bets" or "weather in Chicago"'}
    </div>}
  </div>;
}
