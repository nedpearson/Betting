-- Independent one-lot simulations. No account, provider payload or order path.
-- pg_cron, pg_net and pgcrypto are already installed by the monitor migrations.
create table boi_private.minute_paper_watch (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  slot bigint, challenge bytea, issued_at timestamptz, run_id uuid,
  city text check (city in ('nyc','chi','mia','lax')), pending text[]
);
insert into boi_private.minute_paper_watch(singleton) values (true);
create table boi_private.minute_paper_station (
  city text primary key check (city in ('nyc','chi','mia','lax')),
  checked_at timestamptz not null, observed_at timestamptz, scans bigint not null,
  state text not null check (state in ('OK','NO_FEED','NO_HIGH','NO_QUOTES','HOLD','NO_DEPTH','ERROR'))
);
create table boi_private.minute_paper_fill (
  city text not null references boi_private.minute_paper_station(city),
  name text not null check (name in ('minute','market','gap')),
  utc_hour bigint not null, filled_at timestamptz not null,
  ticker text not null, side text not null check (side in ('YES','NO')),
  price_ticks int not null check (price_ticks between 1 and 9999),
  fee_ticks int not null check (fee_ticks between 0 and 10000),
  prob numeric not null check (prob between 0 and 1),
  closes timestamptz not null check (closes>filled_at), lookup_at timestamptz,
  outcome text check (outcome in ('YES','NO')), settled_at timestamptz,
  primary key (city,name,utc_hour)
);
create index on boi_private.minute_paper_fill(ticker,closes) where outcome is null;
alter table boi_private.minute_paper_watch enable row level security;
alter table boi_private.minute_paper_station enable row level security;
alter table boi_private.minute_paper_fill enable row level security;
revoke all on boi_private.minute_paper_watch,boi_private.minute_paper_station,
  boi_private.minute_paper_fill from public,anon,authenticated;

create function boi_private.minute_paper_tick() returns void language plpgsql security definer set search_path='' as $$
declare
  t timestamptz := clock_timestamp();
  m bigint := floor(extract(epoch from t)/60);
  token text := encode(extensions.gen_random_bytes(32),'hex');
begin
  update boi_private.minute_paper_watch set slot=m,city=(array['nyc','chi','mia','lax'])[1+(m%4)::int],
    challenge=sha256(convert_to(token,'UTF8')), issued_at=t, run_id=null, pending=null
    where singleton and enabled and (slot is null or slot<m)
      and exists(select 1 from boi_private.config where singleton and owner_id is not null);
  if not found then return; end if;
  perform net.http_post(url:='https://betting.bridgebox.ai/api/watch',
    body:=jsonb_build_object('minuteToken',token),timeout_milliseconds:=55000);
end $$;
revoke execute on function boi_private.minute_paper_tick() from public,anon,authenticated;

