import React from 'react';
import { Compass, Bookmark, Briefcase, Menu } from 'lucide-react';
export type MainTabType = 'decision' | 'markets' | 'watchlist' | 'portfolio' | 'domains' | 'agents' | 'feeds' | 'calibration';
interface MobileNavProps {
  activeTab: MainTabType;
  onSelectTab: (tab: MainTabType) => void;
  onOpenMore: () => void;
  opportunitiesCount?: number;
  watchlistCount?: number;
  positionsCount?: number;
}
export const MobileNav: React.FC<MobileNavProps> = ({ activeTab, onSelectTab, onOpenMore, watchlistCount = 0, positionsCount = 0 }) => {
  const tabs = [
    { id: 'decision', label: 'Find bets', icon: Compass, count: 0, action: () => onSelectTab('decision') },
    { id: 'portfolio', label: 'My bets', icon: Briefcase, count: positionsCount, action: () => onSelectTab('portfolio') },
    { id: 'watchlist', label: 'Saved', icon: Bookmark, count: watchlistCount, action: () => onSelectTab('watchlist') },
    { id: 'more', label: 'More', icon: Menu, count: 0, action: onOpenMore },
  ];
  return <nav aria-label="Mobile navigation" className="fixed bottom-0 left-0 right-0 z-40 flex items-center justify-around border-t border-zinc-800 bg-[#0b1114]/95 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2 backdrop-blur-xl sm:hidden">
    {tabs.map(tab => { const Icon = tab.icon; const active = activeTab === tab.id || (tab.id === 'more' && !['decision', 'portfolio', 'watchlist'].includes(activeTab)); return <button type="button" key={tab.id} onClick={tab.action} aria-current={active ? 'page' : undefined} aria-label={tab.label} className={`flex min-h-12 min-w-16 flex-col items-center justify-center gap-1 rounded-xl px-3 text-[11px] font-medium ${active ? 'text-emerald-300' : 'text-zinc-400 hover:text-zinc-200'}`}><span className="relative"><Icon className="h-5 w-5" />{tab.count > 0 && <span aria-hidden="true" className="absolute -right-2.5 -top-1 rounded-full bg-zinc-700 px-1 text-[9px] text-white">{tab.count}</span>}</span>{tab.label}</button>; })}
  </nav>;
};
