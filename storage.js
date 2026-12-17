// ===============================================
// 데이터 저장 계층
//  - Supabase 설정이 있으면 SupabaseStore (공유 DB)
//  - 없으면 LocalStore (기기 내 localStorage, 데모용)
// 두 저장소는 동일한 API를 제공합니다.
//  report: { id, type, location, occurredAt, description,
//            photo(dataURL 또는 URL), contact, consent,
//            reporterDept, assignee, status, completedAt, createdAt }
//  suggestion: { id, title, content, author, createdAt }
// ===============================================
(function () {
  const CFG = window.APP_CONFIG || {};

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

    async listReports(kind) { return this._get(this._key(kind)); },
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

    async getSettings() {
      const s = JSON.parse(localStorage.getItem("fs_settings") || "{}");
      return { pw_manager: s.pw_manager || "2026", pw_staff: s.pw_staff || "1111", pw_safety: s.pw_safety || null };
    },
    async setSetting(key, value) {
      const s = JSON.parse(localStorage.getItem("fs_settings") || "{}");
      s[key] = value;
      localStorage.setItem("fs_settings", JSON.stringify(s));
    },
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
      this.client = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);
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

    async listReports(kind) {
      const { data, error } = await this.client
        .from(this._table(kind)).select("*").order("created_at", { ascending: false });
      if (error) throw error;
      return data.map(this._fromRow);
    },

    async getReport(id, kind) {
      const { data, error } = await this.client
        .from(this._table(kind)).select("*").eq("id", id).maybeSingle();
      if (error) throw error;
      return data ? this._fromRow(data) : null;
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
      const { error } = await this.client.from(this._table(kind)).update(row).eq("id", id);
      if (error) throw error;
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

    async getSettings() {
      // app_settings 테이블이 아직 없으면 초기 비밀번호로 동작
      try {
        const { data, error } = await this.client.from("app_settings").select("key,value");
        if (error) throw error;
        const s = {};
        data.forEach((row) => { s[row.key] = row.value; });
        return { pw_manager: s.pw_manager || "2026", pw_staff: s.pw_staff || "1111", pw_safety: s.pw_safety || null };
      } catch {
        return { pw_manager: "2026", pw_staff: "1111", pw_safety: null };
      }
    },
    async setSetting(key, value) {
      const { error } = await this.client.from("app_settings").upsert({ key, value });
      if (error) throw error;
    },
    async deleteReport(id, photoUrl, kind) {
      const { error } = await this.client.from(this._table(kind)).delete().eq("id", id);
      if (error) throw error;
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
