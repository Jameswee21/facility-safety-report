-- ============================================================================
--  비상용 — 접근권한 강화 ②(lockdown-2-policies.sql)를 실행 전으로 되돌립니다
--
--  ⚠ 실행하면 다시 "누구나 열람·수정·삭제 가능"한 상태가 됩니다.
--    업무가 멈췄을 때만 쓰고, 원인을 고친 뒤 ②를 다시 실행하세요.
--    로그인 방식은 새 방식 그대로입니다.
-- ============================================================================
begin;

do $$
declare p record;
begin
  for p in select policyname, tablename from pg_policies
           where schemaname = 'public'
             and tablename in ('reports','safety_reports','suggestions','app_settings')
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
  for p in select policyname from pg_policies
           where schemaname = 'storage' and tablename = 'objects'
             and policyname in ('photo_insert','photo_master_select','photo_master_delete')
  loop
    execute format('drop policy %I on storage.objects', p.policyname);
  end loop;
end $$;

create policy open_all on public.reports        for all to anon, authenticated using (true) with check (true);
create policy open_all on public.safety_reports for all to anon, authenticated using (true) with check (true);
create policy open_all on public.suggestions    for all to anon, authenticated using (true) with check (true);
-- 옛 비밀번호표(app_settings)는 더 이상 쓰지 않으므로 열지 않습니다.

create policy open_photos on storage.objects for all to anon, authenticated
  using (bucket_id = 'report-photos') with check (bucket_id = 'report-photos');

commit;

select '되돌리기 완료 — 지금은 다시 누구나 접근할 수 있는 상태입니다' as 결과;
