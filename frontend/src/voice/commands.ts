// Voice command parser. Pure and synchronous so recognition results act instantly.
// Voice never places, changes or cancels orders: trading phrases are refused.

export type VoiceTab = 'decision' | 'markets' | 'watchlist' | 'portfolio' | 'domains' | 'agents' | 'feeds' | 'calibration';

export type VoiceCommand =
  | { type: 'navigate'; tab: VoiceTab; label: string }
  | { type: 'search'; query: string; category?: 'Weather' | 'All' }
  | { type: 'category'; category: string }
  | { type: 'clear' }
  | { type: 'refresh' }
  | { type: 'account' }
  | { type: 'help' }
  | { type: 'blocked'; reason: string }
  | { type: 'unknown'; heard: string };

const NAV: { tab: VoiceTab; label: string; words: RegExp }[] = [
  { tab: 'portfolio', label: 'My bets', words: /^(my bets|my bet|bets i have|portfolio|positions|holdings|my positions)$/ },
  { tab: 'watchlist', label: 'Saved', words: /^(saved|saved bets|watchlist|watch list|favorites|bookmarks)$/ },
  { tab: 'decision', label: 'Find bets', words: /^(find bets|find a bet|find bet|home|start|main|overview|markets home)$/ },
  { tab: 'markets', label: 'Browse all markets', words: /^(browse|browse markets|browse all markets|all markets|discover)$/ },
  { tab: 'domains', label: 'Weather research', words: /^(weather|weather research|forecast|forecasts)$/ },
  { tab: 'feeds', label: 'Data status', words: /^(data status|data|feeds|status|health)$/ },
  { tab: 'agents', label: 'Research agents', words: /^(agents|research agents)$/ },
  { tab: 'calibration', label: 'Model accuracy', words: /^(accuracy|model accuracy|calibration)$/ },
];

const FILLER = /^(hey |ok |okay )?(betting |timmy )?(please |can you |could you |would you )*(go to |open |show( me)? |take me to |switch to |navigate to |pull up )?(the )?/;
const TRADE = /(^|\s)(buy|sell|place|submit|cancel|execute|wager|stake|order|orders|trade)\b|\$\s?\d|\b\d+ (dollars|bucks|contracts)\b/;

export function normalizeSpeech(text: string): string {
  return text.toLowerCase().replace(/[.,!?;:"]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function parseVoiceCommand(raw: string): VoiceCommand {
  const text = normalizeSpeech(raw);
  if (!text) return { type: 'unknown', heard: raw };
  if (TRADE.test(text))
    return { type: 'blocked', reason: 'Voice can review bets but never places or changes them. Use Kalshi to trade.' };
  if (/^(help|what can i say|commands|voice commands)$/.test(text)) return { type: 'help' };
  if (/^(refresh|reload|update|refresh (prices|data|everything)|update prices)$/.test(text)) return { type: 'refresh' };
  if (/^(clear|clear search|reset|show all|show everything|all)$/.test(text)) return { type: 'clear' };
  if (/^(account|my account|cash|balance|my balance|kalshi account|how much (cash|money) do i have)$/.test(text)) return { type: 'account' };

  const stripped = text.replace(FILLER, '').trim();
  for (const nav of NAV) if (nav.words.test(stripped)) return { type: 'navigate', tab: nav.tab, label: nav.label };

  const weatherIn = stripped.match(/^(weather|temperature|temp|high|forecast)( bets?| markets?)? (in|for) (.+)$/);
  if (weatherIn) return { type: 'search', query: weatherIn[4], category: 'Weather' };
  const cat = stripped.match(/^(weather|general|sports|crypto|economics|politics)( bets| markets)?$/);
  if (cat) return { type: 'category', category: cat[1][0].toUpperCase() + cat[1].slice(1) };
  const search = stripped.match(/^(search( for)?|find|look up|lookup|look for|bets (on|for|in)|markets (on|for|in))\s+(.+)$/);
  if (search) return { type: 'search', query: search[search.length - 1].replace(/^(bets|markets) (on|for|in) /, '') };
  return { type: 'unknown', heard: raw };
}

// Phrases that are a full command on their own but also start a longer one
// ("weather" vs "weather in Chicago", "find bets" vs "find bets on Bitcoin",
// "all" vs "all markets"). On interim results these wait for the final transcript.
const EXTENDABLE = /^(weather|forecast|forecasts|temperature|temp|high|find bets|find a bet|find bet|find|bets|markets|all|search|look up|look for)$/;

/** True when an interim transcript is safe to act on before the user stops talking. */
export function actOnInterim(raw: string, command: VoiceCommand): boolean {
  if (command.type === 'blocked' || command.type === 'help' || command.type === 'refresh' || command.type === 'account') return true;
  if (command.type !== 'navigate' && command.type !== 'clear') return false;
  const text = normalizeSpeech(raw);
  return !EXTENDABLE.test(text) && !EXTENDABLE.test(text.replace(FILLER, '').trim());
}

export const VOICE_HELP = 'Try: "my bets", "saved", "weather in Chicago", "search Bitcoin", "refresh", "clear".';
