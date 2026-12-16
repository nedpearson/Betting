import React, { useEffect, useRef } from 'react';
import { Activity, Bot, CloudSun, Download, Layers, LogOut, Settings, ShieldAlert, Target, X } from 'lucide-react';
import type { MainTabType } from './MobileNav';
import { useAuth } from './AuthGate';
interface MobileMoreModalProps {
  isOpen: boolean; onClose: () => void; onSelectTab: (tab: MainTabType) => void; onOpenAccount: () => void; onOpenInstall: () => void;
  onTriggerKillSwitch: () => void; isHalted: boolean; isKalshiConnected: boolean; isOwner: boolean;
}
export const MobileMoreModal: React.FC<MobileMoreModalProps> = ({ isOpen, onClose, onSelectTab, onOpenAccount, onOpenInstall, onTriggerKillSwitch, isHalted, isOwner }) => {
  const { logout, user } = useAuth();
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab') {
        const items = dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],input:not([disabled])');
        if (!items?.length) return;
        const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = previousOverflow; document.removeEventListener('keydown', onKey); previous?.focus(); };
  }, [isOpen]);
  if (!isOpen) return null;
  const go = (tab: MainTabType) => { onSelectTab(tab); onClose(); };
  const items = [
    { label: 'Weather research', description: 'WeatherEdge, minuteTemp and forecasts', icon: CloudSun, action: () => go('domains') },
    { label: 'Browse all markets', description: 'Explore more events and categories', icon: Layers, action: () => go('markets') },
    { label: 'My Kalshi account', description: 'Manage your account connection', icon: Settings, action: () => { onClose(); onOpenAccount(); } },
    { label: 'Install app', description: 'Add Betting to your home screen', icon: Download, action: () => { onClose(); onOpenInstall(); } },
  ];
  const advanced = [
    { label: 'Data status', icon: Activity, action: () => go('feeds') },
    { label: 'Research agents', icon: Bot, action: () => go('agents') },
    { label: 'Model accuracy', icon: Target, action: () => go('calibration') },
  ];
  return <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 backdrop-blur-sm sm:items-center sm:p-4" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div ref={dialog} role="dialog" aria-modal="true" aria-label="More" className="max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-zinc-800 bg-[#10171a] p-5 shadow-2xl sm:rounded-2xl">
      <div className="mb-4 flex items-center justify-between"><h2 className="text-xl font-semibold text-white">More</h2><button type="button" onClick={onClose} aria-label="Close menu" className="flex h-11 w-11 items-center justify-center rounded-xl text-zinc-400 hover:bg-zinc-800"><X className="h-5 w-5" /></button></div>
      <div className="space-y-1">{items.map(item => <button type="button" key={item.label} onClick={item.action} className="flex w-full items-center gap-3 rounded-xl p-3 text-left hover:bg-zinc-800"><item.icon className="h-5 w-5 shrink-0 text-emerald-300" /><span><span className="block text-sm font-medium text-white">{item.label}</span><span className="block text-xs text-zinc-400">{item.description}</span></span></button>)}</div>
      <div className="my-4 border-t border-zinc-800 pt-3"><p className="px-3 pb-2 text-xs text-zinc-500">More detail</p>{advanced.map(item => <button type="button" key={item.label} onClick={item.action} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-sm text-zinc-300 hover:bg-zinc-800"><item.icon className="h-4 w-4 text-zinc-500" />{item.label}</button>)}</div>
      {isOwner && <button type="button" onClick={() => { onClose(); onTriggerKillSwitch(); }} className="mb-3 flex min-h-11 w-full items-center gap-3 rounded-xl border border-rose-500/20 px-3 text-sm text-rose-300"><ShieldAlert className="h-4 w-4" />{isHalted ? 'Resume order execution' : 'Pause order execution'}</button>}
      <div className="border-t border-zinc-800 pt-3"><p className="break-all px-3 text-xs text-zinc-500">{user?.email}</p><button type="button" onClick={() => void logout()} className="mt-1 flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-sm text-zinc-300 hover:bg-zinc-800"><LogOut className="h-4 w-4" />Sign out</button></div>
    </div>
  </div>;
};
