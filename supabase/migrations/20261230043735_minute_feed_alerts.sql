-- Private feed watchdog. Separate from price availability, order depth, model
-- qualification and real accounts. Keep the schedule off until the handler is live.
create table boi_private.minute_feed_state (
  city text primary key check (city in ('nyc','chi','mia','lax','all')),
  last_good timestamptz,
  down boolean not null default false
);
insert into boi_private.minute_feed_state(city) values ('nyc'),('chi'),('mia'),('lax'),('all');

create table boi_private.minute_feed_notice (
  id bigint generated always as identity primary key,
  city text not null references boi_private.minute_feed_state(city),
  kind text not null check (kind in ('missing','stale','collector','recovered') or (kind='test' and city='all')),
  emitted_at timestamptz not null, last_good timestamptz,
  attempts integer not null default 0, issued_at timestamptz, challenge bytea, claim uuid,
  delivered_at timestamptz, accepted integer, failed integer,
  superseded boolean not null default false
);
alter table boi_private.minute_feed_state enable row level security;
alter table boi_private.minute_feed_notice enable row level security;
revoke all on boi_private.minute_feed_state,boi_private.minute_feed_notice from public,anon,authenticated;

-- The inputs are the last valid observation and a separate collector heartbeat.
-- At the standard-time day boundary the prior observation remains evidence of
-- feed health only, until its usual age limit. It never enters the next forecast.
create function boi_private.minute_feed_reason(city_key text, sample_state text, checked timestamptz,
  observed timestamptz, previous_good timestamptz, t timestamptz)
returns text language plpgsql immutable set search_path='' as $$
declare
  ttl interval := case when city_key='nyc' then interval '90 minutes' else interval '20 minutes' end;
  offset_hours int := case city_key when 'chi' then 6 when 'lax' then 8 else 5 end;
  midnight timestamptz := (date_trunc('day',(t at time zone 'UTC') - make_interval(hours=>offset_hours))
    +make_interval(hours=>offset_hours)) at time zone 'UTC';
begin
  if checked is null or checked<t-interval '5 minutes' or checked>t+interval '2 seconds'
    or sample_state='ERROR' then return 'collector'; end if;
  if sample_state='NO_FEED' or observed is null or observed>t+interval '2 seconds' then
    if previous_good<midnight and previous_good>=t-ttl and checked>=midnight then return null; end if;
    if previous_good<t-ttl then return 'stale'; end if;
    return 'missing';
  end if;
  if observed<t-ttl then return 'stale'; end if;
  return null;
end $$;
revoke execute on function boi_private.minute_feed_reason(text,text,timestamptz,timestamptz,timestamptz,timestamptz) from public,anon,authenticated;

create function boi_private.minute_feed_tick() returns void language plpgsql security definer set search_path='' as $$
declare
  t timestamptz := clock_timestamp();
  latest timestamptz;
  blocked boolean;
  issue text;
  good timestamptz;
  r record;
  token text;
