begin;
-- Append-only heartbeats. Every interval belongs to a single foreground run.
create table public.practice_activity(
 user_id uuid not null references public.user_settings,
 event_id uuid not null, run_id uuid not null, kind text not null
 check(kind in ('start','answer','review','end','pause','resume','idle')),
 a bigint not null, b bigint not null, primary key(user_id,event_id),
 check(a>0 and b>=a and b-a<=60000)
);
alter table public.practice_activity enable row level security;
revoke all on public.practice_activity from public,anon,authenticated;
grant select,insert on public.practice_activity to authenticated;
create policy my_activity on public.practice_activity for select to authenticated using(user_id=(select auth.uid()));
create policy add_activity on public.practice_activity for insert to authenticated with check(user_id=(select auth.uid()));
create function public.record_activity(events jsonb) returns void language sql
security invoker set search_path='' as $$
 insert into public.practice_activity
 select auth.uid(),e.id,e.run,e.kind,e.a,e.b from jsonb_to_recordset(events) as e(id uuid,run uuid,kind text,a bigint,b bigint)
 on conflict(user_id,event_id) do nothing
$$;
revoke all on function public.record_activity(jsonb) from public,anon;
grant execute on function public.record_activity(jsonb) to authenticated;

-- Read-only capability. Only a user-authorized digest is stored. No question text.
create table practice_private.report_access(
 user_id uuid primary key references public.user_settings, digest text unique not null check(digest ~ '^[0-9a-f]{64}$')
);
alter table practice_private.report_access enable row level security;
revoke all on practice_private.report_access from public,anon,authenticated;
grant select,insert,update,delete on practice_private.report_access to authenticated;
create policy owner on practice_private.report_access for all to authenticated
 using(user_id=(select auth.uid())) with check(user_id=(select auth.uid()));
create function public.set_report_access(key_hash text) returns void language plpgsql security invoker set search_path='' as $$
begin
 if key_hash is null then delete from practice_private.report_access where user_id=auth.uid();
 else insert into practice_private.report_access values(auth.uid(),key_hash)
 on conflict(user_id) do update set digest=excluded.digest; end if;
end $$;
revoke all on function public.set_report_access(text) from public,anon;
grant execute on function public.set_report_access(text) to authenticated;

create schema practice_export;
revoke all on schema practice_export from public;
grant usage on schema practice_export to anon;
create function practice_export.report() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare u uuid; secret text:=current_setting('request.headers',true)::jsonb->>'x-report-key';
begin
 if secret is null or length(secret)<>64 then raise insufficient_privilege; end if;
 select user_id into u from practice_private.report_access where digest=encode(sha256(convert_to(secret,'UTF8')),'hex');
 if u is null then raise insufficient_privilege; end if;
 return jsonb_build_object(
 'v',1,'now',floor(extract(epoch from now())*1000),
 'q',coalesce((select jsonb_agg(jsonb_build_array(left(encode(sha256(convert_to(q.qid,'UTF8')),'hex'),20),q.material,q.unit,q.position,c.due) order by q.position) from public.questions q left join public.fsrs_cards c using(user_id,qid) where q.user_id=u),'[]'),
 'h',coalesce((select jsonb_agg(jsonb_build_array(left(encode(sha256(convert_to(qid,'UTF8')),'hex'),20),floor(extract(epoch from answered_at)*1000),rating,payload->'seconds',payload->'timingVersion',payload->'due') order by answered_at,seq) from public.review_logs where user_id=u),'[]'),
 't',coalesce((select jsonb_agg(jsonb_build_array(a,b,kind,run_id) order by a,b) from public.practice_activity where user_id=u),'[]'));
end $$;
create function public.practice_report() returns jsonb language sql stable security invoker set search_path='' as $$select practice_export.report()$$;
revoke all on function practice_export.report(),public.practice_report() from public,authenticated,anon;
grant execute on function practice_export.report(),public.practice_report() to anon;
commit;
