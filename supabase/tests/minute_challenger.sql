-- Run on a clean local database after migrations. No live data or calls.
begin;
set local plpgsql.check_asserts=on;
set local timezone='America/Los_Angeles';
do $test$
declare
  start_day date := date '2026-12-30';
  target_day date := start_day+10;
  row_data boi_private.minute_challenger%rowtype;
begin
  if exists(select 1 from boi_private.config) or exists(select 1 from boi_private.minute_paper_station)
    then raise exception 'Use an empty local test database'; end if;
  assert not has_table_privilege('anon','boi_private.minute_challenger','select');
  assert not has_table_privilege('authenticated','boi_private.minute_challenger','select');
  assert not has_table_privilege('anon','boi_private.minute_challenger_blocks','select');
  assert not has_table_privilege('authenticated','boi_private.minute_challenger_blocks','select');
  assert not exists(select from boi_private.minute_challenger);

  insert into boi_private.minute_paper_station(city,checked_at,scans,state)
    values('nyc',now(),1,'OK'),('chi',now(),1,'OK');
  insert into boi_private.minute_paper_fill
    (city,name,utc_hour,filled_at,ticker,side,price_ticks,fee_ticks,prob,closes,outcome,settled_at)
  select city,name,floor(extract(epoch from t)/3600),t,
    'KXHIGH'||case city when 'nyc' then 'NY' else 'CHI' end||'-'||to_char(start_day+i,'YYMONDD')||'-T50',
    case name when 'minute' then 'YES' else 'NO' end,
    case name when 'minute' then 4100 else 6100 end,200,
    case name when 'minute' then 0.7 else 0.6 end,
    d+case city when 'nyc' then interval '28 hours 59 minutes' else interval '29 hours 59 minutes' end,
    'YES',d+interval '32 hours'
  from generate_series(-1,12) dates(i), unnest(array['nyc','chi']) cities(city),
    unnest(array['minute','market']) bots(name),
    lateral (select (start_day+i)::timestamp at time zone 'UTC' as d) days,
    lateral (select d+case city when 'nyc' then interval '16 hours'
      else interval '16 hours 59 minutes 59 seconds' end as t) scans;

  assert (select count(*)=26 and min(climate_date)=start_day from boi_private.minute_challenger);
  select * into strict row_data from boi_private.minute_challenger where city='nyc' and climate_date=start_day;
  assert row_data.prior_dates=0 and row_data.prior_pairs=0 and row_data.model_weight=1::numeric/3;
  assert row_data.take and row_data.minute_win and not row_data.market_win;
  assert row_data.minute_yes=0.7 and row_data.market_yes=0.4 and round(row_data.blend_yes,6)=0.5;
  assert row_data.minute_brier=0.09 and row_data.market_brier=0.36 and round(row_data.blend_brier,6)=0.25;
  assert row_data.minute_stress_ticks=5550 and row_data.market_stress_ticks=-6450
    and row_data.challenger_stress_ticks=5550;
  assert (select prior_dates=10 and prior_pairs=20 and model_weight=0.5
    from boi_private.minute_challenger where city='nyc' and climate_date=target_day);

  -- A label arriving at 16 UTC is too late for either city, even at 16:59.
  update boi_private.minute_paper_fill set settled_at=(target_day+time '16:00') at time zone 'UTC'
    where name='market' and city='chi' and (filled_at at time zone 'UTC')::date=start_day;
  assert (select bool_and(prior_dates=9 and prior_pairs=18 and model_weight=1::numeric/3)
    from boi_private.minute_challenger where climate_date=target_day);
  assert (select bool_and(prior_dates=11 and prior_pairs=22 and model_weight=0.5)
    from boi_private.minute_challenger where climate_date=target_day+1);
  update boi_private.minute_paper_fill set outcome='NO'
    where (filled_at at time zone 'UTC')::date>=target_day+1;
  assert (select bool_and(model_weight=0.5) from boi_private.minute_challenger where climate_date=target_day+1);
  update boi_private.minute_paper_fill set outcome='NO';
  assert (select bool_and(model_weight=0 and not take and challenger_stress_ticks=0)
    from boi_private.minute_challenger where climate_date=target_day+1);
  update boi_private.minute_paper_fill set outcome='YES' where city='nyc';
  assert (select bool_and(abs(model_weight-(22*0.3*0.1+0.2/3)/(22*0.09+0.2)) < 1e-12)
    from boi_private.minute_challenger where climate_date=target_day+1);

  -- The NO-side probability is converted back to YES for Brier scoring.
  -- At exactly a 3-cent edge take the lot. One tick worse, pass.
  update boi_private.minute_paper_fill set
    side=case name when 'minute' then 'NO' else 'YES' end,
    prob=case name when 'minute' then 0.625 else 0.60 end
    where city='chi' and (filled_at at time zone 'UTC')::date=start_day;
  select * into strict row_data from boi_private.minute_challenger where city='chi' and climate_date=start_day;
  assert row_data.take and row_data.minute_yes=0.375 and row_data.market_yes=0.6
    and row_data.minute_brier=0.140625 and row_data.challenger_stress_ticks=5550;
  update boi_private.minute_paper_fill set price_ticks=price_ticks+1
    where city='chi' and (filled_at at time zone 'UTC')::date=start_day;
  assert (select not take and challenger_stress_ticks=0 and minute_stress_ticks=5549
    from boi_private.minute_challenger where city='chi' and climate_date=start_day);

  -- An incomplete or disputed settlement keeps the match but withholds
  -- performance and excludes the entire date from future training.
  update boi_private.minute_paper_fill set outcome=null,settled_at=null
    where city='nyc' and name='market' and (filled_at at time zone 'UTC')::date=start_day;
  assert (select take and outcome is null and settled_at is null and blend_brier is null
      and challenger_stress_ticks is null and market_stress_ticks is null and minute_stress_ticks is null
    from boi_private.minute_challenger where city='nyc' and climate_date=start_day);
  assert (select bool_and(prior_pairs=20 and prior_dates=10)
    from boi_private.minute_challenger where climate_date=target_day+1);
  update boi_private.minute_paper_fill set outcome='NO',settled_at=closes+interval '1 hour' where outcome is null;
  assert (select outcome is null from boi_private.minute_challenger where city='nyc' and climate_date=start_day);

  -- An hour match alone is insufficient. Reject different scans, tickers,
  -- identical-side price conflicts, a different UTC hour and a next-day close.
  update boi_private.minute_paper_fill set filled_at=filled_at+interval '1 second'
    where city='nyc' and name='market' and (filled_at at time zone 'UTC')::date=start_day;
  update boi_private.minute_paper_fill set ticker=ticker||'X'
    where city='chi' and name='market' and (filled_at at time zone 'UTC')::date=start_day;
  update boi_private.minute_paper_fill set side='YES'
    where city='chi' and name='market' and (filled_at at time zone 'UTC')::date=start_day+1;
  update boi_private.minute_paper_fill set utc_hour=utc_hour-1,filled_at=filled_at-interval '1 hour'
    where city='nyc' and (filled_at at time zone 'UTC')::date=start_day+1;
  update boi_private.minute_paper_fill set closes=closes+interval '24 hours'
    where city='nyc' and (filled_at at time zone 'UTC')::date=start_day+2;
  assert (select count(*)=21 from boi_private.minute_challenger);
  update boi_private.minute_paper_fill set price_ticks=6100
    where city='chi' and name='minute' and (filled_at at time zone 'UTC')::date=start_day+1;
  assert (select not take and minute_stress_ticks=market_stress_ticks
    from boi_private.minute_challenger where city='chi' and climate_date=start_day+1);

  -- Run the actual scorecard against a fixed test clock. Never change the
  -- database clock or the production view. The empty-DB guard applies here too.
  execute 'create temporary view trial_blocks as ' ||
    replace(pg_get_viewdef('boi_private.minute_challenger_blocks'::regclass),
      'now()', 'timestamptz ''2027-04-29 18:00:00+00''');
  delete from boi_private.minute_paper_fill;
  assert (select count(*)=3 and bool_and(not passed and not review_only and stress_usd is null) from trial_blocks);
  insert into boi_private.minute_paper_station(city,checked_at,scans,state)
    values ('mia',now(),1,'OK'),('lax',now(),1,'OK');
  insert into boi_private.minute_paper_fill
    (city,name,utc_hour,filled_at,ticker,side,price_ticks,fee_ticks,prob,closes,outcome,settled_at)
  select city,name,floor(extract(epoch from t)/3600),t,
    'KXHIGH'||case city when 'nyc' then 'NY' else upper(city) end||'-'||to_char(start_day+i,'YYMONDD')||'-T50',
    'YES',5500,200,case when name='market' then 0.54 when city='lax' then 0.60 else 0.93 end,
    d+case city when 'chi' then interval '29 hours 59 minutes' when 'lax' then interval '31 hours 59 minutes'
      else interval '28 hours 59 minutes' end,
    case when city in ('nyc','chi') then 'YES' else 'NO' end,d+interval '33 hours'
  from generate_series(0,119) dates(i),unnest(array['nyc','chi','mia','lax']) cities(city),
    unnest(array['minute','market']) bots(name),
    lateral (select (start_day+i)::timestamp at time zone 'UTC' as d) days,
    lateral (select d+interval '16 hours 5 minutes' as t) scans;
  assert (select passed and not review_only and trade_dates=60 and cities=3 and selected=180 and wins=120
    and stress_usd=14.7 and ex_best_usd=14.455 from trial_blocks where starts=start_day);
  assert (select review_only and passed from trial_blocks where starts=start_day+60);
  update boi_private.minute_paper_fill set settled_at=null,outcome=null
    where city='chi' and name='minute' and (filled_at at time zone 'UTC')::date=start_day+59;
  assert (select not passed and pending=1 from trial_blocks where starts=start_day);
  assert (select passed and not review_only from trial_blocks where starts=start_day+60);
end $test$;
rollback;
