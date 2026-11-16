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
--  목표
--    · 신고 접수(insert)만 누구나 가능
--    · 신고 목록·상세·수정·삭제는 "로그인한 직원"만 가능
--    · 공개 화면의 접수현황 목록은 안전한 컬럼만 내려주는 함수로 대체
--      (지금은 "상세 내용은 담당 직원만 열람"이라고 적어두고도 통신 내용에는
--       상황설명과 사진 주소가 전부 들어 있습니다. 화면에서만 가려둔 상태입니다.)
--    · 카톡으로 보낸 view.html?id=... 링크는 로그인 없이 계속 열립니다
--      (id 가 추측 불가능한 UUID 라서 링크 자체가 열쇠 역할을 합니다)
--
--  ⚠ 코드 수정이 함께 필요합니다. SQL 만 먼저 실행하면 관리자 화면이 멈춥니다.
--     안전한 순서:
--       ① 대시보드에서 직원 계정 3개 생성 (아래 2-1)
--       ② 2-2, 2-3 함수 생성 (여기까지는 기존 화면에 영향 없음)
--       ③ 코드 수정 후 배포 — 로그인을 Auth 로, 목록을 함수 호출로 변경
--       ④ 2-4 실행 — 그때 비로소 anon 의 읽기·수정 권한을 뺍니다
-- ----------------------------------------------------------------------------

-- (2-1) 계정 만들기 — SQL 이 아니라 대시보드에서 합니다.
--   Authentication → Users → Add user → Create new user
--   「Auto Confirm User」를 켜고 아래 3개를 만듭니다. (메일 주소는 형식만 맞으면 됩니다)
--     master@hospital.local    ← 마스터
--     manager@hospital.local   ← 시설팀장
--     staff@hospital.local     ← 담당자(공용)
--   비밀번호는 여기 적지 마세요. 이 파일은 공개 저장소에 올라갑니다.
--   역할 구분은 아래처럼 메타데이터에 넣어두면 화면에서 읽어 쓸 수 있습니다.
--   (Add user 화면의 User Metadata 칸, 또는 생성 후 SQL 로)
--     update auth.users set raw_user_meta_data = jsonb_build_object('role','manager')
--      where email = 'manager@hospital.local';

-- (2-2) 공개 접수현황 목록용 함수 — 상황설명·사진·담당자 이름을 내려주지 않습니다.
create or replace function public.report_public_list()
returns table (
  id            uuid,
  type          text,
  location      text,
  occurred_at   timestamptz,
  status        text,
  has_assignee  boolean,
  completed_at  timestamptz,
  created_at    timestamptz
)
language sql
security definer
set search_path = public
stable
as $$
  select r.id,
         r.type::text,
         r.location::text,
         r.occurred_at::timestamptz,
         r.status::text,
         (r.assignee is not null and btrim(r.assignee::text) <> ''),
         r.completed_at::timestamptz,
         r.created_at::timestamptz
  from   public.reports r
  order  by r.occurred_at desc
$$;

revoke all     on function public.report_public_list() from public;
grant  execute on function public.report_public_list() to anon, authenticated;

-- (2-3) 카톡 링크(view.html?id=...)용 단건 조회 함수.
--   목록 조회는 막히고, 링크를 아는 사람만 그 한 건을 볼 수 있습니다.
create or replace function public.report_by_id(p_id uuid)
returns setof public.reports
language sql security definer set search_path = public stable
as $$ select * from public.reports where id = p_id $$;

create or replace function public.safety_report_by_id(p_id uuid)
returns setof public.safety_reports
language sql security definer set search_path = public stable
as $$ select * from public.safety_reports where id = p_id $$;

revoke all     on function public.report_by_id(uuid)        from public;
revoke all     on function public.safety_report_by_id(uuid) from public;
grant  execute on function public.report_by_id(uuid)        to anon, authenticated;
grant  execute on function public.safety_report_by_id(uuid) to anon, authenticated;

-- (2-4) ⚠ 코드 배포가 끝난 뒤에 실행하세요. 여기서 anon 의 읽기·수정이 끊깁니다.
/*
begin;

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

-- 신고 접수는 누구나
create policy public_insert on public.reports        for insert to anon, authenticated with check (true);
create policy public_insert on public.safety_reports for insert to anon, authenticated with check (true);
create policy public_insert on public.suggestions    for insert to anon, authenticated with check (true);

-- 조회·수정·삭제는 로그인한 직원만
create policy staff_all on public.reports        for all to authenticated using (true) with check (true);
create policy staff_all on public.safety_reports for all to authenticated using (true) with check (true);
create policy staff_all on public.suggestions    for all to authenticated using (true) with check (true);

-- app_settings 는 더 이상 비밀번호 저장소가 아닙니다. 직원만 접근.
create policy staff_all on public.app_settings   for all to authenticated using (true) with check (true);

commit;
*/

-- (2-5) 사진 저장소도 같이 조입니다. 역시 코드 배포 뒤에.
--   버킷을 비공개로 바꾸면 사진 주소를 아는 사람도 열 수 없게 되지만,
--   그러면 카톡 링크 화면의 사진이 안 보입니다(서명 주소 발급 로직이 필요).
--   지금 단계에서는 버킷은 공개로 두고, 업로드만 직원으로 제한하는 선택도 가능합니다.
/*
drop policy if exists photo_insert on storage.objects;
create policy photo_insert on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'report-photos');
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
--  그러면 정책에 to authenticated 라고 쓸 수 있고, 그때부터 RLS 가 실제로 일을 합니다.
--
--  anon 키를 새로 발급받는 것은 대책이 아닙니다. 새 키도 똑같이 웹사이트에 공개됩니다.
-- ============================================================================
