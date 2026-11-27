-- ============================================================================
--  시설 · 안전보건 신고 시스템 — DB 접근 권한 잠그기 (RLS)
--  실행 위치: Supabase 대시보드 → 왼쪽 메뉴 SQL Editor → 붙여넣고 Run
--  작성일: 2026-11-16
--
--  왜 필요한가
--    config.js 에 들어 있는 anon 키는 웹사이트에 그대로 노출됩니다.
--    (원래 공개용 키라서 그 자체는 문제가 아닙니다. 바꿀 필요도 없습니다.)
--    문제는 지금 모든 테이블 정책이 "누구나 전부 허용"이라, 그 키를 집어간
--    사람이 신고 177건·안전보건 6건을 전부 읽고, 고치고, 지울 수 있다는 점입니다.
--    app_settings 의 시설팀장·담당자 비밀번호도 평문으로 그대로 읽힙니다.
--
--  이 파일은 3단계로 나뉘어 있습니다. 위에서부터 차례로 보세요.
--    0단계  진단      — 지금 상태 확인 (읽기만, 아무것도 바꾸지 않음)
--    1단계  응급조치  — 코드 수정 없이 지금 바로 실행 가능
--    2단계  정식조치  — 로그인을 Supabase Auth 로 옮김 (코드 수정 필요)
--    3단계  정리      — 쓰지 않는 컬럼 삭제 (코드 수정 필요)
--
--  ⚠ 한 단계를 통째로 복사해 Run 하세요. 섞어 실행하지 마세요.
-- ============================================================================


-- ============================================================================
--  0단계. 진단 — 먼저 이것부터 실행해서 현재 정책을 눈으로 확인하세요
-- ============================================================================

-- (0-1) 테이블 정책 목록
select tablename,
       policyname,
       cmd            as 적용명령,
       roles          as 대상역할,
       qual           as 읽기조건,
       with_check     as 쓰기조건
from   pg_policies
where  schemaname = 'public'
order  by tablename, cmd;

-- (0-2) RLS 자체가 켜져 있는지
select relname as 테이블,
       relrowsecurity as rls_켜짐,
       relforcerowsecurity as 소유자에게도_적용
from   pg_class
where  relnamespace = 'public'::regnamespace
  and  relkind = 'r'
order  by relname;

-- (0-3) 사진 저장소(Storage) 정책
select policyname, cmd, roles, qual, with_check
from   pg_policies
where  schemaname = 'storage' and tablename = 'objects';

-- (0-4) 사진 버킷이 공개(public)인지
select id, name, public as 공개버킷, file_size_limit
from   storage.buckets;


-- ============================================================================
--  1단계. 응급조치 — 코드 수정 없이 지금 바로 실행 가능
-- ============================================================================
--  하는 일
--    · 삭제(DELETE)를 전면 차단 → 신고 177건이 한꺼번에 날아가는 일은 막힙니다
--    · app_settings 쓰기 차단 → 남이 비밀번호를 바꿔 잠가버리는 일을 막습니다
--    · 사진 파일 덮어쓰기·삭제 차단
--
--  깨지는 기능 (알고 실행하세요)
--    · 관리자 화면의 「신고 삭제」 버튼 → 동작하지 않습니다.
--      삭제가 필요하면 Supabase 대시보드 → Table Editor 에서 직접 지우세요.
--    · 「비밀번호 관리」 화면 → 저장이 되지 않습니다.
--      비밀번호를 바꿀 때는 Table Editor 의 app_settings 에서 값을 고치세요.
--
--  못 막는 것 (1단계의 한계 — 그래서 2단계가 필요합니다)
--    · 읽기는 여전히 누구나 가능합니다. 신고 내용·사진·비밀번호가 다 보입니다.
--    · 수정도 여전히 누구나 가능합니다.
-- ----------------------------------------------------------------------------

begin;

-- RLS 가 꺼져 있으면 정책이 아무 의미가 없으므로 먼저 켭니다.
alter table public.reports        enable row level security;
alter table public.safety_reports enable row level security;
alter table public.suggestions    enable row level security;
alter table public.app_settings   enable row level security;

