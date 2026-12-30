-- Synthetic rows on an isolated, empty test database only. Never calls pg_net.
begin;
do $test$
declare
  gate text:=gen_random_uuid()::text;
  token text:=repeat('a',64);
  t timestamptz:=clock_timestamp();
  west boolean:=extract(hour from t at time zone 'UTC')=4;
  city_key text:=case when west then 'lax' else 'nyc' end;
  local_now timestamp:=(t at time zone 'UTC')-case when west then interval '8 hours' else interval '5 hours' end;
  contract text:=case when west then 'KXHIGHLAX-' else 'KXHIGHNY-' end||to_char(local_now,'YYMONDD')||'-T52';
  closing timestamptz:=t-(local_now-date_trunc('day',local_now))+interval '23 hours 59 minutes';
  job jsonb; payload jsonb; ticket jsonb; report jsonb; bot jsonb;
begin
  if exists(select 1 from boi_private.config) then raise exception 'Use an empty isolated database'; end if;
  assert not has_table_privilege('anon','boi_private.minute_paper_fill','select');
  assert not has_table_privilege('authenticated','boi_private.minute_paper_watch','update');
  assert not has_function_privilege('anon','boi_private.minute_paper_tick()','execute');
  insert into boi_private.config(singleton,owner_email,owner_id,gate_hash)
    values(true,'test@example.invalid',gen_random_uuid(),encode(sha256(convert_to(gate,'UTF8')),'hex'));
  assert public.boi_minute_paper('wrong','status')->>'error'='denied';
  assert public.boi_minute_paper(gate,'begin',jsonb_build_object('token',token))->>'error'='denied';
  report:=public.boi_minute_paper(gate,'status');
  assert report->>'paperOnly'='true' and report->'stations'='[]' and jsonb_array_length(report->'bots')=3;
  assert report#>'{bots,0,netUsd}'='null'::jsonb;
  update boi_private.minute_paper_watch set city=city_key,enabled=true,issued_at=t-interval '1 minute',
    challenge=sha256(convert_to(token,'UTF8'));
  assert public.boi_minute_paper(gate,'begin',jsonb_build_object('token',token))->>'error'='denied';
  update boi_private.minute_paper_watch set issued_at=t;
  job:=public.boi_minute_paper(gate,'begin',jsonb_build_object('token',token));
  assert job->>'city'=city_key and job->'pending'='[]';
  assert public.boi_minute_paper(gate,'begin',jsonb_build_object('token',token))->>'error'='denied';
  ticket:=jsonb_build_object('ticker',contract,'side','YES','priceTicks',4400,'feeTicks',200,
    'name','minute','prob',0.53,'closeAt',closing);
  payload:=jsonb_build_object('runId',job->>'runId','state','OK','observedAt',t,
    'tickets',jsonb_build_array(ticket,ticket||'{"name":"market","side":"NO"}'::jsonb),'results','[]'::jsonb);
  assert public.boi_minute_paper(gate,'save',payload||'{"state":"NO_FEED"}'::jsonb)->>'error'='invalid';
  assert public.boi_minute_paper(gate,'save',jsonb_set(payload,'{tickets,1,prob}','2'))->>'error'='invalid';
  assert not exists(select 1 from boi_private.minute_paper_station);
  assert public.boi_minute_paper(gate,'save',payload)->>'ok'='true';
  assert public.boi_minute_paper(gate,'save',payload)->>'error'='obsolete';
  update boi_private.minute_paper_watch set challenge=sha256(convert_to(token,'UTF8')),issued_at=clock_timestamp();
  job:=public.boi_minute_paper(gate,'begin',jsonb_build_object('token',token));
  assert job->'pending'='[]';
  payload:=jsonb_set(payload,'{runId}',job->'runId');
  assert public.boi_minute_paper(gate,'save',jsonb_set(payload,'{tickets,0,priceTicks}','4300'))->>'ok'='true';
  assert (select count(*)=2 and min(price_ticks)=4400 from boi_private.minute_paper_fill);
  update boi_private.minute_paper_fill set filled_at=t-interval '1 hour',closes=t-interval '2 minutes';
  update boi_private.minute_paper_watch set challenge=sha256(convert_to(token,'UTF8')),issued_at=clock_timestamp();
  job:=public.boi_minute_paper(gate,'begin',jsonb_build_object('token',token));
  assert job->'pending'=jsonb_build_array(contract);
  payload:=jsonb_build_object('runId',job->>'runId','state','NO_FEED','observedAt',null,'tickets','[]'::jsonb,
    'results',jsonb_build_array(jsonb_build_object('ticker',contract,'outcome','YES')));
  assert public.boi_minute_paper(gate,'save',payload)->>'ok'='true';
  report:=public.boi_minute_paper(gate,'status');
  assert report#>>'{stations,0,state}'='NO_FEED' and report#>>'{stations,0,scans}'='3';
  assert report::text !~ 'ticker|challenge|token|prob|priceTicks|outcome';
  for bot in select value from jsonb_array_elements(report->'bots') loop
    if bot->>'name'='gap' then
      assert bot->>'filled'='0' and bot->'netUsd'='null'::jsonb;
    else
      assert bot->>'filled'='1' and bot->>'settled'='1';
      assert (bot->>'netUsd')::numeric=case when bot->>'name'='minute' then 0.535 else -0.465 end;
    end if;
  end loop;
  update boi_private.minute_paper_watch set challenge=sha256(convert_to(token,'UTF8')),issued_at=clock_timestamp();
  job:=public.boi_minute_paper(gate,'begin',jsonb_build_object('token',token));
  assert job->'pending'='[]';
  payload:=jsonb_set(jsonb_set(payload,'{runId}',job->'runId'),'{results,0,outcome}','"NO"');
  assert public.boi_minute_paper(gate,'save',payload)->>'error'='invalid';
  assert (select bool_and(outcome='YES') from boi_private.minute_paper_fill);
end $test$;
rollback;
