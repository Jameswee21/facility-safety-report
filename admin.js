// ===============================================
// 관리자 대시보드 (PC 전용) — 신고 모니터링/처리
// 모바일 신고 사이트와 동일한 저장소(Store)를 사용합니다.
// ===============================================
(function () {
  const $ = (sel) => document.querySelector(sel);
  const Store = window.Store;

  let reportsCache = [];
  let refreshTimer = null;

  // ---------- 공통 유틸 ----------
  function escapeHtml(str) {
    return String(str ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }
  const pad = (n) => String(n).padStart(2, "0");
  function fmtDateTime(v) {
    if (!v) return "-";
    const d = new Date(v);
    if (isNaN(d)) return String(v);
    return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fmtDate(v) {
    if (!v) return "-";
    const d = new Date(v);
    if (isNaN(d)) return String(v);
    return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
  }

  // 상태 3단계: 접수(담당자 미지정) → 진행중(담당자 지정) → 조치완료
  function statusOf(r) {
    if (r.status === "조치완료") return "조치완료";
    return (r.assignee && String(r.assignee).trim()) ? "진행중" : "접수";
  }
  function statusClass(s) {
    return s === "조치완료" ? "status-done" : s === "진행중" ? "status-progress" : "status-new";
  }
  // 담당자/완료 여부에 따라 저장할 상태값
  function nextStatus(done, assignee) {
    if (done) return "조치완료";
    return (assignee && String(assignee).trim()) ? "진행중" : "접수";
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
  }

  // ---------- 로그인 게이트 (3단계 계정) ----------
  const ROLE_NAMES = { master: "마스터", manager: "시설팀장", staff: "담당자(공용)", safety_staff: "안전보건 담당" };
  // 화면에 무엇을 보여줄지만 정합니다. 실제 권한은 DB 정책(RLS)이 확인합니다.
  let role = null;   // 초기화 때 로그인 상태를 확인해 채웁니다.

  const isMaster = () => role === "master";
  const canManage = () => role === "master" || role === "manager";
  // 안전보건 신고 탭을 볼 수 있는 계정 (마스터 · 안전보건 담당)
  const canViewSafety = () => role === "master" || role === "safety_staff";
  // 엑셀 다운로드 버튼을 볼 수 있는 계정 (마스터 · 시설팀장 · 안전보건 담당)
  const canExport = () => canManage() || role === "safety_staff";

  $("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#loginForm button[type=submit]");
    btn.disabled = true;
    try {
      role = await Store.signIn($("#loginRole").value, $("#loginCode").value, $("#rememberMe").checked);
      $("#loginError").classList.add("hidden");
      $("#loginCode").value = "";
      enterDashboard();
    } catch (err) {
      $("#loginError").textContent = window.loginErrorText(err);
      $("#loginError").classList.remove("hidden");
      if (err.code === "bad") { $("#loginCode").value = ""; $("#loginCode").focus(); }
    } finally {
      btn.disabled = false;
    }
  });

  $("#logoutBtn").addEventListener("click", async () => {
    try { await Store.signOut(); } catch (err) { console.error(err); }
    location.reload();
  });

  function enterDashboard() {
    $("#loginGate").classList.add("hidden");
    $("#dashboard").classList.remove("hidden");
    $("#storeModeBadge").textContent =
      Store.mode === "supabase" ? "운영 DB 연결됨" : "데모 모드 (이 기기 데이터)";
    $("#roleBadge").textContent = `👤 ${ROLE_NAMES[role]}`;
    $("#csvBtn").classList.toggle("hidden", !canExport());
    $("#pwBtn").classList.toggle("hidden", !isMaster());
    // 안전보건 신고 탭은 마스터 · 안전보건 담당 계정에만 표시
    document.querySelector('.page-tab[data-tab="safety"]').classList.toggle("hidden", !canViewSafety());
    // 계정에 맞는 사용 매뉴얼로 연결
    $("#manualLink").href = (role === "staff" || role === "safety_staff") ? "manual-staff.html" : "manual-manager.html";
    refreshAlertBtn();
    startClock();
    loadReports();
    if (canViewSafety()) loadSafety(true);
    loadSuggestions();
    // 다른 창을 보고 있을 때도 새 신고를 알리기 위해 계속 확인합니다.
    refreshTimer = setInterval(() => {
      // 신고부서를 고르거나 적는 중이면 목록을 다시 그리지 않습니다.
      if (document.activeElement && document.activeElement.closest(".report-table .dept-ctl")) return;
      loadReports(true);
      if (canViewSafety()) loadSafety(true);
    }, 60000);
  }

  // ---------- 신고부서 (지정은 마스터 전용, 다른 계정은 보기만) ----------
  async function saveDept(id, dept, kind) {
    try {
      await Store.updateReport(id, { reporterDept: dept }, kind);
    } catch (err) {
      console.error(err);
      toast(Dept.errorText(err));
      throw err;
    }
    const safety = kind === SF_KIND;
    const rec = (safety ? safetyCache : reportsCache).find((x) => String(x.id) === String(id));
    if (rec) rec.reporterDept = dept;
    toast(dept ? `신고부서를 '${dept}'(으)로 저장했습니다.` : "신고부서를 미지정으로 바꿨습니다.");
  }
  // 목록의 각 줄에 있는 신고부서 선택칸 연결
  function bindDeptCells(tbody, list, kind) {
    tbody.querySelectorAll('[data-act="dept"]').forEach((ctl) => {
      const id = ctl.closest("tr").dataset.id;
      const rec = list.find((x) => String(x.id) === String(id)) || {};
      Dept.bind(ctl, rec.reporterDept, (v) => saveDept(id, v, kind));
    });
  }
  // 상세 창의 신고부서 선택칸 연결 (저장하면 뒤쪽 목록도 갱신)
  function bindDeptDetail(r, kind, redrawTable) {
    const ctl = $('#detailBody [data-act="dept"]');
    if (!ctl) return;
    Dept.bind(ctl, r.reporterDept, async (v) => {
      await saveDept(r.id, v, kind);
      r.reporterDept = v;
      redrawTable();
    });
  }

  // ---------- 시계 ----------
  function startClock() {
    const tick = () => {
      const d = new Date();
      $("#clock").textContent =
        `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    };
    tick();
    setInterval(tick, 1000);
  }

  // ===============================================
  // 새 신고 실시간 알림 (화면 배너 + 알림음 + 바탕화면 알림)
  // ===============================================
  const ALERT_KEY = "fs_alert_on";
  let alertOn = localStorage.getItem(ALERT_KEY) !== "0";   // 기본값: 켜짐
  // 첫 조회는 '기준'만 잡고 알리지 않습니다.
  const knownIds = { facility: null, safety: null };
  let pendingNew = 0;
  const baseTitle = document.title;

  function refreshAlertBtn() {
    $("#alertBtn").textContent = alertOn ? "🔔 알림 켜짐" : "🔕 알림 꺼짐";
    $("#alertBtn").classList.toggle("alert-off", !alertOn);
  }

  $("#alertBtn").addEventListener("click", async () => {
    alertOn = !alertOn;
    localStorage.setItem(ALERT_KEY, alertOn ? "1" : "0");
    refreshAlertBtn();
    if (alertOn) {
      // 바탕화면 알림 권한 요청 (거부해도 화면 배너·알림음은 동작)
      if ("Notification" in window && Notification.permission === "default") {
        try { await Notification.requestPermission(); } catch {}
      }
      toast("새 신고가 들어오면 알려드립니다.");
    } else {
      toast("알림을 껐습니다.");
    }
  });

  // 짧은 알림음 (별도 음원 파일 없이 생성)
  function beep() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      [0, 0.22].forEach((delay, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.connect(g); g.connect(ctx.destination);
        o.type = "sine";
        o.frequency.value = i === 0 ? 880 : 1175;
        const t = ctx.currentTime + delay;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
        o.start(t);
        o.stop(t + 0.2);
      });
      setTimeout(() => { try { ctx.close(); } catch {} }, 1200);
    } catch {}
  }

  // 새로 들어온 신고가 있는지 확인
  function checkNew(list, kind) {
    // 안전보건 신고는 안전보건 탭이 보이는 계정(마스터 · 안전보건 담당)에만 알립니다.
    if (kind === "safety" && !canViewSafety()) return;
    const ids = new Set(list.map((r) => String(r.id)));
    if (knownIds[kind] === null) { knownIds[kind] = ids; return; }
    const fresh = list.filter((r) => !knownIds[kind].has(String(r.id)));
    knownIds[kind] = ids;
    if (fresh.length) notifyNew(fresh, kind);
  }

  function notifyNew(fresh, kind) {
    const label = kind === "safety" ? "안전보건 신고" : "시설 신고";
    const title = `새 ${label} ${fresh.length}건`;
    const desc = fresh.slice(0, 3).map((r) => r.location).join(" · ")
      + (fresh.length > 3 ? ` 외 ${fresh.length - 3}건` : "");

    // 화면 배너 (알림 설정과 무관하게 항상 표시)
    $("#naTitle").textContent = title;
    $("#naDesc").textContent = desc;
    $("#newAlert").dataset.kind = kind;
    $("#newAlert").classList.remove("hidden");

    // 탭 제목에 건수 표시 (다른 창을 보고 있어도 눈에 띄도록)
    pendingNew += fresh.length;
    document.title = `(${pendingNew}) ${baseTitle}`;

    if (!alertOn) return;
    beep();
    if ("Notification" in window && Notification.permission === "granted") {
      try { new Notification(title, { body: desc, tag: "fs-new-" + kind }); } catch {}
    }
  }

  function clearNewAlert() {
    $("#newAlert").classList.add("hidden");
    pendingNew = 0;
    document.title = baseTitle;
  }

  $("#naClose").addEventListener("click", clearNewAlert);
  $("#naGo").addEventListener("click", () => {
    const kind = $("#newAlert").dataset.kind;
    clearNewAlert();
    const tab = document.querySelector(
      kind === "safety" ? '.page-tab[data-tab="safety"]' : '.page-tab[data-tab="reports"]');
    if (tab && !tab.classList.contains("hidden")) tab.click();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  // ---------- 신고 목록 ----------
  async function loadReports(silent) {
    try {
      reportsCache = await Store.listReports();
    } catch (err) {
      console.error(err);
      if (!silent) toast("신고내역을 불러오지 못했습니다.");
      return;
    }
    checkNew(reportsCache, "facility");
    renderStats();
    renderTable();
  }

  // 접수일시(UTC 저장)를 이 컴퓨터의 현지 시간대로 변환해 오늘 여부 판단
  function isToday(v) {
    if (!v) return false;
    const d = new Date(v);
    const today = new Date();
    return !isNaN(d) &&
      d.getFullYear() === today.getFullYear() &&
      d.getMonth() === today.getMonth() &&
      d.getDate() === today.getDate();
  }

  function renderStats() {
    $("#tabCntFacility").textContent = reportsCache.length ? `(${reportsCache.length})` : "";
    $("#statTotal").textContent = reportsCache.length;
    $("#statNew").textContent = reportsCache.filter((r) => statusOf(r) === "접수").length;
    $("#statProgress").textContent = reportsCache.filter((r) => statusOf(r) === "진행중").length;
    $("#statDone").textContent = reportsCache.filter((r) => statusOf(r) === "조치완료").length;
    $("#statToday").textContent = reportsCache.filter((r) => isToday(r.createdAt)).length;
  }

  // 통계 카드 「오늘 접수」를 선택했을 때만 true
  let todayOnly = false;

  // 필터 + 발생일시 최신순 정렬
  function applyFilters(list) {
    const st = $("#filterStatus").value;
    const ty = $("#filterType").value;
    const q = $("#filterSearch").value.trim().toLowerCase();
    return list
      .filter((r) => {
        if (todayOnly && !isToday(r.createdAt)) return false;
        if (st && statusOf(r) !== st) return false;
        if (ty && r.type !== ty) return false;
        if (q) {
          const hay = `${r.location} ${r.description} ${r.assignee || ""} ${r.reporterDept || ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => new Date(b.occurredAt) - new Date(a.occurredAt));
  }

  // ---------- 페이지 나누기 ----------
  let page = 1;
  let pageSize = 25;

  function renderPager(total, from, to) {
    $("#pagerInfo").textContent = total
      ? `총 ${total}건 중 ${from + 1}–${to}번째 표시`
      : "표시할 신고가 없습니다";

    const pages = Math.max(1, Math.ceil(total / pageSize));
    $("#firstPage").disabled = $("#prevPage").disabled = page <= 1;
    $("#lastPage").disabled = $("#nextPage").disabled = page >= pages;

    // 현재 페이지 주변으로 최대 7개 번호 표시
    let start = Math.max(1, page - 3);
    const end = Math.min(pages, start + 6);
    start = Math.max(1, end - 6);
    let html = "";
    for (let p = start; p <= end; p++) {
      html += `<button type="button" class="page-num ${p === page ? "current" : ""}" data-page="${p}">${p}</button>`;
    }
    $("#pageNums").innerHTML = html;
    $("#pageNums").querySelectorAll(".page-num").forEach((b) =>
      b.addEventListener("click", () => goPage(Number(b.dataset.page)))
    );
  }

  function goPage(p) {
    page = p;
    renderTable();
    $("#panel-reports").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  $("#firstPage").addEventListener("click", () => goPage(1));
  $("#prevPage").addEventListener("click", () => goPage(page - 1));
  $("#nextPage").addEventListener("click", () => goPage(page + 1));
  $("#lastPage").addEventListener("click", () => {
    const pages = Math.max(1, Math.ceil(applyFilters(reportsCache).length / pageSize));
    goPage(pages);
  });
  $("#pageSize").addEventListener("change", (e) => {
    pageSize = Number(e.target.value);
    page = 1;
    renderTable();
  });

  function renderTable() {
    const tbody = $("#reportTbody");
    const all = applyFilters(reportsCache);
    $("#reportEmpty").classList.toggle("hidden", all.length > 0);

    // 삭제·필터로 건수가 줄면 마지막 페이지로 보정
    const pages = Math.max(1, Math.ceil(all.length / pageSize));
    if (page > pages) page = pages;
    const from = (page - 1) * pageSize;
    const to = Math.min(from + pageSize, all.length);
    const list = all.slice(from, to);
    renderPager(all.length, from, to);

    tbody.innerHTML = list.map((r) => {
      const st = statusOf(r);
      const done = st === "조치완료";
      return `
      <tr data-id="${escapeHtml(r.id)}">
        <td class="cell-datetime">${fmtDateTime(r.occurredAt)}</td>
        <td><span class="type-badge">${escapeHtml(r.type)}</span></td>
        <td class="cell-loc">${escapeHtml(r.location)}</td>
        <td class="cell-dept">${isMaster() ? Dept.html(r.reporterDept) : escapeHtml(r.reporterDept || "-")}</td>
        <td>
          <div class="inspect-cell" data-act="detail">
            <img src="${escapeHtml(r.photo)}" alt="신고 사진" loading="lazy">
            <span class="desc">${escapeHtml(r.description)}</span>
            <span class="more">상세 ›</span>
          </div>
        </td>
        <td>
          ${canManage()
            ? `<input class="assignee-input" data-act="assignee" value="${escapeHtml(r.assignee || "")}"
                 placeholder="담당자 입력" title="입력 후 Enter 또는 다른 곳 클릭 시 저장">`
            : escapeHtml(r.assignee || "미지정")}
        </td>
        <td class="cell-datetime">${r.completedAt ? fmtDate(r.completedAt) : "-"}</td>
        <td><span class="status-badge ${statusClass(st)}">${escapeHtml(st)}</span></td>
        <td class="done-cell">
          ${done
            ? '<span class="done-mark">✓ 완료됨</span>'
            : '<button type="button" class="do-done-btn" data-act="done">완료 처리하기</button>'}
        </td>
      </tr>`;
    }).join("");

    // 이벤트 연결
    tbody.querySelectorAll('[data-act="detail"]').forEach((el) =>
      el.addEventListener("click", () => openDetail(el.closest("tr").dataset.id))
    );

    bindDeptCells(tbody, list);

    tbody.querySelectorAll('[data-act="assignee"]').forEach((input) => {
      const id = input.closest("tr").dataset.id;
      const original = input.value;
      const save = async () => {
        const name = input.value.trim();
        if (name === original.trim()) return;
        const rec = reportsCache.find((x) => String(x.id) === String(id));
        try {
          await Store.updateReport(id, {
            assignee: name || null,
            // 담당자를 지정하면 진행중, 해제하면 접수로 되돌림 (완료 건은 유지)
            status: nextStatus(statusOf(rec || {}) === "조치완료", name)
          });
          toast(name ? `담당자를 '${name}'(으)로 지정했습니다. (진행중)` : "담당자 지정을 해제했습니다.");
          loadReports(true);
        } catch (err) { console.error(err); toast("담당자 저장에 실패했습니다."); }
      };
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") input.blur(); });
      input.addEventListener("blur", save);
    });

    // 완료 처리는 완료 사진 첨부가 필요하므로 상세 창을 열어 진행합니다.
    tbody.querySelectorAll('[data-act="done"]').forEach((btn) =>
      btn.addEventListener("click", () => {
        openDetail(btn.closest("tr").dataset.id);
        toast("완료 사진을 첨부하면 완료 처리할 수 있습니다.");
      })
    );
  }

  // 필터가 바뀌면 첫 페이지부터 다시 표시
  const filterChanged = () => {
    todayOnly = false;
    page = 1;
    renderTable();
    syncStatCards();
  };
  ["filterStatus", "filterType"].forEach((id) =>
    $("#" + id).addEventListener("change", filterChanged)
  );
  $("#filterSearch").addEventListener("input", filterChanged);

  // ---------- 통계 카드 클릭 → 해당 목록만 표시 ----------
  function syncStatCards() {
    const cur = todayOnly ? "today" : $("#filterStatus").value;
    document.querySelectorAll(".stat-card[data-filter]").forEach((c) =>
      c.classList.toggle("active", c.dataset.filter === cur)
    );
  }

  document.querySelectorAll(".stat-card[data-filter]").forEach((c) =>
    c.addEventListener("click", () => {
      const v = c.dataset.filter;
      if (v === "today") {
        todayOnly = true;
        $("#filterStatus").value = "";
      } else {
        todayOnly = false;
        $("#filterStatus").value = v;   // "" 이면 전체
      }
      page = 1;
      // 건의함 탭을 보고 있었다면 신고내역 탭으로 이동
      document.querySelector('.page-tab[data-tab="reports"]').click();
      renderTable();
      syncStatCards();
      $("#panel-reports").scrollIntoView({ behavior: "smooth", block: "start" });
    })
  );
  $("#refreshBtn").addEventListener("click", () => {
    loadReports();
    if (canViewSafety()) loadSafety(true);
    toast("새로고침했습니다.");
  });

  // ---------- 상세 모달 ----------
  let detailId = null;
  let detailEditing = false;
  let donePhotoData = null;   // 첨부한 완료사진 (업로드 전)

  // 현재 신고 폼에서 고를 수 있는 유형
  // ('유해 위험 요소'는 안전보건 신고로 분리되어 목록에서 빠졌습니다.
  //  그 유형으로 접수된 과거 신고를 수정할 때는 아래에서 자동으로 선택지에 추가합니다.)
  const REPORT_TYPES = [
    "시설파손/고장",
    "위생/환경",
    "기타"
  ];

  // DB의 UTC 값을 datetime-local 입력용 현지 시각 문자열로 변환
  function toLocalInput(v) {
    const d = new Date(v);
    if (isNaN(d)) return "";
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  // 날짜 입력칸용 오늘 날짜 (toISOString은 UTC라 오전 9시 전에 하루 빠르게 나옵니다)
  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // 카톡 메시지: 링크 하나로 사진 확인과 조치완료 처리까지 되도록 짧게
  function buildKakaoMsg(r) {
    const brief = (() => {
      const s = String(r.description || "").replace(/\s+/g, " ").trim();
      return s.length > 60 ? s.slice(0, 60) + "…" : s;
    })();
    const link = new URL("view.html?id=" + encodeURIComponent(r.id), location.href).href;
    return [
      "[시설 보수 업무의뢰]",
      `· 위치 : ${r.location}`,
      `· 내용 : ${brief}`,
      `· 일시 : ${fmtDateTime(r.occurredAt)}`,
      `· 담당 : ${r.assignee || ""}`,
      "",
      "▼ 사진 확인 · 조치완료 처리",
      link
    ].join("\n");
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    }
  }

  function openDetail(id) {
    detailId = id;
    detailEditing = false;
    donePhotoData = null;
    renderDetail();
    $("#detailModal").classList.remove("hidden");
  }

  // 마스터 전용: 신고내용 수정 화면
  function renderDetailEdit(r, focusDate) {
    const done = statusOf(r) === "조치완료";
    $("#detailTitleTag").textContent = "(수정 중)";
    $("#detailBody").innerHTML = `
      <div class="edit-form">
        <label class="pw-label">신고유형</label>
        <select id="editType">
          ${(REPORT_TYPES.includes(r.type) ? REPORT_TYPES : [r.type, ...REPORT_TYPES]).map((t) =>
            `<option value="${escapeHtml(t)}" ${t === r.type ? "selected" : ""}>${escapeHtml(t)}</option>`
          ).join("")}
        </select>

        <label class="pw-label">발생일시</label>
        <input type="datetime-local" id="editOccurredAt" value="${toLocalInput(r.occurredAt)}">

        <label class="pw-label">발생위치</label>
        <input type="text" id="editLocation" value="${escapeHtml(r.location || "")}">

        <label class="pw-label">상황설명</label>
        <textarea id="editDescription" rows="5">${escapeHtml(r.description || "")}</textarea>

        ${done ? `
        <label class="pw-label" for="editCompletedAt">조치일 (조치완료 날짜)</label>
        <input type="date" id="editCompletedAt" max="${todayStr()}" value="${escapeHtml(String(r.completedAt || "").slice(0, 10))}">` : ""}

        <div class="edit-btn-row">
          <button type="button" id="editSaveBtn" class="save-btn">💾 저장</button>
          <button type="button" id="editCancelBtn" class="cancel-btn">취소</button>
        </div>
        <p class="kakao-hint">사진은 수정할 수 없습니다. 사진을 바꿔야 하면 신고를 삭제하고 다시 접수해 주세요.</p>
      </div>
    `;

    if (focusDate && $("#editCompletedAt")) $("#editCompletedAt").focus();

    $("#editSaveBtn").addEventListener("click", async () => {
      const type = $("#editType").value;
      const occurredAt = $("#editOccurredAt").value;
      const location = $("#editLocation").value.trim();
      const description = $("#editDescription").value.trim();
      if (!occurredAt) return toast("발생일시를 입력해 주세요.");
      if (!location) return toast("발생위치를 입력해 주세요.");
      if (!description) return toast("상황설명을 입력해 주세요.");
      const patch = { type, occurredAt, location, description };
      if (done) {
        patch.completedAt = $("#editCompletedAt").value;
        const problem = completedDateError(patch.completedAt, occurredAt.slice(0, 10));
        if (problem) return toast(problem);
      }

      const btn = $("#editSaveBtn");
      btn.disabled = true;
      btn.textContent = "저장 중...";
      try {
        await Store.updateReport(r.id, patch);
        await loadReports(true);
        detailEditing = false;
        renderDetail();
        toast("신고내용이 수정되었습니다.");
      } catch (err) {
        console.error(err);
        toast("수정에 실패했습니다.");
        btn.disabled = false;
        btn.textContent = "💾 저장";
      }
    });

    $("#editCancelBtn").addEventListener("click", () => {
      detailEditing = false;
      renderDetail();
    });
  }

  function renderDetail() {
    const r = reportsCache.find((x) => String(x.id) === String(detailId));
    if (!r) return;
    if (detailEditing && isMaster()) { renderDetailEdit(r, detailEditing === "date"); return; }
    const st = statusOf(r);
    const done = st === "조치완료";
    const assigned = !!(r.assignee && String(r.assignee).trim());

    $("#detailTitleTag").textContent = assigned ? "" : "(담당자 지정 필요)";

    const manageHtml = canManage() ? `
      <div class="detail-assign">
        <input type="text" id="detailAssignee" placeholder="담당자 이름 입력" value="${escapeHtml(r.assignee || "")}">
        <button type="button" id="detailAssignSave">담당자 지정</button>
      </div>

      <div class="kakao-box">
        <button type="button" id="kakaoGenBtn" class="kakao-btn" ${assigned ? "" : "disabled"}>💬 업무의뢰 카톡 메시지 생성</button>
        ${assigned ? "" : '<p class="kakao-hint">담당자를 지정하면 카톡 메시지를 만들 수 있습니다.</p>'}
        <div id="kakaoMsgWrap" class="kakao-msg-wrap hidden">
          <textarea id="kakaoMsg" readonly rows="11"></textarea>
          <button type="button" id="kakaoCopyBtn" class="kakao-btn">📋 메시지 복사하기</button>
          <p class="kakao-hint">복사한 뒤 담당자와의 카카오톡 채팅방에 붙여넣어 전송하세요. 사진은 링크를 누르면 열립니다.</p>
        </div>
      </div>` : "";

    $("#detailBody").innerHTML = `
      <table class="detail-table">
        <tr><th>신고유형</th><td>${escapeHtml(r.type)}</td></tr>
        <tr><th>발생일시</th><td>${fmtDateTime(r.occurredAt)}</td></tr>
        <tr><th>발생위치</th><td>${escapeHtml(r.location)}</td></tr>
        <tr><th>신고부서</th><td id="detailDept">${isMaster() ? Dept.html(r.reporterDept) : escapeHtml(r.reporterDept || "미지정")}</td></tr>
        <tr><th>상황설명</th><td style="white-space:pre-wrap">${escapeHtml(r.description)}</td></tr>
        <tr><th>담당자</th><td>${assigned ? escapeHtml(r.assignee) : '<span class="need-assign">미지정</span>'}</td></tr>
        <tr><th>조치일</th><td>${r.completedAt ? fmtDate(r.completedAt) : "-"}</td></tr>
        <tr><th>상태</th><td><span class="status-badge ${statusClass(st)}">${escapeHtml(st)}</span></td></tr>
        <tr><th>접수일시</th><td>${fmtDateTime(r.createdAt)}</td></tr>
      </table>

      ${manageHtml}

      ${(done && r.donePhoto) ? `
        <div class="ba-grid">
          <div class="ba-item">
            <div class="ba-label before">조치 전</div>
            <img class="detail-photo" src="${escapeHtml(r.photo)}" alt="조치 전 사진">
          </div>
          <div class="ba-item">
            <div class="ba-label after">조치 후</div>
            <img class="detail-photo" src="${escapeHtml(r.donePhoto)}" alt="조치 후 사진">
          </div>
        </div>`
        : `<img class="detail-photo" src="${escapeHtml(r.photo)}" alt="신고 사진">`}

      ${done ? `
        <div class="done-state">
          ✓ 조치완료됨 (${fmtDate(r.completedAt)})
          <span class="done-state-btns">
            ${isMaster() ? '<button type="button" id="doneDateBtn" class="undo-mini">날짜 변경</button>' : ""}
            ${canManage() ? '<button type="button" id="undoBtn" class="undo-mini">해제</button>' : ""}
          </span>
        </div>`
        : `
        <div class="done-attach">
          <div class="act-title">조치완료 처리</div>
          <p class="kakao-hint" style="margin:0 0 10px">완료 사진을 첨부해야 완료 처리할 수 있습니다.</p>
          <label class="photo-drop-pc" id="donePhotoDrop">
            <input type="file" id="donePhoto" accept="image/*" hidden>
            <span id="donePhotoText">📷 완료 사진 선택</span>
          </label>
          <img id="donePreview" class="done-preview hidden" alt="완료 사진 미리보기">
          ${isMaster() ? `
          <div class="done-date-row">
            <label for="doneDate">조치완료 날짜</label>
            <input type="date" id="doneDate" max="${todayStr()}" value="${todayStr()}">
          </div>` : ""}
          <button type="button" id="doneBtn" class="done-wide" disabled>조치완료 처리</button>
        </div>`}

      ${isMaster() ? `
        <div class="master-actions">
          <button type="button" id="detailEditBtn" class="edit-btn-wide">✏️ 신고내용 수정</button>
          <button type="button" id="detailDeleteBtn" class="del-btn-wide">🗑 이 신고 삭제</button>
        </div>` : ""}
    `;

    bindDeptDetail(r, undefined, renderTable);

    if (canManage()) {
      $("#detailAssignSave").addEventListener("click", async () => {
        const name = $("#detailAssignee").value.trim();
        try {
          const st2 = nextStatus(done, name);
          await Store.updateReport(r.id, { assignee: name || null, status: st2 });
          r.assignee = name || null;
          r.status = st2;
          toast(name ? `담당자를 '${name}'(으)로 지정했습니다. (진행중)` : "담당자 지정을 해제했습니다.");
          renderDetail();
          renderTable();
        } catch (err) { console.error(err); toast("담당자 저장에 실패했습니다."); }
      });

      $("#kakaoGenBtn").addEventListener("click", () => {
        $("#kakaoMsg").value = buildKakaoMsg(r);
        $("#kakaoMsgWrap").classList.remove("hidden");
      });

      $("#kakaoCopyBtn").addEventListener("click", async () => {
        const ok = await copyText($("#kakaoMsg").value);
        if (ok) {
          toast("메시지가 복사되었습니다. 카카오톡에 붙여넣으세요.");
        } else {
          // 자동 복사가 막힌 환경: 메시지를 전체 선택해 두어 Ctrl+C만 누르면 되게 함
          $("#kakaoMsg").focus();
          $("#kakaoMsg").select();
          toast("메시지를 선택해 두었습니다. Ctrl+C로 복사하세요.");
        }
      });
    }

    // 완료 사진 첨부 → 조치완료 처리
    if ($("#donePhoto")) {
      $("#donePhoto").addEventListener("change", async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
          donePhotoData = await window.compressImage(file);
          $("#donePreview").src = donePhotoData;
          $("#donePreview").classList.remove("hidden");
          $("#donePhotoText").textContent = "📷 사진 다시 선택";
          $("#doneBtn").disabled = false;
        } catch { toast("사진을 불러올 수 없습니다."); }
      });

      $("#doneBtn").addEventListener("click", async () => {
        if (!donePhotoData) return toast("완료 사진을 먼저 첨부해 주세요.");
        // 마스터는 조치완료 날짜를 지정할 수 있고, 그 외 계정은 오늘 날짜로 기록됩니다.
        let completedAt = todayStr();
        if ($("#doneDate")) {
          completedAt = $("#doneDate").value;
          const problem = completedDateError(completedAt, toLocalInput(r.occurredAt).slice(0, 10));
          if (problem) return toast(problem);
        }
        const btn = $("#doneBtn");
        btn.disabled = true;
        btn.textContent = "사진 올리는 중...";
        try {
          await Store.updateReport(r.id, {
            status: "조치완료",
            completedAt,
            donePhoto: await Store.uploadPhoto(donePhotoData)
          });
          donePhotoData = null;
          await loadReports(true);
          renderDetail();
          toast(`조치완료 처리되었습니다. (조치일 ${fmtDate(completedAt)})`);
        } catch (err) {
          console.error(err);
          toast("처리에 실패했습니다.");
          btn.disabled = false;
          btn.textContent = "조치완료 처리";
        }
      });
    }

    if ($("#undoBtn")) {
      $("#undoBtn").addEventListener("click", async () => {
        const back = nextStatus(false, r.assignee);
        if (!confirm(`조치완료를 해제하고 '${back}'(으)로 되돌릴까요? 완료 사진도 함께 지워집니다.`)) return;
        try {
          await Store.updateReport(r.id, { status: back, completedAt: null, donePhoto: null });
          await loadReports(true);
          renderDetail();
          toast(`${back}(으)로 변경되었습니다.`);
        } catch (err) { console.error(err); toast("상태 변경에 실패했습니다."); }
      });
    }

    if ($("#doneDateBtn")) {
      $("#doneDateBtn").addEventListener("click", () => { detailEditing = "date"; renderDetail(); });
    }

    if (isMaster()) {
      $("#detailEditBtn").addEventListener("click", () => {
        detailEditing = true;
        renderDetail();
      });

      $("#detailDeleteBtn").addEventListener("click", async () => {
        if (!confirm("이 신고를 완전히 삭제할까요? 되돌릴 수 없습니다.")) return;
        try {
          await Store.deleteReport(r.id, r.photo);
          toast("신고가 삭제되었습니다.");
          $("#detailModal").classList.add("hidden");
          loadReports(true);
        } catch (err) { console.error(err); toast("삭제에 실패했습니다."); }
      });
    }
  }
  $("#detailCloseBtn").addEventListener("click", () => $("#detailModal").classList.add("hidden"));
  $("#detailModal").addEventListener("click", (e) => {
    if (e.target === $("#detailModal")) $("#detailModal").classList.add("hidden");
  });

  // ---------- 엑셀 다운로드 (점검사항_조치현황 양식) ----------
  function fmtDateDash(v) {
    if (!v) return "";
    const d = new Date(v);
    if (isNaN(d)) return String(v);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // 지금 보고 있는 탭에 맞춰 내려받습니다. (안전보건 신고 탭 → 안전보건, 그 밖 → 시설)
  const safetyTabActive = () =>
    canViewSafety() && document.querySelector('.page-tab[data-tab="safety"]').classList.contains("active");

  function downloadXlsx(blob, name, count) {
    const d = new Date();
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${name}_${stamp}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast(`엑셀 파일을 내려받았습니다. (${count}건)`);
  }

  function exportSafetyXlsx() {
    // 화면의 필터를 그대로 따르고, 발생일시 오래된 순으로 순번을 붙입니다.
    const list = sfFiltered()
      .slice()
      .sort((a, b) => new Date(a.occurredAt) - new Date(b.occurredAt));
    if (!list.length) return toast("내려받을 안전보건 신고가 없습니다.");

    const rows = list.map((r, i) => [
      String(i + 1),
      r.type || "",
      r.witness || "",
      r.risk || "",
      r.description || "",
      r.location || "",
      fmtDateDash(r.occurredAt),
      fmtDateDash(r.completedAt),
      r.assignee || "",
      statusOf(r),
      r.reporterDept || ""
    ]);
    const blob = window.makeReportXlsx(rows, "안전보건 신고 조치 현황", {
      headers: ["순번", "신고유형", "직접/목격", "위험정도", "내용", "발생위치", "발생일시", "조치일", "담당자", "처리상태", "신고부서"],
      widths: [6, 20, 11, 16, 50, 22, 12, 12, 14, 11, 18],
      wrapCol: 4,
      sheetName: "안전보건 신고 조치현황"
    });
    downloadXlsx(blob, "안전보건신고_조치현황", rows.length);
  }

  $("#csvBtn").addEventListener("click", () => {
    if (safetyTabActive()) return exportSafetyXlsx();
    // 양식과 동일하게 발생일시 오름차순(오래된 순)으로 순번 부여
    const list = applyFilters(reportsCache)
      .slice()
      .sort((a, b) => new Date(a.occurredAt) - new Date(b.occurredAt));

    if (!list.length) return toast("내려받을 신고내역이 없습니다.");

    // [순번, 점검사항, 발생위치, 발생일시, 조치일, 담당부서, 담당자, 비고, 신고부서]
    const rows = list.map((r, i) => [
      String(i + 1),
      r.description || "",
      r.location || "",
      fmtDateDash(r.occurredAt),
      fmtDateDash(r.completedAt),
      "",                       // 담당부서: 시스템에 없는 항목이라 비워둠
      r.assignee || "",
      statusOf(r),
      r.reporterDept || ""      // 기존 양식의 열 순서를 지키려고 맨 끝에 둡니다
    ]);

    downloadXlsx(window.makeReportXlsx(rows, "점검사항 조치 현황"), "점검사항_조치현황", rows.length);
  });

  // ---------- 안전 건의함 ----------
  async function loadSuggestions() {
    let list = [];
    try { list = await Store.listSuggestions(); }
    catch (err) { console.error(err); return; }
    $("#suggestEmpty").classList.toggle("hidden", list.length > 0);
    $("#suggestManageTh").classList.toggle("hidden", !isMaster());
    $("#suggestTbody").innerHTML = list.map((s) => `
      <tr>
        <td class="cell-datetime">${fmtDateTime(s.createdAt)}</td>
        <td style="font-weight:700">${escapeHtml(s.title)}</td>
        <td style="white-space:pre-wrap">${escapeHtml(s.content)}</td>
        <td>${escapeHtml(s.author || "익명")}</td>
        ${isMaster() ? `<td><button type="button" class="del-btn" data-del="${escapeHtml(s.id)}">🗑 삭제</button></td>` : ""}
      </tr>`).join("");

    if (isMaster()) {
      document.querySelectorAll("#suggestTbody [data-del]").forEach((btn) =>
        btn.addEventListener("click", async () => {
          if (!confirm("이 건의 글을 삭제할까요? 되돌릴 수 없습니다.")) return;
          try {
            await Store.deleteSuggestion(btn.dataset.del);
            toast("건의 글이 삭제되었습니다.");
            loadSuggestions();
          } catch (err) { console.error(err); toast("삭제에 실패했습니다."); }
        })
      );
    }
  }

  // ---------- 비밀번호 관리 (마스터 전용) ----------
  $("#pwBtn").addEventListener("click", () => $("#pwModal").classList.remove("hidden"));
  $("#pwCloseBtn").addEventListener("click", () => $("#pwModal").classList.add("hidden"));
  $("#pwModal").addEventListener("click", (e) => {
    if (e.target === $("#pwModal")) $("#pwModal").classList.add("hidden");
  });

  // 바꾸면 그 계정으로 로그인해 둔 다른 기기는 로그아웃됩니다(최대 1시간 이내).
  async function savePw(target, sel) {
    const v = $(sel).value.trim();
    const label = ROLE_NAMES[target];
    if (v.length < 8) return toast("비밀번호는 8자 이상으로 입력해 주세요.");
    if (!/[A-Za-z]/.test(v) || !/[0-9]/.test(v)) return toast("영문과 숫자를 함께 넣어 주세요.");
    if (!confirm(`${label} 계정의 비밀번호를 바꿀까요?\n이 계정을 쓰는 다른 기기는 새 비밀번호로 다시 로그인해야 합니다.`)) return;
    try {
      await Store.setPassword(target, v);
      $(sel).value = "";
      toast(`${label} 비밀번호가 변경되었습니다.`);
    } catch (err) {
      console.error(err);
      toast("비밀번호를 바꾸지 못했습니다. 다시 시도해 주세요.");
    }
  }
  $("#pwSaveMaster").addEventListener("click", () => savePw("master", "#pwMasterInput"));
  $("#pwSaveManager").addEventListener("click", () => savePw("manager", "#pwManagerInput"));
  $("#pwSaveStaff").addEventListener("click", () => savePw("staff", "#pwStaffInput"));
  $("#pwSaveSafety").addEventListener("click", () => savePw("safety_staff", "#pwSafetyInput"));

  // ===============================================
  // 안전보건 신고 (safety_reports) — 조치 흐름은 시설 신고와 동일
  // ===============================================
  const SF_KIND = "safety";
  const SF_PAGE = 25;
  let safetyCache = [];
  let sfPage = 1;
  let sfDetailId = null;
  let sfDonePhoto = null;
  let sfEditing = false;

  // 안전보건 신고 화면(safety.html)의 선택지와 같은 값이어야 합니다.
  const SF_TYPES = [
    "미끄러짐 · 넘어짐",
    "부딪힘 · 끼임",
    "떨어짐 · 낙하물",
    "주사침 찔림 · 혈액 노출",
    "환자/보호자 폭력 · 폭언",
    "무리한 힘 (이송 · 들어올리기)",
    "화학물질 · 감전 · 화상",
    "기타"
  ];
  const SF_WITNESS = ["직접 겪음", "목격함"];
  const SF_RISKS = ["크게 다칠 수 있음", "가벼운 부상 가능", "불편한 정도"];

  const RISK_CLASS = {
    "크게 다칠 수 있음": "risk-high",
    "가벼운 부상 가능": "risk-mid",
    "불편한 정도": "risk-low"
  };

  async function loadSafety(silent) {
    try {
      safetyCache = await Store.listReports(SF_KIND);
    } catch (err) {
      console.error(err);
      if (!silent) toast("안전보건 신고를 불러오지 못했습니다.");
      return;
    }
    $("#tabCntSafety").textContent = safetyCache.length ? `(${safetyCache.length})` : "";
    checkNew(safetyCache, "safety");
    renderSafetySummary();
    renderSafetyTable();
  }

  function renderSafetySummary() {
    const cnt = (s) => safetyCache.filter((r) => statusOf(r) === s).length;
    const high = safetyCache.filter((r) => r.risk === "크게 다칠 수 있음" && statusOf(r) !== "조치완료").length;
    $("#sfSummary").innerHTML = `
      <span class="sf-chip">전체 <b>${safetyCache.length}</b></span>
      <span class="sf-chip new">접수 <b>${cnt("접수")}</b></span>
      <span class="sf-chip prog">진행중 <b>${cnt("진행중")}</b></span>
      <span class="sf-chip done">조치완료 <b>${cnt("조치완료")}</b></span>
      ${high ? `<span class="sf-chip alert">⚠ 크게 다칠 수 있음 미완료 <b>${high}</b></span>` : ""}
    `;
  }

  function sfFiltered() {
    const st = $("#sfFilterStatus").value;
    const rk = $("#sfFilterRisk").value;
    const q = $("#sfFilterSearch").value.trim().toLowerCase();
    return safetyCache
      .filter((r) => {
        if (st && statusOf(r) !== st) return false;
        if (rk && r.risk !== rk) return false;
        if (q) {
          const hay = `${r.location} ${r.description} ${r.assignee || ""} ${r.reporterDept || ""} ${r.type}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => new Date(b.occurredAt) - new Date(a.occurredAt));
  }

  function renderSafetyTable() {
    const tbody = $("#safetyTbody");
    const all = sfFiltered();
    $("#safetyEmpty").classList.toggle("hidden", all.length > 0);

    const pages = Math.max(1, Math.ceil(all.length / SF_PAGE));
    if (sfPage > pages) sfPage = pages;
    const from = (sfPage - 1) * SF_PAGE;
    const to = Math.min(from + SF_PAGE, all.length);
    const list = all.slice(from, to);

    $("#sfPagerInfo").textContent = all.length
      ? `총 ${all.length}건 중 ${from + 1}–${to}번째 표시` : "표시할 신고가 없습니다";
    $("#sfPrevPage").disabled = sfPage <= 1;
    $("#sfNextPage").disabled = sfPage >= pages;
    let nums = "";
    for (let p = Math.max(1, sfPage - 3); p <= Math.min(pages, Math.max(1, sfPage - 3) + 6); p++) {
      nums += `<button type="button" class="page-num ${p === sfPage ? "current" : ""}" data-p="${p}">${p}</button>`;
    }
    $("#sfPageNums").innerHTML = nums;
    $("#sfPageNums").querySelectorAll(".page-num").forEach((b) =>
      b.addEventListener("click", () => { sfPage = Number(b.dataset.p); renderSafetyTable(); })
    );

    tbody.innerHTML = list.map((r) => {
      const st = statusOf(r);
      const done = st === "조치완료";
      return `
      <tr data-id="${escapeHtml(r.id)}">
        <td class="cell-datetime">${fmtDateTime(r.occurredAt)}</td>
        <td><span class="type-badge">${escapeHtml(r.type)}</span>
            <div class="witness">${escapeHtml(r.witness || "")}</div></td>
        <td class="cell-loc">${escapeHtml(r.location)}</td>
        <td class="cell-dept">${isMaster() ? Dept.html(r.reporterDept) : escapeHtml(r.reporterDept || "-")}</td>
        <td>
          <div class="inspect-cell" data-act="sfdetail">
            ${r.photo ? `<img src="${escapeHtml(r.photo)}" alt="사진" loading="lazy">` : '<span class="no-photo">사진<br>없음</span>'}
            <span class="desc">${escapeHtml(r.description)}</span>
            <span class="more">상세 ›</span>
          </div>
        </td>
        <td>${r.risk ? `<span class="risk-badge ${RISK_CLASS[r.risk] || ""}">${escapeHtml(r.risk)}</span>` : "-"}</td>
        <td>
          ${canManage()
            ? `<input class="assignee-input" data-act="sfassignee" value="${escapeHtml(r.assignee || "")}" placeholder="담당자 입력">`
            : escapeHtml(r.assignee || "미지정")}
        </td>
        <td class="cell-datetime">${r.completedAt ? fmtDate(r.completedAt) : "-"}</td>
        <td><span class="status-badge ${statusClass(st)}">${escapeHtml(st)}</span></td>
        <td class="done-cell">
          ${done ? '<span class="done-mark">✓ 완료됨</span>'
                 : '<button type="button" class="do-done-btn" data-act="sfdone">완료 처리하기</button>'}
        </td>
      </tr>`;
    }).join("");

    tbody.querySelectorAll('[data-act="sfdetail"]').forEach((el) =>
      el.addEventListener("click", () => openSafetyDetail(el.closest("tr").dataset.id))
    );
    tbody.querySelectorAll('[data-act="sfdone"]').forEach((b) =>
      b.addEventListener("click", () => {
        openSafetyDetail(b.closest("tr").dataset.id);
        toast("완료 사진을 첨부하면 완료 처리할 수 있습니다.");
      })
    );
    bindDeptCells(tbody, list, SF_KIND);
    tbody.querySelectorAll('[data-act="sfassignee"]').forEach((input) => {
      const id = input.closest("tr").dataset.id;
      const original = input.value;
      const save = async () => {
        const name = input.value.trim();
        if (name === original.trim()) return;
        const rec = safetyCache.find((x) => String(x.id) === String(id));
        try {
          await Store.updateReport(id, {
            assignee: name || null,
            status: nextStatus(statusOf(rec || {}) === "조치완료", name)
          }, SF_KIND);
          toast(name ? `담당자를 '${name}'(으)로 지정했습니다. (진행중)` : "담당자 지정을 해제했습니다.");
          loadSafety(true);
        } catch (err) { console.error(err); toast("담당자 저장에 실패했습니다."); }
      };
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") input.blur(); });
      input.addEventListener("blur", save);
    });
  }

  const sfFilterChanged = () => { sfPage = 1; renderSafetyTable(); };
  ["sfFilterStatus", "sfFilterRisk"].forEach((id) =>
    $("#" + id).addEventListener("change", sfFilterChanged));
  $("#sfFilterSearch").addEventListener("input", sfFilterChanged);
  $("#sfPrevPage").addEventListener("click", () => { sfPage--; renderSafetyTable(); });
  $("#sfNextPage").addEventListener("click", () => { sfPage++; renderSafetyTable(); });

  // ---------- 안전보건 신고 상세 ----------
  function openSafetyDetail(id) {
    sfDetailId = id;
    sfEditing = false;
    sfDonePhoto = null;
    renderSafetyDetail();
    $("#detailModal").classList.remove("hidden");
  }

  // 조치일 확인: 문제가 있으면 안내 문구, 없으면 null
  function completedDateError(date, occurredDate) {
    if (!date) return "조치일을 입력해 주세요.";
    if (date > todayStr()) return "조치일은 오늘보다 뒤로 지정할 수 없습니다.";
    if (occurredDate && date < occurredDate) return "조치일이 발생일보다 빠릅니다. 날짜를 확인해 주세요.";
    return null;
  }

  // 마스터 전용: 안전보건 신고 수정 화면
  function renderSafetyEdit(r, focusDate) {
    const done = statusOf(r) === "조치완료";
    // 지금 값이 선택지에 없으면(예전 값) 맨 앞에 추가해 값이 바뀌지 않게 합니다.
    const options = (list, cur) =>
      (!cur || list.includes(cur) ? list : [cur, ...list]).map((v) =>
        `<option value="${escapeHtml(v)}" ${v === cur ? "selected" : ""}>${escapeHtml(v)}</option>`
      ).join("");

    $("#detailTitleTag").textContent = "(수정 중)";
    $("#detailBody").innerHTML = `
      <div class="edit-form">
        <label class="pw-label" for="sfEditType">사고 형태</label>
        <select id="sfEditType">${options(SF_TYPES, r.type)}</select>

        <label class="pw-label" for="sfEditWitness">구분</label>
        <select id="sfEditWitness">
          ${r.witness ? "" : '<option value="">선택 안 함</option>'}
          ${options(SF_WITNESS, r.witness)}
        </select>

        <label class="pw-label" for="sfEditOccurredAt">발생일시</label>
        <input type="datetime-local" id="sfEditOccurredAt" value="${toLocalInput(r.occurredAt)}">

        <label class="pw-label" for="sfEditLocation">발생장소</label>
        <input type="text" id="sfEditLocation" value="${escapeHtml(r.location || "")}">

        <label class="pw-label" for="sfEditDescription">상황</label>
        <textarea id="sfEditDescription" rows="5">${escapeHtml(r.description || "")}</textarea>

        <label class="pw-label" for="sfEditRisk">위험도</label>
        <select id="sfEditRisk">
          <option value="">선택 안 함</option>
          ${options(SF_RISKS, r.risk)}
        </select>

        <label class="pw-label" for="sfEditSuggestion">개선 의견 (선택)</label>
        <textarea id="sfEditSuggestion" rows="3">${escapeHtml(r.suggestion || "")}</textarea>

        ${done ? `
        <label class="pw-label" for="sfEditCompletedAt">조치일 (조치완료 날짜)</label>
        <input type="date" id="sfEditCompletedAt" max="${todayStr()}" value="${escapeHtml(String(r.completedAt || "").slice(0, 10))}">` : ""}

        <div class="edit-btn-row">
          <button type="button" id="sfEditSaveBtn" class="save-btn">💾 저장</button>
          <button type="button" id="sfEditCancelBtn" class="cancel-btn">취소</button>
        </div>
        <p class="kakao-hint">사진은 수정할 수 없습니다.</p>
      </div>
    `;

    if (focusDate && $("#sfEditCompletedAt")) $("#sfEditCompletedAt").focus();

    $("#sfEditSaveBtn").addEventListener("click", async () => {
      const patch = {
        type: $("#sfEditType").value,
        witness: $("#sfEditWitness").value || null,
        occurredAt: $("#sfEditOccurredAt").value,
        location: $("#sfEditLocation").value.trim(),
        description: $("#sfEditDescription").value.trim(),
        risk: $("#sfEditRisk").value || null,
        suggestion: $("#sfEditSuggestion").value.trim() || null
      };
      if (!patch.occurredAt) return toast("발생일시를 입력해 주세요.");
      if (!patch.location) return toast("발생장소를 입력해 주세요.");
      if (!patch.description) return toast("상황을 입력해 주세요.");
      if (done) {
        patch.completedAt = $("#sfEditCompletedAt").value;
        const problem = completedDateError(patch.completedAt, patch.occurredAt.slice(0, 10));
        if (problem) return toast(problem);
      }

      const btn = $("#sfEditSaveBtn");
      btn.disabled = true;
      btn.textContent = "저장 중...";
      try {
        await Store.updateReport(r.id, patch, SF_KIND);
        await loadSafety(true);
        sfEditing = false;
        renderSafetyDetail();
        toast("신고내용이 수정되었습니다.");
      } catch (err) {
        console.error(err);
        toast("수정에 실패했습니다.");
        btn.disabled = false;
        btn.textContent = "💾 저장";
      }
    });

    $("#sfEditCancelBtn").addEventListener("click", () => {
      sfEditing = false;
      renderSafetyDetail();
    });
  }

  function renderSafetyDetail() {
    const r = safetyCache.find((x) => String(x.id) === String(sfDetailId));
    if (!r) return;
    if (sfEditing && isMaster()) { renderSafetyEdit(r, sfEditing === "date"); return; }
    const st = statusOf(r);
    const done = st === "조치완료";
    const assigned = !!(r.assignee && String(r.assignee).trim());

    $("#detailTitleTag").textContent = assigned ? "" : "(담당자 지정 필요)";

    const manageHtml = canManage() ? `
      <div class="detail-assign">
        <input type="text" id="sfAssignee" placeholder="담당자 이름 입력" value="${escapeHtml(r.assignee || "")}">
        <button type="button" id="sfAssignSave">담당자 지정</button>
      </div>
      <div class="kakao-box">
        <button type="button" id="sfKakaoBtn" class="kakao-btn" ${assigned ? "" : "disabled"}>💬 업무의뢰 카톡 메시지 생성</button>
        ${assigned ? "" : '<p class="kakao-hint">담당자를 지정하면 카톡 메시지를 만들 수 있습니다.</p>'}
        <div id="sfKakaoWrap" class="kakao-msg-wrap hidden">
          <textarea id="sfKakaoMsg" readonly rows="11"></textarea>
          <button type="button" id="sfKakaoCopy" class="kakao-btn">📋 메시지 복사하기</button>
        </div>
      </div>` : "";

    const photoHtml = (done && r.donePhoto) ? `
      <div class="ba-grid">
        <div class="ba-item"><div class="ba-label before">조치 전</div>
          ${r.photo ? `<img class="detail-photo" src="${escapeHtml(r.photo)}" alt="조치 전">`
                    : '<div class="no-photo-box">사진 없음</div>'}</div>
        <div class="ba-item"><div class="ba-label after">조치 후</div>
          <img class="detail-photo" src="${escapeHtml(r.donePhoto)}" alt="조치 후"></div>
      </div>`
      : (r.photo ? `<img class="detail-photo" src="${escapeHtml(r.photo)}" alt="신고 사진">` : "");

    $("#detailBody").innerHTML = `
      <table class="detail-table">
        <tr><th>사고 형태</th><td>${escapeHtml(r.type)}</td></tr>
        <tr><th>구분</th><td>${escapeHtml(r.witness || "-")}</td></tr>
        <tr><th>발생일시</th><td>${fmtDateTime(r.occurredAt)}</td></tr>
        <tr><th>발생장소</th><td>${escapeHtml(r.location)}</td></tr>
        <tr><th>신고부서</th><td id="sfDetailDept">${isMaster() ? Dept.html(r.reporterDept) : escapeHtml(r.reporterDept || "미지정")}</td></tr>
        <tr><th>상황</th><td style="white-space:pre-wrap">${escapeHtml(r.description)}</td></tr>
        <tr><th>위험도</th><td>${r.risk ? `<span class="risk-badge ${RISK_CLASS[r.risk] || ""}">${escapeHtml(r.risk)}</span>` : "-"}</td></tr>
        ${r.suggestion ? `<tr><th>개선 의견</th><td style="white-space:pre-wrap">${escapeHtml(r.suggestion)}</td></tr>` : ""}
        <tr><th>담당자</th><td>${assigned ? escapeHtml(r.assignee) : '<span class="need-assign">미지정</span>'}</td></tr>
        <tr><th>조치일</th><td>${r.completedAt ? fmtDate(r.completedAt) : "-"}</td></tr>
        <tr><th>상태</th><td><span class="status-badge ${statusClass(st)}">${escapeHtml(st)}</span></td></tr>
        <tr><th>접수일시</th><td>${fmtDateTime(r.createdAt)}</td></tr>
      </table>

      ${manageHtml}
      ${photoHtml}

      ${done ? `
        <div class="done-state">
          ✓ 조치완료됨 (${fmtDate(r.completedAt)})
          <span class="done-state-btns">
            ${isMaster() ? '<button type="button" id="sfDateBtn" class="undo-mini">날짜 변경</button>' : ""}
            ${canManage() ? '<button type="button" id="sfUndoBtn" class="undo-mini">해제</button>' : ""}
          </span>
        </div>`
        : `
        <div class="done-attach">
          <div class="act-title">조치완료 처리</div>
          <p class="kakao-hint" style="margin:0 0 10px">완료 사진을 첨부해야 완료 처리할 수 있습니다.</p>
          <label class="photo-drop-pc">
            <input type="file" id="sfDonePhoto" accept="image/*" hidden>
            <span id="sfDoneText">📷 완료 사진 선택</span>
          </label>
          <img id="sfDonePreview" class="done-preview hidden" alt="완료 사진 미리보기">
          ${isMaster() ? `
          <div class="done-date-row">
            <label for="sfDoneDate">조치완료 날짜</label>
            <input type="date" id="sfDoneDate" max="${todayStr()}" value="${todayStr()}">
          </div>` : ""}
          <button type="button" id="sfDoneBtn" class="done-wide" disabled>조치완료 처리</button>
        </div>`}

      ${isMaster() ? `
        <div class="master-actions">
          <button type="button" id="sfEditBtn" class="edit-btn-wide">✏️ 신고내용 수정</button>
          <button type="button" id="sfDeleteBtn" class="del-btn-wide">🗑 이 신고 삭제</button>
        </div>` : ""}
    `;

    bindDeptDetail(r, SF_KIND, renderSafetyTable);

    if (canManage()) {
      $("#sfAssignSave").addEventListener("click", async () => {
        const name = $("#sfAssignee").value.trim();
        try {
          const st2 = nextStatus(done, name);
          await Store.updateReport(r.id, { assignee: name || null, status: st2 }, SF_KIND);
          r.assignee = name || null;
          r.status = st2;
          toast(name ? `담당자를 '${name}'(으)로 지정했습니다. (진행중)` : "담당자 지정을 해제했습니다.");
          renderSafetyDetail();
          renderSafetyTable();
        } catch (err) { console.error(err); toast("담당자 저장에 실패했습니다."); }
      });

      $("#sfKakaoBtn").addEventListener("click", () => {
        $("#sfKakaoMsg").value = buildSafetyKakaoMsg(r);
        $("#sfKakaoWrap").classList.remove("hidden");
      });
      $("#sfKakaoCopy").addEventListener("click", async () => {
        const ok = await copyText($("#sfKakaoMsg").value);
        if (ok) toast("메시지가 복사되었습니다. 카카오톡에 붙여넣으세요.");
        else { $("#sfKakaoMsg").focus(); $("#sfKakaoMsg").select(); toast("Ctrl+C로 복사하세요."); }
      });
    }

    if ($("#sfDonePhoto")) {
      $("#sfDonePhoto").addEventListener("change", async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
          sfDonePhoto = await window.compressImage(file);
          $("#sfDonePreview").src = sfDonePhoto;
          $("#sfDonePreview").classList.remove("hidden");
          $("#sfDoneText").textContent = "📷 사진 다시 선택";
          $("#sfDoneBtn").disabled = false;
        } catch { toast("사진을 불러올 수 없습니다."); }
      });

      $("#sfDoneBtn").addEventListener("click", async () => {
        if (!sfDonePhoto) return toast("완료 사진을 먼저 첨부해 주세요.");
        // 마스터는 조치완료 날짜를 지정할 수 있고, 그 외 계정은 오늘 날짜로 기록됩니다.
        let completedAt = todayStr();
        if ($("#sfDoneDate")) {
          completedAt = $("#sfDoneDate").value;
          const problem = completedDateError(completedAt, toLocalInput(r.occurredAt).slice(0, 10));
          if (problem) return toast(problem);
        }
        const btn = $("#sfDoneBtn");
        btn.disabled = true;
        btn.textContent = "사진 올리는 중...";
        try {
          await Store.updateReport(r.id, {
            status: "조치완료",
            completedAt,
            donePhoto: await Store.uploadPhoto(sfDonePhoto)
          }, SF_KIND);
          sfDonePhoto = null;
          await loadSafety(true);
          renderSafetyDetail();
          toast(`조치완료 처리되었습니다. (조치일 ${fmtDate(completedAt)})`);
        } catch (err) {
          console.error(err);
          toast("처리에 실패했습니다.");
          btn.disabled = false;
          btn.textContent = "조치완료 처리";
        }
      });
    }

    if ($("#sfUndoBtn")) {
      $("#sfUndoBtn").addEventListener("click", async () => {
        const back = nextStatus(false, r.assignee);
        if (!confirm(`조치완료를 해제하고 '${back}'(으)로 되돌릴까요? 완료 사진도 함께 지워집니다.`)) return;
        try {
          await Store.updateReport(r.id, { status: back, completedAt: null, donePhoto: null }, SF_KIND);
          await loadSafety(true);
          renderSafetyDetail();
          toast(`${back}(으)로 변경되었습니다.`);
        } catch (err) { console.error(err); toast("상태 변경에 실패했습니다."); }
      });
    }

    if ($("#sfEditBtn")) {
      $("#sfEditBtn").addEventListener("click", () => { sfEditing = true; renderSafetyDetail(); });
    }
    if ($("#sfDateBtn")) {
      $("#sfDateBtn").addEventListener("click", () => { sfEditing = "date"; renderSafetyDetail(); });
    }

    if ($("#sfDeleteBtn")) {
      $("#sfDeleteBtn").addEventListener("click", async () => {
        if (!confirm("이 신고를 완전히 삭제할까요? 되돌릴 수 없습니다.")) return;
        try {
          await Store.deleteReport(r.id, r.photo, SF_KIND);
          toast("신고가 삭제되었습니다.");
          $("#detailModal").classList.add("hidden");
          loadSafety(true);
        } catch (err) { console.error(err); toast("삭제에 실패했습니다."); }
      });
    }
  }

  // 안전보건 업무의뢰 카톡 메시지
  function buildSafetyKakaoMsg(r) {
    const brief = (() => {
      const s = String(r.description || "").replace(/\s+/g, " ").trim();
      return s.length > 60 ? s.slice(0, 60) + "…" : s;
    })();
    const link = new URL(`view.html?id=${encodeURIComponent(r.id)}&kind=safety`, location.href).href;
    return [
      "[안전보건 조치의뢰]",
      `· 형태 : ${r.type}`,
      `· 장소 : ${r.location}`,
      `· 내용 : ${brief}`,
      r.risk ? `· 위험 : ${r.risk}` : null,
      `· 담당 : ${r.assignee || ""}`,
      "",
      "▼ 내용 확인 · 조치완료 처리",
      link
    ].filter(Boolean).join("\n");
  }

  // ---------- 탭 전환 ----------
  document.querySelectorAll(".page-tab").forEach((t) =>
    t.addEventListener("click", () => {
      document.querySelectorAll(".page-tab").forEach((x) =>
        x.classList.toggle("active", x === t));
      $("#panel-reports").classList.toggle("hidden", t.dataset.tab !== "reports");
      $("#panel-safety").classList.toggle("hidden", t.dataset.tab !== "safety");
      $("#panel-suggestions").classList.toggle("hidden", t.dataset.tab !== "suggestions");
      $("#statsRow").classList.toggle("hidden", t.dataset.tab !== "reports");
      if (t.dataset.tab === "suggestions") loadSuggestions();
      if (t.dataset.tab === "safety" && canViewSafety()) loadSafety();
      $("#csvBtn").title = t.dataset.tab === "safety"
        ? "안전보건 신고 조치현황 엑셀 다운로드"
        : "시설 신고(점검사항 조치현황) 엑셀 다운로드";
    })
  );

  // ---------- 초기화 ----------
  async function init() {
    // CSS 마스킹을 지원하지 않는 브라우저(Firefox 등)에서는 password 타입으로 전환
    if (!(window.CSS && CSS.supports && CSS.supports("-webkit-text-security", "disc"))) {
      $("#loginCode").type = "password";
    }
    try {
      await Store.init();
      Store.onSignedOut(() => location.reload());
      role = await Store.currentRole();
    } catch (err) { console.error(err); toast("데이터 저장소 연결에 실패했습니다."); }
    if (role) enterDashboard();
  }
  init();
})();
