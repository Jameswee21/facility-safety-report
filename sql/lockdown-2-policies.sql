-- ============================================================================
--  접근권한 강화 ② 잠그기 — 외부인의 열람·수정·삭제를 끊습니다
--  실행 위치: Supabase → SQL Editor → 전체를 붙여넣고 Run
--
--  ⚠ 새 홈페이지를 올리고, 네 계정 모두 로그인되는 것을 확인한 "뒤에" 실행하세요.
--
--  · 잠근 직후 같은 실행 안에서 계정별로 되는 일/안 되는 일을 시험합니다.
--    하나라도 다르면 오류가 나고 전부 취소됩니다(실행 전 상태 그대로).
--  · 시험에 쓴 신고는 저장되지 않습니다.
--  · 문제가 생기면 lockdown-undo.sql 로 되돌릴 수 있습니다.
--
--  권한표
--    시설 신고     : 등록 누구나 / 열람·수정 직원 4계정 / 삭제 마스터
--    안전보건 신고 : 등록 누구나 / 열람·수정 마스터·안전보건 담당 / 삭제 마스터
--    건의함        : 등록 누구나 / 열람 직원 / 삭제 마스터
--    옛 비밀번호표 : 아무도 볼 수 없음
--    백업 계정     : 신고·건의 열람만
-- ============================================================================
begin;

alter table public.reports        enable row level security;
alter table public.safety_reports enable row level security;
alter table public.suggestions    enable row level security;
alter table public.app_settings   enable row level security;

-- 기존의 "누구나 허용" 정책을 이름과 상관없이 모두 지웁니다.
-- 사진 저장소는 우리 저장소용 정책과, 조건 없이 모두 허용하는 정책만 지웁니다.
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
             and (coalesce(qual,'') like '%report-photos%' or coalesce(with_check,'') like '%report-photos%'
                  or qual = 'true' or with_check = 'true')
  loop
    execute format('drop policy %I on storage.objects', p.policyname);
  end loop;
end $$;

-- 신고 등록은 누구나. 단, 처음부터 담당자·완료 상태로 넣을 수는 없습니다.
create policy public_insert on public.reports for insert to anon, authenticated
  with check (status = '접수' and assignee is null and completed_at is null and done_photo_url is null);
create policy public_insert on public.safety_reports for insert to anon, authenticated
  with check (status = '접수' and assignee is null and completed_at is null and done_photo_url is null);
create policy public_insert on public.suggestions for insert to anon, authenticated with check (true);

-- 시설 신고
create policy staff_select on public.reports for select to authenticated
  using ((select public.app_role()) <> '' or (select public.app_is_backup()));
create policy staff_update on public.reports for update to authenticated
  using ((select public.app_role()) <> '') with check ((select public.app_role()) <> '');
create policy master_delete on public.reports for delete to authenticated
  using ((select public.app_role()) = 'master');

-- 안전보건 신고 (다른 계정의 카톡 링크 완료 처리는 safety_report_complete 함수로)
create policy safety_select on public.safety_reports for select to authenticated
  using ((select public.app_role()) in ('master','safety_staff') or (select public.app_is_backup()));
create policy safety_update on public.safety_reports for update to authenticated
  using ((select public.app_role()) in ('master','safety_staff'))
  with check ((select public.app_role()) in ('master','safety_staff'));
create policy master_delete on public.safety_reports for delete to authenticated
  using ((select public.app_role()) = 'master');

-- 건의함
create policy staff_select on public.suggestions for select to authenticated
  using ((select public.app_role()) <> '' or (select public.app_is_backup()));
create policy master_delete on public.suggestions for delete to authenticated
  using ((select public.app_role()) = 'master');

-- app_settings: 정책을 만들지 않으면 아무도 홈페이지 쪽에서 읽거나 쓸 수 없습니다.

-- 사진: 올리기는 누구나, 목록 보기·지우기는 마스터.
-- (사진 주소를 아는 사람이 그 사진을 여는 것은 지금처럼 됩니다)
create policy photo_insert on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'report-photos');
create policy photo_master_select on storage.objects for select to authenticated
  using (bucket_id = 'report-photos' and (select public.app_role()) = 'master');
create policy photo_master_delete on storage.objects for delete to authenticated
  using (bucket_id = 'report-photos' and (select public.app_role()) = 'master');

-- ---------------------------------------------------------------------------
--  자동 시험 — 실제로 각 계정이 되어 확인합니다. 다르면 전체 취소.
-- ---------------------------------------------------------------------------
do $$
declare
  me       text := current_user;
  n_rep    int;   n_saf int;   n int;   ok boolean;
  id_rep   uuid;  id_saf uuid;
  who      text;  db_role text;
  can_rep  boolean; can_saf boolean; can_edit boolean; is_master boolean;
