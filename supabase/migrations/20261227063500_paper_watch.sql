-- Owner-only paper journal. It has no credentials or connection to an order API.
-- Enable once the worker is deployed. Disabling freezes fills and settlement.
create table boi_private.paper_watch (
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default false, checked_at timestamptz,
  observed bigint not null default 0, last_test_at timestamptz, last_lookup_at timestamptz
);
insert into boi_private.paper_watch(singleton) values (true);
create table boi_private.paper_position (
  ticker text primary key, event text not null, side text not null check(side in ('YES','NO')),
  contracts numeric not null check(contracts>0 and contracts=round(contracts,2)),
  basis numeric not null, closes timestamptz not null, updated_at timestamptz not null default now(),
  sold numeric not null check(sold between 0 and contracts and sold=round(sold,2)),
  fees numeric not null check(fees>=0), proceeds numeric not null check(proceeds>=0),
  last_limit numeric, lookup_at timestamptz, winner text check(winner is null or (winner in ('YES','NO') and sold<contracts)),
  check(ticker ~ '^KXHIGH[A-Z]+-[0-9]{2}[A-Z]{3}[0-9]{2}-(B-?[0-9]{1,3}[.]5|T-?[0-9]{1,3})$'
    and event=split_part(ticker,'-',1)||'-'||split_part(ticker,'-',2)),
  check((sold=0 and fees=0 and proceeds=0 and last_limit is null) or
        (sold>0 and proceeds>0 and last_limit is not null and last_limit>0 and last_limit<1
          and proceeds+fees between last_limit*sold and sold))
);
alter table boi_private.paper_watch enable row level security;
alter table boi_private.paper_position enable row level security;
revoke all on boi_private.paper_watch,boi_private.paper_position from public,anon,authenticated;

create function public.boi_paper_watch(p_gate text, op text, args jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  state boi_private.paper_watch%rowtype;
  batch jsonb; due jsonb; device jsonb; snap bigint; t timestamptz; cohort jsonb;
begin
  if not exists(select 1 from boi_private.config where singleton and owner_id is not null
    and gate_hash=encode(sha256(convert_to(p_gate,'UTF8')),'hex')) then
    return '{"error":"denied"}';
  end if;

  -- Only for server-side dispatch. One known device, never a supplied payload.
  if op='test' then
    select subscription into device from boi_private.weather_exit_device where endpoint=args->>'endpoint';
    if device is null then return '{"error":"unregistered"}'; end if;
    update boi_private.paper_watch set last_test_at=clock_timestamp() where singleton
      and (last_test_at is null or last_test_at<clock_timestamp()-interval '30 seconds');
    if not found then return '{"error":"limited"}'; end if;
    return jsonb_build_object('device',device,'keys',(select keys from boi_private.weather_exit_vapid));
  end if;
  if op='paper-state' then
    if jsonb_typeof(args->'enabled') is distinct from 'boolean' then return '{"error":"invalid"}'; end if;
    update boi_private.paper_watch set enabled=(args->>'enabled')::boolean,checked_at=null,
      observed=floor(extract(epoch from clock_timestamp())*1000)
      where singleton and enabled<>(args->>'enabled')::boolean;
  end if;
  if op in ('paper','paper-state') then
    select * into state from boi_private.paper_watch where singleton;
    return jsonb_build_object('enabled',state.enabled,'checkedAt',state.checked_at,'rows',
      coalesce((select jsonb_agg(jsonb_build_object(
        'ticker',ticker,'side',side,'contracts',contracts,'sold',sold,
        'remaining',case when winner is null then contracts-sold else 0 end,
        'proceeds',proceeds,'fees',fees,'lastLimit',last_limit,'updatedAt',updated_at,
        'status',case when sold=contracts then 'CLOSED' when winner is not null then 'SETTLED' else 'OPEN' end,
        'pnl',case when sold=contracts or winner is not null
          then basis+proceeds+case when winner=side then contracts-sold else 0 end end)
        order by updated_at desc,ticker) from boi_private.paper_position),'[]'::jsonb));
  end if;

  -- Serialize worker snapshots, late responses and pause/resume.
  select * into state from boi_private.paper_watch where singleton for update;
  if not state.enabled then return '{"due":[]}'; end if;
  t:=clock_timestamp();
  if op='tick' then
    snap:=(args->>'observed')::bigint;
    if snap is null or snap<=state.observed or
      extract(epoch from t)*1000-snap not between -2000 and 24999 then return '{"due":[]}'; end if;
    update boi_private.paper_watch set observed=snap,checked_at=t where singleton;
    for batch in select value from jsonb_array_elements(args->'groups') loop
      if not coalesce((batch->>'at')::bigint <= snap and
        extract(epoch from t)*1000-(batch->>'at')::bigint between -2000 and 24999 and
        (batch->>'closes')::bigint>extract(epoch from t)*1000 and
        jsonb_array_length(batch->'rows') between 1 and 6,false) then continue; end if;

      -- Keep the original basket and basis. A changed real holding cannot turn
      -- a paired paper trade into a standalone exit or change a past result.
      select jsonb_agg(jsonb_build_array(ticker,side,contracts,basis) order by ticker)
        into cohort from boi_private.paper_position where event=batch->>'event';
      if cohort is not null and cohort is distinct from (
        select jsonb_agg(jsonb_build_array(r->'ticker',r->'side',r->'contracts',r->'basis') order by r->>'ticker')
        from jsonb_array_elements(batch->'rows') r) then continue; end if;
      insert into boi_private.paper_position as p
        (ticker,event,side,contracts,basis,closes,sold,fees,proceeds,last_limit,updated_at)
        select r->>'ticker',batch->>'event',r->>'side',(r->>'contracts')::numeric,(r->>'basis')::numeric,
          to_timestamp((batch->>'closes')::bigint/1000.0),(r->>'sold')::numeric,
          (r->>'fees')::numeric,(r->>'proceeds')::numeric,(r->>'limit')::numeric,t
          from jsonb_array_elements(batch->'rows') r
        on conflict(ticker) do update set sold=excluded.sold,fees=excluded.fees,
          proceeds=excluded.proceeds,last_limit=excluded.last_limit,updated_at=t
          where p.sold=0 and excluded.sold>0 and p.winner is null and p.closes=excluded.closes and p.closes>t;
    end loop;

    if state.last_lookup_at is null or state.last_lookup_at<=t-interval '1 minute' then
      with picked as (
        update boi_private.paper_position set lookup_at=t where ticker in
          (select ticker from boi_private.paper_position where winner is null and sold<contracts
            and closes<=t-interval '1 minute' order by lookup_at nulls first,closes,ticker limit 3)
          returning ticker)
      select jsonb_agg(ticker) into due from picked;
      if due is not null then update boi_private.paper_watch set last_lookup_at=t where singleton; end if;
    end if;
    return jsonb_build_object('due',coalesce(due,'[]'::jsonb));
  elsif op='settle' then
    update boi_private.paper_position p set winner=r->>'winner',updated_at=t
      from jsonb_array_elements(args->'rows') r where p.ticker=r->>'ticker' and r->>'winner' in ('YES','NO')
        and p.winner is null and p.sold<p.contracts and p.closes<=t-interval '1 minute'
        and p.lookup_at>=t-interval '30 seconds';
    return '{"ok":true}';
  end if;
  return '{"error":"invalid"}';
end $$;
revoke execute on function public.boi_paper_watch(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.boi_paper_watch(text,text,jsonb) to anon;
