-- Run after all migrations. No fixtures, sessions or estimates survive.
begin;
set local time zone 'America/Los_Angeles';
do $test$
declare
  a uuid:=gen_random_uuid(); c uuid:=gen_random_uuid();
  tag text:=left(replace(a::text,'-',''),16);
  owner_email text:='owner_'||tag||'@example.invalid';
  gate text:=gen_random_uuid()::text;
  owner_session text:=jsonb_build_object('sub',a,'session_id',a)::text;
  client_session text:=jsonb_build_object('sub',c,'session_id',c)::text;
  args jsonb:=jsonb_build_object('actor',a,'id',c,'version',1,'status','active','rateBps',1250);
  client_args jsonb:=jsonb_build_object('actor',c);
  this_month timestamptz:=date_trunc('month',now(),'UTC');
  boundary timestamptz:=((this_month at time zone 'UTC')-interval '2 months') at time zone 'UTC';
  r jsonb; i int;
begin
  assert not has_function_privilege('anon','boi_private.boi_member_v1(text,text,jsonb)','execute');
  assert not has_function_privilege('authenticated','boi_private.boi_member_v1(text,text,jsonb)','execute');
  assert not has_table_privilege('authenticated','boi_private.statements','select');
  insert into boi_private.config(owner_email,gate_hash) values(owner_email,encode(sha256(convert_to(gate,'UTF8')),'hex'))
    on conflict(singleton) do update set owner_email=excluded.owner_email,gate_hash=excluded.gate_hash,owner_id=null;
  insert into auth.users(id,email,raw_user_meta_data,email_confirmed_at) values
    (a,owner_email,jsonb_build_object('username','a_'||tag),now()),
    (c,'client_'||tag||'@example.invalid',jsonb_build_object('username','c_'||tag),now());
  insert into auth.sessions(id,user_id) values (a,a),(c,c);
  perform set_config('request.jwt.claims',owner_session,true);
  assert public.boi_member(gate,'manage',args)->>'success'='true';
  args:=args||'{"version":2}';
  perform set_config('request.jwt.claims',client_session,true);
  assert public.boi_member(gate,'accept',client_args||'{"version":2}')->>'success'='true';
  perform set_config('request.jwt.claims',owner_session,true);
  update boi_private.members set accepted_at=boundary-interval '2 days' where id=c;

  -- 4c at 12.5% rounds up to 1c. Two 4c statements together still earn 1c.
  -- A loss brings the estimate to zero. A later peak of $100 ends at $80.
  args:=args||jsonb_build_object('settledAt',boundary-interval '1 microsecond');
  for i in 1..6 loop
    r:=public.boi_member(gate,'settle',args||jsonb_build_object('reference','first-'||i,
      'netCents',(array[4,4,-5,-4,10001,-2000])[i]));
    assert (r->>'commissionCents')::int=(array[1,0,-1,0,1250,-250])[i];
  end loop;
  assert public.boi_member(gate,'ledger',args) @> '{"netCents":8000,"peakCents":8000,"commissionCents":1000}';

  -- The next microsecond is in the next UTC month, still the prior local day.
  -- A new high earns an estimate immediately. Losses can reverse this month
  -- only. The prior $80 high survives a $70 month end.
  args:=args||jsonb_build_object('settledAt',boundary);
  for i in 1..3 loop
    r:=public.boi_member(gate,'settle',args||jsonb_build_object('reference','second-'||i,
      'netCents',(array[1000,-2500,500])[i]));
    assert (r->>'commissionCents')::int=(array[125,-125,0])[i];
  end loop;
  assert public.boi_member(gate,'ledger',args) @> '{"netCents":7000,"peakCents":8000,"commissionCents":1000}';
  assert public.boi_member(gate,'settle',args||jsonb_build_object('reference','late','netCents',1,
    'settledAt',boundary-interval '1 microsecond'))->>'error'='chronology';

  -- A skipped month never wipes a loss. A rate change before the first entry
  -- of the current UTC month requires fresh consent and cannot reprice history.
  args:=args||jsonb_build_object('rateBps',2500,'settledAt',this_month);
  assert public.boi_member(gate,'manage',args)->>'success'='true';
  assert public.boi_member(gate,'settle',args||'{"reference":"stale","netCents":1}')->>'error'='version';
  args:=args||'{"version":3}';
  assert public.boi_member(gate,'settle',args||'{"reference":"early","netCents":1}')->>'error'='consent';
  perform set_config('request.jwt.claims',client_session,true);
  assert public.boi_member(gate,'accept',client_args||'{"version":3}')->>'success'='true';
  perform set_config('request.jwt.claims',owner_session,true);
  update boi_private.members set accepted_at=this_month where id=c;
  assert public.boi_member(gate,'settle',args||jsonb_build_object('reference','before','netCents',1,
    'settledAt',this_month-interval '1 microsecond'))->>'error'='chronology';
  for i in 1..5 loop
    r:=public.boi_member(gate,'settle',args||jsonb_build_object('reference','current-'||i,
      'netCents',(array[900,100,30,-2000,2100])[i]));
    assert (r->>'commissionCents')::int=(array[0,0,8,-8,33])[i];
    -- Even the first entry, with zero estimated commission, fixes the rate.
    assert public.boi_member(gate,'manage',args||'{"rateBps":1200}')->>'error'='rateLocked';
  end loop;
  assert public.boi_member(gate,'settle',args||'{"reference":"CURRENT-5","netCents":2100}')->>'error'='duplicate';
  assert public.boi_member(gate,'ledger',args) @> '{"netCents":8130,"peakCents":8130,"commissionCents":1033}';
  assert public.boi_member(gate,'manage',args||'{"status":"suspended","rateBps":500}')->>'error'='rateLocked';
  assert public.boi_member(gate,'manage',args||'{"status":"suspended"}')->>'success'='true';
  args:=args||'{"version":4}';
  assert public.boi_member(gate,'manage',args||'{"rateBps":500}')->>'error'='rateLocked';
  assert public.boi_member(gate,'manage',args)->>'success'='true';
  args:=args||'{"version":5}';
  assert public.boi_member(gate,'settle',args||'{"reference":"restored","netCents":100}')->>'error'='consent';
  perform set_config('request.jwt.claims',client_session,true);
  assert public.boi_member(gate,'accept',client_args||'{"version":5}')->>'success'='true';
  perform set_config('request.jwt.claims',owner_session,true);
  update boi_private.members set accepted_at=now() where id=c;
  -- Reacceptance within the same month keeps its original opening high.
  r:=public.boi_member(gate,'settle',args||jsonb_build_object('reference','restored','netCents',-130,'settledAt',now()));
  assert r @> '{"success":true,"commissionCents":-33}';
  r:=public.boi_member(gate,'finance',args)->'entries';
  assert r @> jsonb_build_array(
    jsonb_build_object('clientId',c,'reference','first-6','rateBps',1250,'commissionCents',-250),
    jsonb_build_object('clientId',c,'reference','restored','rateBps',2500,'commissionCents',-33));
  assert (select sum((e->>'commissionCents')::bigint) from jsonb_array_elements(r) e where e->>'clientId'=c::text)=1000;
  perform set_config('request.jwt.claims',client_session,true);
  assert public.boi_member(gate,'finance',client_args)->>'error'='forbidden';
  assert public.boi_member(gate,'settle',args||client_args)->>'error'='forbidden';
  r:=public.boi_member(gate,'ledger',client_args);
  assert r @> '{"netCents":8000,"peakCents":8000,"commissionCents":1000}';
  assert jsonb_array_length(r->'entries')=15;
  assert r->'entries'->0 @> '{"reference":"restored","commissionCents":-33}';
end $test$;
select 'UTC month boundaries, rounding, carryforward, reversals and rate locks passed' as test;
rollback;
