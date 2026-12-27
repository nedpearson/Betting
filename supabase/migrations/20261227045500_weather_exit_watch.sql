-- Owner's read-only weather monitor. The scheduler only carries a single-use
-- random challenge, never a Kalshi credential, account identifier or API key.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create table boi_private.weather_exit_watch (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  challenge bytea, issued_at timestamptz, run_id uuid, started_at timestamptz,
  checked_at timestamptz, positions integer not null default 0,
  signals jsonb not null default '[]', previous jsonb not null default '{}',
  paid_date date, reviews integer not null default 0 check (reviews between 0 and 3)
);
insert into boi_private.weather_exit_watch(singleton) values (true);
create table boi_private.weather_exit_alert (
  id bigint generated always as identity primary key, emitted_at timestamptz not null default now(),
  notice jsonb not null, confirmation text
);
create table boi_private.weather_exit_device (
  endpoint text primary key, subscription jsonb not null, added_at timestamptz not null default now()
);
create table boi_private.weather_exit_vapid (
  singleton boolean primary key default true check (singleton), keys jsonb not null
);
alter table boi_private.weather_exit_watch enable row level security;
alter table boi_private.weather_exit_alert enable row level security;
alter table boi_private.weather_exit_device enable row level security;
alter table boi_private.weather_exit_vapid enable row level security;
revoke all on boi_private.weather_exit_watch,boi_private.weather_exit_alert,boi_private.weather_exit_device,boi_private.weather_exit_vapid from public, anon, authenticated;

create function boi_private.weather_exit_tick() returns void language plpgsql security definer set search_path='' as $$
declare token text := encode(extensions.gen_random_bytes(32),'hex');
begin
  update boi_private.weather_exit_watch set challenge=sha256(convert_to(token,'UTF8')), issued_at=clock_timestamp()
    where singleton and enabled and (started_at is null or started_at < clock_timestamp() - interval '13 seconds');
  if not found then return; end if;
  perform net.http_post(url:='https://betting.bridgebox.ai/api/watch', body:=jsonb_build_object('token',token), timeout_milliseconds:=60000);
end $$;
revoke execute on function boi_private.weather_exit_tick() from public,anon,authenticated;

-- Access requires the existing server gate. Only the owner route can read
-- status or register devices. No service-role key is used.
create function public.boi_weather_exit(p_gate text, op text, args jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  w boi_private.weather_exit_watch%rowtype;
  today date := (clock_timestamp() at time zone 'America/Chicago')::date;
  payload jsonb; aid bigint; events jsonb := '[]'; charge boolean := false;
begin
  if not exists(select 1 from boi_private.config where singleton and owner_id is not null
    and gate_hash=encode(sha256(convert_to(p_gate,'UTF8')),'hex')) then
    return '{"error":"denied"}';
  end if;
  if op='status' then
    select * into w from boi_private.weather_exit_watch;
    return jsonb_build_object('checkedAt',w.checked_at,'positions',w.positions,'signals',w.signals,
      'enabled',w.enabled,'reviews',case when w.paid_date=today then w.reviews else 0 end,
      'publicKey',(select keys->>'publicKey' from boi_private.weather_exit_vapid),
      'alerts',coalesce((select jsonb_agg(a.notice || jsonb_build_object('id',a.id,'at',a.emitted_at,'confirmed',a.confirmation)
        order by a.id desc) from (select * from boi_private.weather_exit_alert where emitted_at>=now()-interval '24 hours' order by id desc limit 20) a),'[]'));
  elsif op='subscribe' then
    insert into boi_private.weather_exit_device(endpoint,subscription) values(args->>'endpoint',args)
      on conflict(endpoint) do update set subscription=excluded.subscription,added_at=now();
    delete from boi_private.weather_exit_device where endpoint in
      (select endpoint from boi_private.weather_exit_device order by added_at desc offset 10);
  elsif op='unsubscribe' then
    delete from boi_private.weather_exit_device where endpoint=args->>'endpoint';
  elsif op='begin' then
    update boi_private.weather_exit_watch set challenge=null,started_at=clock_timestamp(),run_id=gen_random_uuid()
      where singleton and enabled and issued_at > clock_timestamp() - interval '14 seconds'
        and challenge=sha256(convert_to(args->>'token','UTF8')) returning * into w;
    if not found then return '{"error":"denied"}'; end if;
    return jsonb_build_object('runId',w.run_id,'previous',w.previous,
      'needKeys',not exists(select 1 from boi_private.weather_exit_vapid));
  elsif op='save' then
    select * into w from boi_private.weather_exit_watch where singleton for update;
    if not w.enabled or w.run_id is null or w.run_id::text is distinct from args->>'runId'
      or w.started_at < clock_timestamp()-interval '18 seconds' then return '{"error":"obsolete"}'; end if;
    if args->'keys' is not null then
      insert into boi_private.weather_exit_vapid(keys) values(args->'keys') on conflict do nothing;
    end if;
    for payload in select value from jsonb_array_elements(args->'notices') loop
      if (payload->>'closes')::bigint <= extract(epoch from clock_timestamp())*1000 then continue; end if;
      insert into boi_private.weather_exit_alert(notice) values(payload) returning id into aid;
      events := events || jsonb_build_array(payload || jsonb_build_object('id',aid));
    end loop;
    -- Reserve at most one paid batch in this transaction, even if several
    -- positions flip together. A timeout consumes its slot and is not retried.
    if w.paid_date is distinct from today then w.reviews:=0; end if;
    charge:=jsonb_array_length(events)>0 and args->>'canReview'='true' and w.reviews<3;
    update boi_private.weather_exit_watch set previous=args->'previous', signals=args->'signals',
      positions=(args->>'positions')::int, checked_at=clock_timestamp(),started_at=null,run_id=null,
      paid_date=today,reviews=w.reviews+case when charge then 1 else 0 end where singleton;
    delete from boi_private.weather_exit_alert where emitted_at < now()-interval '7 days';
    if jsonb_array_length(events)=0 then return '{"events":[]}'; end if;
    return jsonb_build_object('events',events,'charge',charge,'keys',(select keys from boi_private.weather_exit_vapid),
      'devices',coalesce((select jsonb_agg(subscription) from boi_private.weather_exit_device),'[]'));
  elsif op='confirm' then
    update boi_private.weather_exit_alert set confirmation=left(args->>'confirmation',320)
      where id=(args->>'id')::bigint and confirmation is null and emitted_at>now()-interval '2 minutes';
  else return '{"error":"invalid"}';
  end if;
  return '{"ok":true}';
end $$;
revoke execute on function public.boi_weather_exit(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.boi_weather_exit(text,text,jsonb) to anon;
-- Enable only after deploying the worker. Roll back scheduling by setting
-- enabled=false and calling cron.unschedule('boi-weather-exits').
select cron.schedule('boi-weather-exits','15 seconds','select boi_private.weather_exit_tick()');