create function public.boi_minute_paper(p_gate text, op text, args jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  w boi_private.minute_paper_watch%rowtype;
  t timestamptz; observed timestamptz; day_start timestamptz; closes_at timestamptz;
  shift interval; series text; r jsonb;
  tickets jsonb := coalesce(args->'tickets','[]'::jsonb);
  results jsonb := coalesce(args->'results','[]'::jsonb);
  iso constant text := '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$';
begin
  if not exists(select 1 from boi_private.config where singleton and owner_id is not null
    and gate_hash=encode(sha256(convert_to(p_gate,'UTF8')),'hex')) then
    return '{"error":"denied"}';
  end if;
  if op='status' then
    return jsonb_build_object('paperOnly',true,
      'stations',coalesce((select jsonb_agg(jsonb_build_object('city',city,'checkedAt',checked_at,
        'observedAt',observed_at,'state',state,'scans',scans) order by city)
        from boi_private.minute_paper_station),'[]'::jsonb),
      'bots',(select jsonb_agg(to_jsonb(b) order by b.name) from (
        select n.name, count(f.ticker) filled, count(f.outcome) settled,
          round(sum(case when f.outcome is not null then
            (case when f.outcome=f.side then 10000 else 0 end)-f.price_ticks-f.fee_ticks-50 end)/10000.0,4) as "netUsd"
        from (values ('minute'),('market'),('gap')) n(name)
        left join boi_private.minute_paper_fill f on f.name=n.name group by n.name
      ) b));
  end if;
  select * into w from boi_private.minute_paper_watch where singleton for update;
  if not found or not w.enabled then return '{"error":"denied"}'; end if;
  t:=clock_timestamp();
  if op='begin' then
    if w.challenge is null or w.issued_at is null or t-w.issued_at not between interval '0' and interval '25 seconds'
      or w.challenge is distinct from sha256(convert_to(args->>'token','UTF8')) then
      return '{"error":"denied"}';
    end if;
    -- Check all lots for a ticker together, oldest attempts first, even if
    -- a station is offline. A failed fetch rotates to the back of the queue.
    w.pending:=array(select ticker from boi_private.minute_paper_fill where outcome is null
      group by ticker having max(closes)<=t-interval '1 minute'
        and (max(lookup_at) is null or max(lookup_at)<=t-interval '15 minutes')
      order by max(lookup_at) nulls first,max(closes),ticker limit 2);
    update boi_private.minute_paper_fill set lookup_at=t where outcome is null and ticker=any(w.pending);
    update boi_private.minute_paper_watch set challenge=null,run_id=gen_random_uuid(),pending=w.pending
      where singleton returning * into w;
    return jsonb_build_object('runId',w.run_id,'city',w.city,'pending',w.pending);
  elsif op is distinct from 'save' then return '{"error":"invalid"}';
  end if;
  if w.run_id is null or w.run_id::text is distinct from args->>'runId' or w.issued_at is null
    or t-w.issued_at not between interval '0' and interval '55 seconds' then return '{"error":"obsolete"}'; end if;
  if jsonb_typeof(tickets)<>'array' or jsonb_typeof(results)<>'array' or
    jsonb_array_length(tickets)>3 or jsonb_array_length(results)>2 or
    (args->>'observedAt' is not null and args->>'observedAt' !~ iso) or
    (select count(distinct value->>'ticker') from jsonb_array_elements(results))<>jsonb_array_length(results) or
    (select count(distinct value->>'name') from jsonb_array_elements(tickets))<>jsonb_array_length(tickets)
    then return '{"error":"invalid"}'; end if;
  observed:=(args->>'observedAt')::timestamptz;
  -- Same fixed standard-time climate day as weatherOdds and the Kalshi ladder.
  shift:=case w.city when 'chi' then interval '6 hours' when 'lax' then interval '8 hours' else interval '5 hours' end;
  day_start:=date_trunc('day',t-shift)+shift;
  series:='KXHIGH'||case when w.city='nyc' then 'NY' else upper(w.city) end;
  if observed>t or (jsonb_array_length(tickets)>0 and
    (args->>'state' is distinct from 'OK' or observed is null or observed<day_start or
      t-observed>case when w.city='nyc' then interval '91 minutes' else interval '21 minutes' end))
    then return '{"error":"invalid"}'; end if;
  for r in select value from jsonb_array_elements(tickets) loop
    closes_at:=(r->>'closeAt')::timestamptz;
    if not coalesce(r->>'closeAt' ~ iso and closes_at>t and
      (closes_at=day_start+interval '23 hours 59 minutes' or
        (t>=day_start+interval '18 hours' and closes_at=day_start+interval '47 hours 59 minutes')) and
      r->>'ticker' ~ ('^'||series||'-'||to_char(closes_at-shift,'YYMONDD')||'-(B-?[0-9]{1,3}[.]5|T-?[0-9]{1,3})$') and
      jsonb_typeof(r->'priceTicks')='number' and jsonb_typeof(r->'feeTicks')='number' and
      jsonb_typeof(r->'prob')='number',false) then return '{"error":"invalid"}'; end if;
  end loop;
  for r in select value from jsonb_array_elements(results) loop
    if not coalesce(r->>'ticker'=any(w.pending) and r->>'outcome' in ('YES','NO'),false)
      then return '{"error":"invalid"}'; end if;
  end loop;
  insert into boi_private.minute_paper_station as s(city,checked_at,observed_at,state,scans)
    values(w.city,t,observed,args->>'state',1) on conflict(city) do update
    set checked_at=t,observed_at=observed,state=excluded.state,scans=s.scans+1;
  insert into boi_private.minute_paper_fill(city,name,utc_hour,filled_at,ticker,side,price_ticks,fee_ticks,prob,closes)
    select w.city,value->>'name',floor(extract(epoch from t)/3600),t,value->>'ticker',value->>'side',
      (value->>'priceTicks')::int,(value->>'feeTicks')::int,(value->>'prob')::numeric,(value->>'closeAt')::timestamptz
    from jsonb_array_elements(tickets) on conflict(city,name,utc_hour) do nothing;
  update boi_private.minute_paper_fill f set outcome=x.value->>'outcome',settled_at=t
    from jsonb_array_elements(results) x where f.ticker=x.value->>'ticker' and f.outcome is null
      and f.closes<=t-interval '1 minute';
  update boi_private.minute_paper_watch set run_id=null,pending=null where singleton;
  return '{"ok":true}';
exception when data_exception or integrity_constraint_violation then
  return '{"error":"invalid"}';
end $$;
revoke execute on function public.boi_minute_paper(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.boi_minute_paper(text,text,jsonb) to anon;

-- After deployment: update boi_private.minute_paper_watch set enabled=true where singleton;
-- Pause: update boi_private.minute_paper_watch set enabled=false,challenge=null,run_id=null,pending=null where singleton;
-- Remove schedule: select cron.unschedule('boi-minute-paper');
select cron.schedule('boi-minute-paper','* * * * *','select boi_private.minute_paper_tick()');
