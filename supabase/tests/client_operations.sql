-- Synthetic fixtures only. Roll back all changes, including the temporary gate.
begin;
do $test$
declare
  a uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); b uuid:=gen_random_uuid();
  tag text:=left(replace(a::text,'-',''),16);
  owner_email text:='owner_'||tag||'@example.invalid';
  address text:='client_'||tag||'@example.invalid';
  gate text:=gen_random_uuid()::text;
  admin_args jsonb:=jsonb_build_object('actor',a);
  client_args jsonb:=jsonb_build_object('actor',c);
  other_args jsonb:=jsonb_build_object('actor',b);
  invitation jsonb:=admin_args||jsonb_build_object('email',upper(address),'name','Test client','rateBps',1250);
  ticket jsonb:=client_args||jsonb_build_object('subject','Help','body','Please help with onboarding','clientId',b);
  invite_id uuid; expired uuid; revoked uuid; ticket_id uuid;
  obj jsonb; r jsonb; i int;
begin
  assert not has_schema_privilege('authenticated','boi_private','usage');
  assert not has_function_privilege('anon','boi_private.boi_member_v1(text,text,jsonb)','execute');
  assert not has_function_privilege('authenticated','boi_private.boi_member_v1(text,text,jsonb)','execute');
  assert has_function_privilege('authenticated','public.boi_member(text,text,jsonb)','execute');
  assert (select bool_and(relrowsecurity) from pg_class where relnamespace='boi_private'::regnamespace
    and relname in ('invitations','tickets','messages'));
  insert into boi_private.config(owner_email,gate_hash) values(owner_email,encode(sha256(convert_to(gate,'UTF8')),'hex'))
    on conflict(singleton) do update set owner_email=excluded.owner_email,gate_hash=excluded.gate_hash,owner_id=null;
  insert into auth.users(id,email,raw_user_meta_data,email_confirmed_at) values
    (a,owner_email,jsonb_build_object('username','a_'||tag),now()),
    (b,'other_'||tag||'@example.invalid',jsonb_build_object('username','b_'||tag),now());
  insert into auth.sessions(id,user_id) values (a,a),(b,b);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',a,'session_id',a)::text,true);
  begin
    perform public.boi_member('bad gate','invitations',admin_args);
    raise exception 'Bad gate accepted';
  exception when insufficient_privilege then null; end;
  assert public.boi_member(gate,'invitations',other_args)->>'error'='forbidden';
  assert public.boi_member(gate,'finance')->>'error'='forbidden';
  assert public.boi_member(gate,'invite',invitation||jsonb_build_object('email',owner_email))->>'error'='memberExists';
  assert public.boi_member(gate,'invite',invitation||'{"email":"bad address"}')->>'error'='invalid';
  assert public.boi_member(gate,'invite',invitation||'{"rateBps":10001}')->>'error'='invalid';
  assert public.boi_member(gate,'invite',invitation||jsonb_build_object('name',repeat('n',81)))->>'error'='invalid';
  assert public.boi_member(gate,'invite',invitation)->>'success'='true';
  assert public.boi_member(gate,'invite',invitation||jsonb_build_object('email',address))->>'error'='inviteExists';
  select j into r from jsonb_array_elements(public.boi_member(gate,'invitations',admin_args)->'invitations') j
    where j->>'email'=address;
  assert r @> '{"name":"Test client","rateBps":1250,"status":"invited","clientId":null}';
  revoked:=(r->>'id')::uuid;
  obj:=admin_args||jsonb_build_object('id',revoked);
  assert public.boi_member(gate,'revokeInvite',obj)->>'success'='true';
  assert public.boi_member(gate,'revokeInvite',obj)->>'error'='version';
  assert public.boi_member(gate,'invite',invitation)->>'success'='true';
  update boi_private.invitations set created_at=now()-interval '8 days',expires_at=now()-interval '1 day'
    where email=address and revoked_at is null returning id into expired;
  assert public.boi_member(gate,'invite',invitation)->>'success'='true';
  select id into invite_id from boi_private.invitations where email=address and revoked_at is null and expires_at>now();
  insert into auth.users(id,email,raw_user_meta_data) values (c,address,jsonb_build_object('username','c_'||tag));
  insert into auth.sessions(id,user_id) values (c,c);
  select j into r from jsonb_array_elements(public.boi_member(gate,'invitations',admin_args)->'invitations') j
    where j->>'id'=invite_id::text;
  assert r @> '{"status":"unverified","clientId":null}';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',c,'session_id',c)::text,true);
  assert public.boi_member(gate,'openTicket',ticket)->>'error'='signin';
  update auth.users set email_confirmed_at=now() where id=c;
  assert public.boi_member(gate,'session') @> '{"status":"pending","role":"client","rateBps":0,"acceptedVersion":null}';
  assert public.boi_member(gate,'invitations',client_args)->>'error'='forbidden';
  assert public.boi_member(gate,'invite',invitation)->>'error'='forbidden';
  assert public.boi_member(gate,'finance',client_args)->>'error'='forbidden';
  assert public.boi_member(gate,'openTicket',ticket||'{"body":" "}')->>'error'='invalid';
  assert public.boi_member(gate,'openTicket',ticket||jsonb_build_object('body',repeat('x',1501)))->>'error'='invalid';
  assert public.boi_member(gate,'openTicket',ticket)->>'success'='true';
  r:=public.boi_member(gate,'tickets',client_args)->'tickets'->0;
  assert r->>'clientId'=c::text and r @> '{"subject":"Help","status":"open","messages":[{"author":"client","body":"Please help with onboarding"}]}';
  ticket_id:=(r->>'id')::uuid;
  obj:=jsonb_build_object('id',ticket_id,'status','resolved','body','Please verify your email');
  assert public.boi_member(gate,'ticketStatus',obj||client_args)->>'error'='forbidden';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',b,'session_id',b)::text,true);
  assert public.boi_member(gate,'tickets',other_args||jsonb_build_object('clientId',c))='{"tickets":[]}'::jsonb;
  assert public.boi_member(gate,'replyTicket',other_args||obj)->>'error'='forbidden';
  assert public.boi_member(gate,'replyTicket',admin_args||obj)->>'error'='forbidden';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',a,'session_id',a)::text,true);
  assert public.boi_member(gate,'invite',invitation)->>'error'='memberExists';
  assert public.boi_member(gate,'revokeInvite',admin_args||jsonb_build_object('id',invite_id))->>'error'='version';
  r:=public.boi_member(gate,'invitations',admin_args)->'invitations';
  assert r @> jsonb_build_array(jsonb_build_object('id',revoked,'status','revoked','clientId',null),
    jsonb_build_object('id',expired,'status','expired','clientId',null),
    jsonb_build_object('id',invite_id,'status','registered','clientId',c));
  assert public.boi_member(gate,'tickets',admin_args)->'tickets' @> jsonb_build_array(jsonb_build_object('id',ticket_id,'clientId',c));
  assert public.boi_member(gate,'openTicket',ticket||admin_args)->>'error'='forbidden';
  assert public.boi_member(gate,'replyTicket',obj||admin_args)->>'success'='true';
  assert public.boi_member(gate,'ticketStatus',obj||admin_args)->>'success'='true';
  assert public.boi_member(gate,'replyTicket',obj||admin_args)->>'error'='version';
  assert public.boi_member(gate,'ticketStatus',obj||admin_args||'{"status":"open"}')->>'success'='true';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',c,'session_id',c)::text,true);
  assert public.boi_member(gate,'tickets',client_args)->'tickets'->0->'messages'->1->>'author'='owner';
  assert public.boi_member(gate,'replyTicket',obj||client_args)->>'success'='true';
  for i in 2..5 loop
    assert public.boi_member(gate,'openTicket',ticket)->>'success'='true';
  end loop;
  assert public.boi_member(gate,'openTicket',ticket)->>'error'='limit';
  for i in 7..25 loop
    assert public.boi_member(gate,'replyTicket',obj||client_args)->>'success'='true';
  end loop;
  assert public.boi_member(gate,'replyTicket',obj||client_args)->>'error'='limit';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',a,'session_id',a)::text,true);
  obj:=admin_args||jsonb_build_object('id',c,'version',1,'rateBps',1250,'status','active');
  assert public.boi_member(gate,'manage',obj)->>'success'='true';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',c,'session_id',c)::text,true);
  assert public.boi_member(gate,'accept',client_args||'{"version":2}')->>'success'='true';
  assert public.boi_member(gate,'finance',client_args)->>'error'='forbidden';
  assert public.boi_member(gate,'tickets',client_args)->'tickets'->0->>'clientId'=c::text;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',a,'session_id',a)::text,true);
  update boi_private.members set accepted_at=now()-interval '1 hour' where id=c;
  obj:=obj||jsonb_build_object('settledAt',now(),'version',2);
  assert public.boi_member(gate,'settle',obj||'{"reference":"test1","netCents":2000}')->>'success'='true';
  assert public.boi_member(gate,'settle',obj||'{"reference":"test2","netCents":-800}')->>'success'='true';
  assert public.boi_member(gate,'manage',obj||'{"status":"suspended","rateBps":5000}')->>'error'='rateLocked';
  assert public.boi_member(gate,'manage',obj||'{"status":"suspended"}')->>'success'='true';
  r:=public.boi_member(gate,'finance',admin_args)->'entries';
  assert r @> jsonb_build_array(
    jsonb_build_object('clientId',c,'reference','test1','netCents',2000,'rateBps',1250,'commissionCents',250),
    jsonb_build_object('clientId',c,'reference','test2','netCents',-800,'rateBps',1250,'commissionCents',-100));
  perform set_config('request.jwt.claims',jsonb_build_object('sub',c,'session_id',c)::text,true);
  assert public.boi_member(gate,'tickets',client_args)->>'error'='forbidden';
  assert public.boi_member(gate,'openTicket',ticket)->>'error'='forbidden';
  delete from auth.sessions where id=a;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',a,'session_id',a)::text,true);
  assert public.boi_member(gate,'finance',admin_args)->>'error'='signin';
end $test$;
select 'invitation, ticket isolation, rate limits, finance and revocation tests passed' as test;
rollback;
