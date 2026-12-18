-- The server authenticates through Supabase Auth with the caller's own token.
-- A second server-only capability protects the pre-login directory and RPC.
begin;
create schema boi_private;
revoke all on schema boi_private from public, anon, authenticated;
create table boi_private.config (
  singleton boolean primary key default true check(singleton),
  owner_email text not null,
  owner_id uuid unique,
  gate_hash text not null check(gate_hash ~ '^[0-9a-f]{64}$')
);
create table boi_private.members (
  id uuid primary key references auth.users on delete cascade,
  username text unique not null check(username ~ '^[a-z][a-z0-9_]{2,31}$'),
  status text not null default 'pending' check(status in ('pending','active','suspended')),
  rate_bps int not null default 0 check(rate_bps between 0 and 10000),
  version int not null default 1,
  accepted_at timestamptz,
  net bigint not null default 0,
  peak bigint not null default 0,
  commission bigint not null default 0
);
create table boi_private.events (
  seq bigint generated always as identity primary key,
  actor uuid not null, client uuid not null,
  action text not null, version int not null, rate_bps int not null,
  at timestamptz not null default clock_timestamp()
);
create table boi_private.statements (
  seq bigint generated always as identity primary key,
  client uuid not null references boi_private.members, actor uuid not null,
  reference text not null check(reference ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$'),
  settled_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  net bigint not null check(net between -1000000000 and 1000000000),
  commission bigint not null check(commission>=0),
  version int not null, rate_bps int not null, accepted_at timestamptz not null,
  unique (client,reference)
);
create index on boi_private.statements(client,settled_at desc);
create table boi_private.links (
  client uuid primary key references boi_private.members on delete cascade,
  sealed text not null check(length(sealed) between 30 and 40000),
  revision uuid not null default gen_random_uuid()
);
create table boi_private.throttle (
  bucket text primary key, until_at timestamptz not null, requests int not null
);
alter table boi_private.config enable row level security;
alter table boi_private.members enable row level security;
alter table boi_private.events enable row level security;
alter table boi_private.statements enable row level security;
alter table boi_private.links enable row level security;
alter table boi_private.throttle enable row level security;
revoke all on all tables in schema boi_private from public, anon, authenticated;

-- Username is only a login handle. No status, fee or privilege comes from metadata.
create function boi_private.on_signup() returns trigger language plpgsql
security definer set search_path = '' as $$
declare handle text := lower(new.raw_user_meta_data->>'username');
begin
  if handle is not null then
    insert into boi_private.members(id,username) values(new.id,handle);
  end if;
  return new;
end $$;
revoke execute on function boi_private.on_signup() from public, anon, authenticated;
create trigger boi_new_member after insert on auth.users
for each row execute function boi_private.on_signup();

create function boi_private.profile(m boi_private.members, address text) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id',m.id,'email',address,'username',m.username,
    'status',m.status,'role','client','rateBps',m.rate_bps,'feeVersion',m.version,
    'acceptedVersion',case when m.accepted_at is not null then m.version end,
    'acceptedAt',m.accepted_at,'netCents',m.net,'peakCents',m.peak,'commissionCents',m.commission)
$$;
revoke execute on function boi_private.profile(boi_private.members,text) from public, anon, authenticated;

