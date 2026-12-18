-- An invitation tracks outreach only. It cannot sign anyone in, approve access,
-- change a rate or substitute for the client's acceptance of the current terms.
begin;
create table boi_private.invitations (
  id uuid primary key default gen_random_uuid(),
  actor uuid not null,
  email text not null check(length(email) <= 254 and email = lower(email)),
  name text not null check(length(name) <= 80),
  rate_bps int not null check(rate_bps between 0 and 10000),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  revoked_at timestamptz
);
create index on boi_private.invitations(email,expires_at) where revoked_at is null;

create table boi_private.tickets (
  id uuid primary key default gen_random_uuid(),
  client uuid not null references boi_private.members on delete cascade,
  subject text not null check(length(subject) between 1 and 100),
  status text not null default 'open' check(status in ('open','resolved')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on boi_private.tickets(client,created_at);
create table boi_private.messages (
  seq bigint generated always as identity primary key,
  ticket uuid not null references boi_private.tickets on delete cascade,
  actor uuid not null,
  body text not null check(length(body) between 1 and 1500),
  created_at timestamptz not null default clock_timestamp()
);
create index on boi_private.messages(ticket,seq);
create index on boi_private.messages(actor,created_at);
alter table boi_private.invitations enable row level security;
alter table boi_private.tickets enable row level security;
alter table boi_private.messages enable row level security;
revoke all on boi_private.invitations,boi_private.tickets,boi_private.messages from public, anon, authenticated;

-- A verified match remains visible after expiry. Revoked invitations and
-- registrations confirmed after the deadline can never supply a client ID.
create view boi_private.invitation_progress with (security_invoker=true) as
  select i.*, case
    when i.revoked_at is not null then 'revoked'
    when u.email_confirmed_at <= i.expires_at then 'registered'
    when i.expires_at <= now() then 'expired'
    when u.id is not null then 'unverified'
    else 'invited' end as status,
    case when i.revoked_at is null and u.email_confirmed_at <= i.expires_at then u.id end as client_id
  from boi_private.invitations i
  left join auth.users u on lower(u.email)=i.email and u.deleted_at is null;
revoke all on boi_private.invitation_progress from public, anon, authenticated;

-- Keep the original function as the single authority for session verification,
-- the server gate and all existing operations. Never expose the private delegate.
alter function public.boi_member(text,text,jsonb) set schema boi_private;
alter function boi_private.boi_member(text,text,jsonb) rename to boi_member_v1;
revoke all on function boi_private.boi_member_v1(text,text,jsonb) from public, anon, authenticated;

create function public.boi_member(p_gate text, op text, args jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me jsonb;
  uid uuid := auth.uid();
  own boolean;
  addr text;
  label text;
  subject_text text;
  msg text;
  thread boi_private.tickets;
begin
  if op is null or op not in ('invitations','invite','revokeInvite','finance','tickets','openTicket','replyTicket','ticketStatus') then
    return boi_private.boi_member_v1(p_gate,op,args);
  end if;
  me := boi_private.boi_member_v1(p_gate,'session');
  if me ? 'error' then return me; end if;
  if uid is null or args->>'actor' is distinct from uid::text then return '{"error":"forbidden"}'; end if;
  own := me->>'role'='owner';
  if not own and (op not in ('tickets','openTicket','replyTicket') or me->>'status'='suspended') then
    return '{"error":"forbidden"}';
  end if;

  if op='invitations' then
    return jsonb_build_object('invitations', coalesce((select jsonb_agg(jsonb_build_object(
      'id',i.id,'email',i.email,'name',i.name,'rateBps',i.rate_bps,'createdAt',i.created_at,
      'expiresAt',i.expires_at,'status',i.status,'clientId',i.client_id) order by i.created_at desc,i.id)
      from boi_private.invitation_progress i),'[]'));
  end if;
  if op='finance' then
    return jsonb_build_object('entries',coalesce((select jsonb_agg(jsonb_build_object(
      'clientId',s.client,'reference',s.reference,'settledAt',s.settled_at,
      'netCents',s.net,'rateBps',s.rate_bps,'commissionCents',s.commission)
      order by s.settled_at desc,s.seq desc) from boi_private.statements s where s.client<>uid),'[]'));
  end if;
  if op='tickets' then
    return jsonb_build_object('tickets',coalesce((select jsonb_agg(jsonb_build_object(
      'id',t.id,'clientId',t.client,'subject',t.subject,'status',t.status,'updatedAt',t.updated_at,
      'messages',(select jsonb_agg(jsonb_build_object('body',m.body,'createdAt',m.created_at,
        'author',case when m.actor=t.client then 'client' else 'owner' end) order by m.seq)
        from boi_private.messages m where m.ticket=t.id)) order by t.updated_at desc,t.id)
      from boi_private.tickets t where own or t.client=uid),'[]'));
  end if;

  -- Serialize writes by this actor, including checks for concurrent duplicate
  -- invitations, changes to account status and support request limits.
  perform 1 from boi_private.members where id=uid and (own or status in ('active','pending')) for update;
  if not found then return '{"error":"forbidden"}'; end if;
  if op in ('revokeInvite','replyTicket','ticketStatus') and
    coalesce(args->>'id','') !~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' then
    return '{"error":"invalid"}';
  end if;
  if op='invite' then
    addr := lower(btrim(args->>'email'));
    label := coalesce(btrim(args->>'name'),'');
    if jsonb_typeof(args->'email') is distinct from 'string' or length(addr)>254 or
      addr !~ '^[^@[:space:][:cntrl:]]+@[^@[:space:][:cntrl:]]+[.][^@[:space:][:cntrl:]]+$' or
      (args ? 'name' and jsonb_typeof(args->'name')<>'string') or length(label)>80 or label ~ '[[:cntrl:]]' or
      jsonb_typeof(args->'rateBps') is distinct from 'number' or args->>'rateBps' !~ '^[0-9]{1,5}$' then
      return '{"error":"invalid"}';
    end if;
    if (args->>'rateBps')::int>10000 then return '{"error":"invalid"}'; end if;
    if exists(select from auth.users u where lower(u.email)=addr and u.deleted_at is null and u.email_confirmed_at is not null) then
      return '{"error":"memberExists"}';
    end if;
    if exists(select from boi_private.invitations i where i.email=addr and i.revoked_at is null and i.expires_at>now()) then
      return '{"error":"inviteExists"}';
    end if;
    insert into boi_private.invitations(actor,email,name,rate_bps) values(uid,addr,label,(args->>'rateBps')::int);
    return '{"success":true}';
  end if;
  if op='revokeInvite' then
    update boi_private.invitations i set revoked_at=clock_timestamp()
      where i.id=(args->>'id')::uuid and exists(select from boi_private.invitation_progress p
      where p.id=i.id and p.status in ('invited','unverified'));
    if not found then return '{"error":"version"}'; end if;
    return '{"success":true}';
  end if;

  -- Look up the thread by both ID and authorisation, never by a submitted client ID.
  if op in ('replyTicket','ticketStatus') then
    select * into thread from boi_private.tickets where id=(args->>'id')::uuid and (own or client=uid) for update;
    if not found then return '{"error":"forbidden"}'; end if;
    if op='ticketStatus' then
      if coalesce(args->>'status','') not in ('open','resolved') then return '{"error":"invalid"}'; end if;
      update boi_private.tickets set status=args->>'status', updated_at=clock_timestamp() where id=thread.id;
      return '{"success":true}';
    end if;
    if thread.status<>'open' then return '{"error":"version"}'; end if;
  end if;
  msg := btrim(args->>'body');
  if jsonb_typeof(args->'body') is distinct from 'string' or msg !~ '[^[:space:]]' or length(msg)>1500 then
    return '{"error":"invalid"}';
  end if;
  if not own and (select count(*) from boi_private.messages where actor=uid and created_at>now()-interval '10 minutes')>=25 then
    return '{"error":"limit"}';
  end if;
  if op='openTicket' then
    if own then return '{"error":"forbidden"}'; end if;
    subject_text := btrim(args->>'subject');
    if jsonb_typeof(args->'subject') is distinct from 'string' or subject_text !~ '[^[:space:]]' or
        length(subject_text)>100 or subject_text ~ '[[:cntrl:]]' then return '{"error":"invalid"}'; end if;
    if (select count(*) from boi_private.tickets where client=uid and created_at>now()-interval '10 minutes')>=5 then
      return '{"error":"limit"}';
    end if;
    insert into boi_private.tickets(client,subject) values(uid,subject_text) returning * into thread;
  end if;
  insert into boi_private.messages(ticket,actor,body) values(thread.id,uid,msg);
  update boi_private.tickets set updated_at=clock_timestamp() where id=thread.id;
  return '{"success":true}';
end $$;
revoke all on function public.boi_member(text,text,jsonb) from public;
grant execute on function public.boi_member(text,text,jsonb) to anon, authenticated;
commit;