begin
  select count(*) into n_rep from public.reports;
  select count(*) into n_saf from public.safety_reports;
  select id into id_rep from public.reports        order by created_at limit 1;
  select id into id_saf from public.safety_reports order by created_at limit 1;
  if n_rep = 0 or n_saf = 0 then raise exception '시험할 신고가 없습니다'; end if;

  foreach who in array array['외부인','역할없는가입자','staff','manager','safety_staff','master','backup'] loop
    db_role   := case when who = '외부인' then 'anon' else 'authenticated' end;
    is_master := who = 'master';
    can_edit  := who in ('staff','manager','safety_staff','master');
    can_rep   := can_edit or who = 'backup';
    can_saf   := who in ('safety_staff','master','backup');
    perform set_config('request.jwt.claims', json_build_object(
      'role', db_role,
      'app_metadata', case when who in ('외부인','역할없는가입자') then '{}'::json
                           else json_build_object('role', who) end)::text, true);
    execute format('set local role %I', db_role);

    -- 열람
    select count(*) into n from public.reports;
    if n <> (case when can_rep then n_rep else 0 end) then raise exception '[%] 시설 신고 열람 %건', who, n; end if;
    select count(*) into n from public.safety_reports;
    if n <> (case when can_saf then n_saf else 0 end) then raise exception '[%] 안전보건 신고 열람 %건', who, n; end if;
    select count(*) into n from public.app_settings;
    if n <> 0 then raise exception '[%] 옛 비밀번호가 보임', who; end if;
    select count(*) into n from storage.objects where bucket_id = 'report-photos';
    if (n > 0) <> is_master then raise exception '[%] 사진 목록 %건', who, n; end if;

    -- 처리현황과 카톡 링크는 누구나
    select count(*) into n from public.report_public_list();
    if n <> n_rep then raise exception '[%] 처리현황 %건', who, n; end if;
    select count(*) into n from public.report_by_id(id_rep);
    if n <> 1 then raise exception '[%] 시설 링크 열기', who; end if;
    select count(*) into n from public.safety_report_by_id(id_saf);
    if n <> 1 then raise exception '[%] 안전보건 링크 열기', who; end if;

    -- 수정 (같은 값으로 바꿔 보고 몇 건이 바뀌는지만 확인)
    update public.reports set status = status where id = id_rep;
    get diagnostics n = row_count;
    if n <> can_edit::int then raise exception '[%] 시설 신고 수정 %건', who, n; end if;
    update public.safety_reports set status = status where id = id_saf;
    get diagnostics n = row_count;
    if n <> (who in ('safety_staff','master'))::int then raise exception '[%] 안전보건 신고 수정 %건', who, n; end if;

    -- 삭제 (안쪽 블록에서 오류를 내어 시험한 삭제를 되돌립니다)
    begin
      delete from public.reports where id = id_rep;
      get diagnostics n = row_count;
      raise exception 'undo' using errcode = 'ZT001';
    exception when sqlstate 'ZT001' then null;
    end;
    if n <> is_master::int then raise exception '[%] 시설 신고 삭제 %건', who, n; end if;
    begin
      delete from public.safety_reports where id = id_saf;
      get diagnostics n = row_count;
      raise exception 'undo' using errcode = 'ZT001';
    exception when sqlstate 'ZT001' then null;
    end;
    if n <> is_master::int then raise exception '[%] 안전보건 신고 삭제 %건', who, n; end if;

    -- 등록: 새 신고는 되고, 완료된 것처럼 꾸민 신고는 안 됨
    ok := false;
    begin
      insert into public.reports (type, location, occurred_at, description, photo_url, status)
      values ('기타', '시험', now(), '시험', 'x', '접수');
      ok := true;
      raise exception 'undo' using errcode = 'ZT001';
    exception when sqlstate 'ZT001' then null;
    end;
    if not ok then raise exception '[%] 시설 신고 등록 안 됨', who; end if;
    ok := false;
    begin
      insert into public.safety_reports (type, witness, location, occurred_at, description, status)
      values ('기타', '목격함', '시험', now(), '시험', '접수');
      ok := true;
      raise exception 'undo' using errcode = 'ZT001';
    exception when sqlstate 'ZT001' then null;
    end;
    if not ok then raise exception '[%] 안전보건 신고 등록 안 됨', who; end if;
    begin
      insert into public.reports (type, location, occurred_at, description, photo_url, status)
      values ('기타', '시험', now(), '시험', 'x', '조치완료');
      raise exception '[%] 완료 상태로 등록됨', who;
    exception when insufficient_privilege then null;
    end;

    -- 안전보건 링크 완료 처리: 직원 계정만
    ok := false;
    begin
      perform public.safety_report_complete(id_saf, 'x', current_date);
      ok := true;
      raise exception 'undo' using errcode = 'ZT001';
    exception when sqlstate 'ZT001' then null;
              when insufficient_privilege then null;
    end;
    if ok <> can_edit then raise exception '[%] 안전보건 완료 처리', who; end if;
    ok := false;
    begin
      perform public.safety_report_complete(id_saf, null, null);
      ok := true;
      raise exception 'undo' using errcode = 'ZT001';
    exception when sqlstate 'ZT001' then null;
              when insufficient_privilege then null;
    end;
    if ok <> (who in ('master','manager')) then raise exception '[%] 안전보건 완료 해제', who; end if;

    -- 비밀번호 변경: 마스터만 (없는 계정 이름으로 시험하므로 실제로 바뀌지 않습니다)
    ok := false;
    begin
      perform public.staff_set_password('없는계정', 'test-only-1234');
    exception when insufficient_privilege then null;
              when raise_exception then ok := true;
    end;
    if ok <> is_master then raise exception '[%] 비밀번호 변경 권한', who; end if;

    execute format('set local role %I', me);
  end loop;

  select count(*) into n from public.reports;
  if n <> n_rep then raise exception '시험 뒤 시설 신고 건수가 다름'; end if;
  select count(*) into n from public.safety_reports;
  if n <> n_saf then raise exception '시험 뒤 안전보건 신고 건수가 다름'; end if;
end $$;

commit;

select '잠그기 완료 — 자동 시험을 모두 통과했습니다' as 결과,
       (select count(*) from public.reports)        as 시설신고,
       (select count(*) from public.safety_reports) as 안전보건신고;

-- ---------------------------------------------------------------------------
--  며칠 써 보고 이상이 없으면: 공개됐던 옛 비밀번호 값을 지웁니다. (따로 실행)
--    delete from public.app_settings where key in ('pw_manager','pw_staff','pw_safety');
-- ---------------------------------------------------------------------------