-- 기존의 "전부 허용" 정책을 이름과 상관없이 모두 지웁니다.
do $$
declare p record;
begin
  for p in
    select policyname, tablename
    from   pg_policies
    where  schemaname = 'public'
      and  tablename in ('reports','safety_reports','suggestions','app_settings')
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

-- 신고 테이블: 접수(insert) · 조회(select) · 수정(update) 만 허용.
-- delete 정책을 만들지 않으면 RLS 기본값이 "거부"이므로 삭제가 막힙니다.
create policy anon_insert on public.reports for insert to anon, authenticated with check (true);
create policy anon_select on public.reports for select to anon, authenticated using (true);
create policy anon_update on public.reports for update to anon, authenticated using (true) with check (true);

create policy anon_insert on public.safety_reports for insert to anon, authenticated with check (true);
create policy anon_select on public.safety_reports for select to anon, authenticated using (true);
create policy anon_update on public.safety_reports for update to anon, authenticated using (true) with check (true);

-- 건의함: 현재 0건이고 화면에서도 거의 쓰지 않습니다. 등록·조회만 남깁니다.
create policy anon_insert on public.suggestions for insert to anon, authenticated with check (true);
create policy anon_select on public.suggestions for select to anon, authenticated using (true);

-- 비밀번호 저장소: 읽기만 (로그인 확인용). 쓰기·삭제 전면 차단.
create policy anon_select on public.app_settings for select to anon, authenticated using (true);

commit;

-- 사진 저장소도 같은 방침으로 (업로드·조회만, 덮어쓰기·삭제 차단).
-- 아래 블록은 정책 내용에 'report-photos' 가 들어 있는 것만 지웁니다.
-- ⚠ 0-3 결과에 버킷 이름 없이 using(true) 로만 되어 있는 정책이 보이면,
--    그건 모든 버킷에 걸리는 정책이라 아래 블록으로는 지워지지 않습니다.
--    그 경우 이름을 확인해 직접 지우세요:
--      drop policy "정책이름" on storage.objects;
--    지우지 않으면 아래 새 정책을 만들어도 삭제가 계속 허용됩니다.
do $$
declare p record;
begin
  for p in
    select policyname
    from   pg_policies
    where  schemaname = 'storage' and tablename = 'objects'
      and  (coalesce(qual,'') like '%report-photos%' or coalesce(with_check,'') like '%report-photos%')
  loop
    execute format('drop policy %I on storage.objects', p.policyname);
  end loop;
end $$;

create policy photo_insert on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'report-photos');

create policy photo_select on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'report-photos');


-- ============================================================================
--  2단계. 정식조치 — 직원 로그인을 Supabase Auth 로 옮깁니다
-- ============================================================================
--  (2026-11-25 수정 — 처음 작성본은 실행하지 마세요. 아래 4가지 허점이 있었습니다)
--    · 회원가입이 열려 있어 외부인도 authenticated 가 될 수 있었음 → 역할(role)로 판정
--    · 역할을 user_metadata 에 저장 → 본인이 고칠 수 있는 값이라 app_metadata 로 변경
--    · 공개 목록이 id 를 내려줌 → 단건 조회 함수와 합치면 전체 열람 가능 → id 제거
--    · 담당자 계정도 삭제·안전보건 열람·비밀번호 조회가 가능 → 권한표대로 구분
--
--  목표
--    · 신고 접수(insert)만 누구나 가능
--    · 시설 신고    : 조회·수정 = 직원 4계정 / 삭제 = 마스터
--    · 안전보건 신고: 조회·수정 = 마스터·안전보건 담당 / 삭제 = 마스터.
--                     다른 담당자는 카톡 링크로 받은 건만 완료 처리
--    · 공개 화면의 접수현황 목록은 안전한 컬럼만 내려주는 함수로 대체
--      (지금은 화면에서만 가려둔 상태라 통신 내용에는 상황설명과 사진 주소가 다 있습니다)
--    · 카톡으로 보낸 view.html?id=... 링크는 로그인 없이 계속 열립니다
--      (id 가 추측 불가능한 UUID 라 링크가 열쇠 역할. 그래서 공개 목록에 id 를 넣으면 안 됩니다)
--
--  ⚠ 코드 수정이 함께 필요합니다. 안전한 순서:
--       ① 2-0 회원가입 끄기, 2-1 계정 4개 생성 + 역할 지정
--       ② 2-2, 2-3 함수 생성 (여기까지는 기존 화면에 영향 없음)
--       ③ 코드 수정 후 배포 — 로그인은 Auth, 공개 목록·링크 화면은 함수 호출
--       ④ 2-4, 2-5 실행 — 그때 비로소 외부의 읽기·수정 권한을 뺍니다
--
--  남는 한계
--    · 담당자 계정도 시설 신고의 모든 칸을 API 로 고칠 수는 있습니다(화면에서만 제한)
--    · 계정을 함께 쓰므로, 로그인한 사람이 그 계정의 비밀번호를 바꿀 수 있습니다
--      → Authentication 설정의 「Secure password change」를 켜 두세요
--    · 사진 버킷은 공개입니다. 사진 주소를 아는 사람은 열 수 있습니다
-- ----------------------------------------------------------------------------

