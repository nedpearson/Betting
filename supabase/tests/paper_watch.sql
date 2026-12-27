-- Synthetic data only, on an isolated database after applying migrations.
begin;
do $test$
declare
  gate text:=gen_random_uuid()::text;
  epoch bigint:=floor(extract(epoch from clock_timestamp())*1000);
  tick jsonb; result jsonb; batch jsonb;
  endpoint_arg jsonb:='{"endpoint":"https://example.invalid/device"}';
begin
  assert not has_table_privilege('anon','boi_private.paper_position','select');
  assert not has_table_privilege('authenticated','boi_private.paper_position','insert');
  insert into boi_private.config(singleton,owner_email,owner_id,gate_hash)
    values(true,'paper@example.invalid',gen_random_uuid(),encode(sha256(convert_to(gate,'UTF8')),'hex'))
    on conflict(singleton) do update set owner_id=excluded.owner_id,gate_hash=excluded.gate_hash;
  assert public.boi_paper_watch('wrong','paper')->>'error'='denied';
  assert public.boi_paper_watch(gate,'paper-state','{"enabled":1}')->>'error'='invalid';
  assert public.boi_paper_watch(gate,'test',endpoint_arg)->>'error'='unregistered';
  insert into boi_private.weather_exit_device(endpoint,subscription) values(endpoint_arg->>'endpoint',endpoint_arg);
  assert public.boi_paper_watch(gate,'test',endpoint_arg)->'device'=endpoint_arg;
  assert public.boi_paper_watch(gate,'test',endpoint_arg)->>'error'='limited';
  assert public.boi_paper_watch(gate,'paper')->>'enabled'='false';
  batch:=jsonb_build_object('event','KXHIGHNY-28JAN15','at',epoch,'closes',epoch+40000,'rows','[
    {"ticker":"KXHIGHNY-28JAN15-B42.5","side":"NO","contracts":8.1,"basis":-1.54,"sold":3.85,"fees":0.0673,"proceeds":1.9347,"limit":0.52},
    {"ticker":"KXHIGHNY-28JAN15-T42","side":"NO","contracts":4.25,"basis":-1.4,"sold":0,"fees":0,"proceeds":0,"limit":null}]'::jsonb);
  tick:=jsonb_build_object('observed',epoch,'groups',jsonb_build_array(batch));
  perform public.boi_paper_watch(gate,'tick',tick);
  assert not exists(select 1 from boi_private.paper_position);
  perform public.boi_paper_watch(gate,'paper-state','{"enabled":true}');
  epoch:=floor(extract(epoch from clock_timestamp())*1000)+1;
  tick:=jsonb_set(tick,'{observed}',to_jsonb(epoch));
  perform public.boi_paper_watch(gate,'tick',jsonb_set(tick,'{groups,0,at}',to_jsonb(epoch-30000)));
  assert not exists(select 1 from boi_private.paper_position);
  tick:=jsonb_set(tick,'{observed}',to_jsonb(epoch+1));
  perform public.boi_paper_watch(gate,'tick',tick);
  assert (select count(*)=2 from boi_private.paper_position);
  assert public.boi_paper_watch(gate,'paper')#>>'{rows,0,remaining}'='4.25';
  assert public.boi_paper_watch(gate,'paper')::text !~ 'basis|device|keys';
  -- New quotes must not reprice an existing fill, even if the book improves.
  tick:=jsonb_set(tick,'{groups,0,rows,0,proceeds}','2');
  perform public.boi_paper_watch(gate,'tick',jsonb_set(tick,'{observed}',to_jsonb(epoch+2)));
  assert (select proceeds=1.9347 from boi_private.paper_position where sold>0);
  tick:=jsonb_set(tick,'{groups,0,rows,1}',(batch#>'{rows,1}')||'{"sold":4.25,"fees":0.05,"proceeds":2.5,"limit":0.6}');
  -- A changed basket or replay cannot cause a simulated exit.
  perform public.boi_paper_watch(gate,'tick',jsonb_set(tick,'{observed}',to_jsonb(epoch+3)) #- '{groups,0,rows,0}');
  perform public.boi_paper_watch(gate,'tick',tick);
  assert (select sold=0 from boi_private.paper_position where ticker like '%-T42');
  perform public.boi_paper_watch(gate,'tick',jsonb_set(tick,'{observed}',to_jsonb(epoch+4)));
  result:=public.boi_paper_watch(gate,'paper');
  assert result#>>'{rows,0,status}'='CLOSED' and (result#>>'{rows,0,pnl}')::numeric=1.1;
  update boi_private.paper_position set closes=now()-interval '10 minutes';
  result:=public.boi_paper_watch(gate,'tick',jsonb_build_object('observed',epoch+5,'groups','[]'::jsonb));
  assert result->'due'='["KXHIGHNY-28JAN15-B42.5"]';
  assert public.boi_paper_watch(gate,'tick',jsonb_build_object('observed',epoch+6,'groups','[]'::jsonb))->'due'='[]';
  perform public.boi_paper_watch(gate,'settle','{"rows":[{"ticker":"KXHIGHNY-28JAN15-B42.5","winner":"NO"}]}');
  perform public.boi_paper_watch(gate,'settle','{"rows":[{"ticker":"KXHIGHNY-28JAN15-B42.5","winner":"YES"}]}');
  result:=public.boi_paper_watch(gate,'paper');
  assert result#>>'{rows,0,status}'='SETTLED' and (result#>>'{rows,0,pnl}')::numeric=4.6447;
  assert result#>>'{rows,0,remaining}'='0';
  assert public.boi_paper_watch(gate,'paper-state','{"enabled":false}')->>'enabled'='false';
end $test$;
rollback;
