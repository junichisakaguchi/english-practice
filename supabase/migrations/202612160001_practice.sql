begin;
-- Only an administrator can provision a user. No public signup trigger.
create table public.user_settings (
 user_id uuid primary key references auth.users(id),
 revision bigint not null default 0, prefs jsonb not null default '{}'
);
create table public.materials (
 user_id uuid references public.user_settings, name text not null,
 primary key(user_id,name)
);
create table public.units (
 user_id uuid, material text, name text,
 primary key(user_id,material,name),
 foreign key(user_id,material) references public.materials
);
create table public.questions (
 user_id uuid, qid text, material text not null, unit text not null,
 ja text not null, en text not null, position bigint not null, extra jsonb not null,
 primary key(user_id,qid),
 foreign key(user_id,material,unit) references public.units
);
-- Old exports may contain reviews and cards for no-longer-loaded questions.
create table public.review_logs (
 user_id uuid references public.user_settings, answer_id uuid, qid text,
 seq bigint generated always as identity, rating smallint not null check(rating between 1 and 4),
 answered_at timestamptz not null, payload jsonb not null,
 primary key(user_id,answer_id)
);
create index review_order on public.review_logs(user_id,seq);
create table public.fsrs_cards (
 user_id uuid references public.user_settings, qid text,
 due bigint not null, card jsonb not null check(jsonb_typeof(card->'fsrsCard')='object' and card ? 'fsrsCard'),
 primary key(user_id,qid)
);
create table public.study_sessions (
 user_id uuid primary key references public.user_settings, state jsonb not null
);
create table public.sync_receipts (
 user_id uuid references public.user_settings, operation uuid, revision bigint not null,
 primary key(user_id,operation)
);
do $$
declare t text;
begin
 foreach t in array array['user_settings','materials','units','questions','review_logs','fsrs_cards','study_sessions','sync_receipts'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select on public.%I to authenticated',t);
 execute format('create policy owner_read on public.%I for select to authenticated using (user_id=(select auth.uid()))',t);
 end loop;
end $$;

create function public.practice_read(known bigint default -1) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare u uuid:=auth.uid(); s public.user_settings;
begin
 select * into strict s from public.user_settings where user_id=u;
 if known=s.revision then return jsonb_build_object('revision',known); end if;
 return jsonb_build_object('revision',s.revision,'snapshot',jsonb_build_object(
 'version',2,'settings',s.prefs,
 'data',coalesce((select jsonb_agg(extra||jsonb_build_object('material',material,'unit',unit,'ja',ja,'en',en) order by position) from public.questions where user_id=u),'[]'),
 'history',coalesce((select jsonb_agg(payload order by seq) from public.review_logs where user_id=u),'[]'),
 'cards',coalesce((select jsonb_object_agg(qid,card) from public.fsrs_cards where user_id=u),'{}'),
 'session',(select state from public.study_sessions where user_id=u)));
end $$;

-- Single transaction. Owner comes exclusively from the signed JWT.
create function public.practice_commit(expected bigint, operation_id uuid, patch jsonb)
returns bigint language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); r bigint; prior bigint; q jsonb; h jsonb; n bigint:=0;
begin
 select revision into strict r from public.user_settings where user_id=u for update;
 select revision into prior from public.sync_receipts where user_id=u and operation=operation_id;
 if found then return prior; end if;
 if r is distinct from expected then raise exception 'revision_conflict' using errcode='PT409'; end if;
 if patch ? 'data' then
 for q in select value from jsonb_array_elements(patch->'data') loop
 n:=n+1;
 insert into public.materials values(u,q->>'material') on conflict do nothing;
 insert into public.units values(u,q->>'material',q->>'unit') on conflict do nothing;
 insert into public.questions values(u,q->>'id',q->>'material',q->>'unit',q->>'ja',q->>'en',n,q-array['material','unit','ja','en'])
 on conflict(user_id,qid) do update set material=excluded.material,unit=excluded.unit,
 ja=excluded.ja,en=excluded.en,position=excluded.position,extra=excluded.extra;
 end loop;
 end if;
 for h in select value from jsonb_array_elements(patch->'history') loop
 if r>0 and (h->>'id' is null or not coalesce(patch->'cards' ? (h->>'id'),false) or not exists
 (select from public.questions where user_id=u and qid=h->>'id')) then raise exception 'missing_card_or_question'; end if;
 insert into public.review_logs(user_id,answer_id,qid,rating,answered_at,payload)
 values(u,(h->>'answerId')::uuid,h->>'id',(h->>'rating')::smallint,(h->>'date')::timestamptz,h);
 end loop;
 if r>0 and exists (select from jsonb_object_keys(patch->'cards') k where not exists
 (select from jsonb_array_elements(patch->'history') e where e->>'id'=k)) then raise exception 'missing_review'; end if;
 insert into public.fsrs_cards select u,key,(value->>'due')::bigint,value from jsonb_each(patch->'cards')
 on conflict(user_id,qid) do update set due=excluded.due, card=excluded.card;
 if patch->>'session' is null then delete from public.study_sessions where user_id=u;
 else insert into public.study_sessions values(u,patch->'session')
 on conflict(user_id) do update set state=excluded.state; end if;
 update public.user_settings set revision=r+1,prefs=patch->'settings' where user_id=u;
 insert into public.sync_receipts values(u,operation_id,r+1);
 return r+1;
end $$;
revoke all on function public.practice_read(bigint),public.practice_commit(bigint,uuid,jsonb) from public,anon;
grant execute on function public.practice_read(bigint),public.practice_commit(bigint,uuid,jsonb) to authenticated;
commit;
