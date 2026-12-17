-- ==========================================================
-- 신고부서 칸 추가 SQL (시설 신고 · 안전보건 신고)
-- Supabase 대시보드 → SQL Editor 에 전체를 붙여넣고 Run 하세요.
--  · 기존 신고 내용은 바뀌지 않습니다. (신고부서는 비어 있는 상태로 시작)
--  · 여러 번 실행해도 괜찮습니다.
-- ==========================================================

alter table public.reports        add column if not exists reporter_dept text;
alter table public.safety_reports add column if not exists reporter_dept text;

-- 새 칸을 사이트에서 바로 쓸 수 있게 합니다.
notify pgrst, 'reload schema';