-- (2-0) 회원가입 끄기 — 대시보드에서 합니다. (2026-11-25 확인: 현재 열려 있음)
--   Authentication → Sign In / Providers → 「Allow new users to sign up」 끄기

-- (2-1) 계정 만들기 — 역시 대시보드에서 합니다.
--   Authentication → Users → Add user → Create new user (「Auto Confirm User」 켜기)
--     master@hospital.local    ← 마스터
--     manager@hospital.local   ← 시설팀장
--     staff@hospital.local     ← 담당자(공용)
--     safety@hospital.local    ← 안전보건 담당 (담당자 권한 + 안전보건 신고 열람·완료 처리)
--   비밀번호는 여기 적지 마세요. 이 파일은 공개 저장소에 올라갑니다.
--   ⚠ 기존 비밀번호와 마스터 코드는 이미 공개된 값이므로 다시 쓰지 말고 새로 정하세요.
--
--   만든 뒤 아래 SQL 로 역할을 지정합니다. (4줄이 나와야 정상)
/*
update auth.users
set    raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
                           || jsonb_build_object('role', case split_part(email, '@', 1)
                                                           when 'safety' then 'safety_staff'
                                                           else split_part(email, '@', 1) end)
where  email in ('master@hospital.local','manager@hospital.local','staff@hospital.local','safety@hospital.local')
returning email, raw_app_meta_data ->> 'role' as 역할;
*/

-- (2-2) 로그인한 사람의 역할. 직원 계정이 아니면 빈 문자열('')입니다.
create or replace function public.app_role()
returns text
language sql stable set search_path = ''
as $$
  select case
           when (auth.jwt() -> 'app_metadata' ->> 'role') in ('master','manager','staff','safety_staff')
           then  auth.jwt() -> 'app_metadata' ->> 'role'
           else  ''
         end
$$;

-- 공개 접수현황 목록 — id·상황설명·사진·담당자 이름을 내려주지 않습니다.
-- 화면에서는 no 를 목록 안 순번으로만 씁니다. (저장·링크에 쓰지 마세요)
create or replace function public.report_public_list()
returns table (
  no            bigint,
  type          text,
  location      text,
  occurred_at   timestamptz,
  status        text,
  has_assignee  boolean,
  completed_at  date,
  created_at    timestamptz
)
language sql stable security definer set search_path = ''
as $$
  select row_number() over (order by r.occurred_at desc, r.id),
         r.type,
         r.location,
         r.occurred_at,
         r.status,
         (r.assignee is not null and btrim(r.assignee) <> ''),
         r.completed_at,
         r.created_at
  from   public.reports r
  order  by 1
$$;

revoke all     on function public.report_public_list() from public;
grant  execute on function public.report_public_list() to anon, authenticated;

-- (2-3) 카톡 링크(view.html?id=...)용 단건 조회. 링크를 아는 사람만 그 한 건을 봅니다.
create or replace function public.report_by_id(p_id uuid)
returns setof public.reports
language sql stable security definer set search_path = ''
as $$ select * from public.reports where id = p_id $$;