begin
  if not pg_try_advisory_xact_lock(852715301) then return; end if;
  if not exists(select 1 from boi_private.config where singleton and owner_id is not null) then return; end if;
  select max(checked_at) into latest from boi_private.minute_paper_station;
  blocked:=latest is null or latest<t-interval '2 minutes' or
    not exists(select 1 from boi_private.minute_paper_watch where singleton and enabled);
  for r in select s.*,p.state,p.checked_at,p.observed_at from boi_private.minute_feed_state s
      left join boi_private.minute_paper_station p using(city) order by s.city loop
    if r.city='all' then
      issue:=case when blocked then 'collector' end;
      good:=latest;
    else
      -- One global outage, not four duplicate station alarms. Give a resumed
      -- round-robin collector time to revisit each station after an interruption.
      if blocked then continue; end if;
      if (r.checked_at is null or r.checked_at<t-interval '5 minutes') and exists(
        select 1 from boi_private.minute_feed_notice where city='all' and kind='recovered'
          and emitted_at>=t-interval '4 minutes') then continue; end if;
      issue:=boi_private.minute_feed_reason(r.city,r.state,r.checked_at,r.observed_at,r.last_good,t);
      good:=case when issue is null then greatest(r.last_good,r.observed_at) else r.last_good end;
      -- During rollover grace, a previously interrupted station needs an actual
      -- valid observation before we declare a recovery.
      if r.down and issue is null and r.observed_at is null then continue; end if;
    end if;
    if r.down<>(issue is not null) then
      update boi_private.minute_feed_notice set superseded=true,challenge=null,claim=null
        where city=r.city and kind<>'test' and not superseded and delivered_at is null;
      insert into boi_private.minute_feed_notice(city,kind,emitted_at,last_good)
        values(r.city,coalesce(issue,'recovered'),t,good);
    end if;
    if r.down<>(issue is not null) or good is distinct from r.last_good then
      update boi_private.minute_feed_state set last_good=good,down=(issue is not null) where city=r.city;
    end if;
  end loop;

  -- Private operator tests are explicitly issued once, never by the scheduler.
  for r in select id from boi_private.minute_feed_notice
      where kind<>'test' and not superseded and delivered_at is null and emitted_at>t-interval '4 minutes'
        and attempts<5 and (issued_at is null or issued_at<t-interval '35 seconds') for update loop
    token:=encode(extensions.gen_random_bytes(32),'hex');
    update boi_private.minute_feed_notice set challenge=sha256(convert_to(token,'UTF8')),
      issued_at=t,attempts=attempts+1,claim=null where id=r.id;
    perform net.http_post(url:='https://betting.bridgebox.ai/api/watch',
      body:=jsonb_build_object('feedToken',token),timeout_milliseconds:=28000);
  end loop;
  delete from boi_private.minute_feed_notice where emitted_at<t-interval '30 days';
end $$;
revoke execute on function boi_private.minute_feed_tick() from public,anon,authenticated;

-- The public RPC requires the existing server gate plus a short-lived, single-use
-- random challenge. It has no generic status or device-list operation.
create function public.boi_minute_feed_notice(p_gate text,op text,args jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  t timestamptz:=clock_timestamp();
  n boi_private.minute_feed_notice%rowtype;
begin
  if not exists(select 1 from boi_private.config where singleton and owner_id is not null
    and gate_hash=encode(sha256(convert_to(p_gate,'UTF8')),'hex')) then return '{"error":"denied"}'; end if;
  if op='begin' and args->>'token' ~ '^[0-9a-f]{64}$' then
    update boi_private.minute_feed_notice set challenge=null,claim=gen_random_uuid()
      where challenge=sha256(convert_to(args->>'token','UTF8')) and not superseded
        and delivered_at is null and issued_at between t-interval '15 seconds' and t
      returning * into n;
    if not found then return '{"error":"denied"}'; end if;
    return jsonb_build_object('claim',n.claim,
      'event',jsonb_build_object('id',n.id,'city',n.city,'kind',n.kind,'at',n.emitted_at,'lastGood',n.last_good),
      'devices',coalesce((select jsonb_agg(subscription) from boi_private.weather_exit_device),'[]'),
      'keys',(select keys from boi_private.weather_exit_vapid where singleton));
  elsif op='complete' and args->>'delivered' ~ '^([0-9]|10)$' and args->>'failed' ~ '^([0-9]|10)$' then
    update boi_private.minute_feed_notice set claim=null,accepted=(args->>'delivered')::int,
      failed=(args->>'failed')::int, delivered_at=case when (args->>'delivered')::int>0 then t end
      where claim::text=args->>'claim' and not superseded and delivered_at is null
        and issued_at between t-interval '35 seconds' and t;
    if found then return '{"ok":true}'; end if;
  end if;
  return '{"error":"denied"}';
end $$;
revoke execute on function public.boi_minute_feed_notice(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.boi_minute_feed_notice(text,text,jsonb) to anon;

-- Activate after release. Pause without deleting history with active:=false.
select cron.alter_job(cron.schedule('boi-minute-feed-alerts','15 seconds','select boi_private.minute_feed_tick()'),active:=false);
