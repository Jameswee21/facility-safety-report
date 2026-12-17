-- ============================================================================
--  접근권한 강화 ① 준비 — 새 홈페이지가 쓸 함수 만들기
--  실행 위치: Supabase → SQL Editor → 전체를 붙여넣고 Run
--
--  · 먼저 Authentication → Users 에서 backup@hospital.local 계정을 만들어 주세요.
--  · 지금 홈페이지에는 영향이 없습니다. (함수만 추가하고 신고자료 권한은 바꾸지 않습니다)
--  · 새 홈페이지를 올리기 "전에" 실행해야 합니다.
--  · 여러 번 실행해도 괜찮습니다.
--  · 마지막에 확인표가 나옵니다. 결과가 모두 '정상'이어야 합니다.
-- ============================================================================
begin;

-- 로그인한 사람의 역할. 직원 계정이 아니면 빈 문자열('')입니다.
-- app_metadata 는 본인이 고칠 수 없는 값이라 믿고 쓸 수 있습니다.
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

-- 자동 백업 전용 계정인지 (읽기만 허용할 때 씁니다)
create or replace function public.app_is_backup()
returns boolean
language sql stable set search_path = ''
as $$ select coalesce(auth.jwt() -> 'app_metadata' ->> 'role' = 'backup', false) $$;

-- 로그인하지 않은 사람에게 보여 줄 처리현황.
-- id·상황설명·사진·담당자 이름은 내려주지 않습니다. (no 는 목록 안의 순번일 뿐입니다)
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
         r.type, r.location, r.occurred_at, r.status,
         (r.assignee is not null and btrim(r.assignee) <> ''),
         r.completed_at, r.created_at
  from   public.reports r
  order  by 1
$$;

-- 카톡 링크(view.html?id=...)용. 링크를 아는 사람만 그 한 건을 봅니다.
create or replace function public.report_by_id(p_id uuid)
returns setof public.reports
language sql stable security definer set search_path = ''
as $$ select * from public.reports where id = p_id $$;

create or replace function public.safety_report_by_id(p_id uuid)
returns setof public.safety_reports
language sql stable security definer set search_path = ''
as $$ select * from public.safety_reports where id = p_id $$;

-- 안전보건 신고 완료·해제. 목록을 볼 수 없는 계정도 링크로 받은 한 건은 처리합니다.
-- 사진 주소를 주면 완료, null 이면 해제입니다. 해제는 마스터·시설팀장만 할 수 있습니다.
create or replace function public.safety_report_complete(p_id uuid, p_done_photo_url text, p_completed_at date)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if public.app_role() = '' then
    raise exception '직원 로그인이 필요합니다' using errcode = '42501';
  end if;
  if p_done_photo_url is null and public.app_role() not in ('master','manager') then
    raise exception '조치완료 해제는 마스터·시설팀장만 할 수 있습니다' using errcode = '42501';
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

-- 계정 비밀번호 변경 (대시보드 '비밀번호 관리'). 마스터만 쓸 수 있습니다.
-- 바꾸면 그 계정으로 로그인해 둔 다른 기기는 최대 1시간 안에 로그아웃됩니다.
create or replace function public.staff_set_password(p_role text, p_password text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_ids uuid[];
begin
  if public.app_role() <> 'master' then
    raise exception '마스터만 비밀번호를 바꿀 수 있습니다' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('master','manager','staff','safety_staff') then
    raise exception '없는 계정입니다';
  end if;
  if p_password is null or length(p_password) < 8 or octet_length(p_password) > 72 then
    raise exception '비밀번호는 8자 이상이어야 합니다';
  end if;
  select array_agg(u.id) into v_ids from auth.users u where u.raw_app_meta_data ->> 'role' = p_role;
  if coalesce(array_length(v_ids, 1), 0) <> 1 then
    raise exception '계정을 찾을 수 없습니다';
  end if;
  update auth.users
  set    encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf', 10)),
         updated_at = now()
  where  id = v_ids[1];
  -- 지금 이 창의 로그인만 남기고 그 계정의 다른 로그인은 끊습니다.
  delete from auth.sessions s
  where  s.user_id = v_ids[1]
    and  s.id::text is distinct from (auth.jwt() ->> 'session_id');
end $$;

-- 실행 권한: 새 함수는 누구나 실행할 수 있게 만들어지므로 모두 뺀 뒤 필요한 곳에만 줍니다.
revoke all on function public.app_role()                                from public, anon, authenticated;
revoke all on function public.app_is_backup()                           from public, anon, authenticated;
revoke all on function public.report_public_list()                      from public, anon, authenticated;
revoke all on function public.report_by_id(uuid)                        from public, anon, authenticated;
revoke all on function public.safety_report_by_id(uuid)                 from public, anon, authenticated;
revoke all on function public.safety_report_complete(uuid, text, date)  from public, anon, authenticated;
revoke all on function public.staff_set_password(text, text)            from public, anon, authenticated;

grant execute on function public.app_role()                               to anon, authenticated;
grant execute on function public.app_is_backup()                          to anon, authenticated;
grant execute on function public.report_public_list()                     to anon, authenticated;
grant execute on function public.report_by_id(uuid)                       to anon, authenticated;
grant execute on function public.safety_report_by_id(uuid)                to anon, authenticated;
grant execute on function public.safety_report_complete(uuid, text, date) to authenticated;
grant execute on function public.staff_set_password(text, text)           to authenticated;

-- 백업 계정에 '열람만' 역할을 붙입니다. (Authentication 에서 계정을 먼저 만들어 두세요)
update auth.users
set    raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"backup"}'::jsonb
where  email = 'backup@hospital.local';

commit;

-- 홈페이지 쪽 연결이 새 함수를 바로 알아보게 합니다.
notify pgrst, 'reload schema';

-- 확인표 — 모두 '정상'이어야 합니다.
with 계정(email, 역할) as (values
  ('master@hospital.local','master'), ('manager@hospital.local','manager'),
  ('staff@hospital.local','staff'),   ('safety@hospital.local','safety_staff'),
  ('backup@hospital.local','backup'))
select '계정 ' || k.email as 항목,
       case when u.id is null then '없음 — 계정을 만들어 주세요'
            when u.raw_app_meta_data ->> 'role' is distinct from k.역할 then '역할이 지정되지 않음'
            when u.email_confirmed_at is null then '확인 안 됨 — Auto Confirm 을 체크해 다시 만들어 주세요'
            else '정상' end as 결과
from   계정 k left join auth.users u on u.email = k.email
union all
select '역할을 가진 계정이 5개뿐인지',
       case when count(*) = 5 then '정상' else '확인 필요: ' || count(*) || '개' end
from   auth.users where raw_app_meta_data ->> 'role' is not null
union all
select '처리현황 함수',
       case when (select count(*) from public.report_public_list()) = (select count(*) from public.reports)
            then '정상' else '건수가 다름' end
union all
select '비밀번호 변경 기능',
       case when to_regprocedure('extensions.crypt(text,text)') is not null
             and has_table_privilege('auth.users', 'UPDATE')
             and has_table_privilege('auth.sessions', 'DELETE')
            then '정상' else '권한 부족 — 알려 주세요' end;