create or replace function public.safety_report_by_id(p_id uuid)
returns setof public.safety_reports
language sql stable security definer set search_path = ''
as $$ select * from public.safety_reports where id = p_id $$;

revoke all     on function public.report_by_id(uuid)        from public;
revoke all     on function public.safety_report_by_id(uuid) from public;
grant  execute on function public.report_by_id(uuid)        to anon, authenticated;
grant  execute on function public.safety_report_by_id(uuid) to anon, authenticated;

-- 안전보건 신고 완료·해제 — 목록 열람 권한 없이 링크로 받은 한 건만 처리합니다.
-- p_done_photo_url 에 사진 주소를 주면 완료, null 이면 완료 해제입니다.
create or replace function public.safety_report_complete(p_id uuid, p_done_photo_url text, p_completed_at date)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if public.app_role() = '' then
    raise exception '직원 로그인이 필요합니다';
  end if;
  if p_done_photo_url is not null and p_completed_at is null then
    raise exception '조치일이 필요합니다';
  end if;
  update public.safety_reports s
  set    status = case when p_done_photo_url is not null then '조치완료'
                       when btrim(coalesce(s.assignee, '')) <> '' then '진행중'
                       else '접수' end,
         completed_at   = case when p_done_photo_url is null then null else p_completed_at end,
         done_photo_url = p_done_photo_url
  where  s.id = p_id;
  if not found then
    raise exception '신고를 찾을 수 없습니다';
  end if;
end $$;

-- Supabase 는 새 함수의 실행 권한을 anon 에게도 자동으로 주므로 따로 뺍니다.
revoke all     on function public.safety_report_complete(uuid, text, date) from public, anon;
grant  execute on function public.safety_report_complete(uuid, text, date) to authenticated;

-- (2-4) ⚠ 코드 배포가 끝난 뒤에 실행하세요. 여기서 외부의 읽기·수정이 끊깁니다.
/*
begin;

alter table public.reports        enable row level security;
alter table public.safety_reports enable row level security;
alter table public.suggestions    enable row level security;
alter table public.app_settings   enable row level security;

do $$
declare p record;
begin
  for p in
    select policyname, tablename
    from   pg_policies
    where  schemaname = 'public'
      and  tablename in ('reports','safety_reports','suggestions','app_settings')
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

-- 신고 접수는 누구나. 단, 처음부터 담당자·완료 상태로 넣는 것은 막습니다.
create policy public_insert on public.reports for insert to anon, authenticated
  with check (status = '접수' and assignee is null and completed_at is null and done_photo_url is null);
create policy public_insert on public.safety_reports for insert to anon, authenticated
  with check (status = '접수' and assignee is null and completed_at is null and done_photo_url is null);
create policy public_insert on public.suggestions for insert to anon, authenticated with check (true);

-- 시설 신고: 조회·수정은 직원, 삭제는 마스터
create policy staff_select  on public.reports for select to authenticated
  using ((select public.app_role()) <> '');
create policy staff_update  on public.reports for update to authenticated
  using ((select public.app_role()) <> '') with check ((select public.app_role()) <> '');
create policy master_delete on public.reports for delete to authenticated
  using ((select public.app_role()) = 'master');

-- 안전보건 신고: 조회·수정은 마스터·안전보건 담당, 삭제는 마스터
-- (다른 담당자의 카톡 링크 완료 처리는 safety_report_complete 함수로)
create policy safety_select on public.safety_reports for select to authenticated
  using ((select public.app_role()) in ('master','safety_staff'));
create policy safety_update on public.safety_reports for update to authenticated
  using ((select public.app_role()) in ('master','safety_staff'))
  with check ((select public.app_role()) in ('master','safety_staff'));
create policy master_delete on public.safety_reports for delete to authenticated
  using ((select public.app_role()) = 'master');

-- 건의함: 조회는 직원, 삭제는 마스터
create policy staff_select  on public.suggestions for select to authenticated
  using ((select public.app_role()) <> '');
create policy master_delete on public.suggestions for delete to authenticated
  using ((select public.app_role()) = 'master');

-- app_settings: 정책을 만들지 않음 = 아무도 API 로 읽거나 쓸 수 없음.
-- 로그인이 잘 되는 것을 확인한 뒤 공개됐던 비밀번호 값을 지우세요:
--   delete from public.app_settings where key in ('pw_manager','pw_staff');

commit;
*/

