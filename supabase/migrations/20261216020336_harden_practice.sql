begin;
create index questions_unit_idx on public.questions(user_id,material,unit);
create schema practice_private;
revoke all on schema practice_private from public, anon;
grant usage on schema practice_private to authenticated;
alter function public.practice_commit(bigint,uuid,jsonb) set schema practice_private;
create function public.practice_commit(expected bigint,operation_id uuid,patch jsonb)
returns bigint language sql security invoker set search_path='' as $$
  select practice_private.practice_commit(expected,operation_id,patch)
$$;
revoke all on function public.practice_commit(bigint,uuid,jsonb) from public,anon;
grant execute on function public.practice_commit(bigint,uuid,jsonb) to authenticated;
commit;
