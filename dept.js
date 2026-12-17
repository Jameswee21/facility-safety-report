// ===============================================
// 신고부서 — 대시보드(admin.js)와 모바일(app.js)이 함께 씁니다.
//  · 부서 목록을 바꾸려면 아래 LIST 만 고치면 됩니다.
//  · 선택 즉시 저장, '기타 (직접 입력)'은 입력 후 Enter 또는 다른 곳을 누르면 저장
// ===============================================
window.Dept = (function () {
  const LIST = [
    "치매안심병동", "6병동", "5병동", "43병동", "재활병동", "모자보건센터",
    "중환자간호팀", "수술간호팀", "인공신장팀", "외래간호과", "정신과병동팀",
    "간호교육팀", "부대사업팀", "영양팀", "응급의료센터", "공공산후조리원"
  ];
  const ETC = "__etc__";

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
  const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

  function optionsHtml(cur) {
    // 직접 입력한 부서는 목록에 없으므로 맨 아래에 함께 보여줍니다.
    const names = !cur || LIST.includes(cur) ? LIST : [...LIST, cur];
    return `<option value="">미지정</option>` +
      names.map((n) => `<option value="${esc(n)}" ${n === cur ? "selected" : ""}>${esc(n)}</option>`).join("") +
      `<option value="${ETC}">기타 (직접 입력)</option>`;
  }

  function html(value) {
    return `<span class="dept-ctl" data-act="dept">
      <select class="dept-select" aria-label="신고부서">${optionsHtml(clean(value))}</select>
      <input type="text" class="dept-etc hidden" maxlength="30" placeholder="부서명 입력" aria-label="신고부서 직접 입력" title="입력 후 Enter 또는 다른 곳 클릭 시 저장">
    </span>`;
  }

  // save(부서명 또는 null) 이 실패하면 원래 값으로 되돌립니다.
  function bind(ctl, value, save) {
    const sel = ctl.querySelector(".dept-select");
    const etc = ctl.querySelector(".dept-etc");
    let cur = clean(value);

    const showSelect = () => {
      etc.value = "";
      etc.classList.add("hidden");
      sel.classList.remove("hidden");
      sel.innerHTML = optionsHtml(cur);
      sel.value = cur;
    };
    const commit = async (next) => {
      const before = cur;
      cur = next;
      showSelect();
      if (next === before) return;
      sel.disabled = true;
      try { await save(next || null); }
      catch { cur = before; showSelect(); }
      sel.disabled = false;
    };

    sel.addEventListener("change", () => {
      if (sel.value !== ETC) { commit(sel.value); return; }
      sel.classList.add("hidden");
      etc.classList.remove("hidden");
      etc.focus();
    });
    etc.addEventListener("keydown", (e) => {
      if (e.isComposing) return;               // 한글 조합 중의 Enter 는 무시
      if (e.key === "Enter") { e.preventDefault(); etc.blur(); }
      if (e.key === "Escape") { etc.value = ""; etc.blur(); }
    });
    etc.addEventListener("blur", () => {
      if (etc.classList.contains("hidden")) return;
      commit(clean(etc.value) || cur);         // 비워 두면 원래 값 유지
    });
  }

  // 저장 실패 안내 문구
  function errorText(err) {
    const noColumn = err && (err.code === "PGRST204" || err.code === "42703");
    return noColumn
      ? "DB에 신고부서 칸이 아직 없습니다. supabase-reporter-dept.sql 을 먼저 실행해 주세요."
      : "신고부서 저장에 실패했습니다.";
  }

  return { LIST, html, bind, errorText };
})();
