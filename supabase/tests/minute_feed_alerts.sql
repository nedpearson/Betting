-- Isolated PostgreSQL fixture only. net.http_post must be a local stub that
-- records its body in net.test_posts. All fixture changes roll back.
begin;
set local plpgsql.check_asserts = on;
do $test$
declare
  gate text:=gen_random_uuid()::text;
  t timestamptz:=clock_timestamp();
  boundary timestamptz;
  station text;
  ttl interval;
  request jsonb;
  job jsonb;
  receipt jsonb;
begin
  if exists(select 1 from boi_private.config) or to_regclass('net.test_posts') is null then
    raise exception 'Requires an empty isolated database with mocked pg_net';
  end if;
  assert not exists(select 1 from net.test_posts);
  assert not has_table_privilege('anon','boi_private.minute_feed_notice','select');
  assert not has_function_privilege('authenticated','boi_private.minute_feed_tick()','execute');
  perform boi_private.minute_feed_tick();
  assert not exists(select 1 from boi_private.minute_feed_notice);

  -- Summer dates still use station standard midnight. Grace lasts only until
  -- the previous valid reading expires. A same-day miss has no grace.
  foreach station in array array['nyc','chi','mia','lax'] loop
    boundary:='2026-07-01 00:02:00+00'::timestamptz+
      case station when 'chi' then interval '6 hours' when 'lax' then interval '8 hours' else interval '5 hours' end;
    ttl:=case station when 'nyc' then interval '90 minutes' else interval '20 minutes' end;
    assert boi_private.minute_feed_reason(station,'NO_FEED',boundary,null,boundary-ttl,boundary) is null;
    assert boi_private.minute_feed_reason(station,'NO_FEED',boundary,null,boundary-ttl-interval '1 second',boundary)='stale';
    assert boi_private.minute_feed_reason(station,'NO_FEED',boundary,null,boundary-interval '1 minute',boundary)='missing';
    assert boi_private.minute_feed_reason(station,'OK',boundary,boundary-ttl,null,boundary) is null;
    assert boi_private.minute_feed_reason(station,'OK',boundary,boundary-ttl-interval '1 second',null,boundary)='stale';
    assert boi_private.minute_feed_reason(station,'OK',boundary-interval '6 minutes',boundary,null,boundary)='collector';
    assert boi_private.minute_feed_reason(station,'ERROR',boundary,boundary,null,boundary)='collector';
  end loop;

  insert into boi_private.config(singleton,owner_email,owner_id,gate_hash)
    values(true,'test@example.invalid',gen_random_uuid(),encode(sha256(convert_to(gate,'UTF8')),'hex'));
  update boi_private.minute_paper_watch set enabled=true where singleton;
  assert found;
  insert into boi_private.weather_exit_device(endpoint,subscription)
    values('https://example.invalid/test','{"endpoint":"https://example.invalid/test"}');
  insert into boi_private.weather_exit_vapid(singleton,keys) values(true,'{"mock":true}');
  insert into boi_private.minute_paper_station(city,state,checked_at,observed_at,scans)
    values('nyc','NO_FEED',t,null,1),('chi','NO_DEPTH',t,t,1),('mia','OK',t,t,1),('lax','NO_QUOTES',t,t,1);
  perform boi_private.minute_feed_tick();
  perform boi_private.minute_feed_tick();
  assert (select count(*)=1 and bool_and(city='nyc' and kind='missing' and attempts=1)
          from boi_private.minute_feed_notice);
  assert (select count(*)=1 from net.test_posts);
  assert (select count(*)=3 from boi_private.minute_feed_state where city<>'all' and not down and last_good=t);
  select jsonb_build_object('token',body->>'feedToken') into request from net.test_posts;
  assert (select body=jsonb_build_object('feedToken',request->>'token') from net.test_posts);
  assert public.boi_minute_feed_notice('wrong','begin',request)->>'error'='denied';
  job:=public.boi_minute_feed_notice(gate,'begin',request);
  assert job#>>'{event,city}'='nyc' and job#>>'{event,kind}'='missing';
  assert job#>>'{devices,0,endpoint}'='https://example.invalid/test' and job->'keys'='{"mock":true}'::jsonb;
  assert public.boi_minute_feed_notice(gate,'begin',request)->>'error'='denied';
  receipt:=jsonb_build_object('claim',job->>'claim','delivered',1,'failed',0);
  assert public.boi_minute_feed_notice(gate,'complete',receipt)->>'ok'='true';
  assert public.boi_minute_feed_notice(gate,'complete',receipt)->>'error'='denied';
  update boi_private.minute_feed_notice set issued_at=t-interval '1 minute';
  perform boi_private.minute_feed_tick();
  assert (select count(*)=1 and bool_and(delivered_at is not null and accepted=1) from boi_private.minute_feed_notice);
  assert (select count(*)=1 from net.test_posts);

  -- A healthy observation recovers even if no orders could be filled.
  delete from net.test_posts;
  update boi_private.minute_paper_station set state='NO_DEPTH',observed_at=t where city='nyc';
  perform boi_private.minute_feed_tick();
  perform boi_private.minute_feed_tick();
  assert (select count(*)=1 from boi_private.minute_feed_notice where city='nyc' and kind='recovered' and last_good=t);
  assert (select count(*)=1 from net.test_posts);
  select jsonb_build_object('token',body->>'feedToken') into request from net.test_posts;
  job:=public.boi_minute_feed_notice(gate,'begin',request);
  receipt:=jsonb_build_object('claim',job->>'claim','delivered',0,'failed',1);
  assert public.boi_minute_feed_notice(gate,'complete',receipt)->>'ok'='true';
  assert (select delivered_at is null and failed=1 from boi_private.minute_feed_notice where kind='recovered');
  delete from net.test_posts;
  update boi_private.minute_feed_notice set issued_at=t-interval '1 minute' where kind='recovered';
  perform boi_private.minute_feed_tick();
  assert (select count(*)=1 and bool_and(body->>'feedToken'<>request->>'token') from net.test_posts);
  select jsonb_build_object('token',body->>'feedToken') into request from net.test_posts;
  update boi_private.minute_feed_notice set issued_at=t-interval '16 seconds' where kind='recovered';
  assert public.boi_minute_feed_notice(gate,'begin',request)->>'error'='denied';

  -- A stopped collector raises a single global incident. On restart, let
  -- the collector revisit the other stations before declaring local failures.
  delete from net.test_posts;
  update boi_private.minute_paper_station set checked_at=t-interval '6 minutes';
  perform boi_private.minute_feed_tick();
  perform boi_private.minute_feed_tick();
  assert (select count(*)=1 and bool_and(city='all' and kind='collector') from boi_private.minute_feed_notice where kind='collector');
  assert (select count(*)=1 from net.test_posts);
  select jsonb_build_object('token',body->>'feedToken') into request from net.test_posts;
  job:=public.boi_minute_feed_notice(gate,'begin',request);
  assert job#>>'{event,city}'='all';
  update boi_private.minute_paper_station set checked_at=clock_timestamp() where city='mia';
  perform boi_private.minute_feed_tick();
  perform boi_private.minute_feed_tick();
  assert (select count(*)=2 from net.test_posts);
  assert (select count(*)=4 from boi_private.minute_feed_notice);
  assert (select superseded and claim is null from boi_private.minute_feed_notice where kind='collector');
  assert (select count(*)=1 from boi_private.minute_feed_notice where city='all' and kind='recovered');
  assert not exists(select 1 from boi_private.minute_feed_state where down);
  receipt:=jsonb_build_object('claim',job->>'claim','delivered',1,'failed',0);
  assert public.boi_minute_feed_notice(gate,'complete',receipt)->>'error'='denied';

  -- A single manual delivery test must never be sent or retried by the monitor.
  insert into boi_private.minute_feed_notice(city,kind,emitted_at,issued_at,attempts)
    values('all','test',t,t-interval '45 seconds',1);
  perform boi_private.minute_feed_tick();
  assert (select attempts=1 and challenge is null from boi_private.minute_feed_notice where kind='test');
  assert (select count(*)=2 from net.test_posts);
end $test$;
rollback;
