export interface Opportunity {
  /** Recommendation cues require explicit validation; missing metadata is research-only. */
  validation?: { status?: string; reason?: string };
  ticker: string;
  action: 'BUY_YES' | 'BUY_NO' | 'NO_TRADE';
  category: 'STRONG_CANDIDATE' | 'CANDIDATE' | 'WATCHLIST' | 'NO_TRADE';
  entry_price: string;
  max_entry_price: string;
  estimated_probability: string;
  conservative_probability: string;
  market_probability?: string | null;
  conservative_edge: string;
  net_roi: string;
  recommended_contracts: string;
  recommended_stake: string;
  max_loss: string;
  max_profit: string;
  model: string;
  evidence_summary: string;
}

export interface BestTradeResponse {
  available: boolean;
  status: string;
  opportunity?: Opportunity;
  reason?: string;
  created_at?: string;
  expires_at?: string;
  checked_at?: string;
}

export interface Market {
  ticker: string;
  title: string;
  yes_sub_title?: string | null;
  category?: string | null;
  status: string;
  open_time?: string | null;
  close_time?: string | null;
  yes_bid?: string | null;
  yes_ask?: string | null;
  no_bid?: string | null;
  no_ask?: string | null;
  event_ticker?: string | null;
  spread?: string | null;
  volume_24h?: string | null;
  volume_total?: string | null;
  open_interest?: string | null;
  is_stale: boolean;
  /** When the server fetched this quote from Kalshi (not the quote issuance time). */
  fetched_at?: string | null;
}

export interface WatchlistActions {
  isWatchlisted: (ticker: string) => boolean;
  onToggleWatchlist: (ticker: string) => void;
  watchlistLoading: boolean;
}

export interface AgentSnapshot {
  name: string;
  role: string;
  status: string;
  last_active_utc: string | null;
  decisions_count: number | null;
  errors_count: number | null;
  last_error?: string | null;
  recent_logs: Array<{
    ts: string;
    summary?: string;
    error?: string;
    details?: Record<string, unknown>;
  }>;
}

export interface FeedHealth {
  name: string;
  description: string;
  state: 'CONNECTED' | 'DEGRADED' | 'STALE' | 'DISCONNECTED' | 'NOT_CONFIGURED';
  transport: string;
  age_sec: number | null;
  stale_after_sec: number;
  last_update_utc: string | null;
  latency_ms_p50: number | null;
  reliability: number | null;
  last_source_ts?: string | null;
  probe_latency_ms?: number | null;
  messages_total: number;
  errors_total: number;
  last_error: string | null;
  licensing_note: string;
  settlement_grade: boolean;
}

export interface Order {
  order_id: string;
  ticker: string;
  side: string;
  action: string;
  status: string;
  contracts: string;
  price: string;
  price_cents?: string;
  created_time: string;
}

export interface TradeFill {
  fill_id: string;
  order_id?: string;
  trade_id?: string;
  ticker: string;
  side: string;
  action: string;
  contracts: string;
  price: string;
  price_cents?: string;
  fee: string;
  total_cost?: string;
  created_time: string;
}

export interface Position {
  ticker: string;
  side: string;
  contracts: string | null;
  avg_entry: string | null;
  avg_entry_cents?: string | null;
  current_mid?: string | null;
  current_value?: string | null;
  unrealized_pnl: string | null;
  realized_pnl?: string | null;
  cost_basis: string | null;
  cost_basis_excludes_fees?: boolean;
  max_payout?: string | null;
  potential_profit?: string | null;
  fees_paid?: string | null;
  last_updated?: number | string | null;
  title?: string | null;
  close_time?: string | null;
}

export interface PortfolioSummary {
  starting_bankroll: string | null;
  available_cash: string | null;
  portfolio_value?: string | null;
  total_equity: string | null;
  total_cost_basis?: string | null;
  total_open_risk: string | null;
  unrealized_pnl: string | null;
  realized_pnl: string | null;
  total_fees: string | null;
  drawdown_pct: string | null;
  open_positions_count: number;
  positions: Position[];
  resting_orders?: Order[];
  resting_orders_complete?: boolean;
  orders?: Order[];
  recent_fills?: TradeFill[];
  positions_complete?: boolean;
  orders_complete?: boolean;
  fills_complete?: boolean;
  status?: string;
  error?: string;
  verified_at?: string;
  source_updated_ts?: number | null;
  mapping_version?: number;
}

export interface CalibrationReport {
  resolved_count: number | null;
  note?: string;
  brier_score?: number | null;
  log_loss?: number | null;
  expected_calibration_error?: number | null;
  status: string;
}
