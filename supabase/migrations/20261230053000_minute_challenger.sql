-- Independent paper comparison. The existing collector supplies all inputs.
-- Changing the window, cost rule or estimator requires a new prospective series.
-- Rollback: drop view boi_private.minute_challenger_blocks, boi_private.minute_challenger;
create view boi_private.minute_challenger with (security_invoker=true) as
with pairs as (
  -- The ledger key allows only one fill per bot, city and UTC hour. Different
  -- bots can lock on different scans, so an hour alone is not a matched pair.
  -- At 16 UTC all four stations are on the same climate date as the UTC date.
  select m.city, (m.filled_at at time zone 'UTC')::date as climate_date, m.filled_at,
    m.side as minute_side, b.side as market_side,
    case when m.side='YES' then m.prob else 1-m.prob end as minute_yes,
    case when b.side='YES' then b.prob else 1-b.prob end as market_yes,
    m.price_ticks+m.fee_ticks+150 as minute_cost,
    b.price_ticks+b.fee_ticks+150 as market_cost,
    -- A label requires agreeing settlement records. Unresolved labels stay
    -- in the denominator and never influence the original selection.
    case when m.outcome=b.outcome and m.settled_at>=m.closes and b.settled_at>=m.closes
      then m.outcome end as outcome,
    greatest(m.settled_at,b.settled_at) as known_at
  from boi_private.minute_paper_fill m
  join boi_private.minute_paper_fill b using(city,utc_hour,ticker,filled_at,closes)
  where m.name='minute' and b.name='market'
    and m.filled_at>=timestamptz '2026-12-30 16:00:00+00'
    and extract(hour from m.filled_at at time zone 'UTC')=16
    and m.utc_hour=floor(extract(epoch from m.filled_at)/3600)
    and m.closes=date_trunc('day',m.filled_at,'UTC') + case m.city
      when 'chi' then interval '29 hours 59 minutes'
      when 'lax' then interval '31 hours 59 minutes'
      else interval '28 hours 59 minutes' end
    and m.prob>0.5 and b.prob>0.5
    and (m.side<>b.side or (m.price_ticks=b.price_ticks and m.fee_ticks=b.fee_ticks))
), daily as (
  select climate_date, count(*) as pairs, max(known_at) as available_at,
    sum((minute_yes-market_yes)*((outcome='YES')::int-market_yes)) as xy,
    sum((minute_yes-market_yes)^2) as xx
  from pairs
  group by climate_date
  having count(*)=count(outcome)
), history as (
  -- One shared weight, frozen before the first scan of the hour. A late
  -- settlement can affect later forecasts but cannot rewrite an earlier one.
  select d.climate_date, count(h.climate_date)::int as prior_dates,
    coalesce(sum(h.pairs),0)::int as prior_pairs, sum(h.xy) as xy, sum(h.xx) as xx
  from (select distinct climate_date from pairs) d
  left join daily h on h.climate_date<d.climate_date
    and h.available_at < ((d.climate_date + time '16:00') at time zone 'UTC')
  group by d.climate_date
), weights as (
  -- Least squares for P = market + w * (model - market). Shrink toward 1/3
  -- with 20 pseudo-observations of a 10-point disagreement (20 * .10^2).
  select climate_date, prior_dates, prior_pairs,
    case when prior_dates<10 or prior_pairs<20 then 1::numeric/3
      else greatest(0,least(0.5,(xy+0.20/3)/(xx+0.20))) end as model_weight
  from history
), forecasts as (
  select p.*, w.prior_dates, w.prior_pairs, w.model_weight,
    p.market_yes+w.model_weight*(p.minute_yes-p.market_yes) as blend_yes
  from pairs p join weights w using(climate_date)
), scored as (
  -- Only reuse the model bot's actual paper side and size. One contract,
  -- recorded fee plus 1.5 cents total slippage. Pass below 3 cents net.
  select *,
    round((case when minute_side='YES' then blend_yes else 1-blend_yes end)*10000,8)
      >= minute_cost+300 as take,
    outcome=minute_side as minute_win, outcome=market_side as market_win,
    (outcome='YES')::int as y
  from forecasts
)
select city, climate_date, filled_at, prior_dates, prior_pairs, model_weight,
  minute_yes, market_yes, blend_yes, take,
  case when outcome is not null then known_at end as settled_at, outcome,
  minute_win, market_win,
  (minute_yes-y)^2 as minute_brier, (market_yes-y)^2 as market_brier, (blend_yes-y)^2 as blend_brier,
  minute_win::int*10000-minute_cost as minute_stress_ticks,
  market_win::int*10000-market_cost as market_stress_ticks,
  case when take then minute_win::int*10000-minute_cost else 0 end as challenger_stress_ticks
from scored;
revoke all on boi_private.minute_challenger from public,anon,authenticated;

-- Fixed, consecutive 60-day blocks. A skipped date cannot shift the boundaries.
-- The most westerly climate date ends at 08 UTC. Missing or partial results
-- cannot count as a passing block. No view here can turn on a trading strategy.
create view boi_private.minute_challenger_blocks with (security_invoker=true) as
with calendar as (
  select date '2026-12-30'+60*i as starts
  from generate_series(0, floor(((now() at time zone 'UTC')::date-date '2026-12-30')/60.0)::int) i
), pairs as (
  select c.*, date '2026-12-30'+60*((climate_date-date '2026-12-30')/60) as starts
  from boi_private.minute_challenger c where filled_at<=now()
), totals as (
  select d.starts,d.starts+59 as ends, now()>=((d.starts+60+time '08:00') at time zone 'UTC') as closed,
    count(p.city) as matched, count(distinct climate_date) as matched_dates,
    count(outcome) as resolved, count(p.city)-count(outcome) as pending,
    count(*) filter(where take) as selected, count(outcome) filter(where take) as settled,
    count(*) filter(where take and minute_win) as wins,
    count(distinct climate_date) filter(where take and outcome is not null) as trade_dates,
    count(distinct city) filter(where take and outcome is not null) as cities,
    sum(challenger_stress_ticks) filter(where take and outcome is not null) as net_ticks,
    sum(minute_stress_ticks) as model_ticks, sum(market_stress_ticks) as market_ticks,
    avg(blend_brier) as blend_error, avg(minute_brier) as model_error, avg(market_brier) as market_error
  from calendar d left join pairs p using(starts) group by d.starts
), best as (
  select starts,greatest(0,max(day_net)) as best_gain
  from (select starts,climate_date,sum(challenger_stress_ticks) as day_net
        from pairs where take and outcome is not null group by starts,climate_date) days
  group by starts
), reviewed as (
  select t.*, net_ticks-best_gain as ex_best_ticks,
    coalesce(closed and pending=0 and matched_dates>=54 and settled>=30 and trade_dates>=20 and cities>=3
      and net_ticks>best_gain and net_ticks>greatest(model_ticks,market_ticks)
      and blend_error<least(model_error,market_error),false) as passed
  from totals t left join best using(starts)
)
select starts,ends,closed,matched,matched_dates,resolved,pending,selected,settled,wins,trade_dates,cities,
  round(net_ticks/10000.0,4) as stress_usd,round(ex_best_ticks/10000.0,4) as ex_best_usd,
  round(model_ticks/10000.0,4) as model_usd,round(market_ticks/10000.0,4) as market_usd,
  round(blend_error,6) as blend_brier,round(model_error,6) as model_brier,round(market_error,6) as market_brier,
  passed, passed and lag(passed,1,false) over(order by starts) as review_only
from reviewed;
revoke all on boi_private.minute_challenger_blocks from public,anon,authenticated;
