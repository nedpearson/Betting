-- Estimates only. This migration never reprices a ledger or accepted terms.
begin;
lock table boi_private.members,boi_private.statements in access exclusive mode;
do $guard$
begin
  if exists(select from boi_private.statements) or exists(
    select from boi_private.members where accepted_at is not null or net<>0 or peak<>0 or commission<>0
  ) then
    raise exception 'Monthly estimates require empty ledgers and no accepted client terms';
  end if;
end $guard$;

alter table boi_private.statements
  drop constraint statements_commission_check,
  add column month_opening_peak bigint not null check(month_opening_peak>=0),
  add column month_estimate bigint not null check(month_estimate>=0),
  add constraint statements_adjustment_check check(commission<=month_estimate and abs(commission)<=abs(net));
comment on column boi_private.statements.commission is
  'Signed change in this UTC month’s estimated commission, in cents. No payment is collected.';
comment on column boi_private.statements.month_opening_peak is
  'Highest cumulative client net at any earlier UTC month end, with a floor of zero cents.';
comment on column boi_private.statements.month_estimate is
  'Estimated commission in cents for this UTC month through this statement.';

-- Replace only the private account delegate. The public wrapper, grants, session
-- checks and other account operations are unchanged.
create or replace function boi_private.boi_member_v1(p_gate text, op text, args jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg boi_private.config;
  uid uuid := auth.uid();
  own boolean;
  email_addr text;
  me boi_private.members;
  target boi_private.members;
  amount bigint;
  previous boi_private.statements;
  opening_peak bigint;
  prior_estimate bigint;
  estimate bigint;
  adjustment bigint;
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
      -- The target row is locked above, as it is for settlement. Suspension
      -- and restoration are allowed but cannot be used to reprice the month.
      if target.rate_bps is distinct from (args->>'rateBps')::int and exists(
        select from boi_private.statements where client=target.id and settled_at>=date_trunc('month',now(),'UTC')
      ) then return '{"error":"rateLocked"}'; end if;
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
      -- Serialize using the member lock. Ties in settlement time are applied
      -- in recording order, including reversals and retries.
      select * into previous from boi_private.statements where client=target.id
        order by settled_at desc,seq desc limit 1;
      if settled is null or settled<target.accepted_at or settled>now() or settled<previous.settled_at then
        return '{"error":"chronology"}';
      end if;

      -- The high-water mark at the start of this UTC month is frozen.
      -- Only the final cumulative net at each month end can raise it.
      if previous.settled_at>=date_trunc('month',settled,'UTC') then
        if previous.rate_bps<>target.rate_bps then return '{"error":"rateLocked"}'; end if;
        opening_peak := previous.month_opening_peak;
        prior_estimate := previous.month_estimate;
      else
        opening_peak := target.peak;
        prior_estimate := 0;
      end if;
      -- Round the whole month's estimate once, then record its signed change.
      -- Same-month losses can reverse at most this month's previous estimate.
      estimate := round(greatest(0,target.net+amount-opening_peak)::numeric*target.rate_bps*0.0001);
      adjustment := estimate-prior_estimate;
      insert into boi_private.statements(client,actor,reference,settled_at,net,commission,version,rate_bps,
                                         accepted_at,month_opening_peak,month_estimate)
        values(target.id,uid,lower(args->>'reference'),settled,amount,adjustment,target.version,target.rate_bps,
               target.accepted_at,opening_peak,estimate)
        on conflict (client,reference) do nothing;
      if not found then return '{"error":"duplicate"}'; end if;
      update boi_private.members set net=net+amount,peak=greatest(opening_peak,net+amount),
        commission=commission+adjustment where id=target.id;
      return jsonb_build_object('success',true,'commissionCents',adjustment);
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
revoke all on function boi_private.boi_member_v1(text,text,jsonb) from public, anon, authenticated;
commit;
