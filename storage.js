// ===============================================
// 데이터 저장 계층
//  - Supabase 설정이 있으면 SupabaseStore (공유 DB)
//  - 없으면 LocalStore (기기 내 localStorage, 데모용)
// 두 저장소는 동일한 API를 제공합니다.
//  report: { id, type, location, occurredAt, description,
//            photo(dataURL 또는 URL), contact, consent,
//            reporterDept, assignee, status, completedAt, createdAt }
//  suggestion: { id, title, content, author, createdAt }
//
// 로그인은 Supabase Auth 로 확인하고, 볼 수 있는 자료는 DB 정책(RLS)이 정합니다.
//  signIn(role, password, remember) / signOut() / currentRole()
// ===============================================
(function () {
  const CFG = window.APP_CONFIG || {};
  const ROLES = ["master", "manager", "staff", "safety_staff"];
  const ROLE_KEY = "fs_role";   // 데모 모드 전용 (예전 운영 로그인 표시도 이 이름이었습니다)

  // 로그인 실패 이유를 화면 문구로 바꿉니다.
  window.loginErrorText = (err) => {
    const c = err && err.code;
    if (c === "account") return "계정을 선택해 주세요.";
    if (c === "bad") return "비밀번호가 올바르지 않습니다.";
    if (c === "rate") return "로그인 시도가 너무 많습니다. 잠시 후 다시 해 주세요.";
    if (c === "role") return "권한이 지정되지 않은 계정입니다. 관리자에게 문의해 주세요.";
    return "로그인하지 못했습니다. 네트워크를 확인해 주세요.";
  };
  const fail = (code) => Object.assign(new Error(code), { code });

  // ---------- 데모 모드 (localStorage) ----------
  const LocalStore = {
    mode: "local",
    async init() {},
    _get(key) {
      try { return JSON.parse(localStorage.getItem(key) || "[]"); }
      catch { return []; }
    },
    _set(key, list) { localStorage.setItem(key, JSON.stringify(list)); },

    _key(kind) { return kind === "safety" ? "fs_safety" : "fs_reports"; },

    // 데모 모드 로그인: 모든 계정의 비밀번호가 demo1234 입니다.
    async signIn(role, password, remember) {
      if (!ROLES.includes(role)) throw fail("account");
      const s = JSON.parse(localStorage.getItem("fs_settings") || "{}");
      if (password !== (s["pw_" + role] || "demo1234")) throw fail("bad");
      await this.signOut();
      (remember ? localStorage : sessionStorage).setItem(ROLE_KEY, role);
      return role;
    },
    async signOut() {
      sessionStorage.removeItem(ROLE_KEY);
      localStorage.removeItem(ROLE_KEY);
    },
    async currentRole() {
      const r = sessionStorage.getItem(ROLE_KEY) || localStorage.getItem(ROLE_KEY);
      return ROLES.includes(r) ? r : null;
    },
    onSignedOut() {},
    async setPassword(role, password) {
      const s = JSON.parse(localStorage.getItem("fs_settings") || "{}");
      s["pw_" + role] = password;
      localStorage.setItem("fs_settings", JSON.stringify(s));
    },

    async listReports(kind) { return this._get(this._key(kind)); },
    async listPublicReports() {
      return this._get("fs_reports").map((r) => ({
        id: r.id, type: r.type, location: r.location, occurredAt: r.occurredAt, status: r.status,
        assignee: r.assignee ? "지정" : null, completedAt: r.completedAt, createdAt: r.createdAt
      }));
    },
    async completeByLink(id, patch, kind) { return this.updateReport(id, patch, kind); },
    async getReport(id, kind) {
      return this._get(this._key(kind)).find((x) => String(x.id) === String(id)) || null;
    },
    async addReport(r, kind) {
      const list = this._get(this._key(kind));
      list.unshift(r);
      try { this._set(this._key(kind), list); }
      catch { throw new Error("기기 저장 공간이 가득 찼습니다. (데모 모드 한계)"); }
    },
    async updateReport(id, patch, kind) {
      const list = this._get(this._key(kind));
      const i = list.findIndex((x) => x.id === id);
      if (i >= 0) { Object.assign(list[i], patch); this._set(this._key(kind), list); }
    },

    async listSuggestions() { return this._get("fs_suggestions"); },
    async addSuggestion(s) {
      const list = this._get("fs_suggestions");
      list.unshift(s);
      this._set("fs_suggestions", list);
    },

    // 데모 모드에서는 사진을 그대로(dataURL) 사용합니다.
    async uploadPhoto(dataUrl) { return dataUrl; },

    async deleteReport(id, photoUrl, kind) {
      const k = this._key(kind);
      this._set(k, this._get(k).filter((x) => x.id !== id));
    },
    async deleteSuggestion(id) {
      this._set("fs_suggestions", this._get("fs_suggestions").filter((x) => x.id !== id));
    }
  };

  // ---------- 운영 모드 (Supabase) ----------
  const SupabaseStore = {
    mode: "supabase",
    client: null,

    async init() {
      await new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js";
        s.onload = resolve;
        s.onerror = () => reject(new Error("Supabase 라이브러리 로드 실패"));
        document.head.appendChild(s);
      });
      // 예전 방식의 로그인 표시는 더 이상 쓰지 않으므로 지웁니다.
      sessionStorage.removeItem(ROLE_KEY);
      localStorage.removeItem(ROLE_KEY);
      this.client = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {
        auth: { storageKey: "fs_auth", storage: this._authStorage, detectSessionInUrl: false }
      });
      this.client.auth.onAuthStateChange((event) => {
        if (event === "SIGNED_OUT" && !this._leaving && this._onSignedOut) this._onSignedOut();
      });
    },

    // ---------- 로그인 ----------
    // '로그인 상태 유지'를 체크하면 localStorage(브라우저를 닫아도 유지),
    // 아니면 sessionStorage(탭을 닫으면 해제)에 로그인 정보를 둡니다.
    _keepIn: null,
    _leaving: false,
    _onSignedOut: null,
    get _authStorage() {
      const self = this;
      return {
        getItem: (k) => sessionStorage.getItem(k) || localStorage.getItem(k),
        setItem: (k, v) => {
          const to = self._keepIn || (localStorage.getItem(k) !== null ? localStorage : sessionStorage);
          (to === localStorage ? sessionStorage : localStorage).removeItem(k);
          to.setItem(k, v);
        },
        removeItem: (k) => { sessionStorage.removeItem(k); localStorage.removeItem(k); }
      };
    },

    async signIn(role, password, remember) {
      const email = (CFG.accounts || {})[role];
      if (!email) throw fail("account");
      if (!password) throw fail("bad");
      this._keepIn = remember ? localStorage : sessionStorage;
      const { data, error } = await this.client.auth.signInWithPassword({ email, password });
      if (error) {
        if (error.status === 429) throw fail("rate");
        if (error.status === 400) throw fail("bad");
        console.error(error);
        throw fail("net");
      }
      const got = (data.user.app_metadata || {}).role;
      if (got !== role) { await this.signOut(); throw fail("role"); }
      return role;
    },

    // 여러 사람이 한 계정을 함께 쓰므로 이 기기에서만 로그아웃합니다.
    async signOut() {
      this._leaving = true;
      try { await this.client.auth.signOut({ scope: "local" }); }
      finally { this._authStorage.removeItem("fs_auth"); this._leaving = false; }
    },

    async currentRole() {
      const { data } = await this.client.auth.getSession();
      const r = data.session && (data.session.user.app_metadata || {}).role;
      return ROLES.includes(r) ? r : null;
    },

    // 비밀번호가 바뀌는 등 로그인이 끊겼을 때 부를 함수
    onSignedOut(fn) { this._onSignedOut = fn; },

    // 로그인이 풀린 채 조회하면 오류가 아니라 '0건'이 오므로 먼저 확인합니다.
    async _needLogin() {
      const { data } = await this.client.auth.getSession();
      if (!data.session) throw new Error("로그인이 필요합니다.");
    },

    // 계정 비밀번호 변경 (마스터만 — DB 함수에서 다시 확인합니다)
    async setPassword(role, password) {
      await this._needLogin();
      const { error } = await this.client.rpc("staff_set_password", { p_role: role, p_password: password });
      if (error) throw error;
    },

    // 시설 신고 reports / 안전보건 신고 safety_reports
    _table(kind) { return kind === "safety" ? "safety_reports" : "reports"; },

    _fromRow(row) {
      return {
        id: row.id,
        type: row.type,
        location: row.location,
        occurredAt: row.occurred_at,
        description: row.description,
        photo: row.photo_url,
        contact: row.contact,
        consent: row.consent,
        assignee: row.assignee,
        reporterDept: row.reporter_dept,
        status: row.status,
        completedAt: row.completed_at,
        donePhoto: row.done_photo_url,
        createdAt: row.created_at,
        // 안전보건 신고 전용 항목
        witness: row.witness,
        risk: row.risk,
        suggestion: row.suggestion
      };
    },

    // dataURL 사진을 Storage에 올리고 공개 주소를 돌려줍니다.
    async uploadPhoto(dataUrl) {
      const blob = await (await fetch(dataUrl)).blob();
      const path = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.jpg`;
      const up = await this.client.storage.from("report-photos")
        .upload(path, blob, { contentType: "image/jpeg" });
      if (up.error) throw up.error;
      const { data: pub } = this.client.storage.from("report-photos").getPublicUrl(path);
      return pub.publicUrl;
    },

    // 로그인하지 않은 사람용 처리현황: 상황설명·사진·담당자 이름은 내려오지 않습니다.
    async listPublicReports() {
      const { data, error } = await this.client.rpc("report_public_list");
      if (error) throw error;
      return data.map((row) => ({
        id: "no" + row.no,          // 목록 안에서만 쓰는 순번
        type: row.type,
        location: row.location,
        occurredAt: row.occurred_at,
        status: row.status,
        assignee: row.has_assignee ? "지정" : null,
        completedAt: row.completed_at,
        createdAt: row.created_at
      }));
    },

    async listReports(kind) {
      await this._needLogin();
      const { data, error } = await this.client
        .from(this._table(kind)).select("*").order("created_at", { ascending: false });
      if (error) throw error;
      return data.map(this._fromRow);
    },

    // 카톡 링크용: 링크(id)를 아는 사람만 그 한 건을 봅니다.
    async getReport(id, kind) {
      const { data, error } = await this.client
        .rpc(kind === "safety" ? "safety_report_by_id" : "report_by_id", { p_id: id });
      if (error) throw error;
      return data.length ? this._fromRow(data[0]) : null;
    },

    // 카톡 링크에서 조치완료 · 해제. 안전보건 신고는 목록을 볼 수 없는 계정도
    // 링크로 받은 한 건은 처리할 수 있도록 DB 함수를 씁니다.
    async completeByLink(id, patch, kind) {
      if (kind !== "safety") return this.updateReport(id, patch, kind);
      await this._needLogin();
      const { error } = await this.client.rpc("safety_report_complete", {
        p_id: id, p_done_photo_url: patch.donePhoto, p_completed_at: patch.completedAt
      });
      if (error) throw error;
    },

    async addReport(r, kind) {
      // 안전보건 신고는 사진이 선택 항목입니다.
      const photoUrl = r.photo ? await this.uploadPhoto(r.photo) : null;

      const row = {
        type: r.type,
        location: r.location,
        // datetime-local 값(시간대 없는 현지 시각)을 UTC ISO로 변환해 저장
        // — 그대로 보내면 DB가 UTC로 해석해 9시간 어긋남
        occurred_at: new Date(r.occurredAt).toISOString(),
        description: r.description,
        photo_url: photoUrl,
        contact: r.contact || null,
        consent: r.consent,
        status: r.status
      };
      if (kind === "safety") {
        row.witness = r.witness;
        row.risk = r.risk || null;
        row.suggestion = r.suggestion || null;
      }
      const { error } = await this.client.from(this._table(kind)).insert(row);
      if (error) throw error;
    },

    async updateReport(id, patch, kind) {
      const row = {};
      if ("assignee" in patch) row.assignee = patch.assignee;
      if ("reporterDept" in patch) row.reporter_dept = patch.reporterDept;
      if ("status" in patch) row.status = patch.status;
      if ("completedAt" in patch) row.completed_at = patch.completedAt;
      if ("donePhoto" in patch) row.done_photo_url = patch.donePhoto;
      // 마스터 계정의 신고내용 수정 항목
      if ("type" in patch) row.type = patch.type;
      if ("location" in patch) row.location = patch.location;
      if ("description" in patch) row.description = patch.description;
      if ("contact" in patch) row.contact = patch.contact;
      // 안전보건 신고 전용 항목 (시설 신고에서는 넘기지 않습니다)
      if ("witness" in patch) row.witness = patch.witness;
      if ("risk" in patch) row.risk = patch.risk;
      if ("suggestion" in patch) row.suggestion = patch.suggestion;
      // 시간대 없는 현지 시각을 UTC로 변환해 저장 (신고 등록과 동일)
      if ("occurredAt" in patch) row.occurred_at = new Date(patch.occurredAt).toISOString();
      await this._needLogin();
      const { data, error } = await this.client
        .from(this._table(kind)).update(row).eq("id", id).select("id");
      if (error) throw error;
      // 권한이 없으면 오류 없이 0건이 바뀝니다.
      if (!data.length) throw new Error("저장되지 않았습니다. 권한을 확인해 주세요.");
    },

    async listSuggestions() {
      const { data, error } = await this.client
        .from("suggestions").select("*").order("created_at", { ascending: false });
      if (error) throw error;
      return data.map((row) => ({
        id: row.id,
        title: row.title,
        content: row.content,
        author: row.author,
        createdAt: row.created_at
      }));
    },

    async addSuggestion(s) {
      const { error } = await this.client.from("suggestions").insert({
        title: s.title,
        content: s.content,
        author: s.author || null
      });
      if (error) throw error;
    },

    async deleteReport(id, photoUrl, kind) {
      await this._needLogin();
      const { data, error } = await this.client
        .from(this._table(kind)).delete().eq("id", id).select("id");
      if (error) throw error;
      if (!data.length) throw new Error("삭제되지 않았습니다. 권한을 확인해 주세요.");
      // 저장소의 사진 파일도 함께 삭제 (실패해도 무시)
      const path = (photoUrl || "").split("/report-photos/")[1];
      if (path) {
        try { await this.client.storage.from("report-photos").remove([path]); } catch {}
      }
    },
    async deleteSuggestion(id) {
      const { error } = await this.client.from("suggestions").delete().eq("id", id);
      if (error) throw error;
    }
  };

  // 주소 뒤에 ?demo=1 을 붙이면 운영 DB 대신 이 기기에만 저장(화면 테스트용)
  const forceDemo = new URLSearchParams(location.search).has("demo");
  window.Store = (!forceDemo && CFG.supabaseUrl && CFG.supabaseAnonKey) ? SupabaseStore : LocalStore;
})();