-- (2-5) 사진 저장소도 같이 조입니다. 역시 코드 배포 뒤에.
--   버킷이 공개라 사진 주소로 여는 데는 조회 정책이 필요 없습니다. 조회 정책을 남겨두면
--   오히려 누구나 전체 사진 목록을 뽑을 수 있으므로 조회·삭제는 마스터만 남깁니다.
--   ⚠ 0-3 결과에 버킷 이름 없는 using(true) 정책이 있으면 1단계 설명대로 직접 지우세요.
/*
begin;

do $$
declare p record;
begin
  for p in
    select policyname
    from   pg_policies
    where  schemaname = 'storage' and tablename = 'objects'
      and  (coalesce(qual,'') like '%report-photos%' or coalesce(with_check,'') like '%report-photos%')
  loop
    execute format('drop policy %I on storage.objects', p.policyname);
  end loop;
end $$;

create policy photo_insert on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'report-photos');
create policy photo_master_select on storage.objects for select to authenticated
  using (bucket_id = 'report-photos' and (select public.app_role()) = 'master');
create policy photo_master_delete on storage.objects for delete to authenticated
  using (bucket_id = 'report-photos' and (select public.app_role()) = 'master');

commit;
*/

-- (2-6) 확인 — 2-4, 2-5 뒤에 실행. 정책이 위 내용과 같은지 봅니다.
--   (조건이 그냥 true 인 것은 suggestions 의 public_insert 하나뿐이어야 정상입니다)
/*
select schemaname, tablename, policyname, cmd, roles, qual, with_check
from   pg_policies
where  schemaname = 'public' or (schemaname = 'storage' and tablename = 'objects')
order  by 1, 2, 4;
*/


-- ============================================================================
--  3단계. 정리 — 쓰지 않는 컬럼 삭제
-- ============================================================================
--  연락처 수집을 중단했고, 실제로 저장된 값도 전혀 없습니다.
--    reports        : contact 가 들어있는 행 0건 / 전체 177건
--    safety_reports : contact 가 들어있는 행 0건 / 전체 6건
--    consent = true 인 행도 양쪽 모두 0건
--
--  ⚠ 먼저 storage.js 에서 아래 5줄을 지우고 배포해야 합니다.
--     지우지 않으면 신고 접수(insert)가 에러로 실패합니다.
--       97  : contact: row.contact,
--       98  : consent: row.consent,
--       148 : contact: r.contact || null,
--       149 : consent: r.consent,
--       171 : if ("contact" in patch) row.contact = patch.contact;
-- ----------------------------------------------------------------------------
/*
alter table public.reports
  drop column if exists contact,
  drop column if exists consent;

alter table public.safety_reports
  drop column if exists contact,
  drop column if exists consent;
*/

-- 건의함을 쓰지 않기로 정했다면 (현재 0건):
/*
drop table if exists public.suggestions;
*/


-- ============================================================================
--  참고 — 1단계만으로는 왜 부족한가
-- ============================================================================
--  지금 구조는 "비밀번호를 브라우저 안에서만 확인"합니다.
--  로그인에 성공하면 localStorage 에 역할을 적어두고 화면을 더 보여주는 방식이라,
--  DB 는 요청을 보낸 사람이 마스터인지 외부인인지 구분할 방법이 없습니다.
--  그래서 "읽기 허용"을 남겨두는 순간 누구에게나 허용됩니다.
--
--  2단계의 핵심은 DB 가 직접 알아볼 수 있는 로그인(Supabase Auth)으로 바꾸는 것입니다.
--  그러면 정책이 로그인한 사람의 역할을 확인할 수 있고, 그때부터 RLS 가 실제로 일을 합니다.
--  (로그인 여부만 보면 안 됩니다. 회원가입이 열려 있으면 외부인도 로그인할 수 있습니다)
--
--  anon 키를 새로 발급받는 것은 대책이 아닙니다. 새 키도 똑같이 웹사이트에 공개됩니다.
-- ============================================================================
