// ===============================================
// 앱 설정 파일 — 이 파일만 수정하면 됩니다.
// ===============================================
window.APP_CONFIG = {
  // 앱 이름 (헤더에 표시)
  appName: "시설 보수 신고",

  // ── 계정 안내 ────────────────────────────────────
  // 비밀번호는 여기 적지 않습니다(이 파일은 누구나 볼 수 있습니다).
  // 계정과 비밀번호는 Supabase → Authentication → Users 에 있고,
  // 마스터로 로그인한 뒤 대시보드의 '비밀번호 관리'에서 바꿉니다.
  // 아래는 각 계정의 로그인용 이름입니다(실제 메일 주소가 아닙니다).
  //  · 마스터        : 전체 기능 + 신고 수정·삭제 + 비밀번호 관리
  //  · 시설팀장      : 담당자 지정, 완료 처리·해제, 엑셀
  //  · 담당자(공용)  : 조회, 완료 처리
  //  · 안전보건 담당 : 담당자(공용) 권한 + 안전보건 신고 열람·완료 처리
  accounts: {
    master: "master@hospital.local",
    manager: "manager@hospital.local",
    staff: "staff@hospital.local",
    safety_staff: "safety@hospital.local"
  },

  // -----------------------------------------------
  // Supabase 연동 (실제 운영용, README.md 참고)
  // 아래 두 값을 비워두면 "데모 모드"로 동작하며
  // 데이터가 현재 기기(브라우저)에만 저장됩니다.
  // -----------------------------------------------
  supabaseUrl: "https://ndhicnagwfsulgdehbqg.supabase.co",      // 예: "https://xxxx.supabase.co"
  supabaseAnonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5kaGljbmFnd2ZzdWxnZGVoYnFnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ4Mzc2MTgsImV4cCI6MjEwMDQxMzYxOH0.ZZ-FnIKHNzsERJp06e62cF2sej480bqJJdm7PM5P-Ow"   // Supabase 프로젝트의 anon public 키
};
