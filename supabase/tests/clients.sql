-- Run in a transaction against the migration. No fixture, session or fee survives.
begin;
do $test$
declare
  a uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
  gen text:=left(replace(a::text,'-',''),14);
  owner text:='owner_'||gen||'@example.invalid';
  gate text:=gen_random_uuid()::text;
  obj jsonb; r jsonb;
  i int;
begin
  insert into boi_private.config(owner_email,gate_hash) values(owner,encode(sha256(convert_to(gate,'UTF8')),'hex'))
    on conflict(singleton) do update set owner_email=excluded.owner_email,gate_hash=excluded.gate_hash,owner_id=null;
  insert into auth.users(id,email,raw_user_meta_data,email_confirmed_at) values
   (a,owner,jsonb_build_object('username','a_'||gen),null),
   (c,'client_'||gen||'@example.invalid',jsonb_build_object('username','c_'||gen,'role','owner','status','active'),now()),
   (b,'other_'||gen||'@example.invalid',jsonb_build_object('username','b_'||gen),now());
  insert into auth.sessions(id,user_id) values (a,a),(c,c),(b,b);
  begin
    perform public.boi_member('invalid','ready');
    raise exception 'Bad gate allowed';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',a,'session_id',a)::text,true);
  assert public.boi_member(gate,'session')->>'error'='signin';
  update auth.users set email_confirmed_at=now() where id=a;
  assert public.boi_member(gate,'session')->>'role'='owner';
  obj:=jsonb_build_object('actor',a,'id',c,'status','active','rateBps',1500,'version',1);
  assert public.boi_member(gate,'manage',obj)->>'success'='true';
  assert public.boi_member(gate,'manage',obj)->>'error'='version';
  assert public.boi_member(gate,'settle',obj||'{"version":2}')->>'error'='consent';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',c,'session_id',c)::text,true);
  assert public.boi_member(gate,'session')->>'role'='client';
  assert public.boi_member(gate,'manage',obj)->>'error'='forbidden';
  assert public.boi_member(gate,'clients',jsonb_build_object('actor',c))->>'error'='consent';
  assert public.boi_member(gate,'accept',jsonb_build_object('actor',c,'version',2))->>'success'='true';
  assert public.boi_member(gate,'clients',jsonb_build_object('actor',c))->>'error'='forbidden';
  assert public.boi_member(gate,'watchlist',jsonb_build_object('actor',c,'ticker','BTC-TEST','save',true))->'tickers'='["BTC-TEST"]'::jsonb;
  assert public.boi_member(gate,'link',jsonb_build_object('actor',c,'sealed',repeat('x',64)))->>'success'='true';
  assert public.boi_member(gate,'connection',jsonb_build_object('actor',b))->>'error'='forbidden';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',b,'session_id',b)::text,true);
  assert public.boi_member(gate,'session')->>'status'='pending';
  assert public.boi_member(gate,'connection',jsonb_build_object('actor',b))->>'error'='forbidden';
  assert public.boi_member(gate,'unlink',jsonb_build_object('actor',b,'id',c))='{}'::jsonb;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',a,'session_id',a)::text,true);
  update boi_private.members set accepted_at=now()-interval '1 hour' where id=c;
  obj:=obj||jsonb_build_object('settledAt',now(),'version',2);
  for i in 1..4 loop
    r:=public.boi_member(gate,'settle',obj||jsonb_build_object('reference','ref'||i,'netCents',(array[10000,-7000,6000,3000])[i]));
    assert (r->>'commissionCents')::int=(array[1500,0,0,300])[i];
  end loop;
  assert public.boi_member(gate,'settle',obj||'{"reference":"REF1","netCents":12}')->>'error'='duplicate';
  assert public.boi_member(gate,'settle',obj||jsonb_build_object('reference','late','netCents',22,'settledAt',now()-interval '1 minute'))->>'error'='chronology';
  assert public.boi_member(gate,'ledger',obj)->>'commissionCents'='1800';
  assert public.boi_member(gate,'manage',obj||'{"rateBps":2000}')->>'success'='true';
  assert public.boi_member(gate,'settle',obj||'{"version":3}')->>'error'='consent';
  assert public.boi_member(gate,'manage',obj||'{"status":"suspended","version":3}')->>'success'='true';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',c,'session_id',c)::text,true);
  assert public.boi_member(gate,'connection',jsonb_build_object('actor',c))->>'error'='forbidden';
  assert public.boi_member(gate,'unlink',jsonb_build_object('actor',c))->>'sealed'=repeat('x',64);
  delete from auth.sessions where id=c;
  assert public.boi_member(gate,'session')->>'error'='signin';
end $test$;
select 'account isolation, revocation and settlement tests passed' as test;
rollback;