create function public.boi_member(p_gate text, op text, args jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg boi_private.config;
  uid uuid := auth.uid();
  own boolean;
  email_addr text;
  me boi_private.members;
  target boi_private.members;
  amount bigint;
  charge bigint;
  settled timestamptz;
  outcome jsonb;
  n int;
begin
  select * into cfg from boi_private.config where singleton;
  if not found or encode(sha256(convert_to(p_gate,'UTF8')),'hex') is distinct from cfg.gate_hash then
    raise insufficient_privilege;
  end if;
  if op='ready' then return '{"ok":true}'; end if;
  if op='preflight' then
    delete from boi_private.throttle where until_at < now();
    insert into boi_private.throttle as t values(args->>'bucket', now()+interval '10 minutes', 1)
      on conflict (bucket) do update set requests=t.requests+1 returning requests into n;
    if n > 25 then return '{"error":"limit"}'; end if;
    select u.email into email_addr from boi_private.members m join auth.users u on u.id=m.id
      where m.username=args->>'username' and u.deleted_at is null;
    return jsonb_build_object('email',email_addr);
  end if;

  select lower(u.email) into email_addr from auth.users u join auth.sessions s on s.user_id=u.id
    where u.id=uid and s.id=(auth.jwt()->>'session_id')::uuid
    and u.email_confirmed_at is not null and u.deleted_at is null
    and (u.banned_until is null or u.banned_until <= now()) and (s.not_after is null or s.not_after>now());
  if email_addr is null then return '{"error":"signin"}'; end if;
  if cfg.owner_id is null and cfg.owner_email=email_addr then
    update boi_private.config set owner_id=uid where singleton and owner_id is null;
    select * into cfg from boi_private.config where singleton;
  end if;
  own := coalesce(cfg.owner_id=uid and cfg.owner_email=email_addr,false);
  if cfg.owner_id=uid and not own then return '{"error":"forbidden"}'; end if;
  select * into me from boi_private.members where id=uid;
  if not found then
    insert into boi_private.members(id,username) values(uid,'user_' || left(replace(uid::text,'-',''),24))
      on conflict (id) do nothing;
    select * into me from boi_private.members where id=uid;
  end if;
  if op='session' then
    outcome := boi_private.profile(me,email_addr);
    if own then outcome := outcome || '{"role":"owner","status":"active"}'::jsonb; end if;
    return outcome;
  end if;
  if args->>'actor' is distinct from uid::text then return '{"error":"forbidden"}'; end if;

  if own and op='clients' then
    return jsonb_build_object('clients',coalesce((select jsonb_agg(boi_private.profile(m,u.email)
      order by m.status='pending' desc,m.username) from boi_private.members m join auth.users u on u.id=m.id
      where m.id<>uid and u.email_confirmed_at is not null and u.deleted_at is null),'[]'));
  end if;
  if own and op in ('manage','settle','ledger','resetAddress') then
    select m.* into target from boi_private.members m join auth.users u on u.id=m.id
      where m.id=(args->>'id')::uuid and m.id<>uid and u.email_confirmed_at is not null
      and u.deleted_at is null for update of m;
    if not found then return '{"error":"forbidden"}'; end if;
    if op='resetAddress' then
      insert into boi_private.events(actor,client,action,version,rate_bps)
        values(uid,target.id,'reset-request',target.version,target.rate_bps);
      return jsonb_build_object('email',(select email from auth.users where id=target.id));
    end if;
    if op<>'ledger' and target.version is distinct from (args->>'version')::int then return '{"error":"version"}'; end if;
    if op='manage' then
      if target.status is distinct from args->>'status' or target.rate_bps is distinct from (args->>'rateBps')::int then
        update boi_private.members set status=args->>'status',rate_bps=(args->>'rateBps')::int,
          version=version+1,accepted_at=null where id=target.id returning * into target;
        insert into boi_private.events(actor,client,action,version,rate_bps)
          values(uid,target.id,target.status,target.version,target.rate_bps);
      end if;
      return '{"success":true}';
    end if;
    if op='settle' then
      if target.status<>'active' or target.accepted_at is null then return '{"error":"consent"}'; end if;
      amount := (args->>'netCents')::bigint;
      settled := (args->>'settledAt')::timestamptz;
      if settled < target.accepted_at or settled>now() or exists(
         select from boi_private.statements where client=target.id and settled_at>settled) then
        return '{"error":"chronology"}';
      end if;
      -- Charge only once on new cumulative highs. Never reset losses on rate changes.
      charge := round(greatest(0,target.net+amount-target.peak)::numeric*target.rate_bps/10000);
      insert into boi_private.statements(client,actor,reference,settled_at,net,commission,version,rate_bps,accepted_at)
        values(target.id,uid,lower(args->>'reference'),settled,amount,charge,target.version,target.rate_bps,target.accepted_at)
        on conflict (client,reference) do nothing;
      if not found then return '{"error":"duplicate"}'; end if;
      update boi_private.members set net=net+amount,peak=greatest(peak,net+amount),commission=commission+charge
        where id=target.id;
      return jsonb_build_object('success',true,'commissionCents',charge);
    end if;
  elsif not own then
    select * into target from boi_private.members where id=uid for update;
    if op='unlink' then
      delete from boi_private.links where client=uid returning jsonb_build_object('sealed',sealed) into outcome;
      return coalesce(outcome,'{}');
    end if;
    if target.status<>'active' then return '{"error":"forbidden"}'; end if;
    if op='accept' then
      if target.version is distinct from (args->>'version')::int then return '{"error":"version"}'; end if;
      if target.accepted_at is null then
        update boi_private.members set accepted_at=clock_timestamp() where id=uid;
        insert into boi_private.events(actor,client,action,version,rate_bps)
          values(uid,uid,'accept',target.version,target.rate_bps);
      end if;
      return '{"success":true}';
    end if;
    if target.accepted_at is null and op<>'ledger' then return '{"error":"consent"}'; end if;
    if op='link' then
      insert into boi_private.links as l(client,sealed) values(uid,args->>'sealed')
        on conflict (client) do update set sealed=excluded.sealed,revision=gen_random_uuid()
        where l.revision=(args->>'revision')::uuid;
      if not found then return '{"error":"version"}'; end if;
      return '{"success":true}';
    end if;
    if op='rotate' then
      update boi_private.links set sealed=args->>'sealed', revision=gen_random_uuid()
        where client=uid and revision=(args->>'revision')::uuid;
      if not found then return '{"error":"version"}'; end if;
      return '{"success":true}';
    end if;
    if op='connection' then
      return coalesce((select jsonb_build_object('sealed',sealed,'revision',revision)
        from boi_private.links where client=uid),'{}');
    end if;
  else
    return '{"error":"forbidden"}';
  end if;

  if op='ledger' then
    return jsonb_build_object('netCents',target.net,'peakCents',target.peak,'commissionCents',target.commission,
      'entries',coalesce((select jsonb_agg(jsonb_build_object('reference',reference,'settledAt',settled_at,
        'netCents',net,'rateBps',rate_bps,'commissionCents',commission) order by seq desc)
        from boi_private.statements where client=target.id),'[]'));
  end if;
  if not own and op='watchlist' then
    if args ? 'ticker' then
      if (args->>'ticker') !~ '^[A-Z0-9][A-Z0-9._-]{1,99}$' then return '{"error":"invalid"}'; end if;
      if (args->>'save')::boolean then
        if (select count(*) from public.user_watchlists where user_id=uid)>=200 then return '{"error":"limit"}'; end if;
        insert into public.user_watchlists(user_id,ticker) values(uid,args->>'ticker') on conflict do nothing;
      else
        delete from public.user_watchlists where user_id=uid and ticker=args->>'ticker';
      end if;
    end if;
    return jsonb_build_object('tickers',coalesce((select jsonb_agg(ticker order by created_at desc)
      from public.user_watchlists where user_id=uid),'[]'));
  end if;
  return '{"error":"forbidden"}';
end $$;
revoke all on function public.boi_member(text,text,jsonb) from public;
grant execute on function public.boi_member(text,text,jsonb) to anon, authenticated;
commit;
