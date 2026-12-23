// Σύνδεση με τη βάση Supabase. Όλοι οι έλεγχοι δικαιωμάτων γίνονται στη βάση (RLS).
import { loadScript } from "./util.js";

function friendly(err) {
  const m = String(err?.message || err || "");
  if (/Invalid login credentials/i.test(m)) return "Λάθος email ή κωδικός.";
  if (/banned|User is banned/i.test(m)) return "Ο λογαριασμός είναι κλειδωμένος. Επικοινωνήστε με τη Γενική Διευθύντρια.";
  if (/row-level security|permission denied/i.test(m)) return "Δεν έχετε δικαίωμα για αυτή την ενέργεια.";
  if (/duplicate key|already exists|unique/i.test(m)) return "Υπάρχει ήδη εγγραφή με αυτά τα στοιχεία.";
  if (/violates foreign key/i.test(m)) return "Η εγγραφή χρησιμοποιείται αλλού και δεν μπορεί να αλλάξει έτσι.";
  if (/Failed to fetch|NetworkError|network/i.test(m)) return "Δεν υπάρχει σύνδεση στο internet. Δοκιμάστε ξανά.";
  if (/JWT|expired/i.test(m)) return "Η σύνδεση έληξε. Συνδεθείτε ξανά.";
  return m || "Προέκυψε σφάλμα.";
}
const check = ({ data, error }) => { if (error) throw new Error(friendly(error)); return data; };

export async function createSupabaseApi(cfg) {
  await loadScript("vendor/supabase.js");
  const sb = window.supabase.createClient(cfg.url, cfg.anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: "mega-payroll-auth" },
  });

  // Φέρνει όλες τις γραμμές (η βάση δίνει έως 1000 ανά αίτημα)
  async function all(build) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const data = check(await build().range(from, from + 999));
      out.push(...data);
      if (data.length < 1000) return out;
    }
  }
  async function fn(name, body) {
    const { data, error } = await sb.functions.invoke(name, { body });
    if (error) {
      let msg = error.message;
      try { const j = await error.context.json(); msg = j.error || msg; } catch {}
      throw new Error(friendly(msg));
    }
    return data;
  }

  const rpc = async (name, args) => check(await sb.rpc(name, args));
  const DECL_COLS = "id,employee_code,employee_name,store,company,month,end_date,period,amount,status,signer,signed_at,signed_by,prepared_by,prepared_at,voided_by,voided_at,void_reason";

  return {
    mode: "live",
    onAuthChange(cb) { sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_OUT") cb(); }); },
    async session() {
      const { data } = await sb.auth.getSession();
      if (!data.session) return null;
      return check(await sb.rpc("whoami"));
    },
    async signIn(email, password) {
      const { error } = await sb.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
      if (error) throw new Error(friendly(error));
    },
    async signOut() { await sb.auth.signOut(); },
    /** Αποσύνδεση ΜΟΝΟ αυτής της συσκευής (πριν από την απομονωμένη φόρμα εργαζομένου). */
    async signOutLocal() {
      await sb.auth.signOut({ scope: "local" }).catch(() => {});
      try { localStorage.removeItem("mega-payroll-auth"); } catch {}
      const { data } = await sb.auth.getSession();
      if (data.session) throw new Error("Δεν ήταν δυνατή η αποσύνδεση από τη συσκευή.");
    },
    async verifyPassword(password) {
      const { data } = await sb.auth.getUser();
      const { error } = await sb.auth.signInWithPassword({ email: data.user.email, password });
      if (error) throw new Error("Λάθος κωδικός.");
    },
    async changePassword(password) { const { error } = await sb.auth.updateUser({ password }); if (error) throw new Error(friendly(error)); },

    async lists() {
      const [stores, companies, specialties] = await Promise.all([
        sb.from("stores").select("*").order("sort").order("name").then(check),
        sb.from("companies").select("*").order("sort").order("name").then(check),
        sb.from("specialties").select("*").order("sort").order("name").then(check),
      ]);
      return { stores, companies, specialties };
    },
    async saveStore(s, isNew) { check(isNew ? await sb.from("stores").insert(s) : await sb.from("stores").update(s).eq("name", s.name)); },
    async saveCompany(c, isNew) { check(isNew ? await sb.from("companies").insert(c) : await sb.from("companies").update(c).eq("name", c.name)); },

    employees: () => all(() => sb.from("employees").select("*").order("last").order("first")),
    async saveEmployee(e, isNew) {
      // Κενός κωδικός → ο server δίνει τον επόμενο ελεύθερο αριθμό (ενιαία αρίθμηση για όλα τα καταστήματα)
      if (isNew) return check(await sb.from("employees").insert({ ...e, code: e.code || "AUTO" }).select("code").single());
      else { const { code, ...rest } = e; check(await sb.from("employees").update(rest).eq("code", code)); }
    },
    async importEmployees(rows) {
      const auto = rows.filter((r) => r.code === "AUTO"), rest = rows.filter((r) => r.code !== "AUTO");
      for (let i = 0; i < rest.length; i += 400) check(await sb.from("employees").upsert(rest.slice(i, i + 400), { onConflict: "code" }));
      for (let i = 0; i < auto.length; i += 400) check(await sb.from("employees").insert(auto.slice(i, i + 400)));   // κωδικός από τον server
      return rows.length;
    },

    monthStatus: (month) => all(() => sb.rpc("month_status", { p_month: month })),
    declarations({ month, status, store } = {}) {
      return all(() => {
        let q = sb.from("declarations").select(DECL_COLS).order("month", { ascending: false }).order("signed_at", { ascending: false, nullsFirst: false });
        if (month) q = q.eq("month", month);
        if (status) q = q.eq("status", status);
        if (store) q = q.eq("store", store);
        return q;
      });
    },
    // Η εικόνα υπογραφής ΔΕΝ διαβάζεται απευθείας· μόνο μέσω του server, για όσους έχουν δικαίωμα PDF (καταγράφεται)
    async declaration(id) { return check(await sb.from("declarations").select(DECL_COLS + ",statement,device").eq("id", id).single()); },
    async declarationPdf(id) { const r = check(await sb.rpc("decl_pdf_data", { p_ids: [id], p_purpose: "single" })); if (!r?.length) throw new Error("Η δήλωση δεν βρέθηκε ή δεν είναι υπογεγραμμένη."); return r[0]; },
    async declarationsFull(ids, purpose = "bulk") {
      const out = [];
      for (let i = 0; i < ids.length; i += 200) out.push(...check(await sb.rpc("decl_pdf_data", { p_ids: ids.slice(i, i + 200), p_purpose: purpose })));
      return out;
    },
    async prepare(month, rows) { return check(await sb.rpc("prepare_declarations", { p_month: month, p_rows: rows })); },
    async sign(id, signer, signature) {
      return check(await sb.rpc("sign_declaration", { p_id: id, p_signer: signer, p_signature: signature, p_device: navigator.userAgent.slice(0, 300) }));
    },
    async voidDeclaration(id, reason) { return check(await sb.rpc("void_declaration", { p_id: id, p_reason: reason })); },
    async discardPending(id) { return check(await sb.rpc("discard_pending", { p_id: id })); },

    users: () => all(() => sb.from("app_users").select("*").order("role").order("name")),
    async userStatuses() { try { return (await fn("admin-users", { action: "statuses" })).users || {}; } catch { return null; } },
    async saveUser(u) { check(await sb.from("app_users").upsert(u, { onConflict: "email" })); },
    async setPassword(email, password) { return fn("admin-users", { action: "set_password", email, password }); },
    async setActive(email, active) {
      check(await sb.from("app_users").update({ active }).eq("email", email));
      await fn("admin-users", { action: active ? "unlock" : "lock", email });
    },
    async deleteUser(email) {
      check(await sb.from("app_users").delete().eq("email", email));
      await fn("admin-users", { action: "delete", email });
    },

    async audit({ limit = 200, entity, before } = {}) {
      let q = sb.from("audit_log").select("*").order("at", { ascending: false }).limit(limit);
      if (entity) q = q.eq("entity", entity);
      if (before) q = q.lt("at", before);
      return check(await q);
    },

    // Φωνή ElevenLabs (μέσω της λειτουργίας tts· το κλειδί δεν φτάνει ποτέ στον browser)
    ttsStatus: () => fn("tts", { action: "status" }),
    ttsVoices: () => fn("tts", { action: "voices" }),
    async tts(text, opts = {}) { const b = await fn("tts", { action: "speak", text, voice_id: opts.voice_id, model: opts.model }); if (!(b instanceof Blob) || !b.size) throw new Error("Η φωνή δεν επέστρεψε ήχο."); return new Blob([b], { type: "audio/mpeg" }); },
    voiceKeyStatus: () => rpc("voice_key_status"),
    voiceSetKey: (key) => rpc("voice_set_key", { p_key: key }),
    voiceSet: (provider, voiceId, voiceName, model) => rpc("voice_set", { p_provider: provider, p_voice_id: voiceId ?? null, p_voice_name: voiceName ?? null, p_model: model ?? null }),
    async guide() { return (await fn("guide", {})).markdown; },
    async ask(messages, opts = {}) { const r = await fn("ask", { messages, voice: !!opts.voice }); return opts.full ? r : r.answer; },
    ...hrApi(sb, all, rpc, fn),
  };
}

// ═══════════ Καρτέλα εργαζομένου, αιτήματα, πρότυπα, στατιστικά, αξιολογήσεις ═══════════
function hrApi(sb, all, rpc, fn) {
  const REQ_COLS = "id,ref,process,category,employee_code,employee_name,store,company,specialty,status,entry_mode,stated_by,written_by,submitted_by,submitted_at,created_by,created_at,updated_at,assignee,leave_type,leave_type_label,start_date,end_date,days_requested,incident_date,notified_at,completed_at,version,original_request_id,leave_requested,leave_available,leave_excess,impl_claimed_by,impl_claimed_at";
  return {
    // Ειδικότητες, εκπαιδευτές, ιστορικό θέσεων
    async saveSpecialty(x, isNew) { check(isNew ? await sb.from("specialties").insert(x) : await sb.from("specialties").update(x).eq("name", x.name)); },
    trainerScopes: () => all(() => sb.from("trainer_scopes").select("*").order("email")),
    async addTrainerScope(x) { check(await sb.from("trainer_scopes").insert(x)); },
    async removeTrainerScope(id) { check(await sb.from("trainer_scopes").delete().eq("id", id)); },
    trainerEmployees: () => rpc("trainer_employees"),
    // Εξαγωγή email: ο server ελέγχει δικαίωμα/πεδίο και καταγράφει κάθε λήψη
    emailExportPreview: (status, store) => rpc("emp_email_export_preview", { p_status: status, p_store: store }),
    emailExport: (status, store, format) => rpc("emp_email_export", { p_status: status, p_store: store, p_format: format }),
    missingEmailExport: (store, format) => rpc("emp_missing_email_export", { p_store: store, p_format: format }),
    async employee(code) { return check(await sb.from("employees").select("*").eq("code", code).maybeSingle()); },
    assignments: (code) => all(() => sb.from("employee_assignments").select("*").eq("employee_code", code).order("valid_from", { ascending: false })),
    handlers: () => rpc("hr_handlers"),

    // Πρότυπα κειμένων
    async templates() {
      const [keys, versions] = await Promise.all([
        all(() => sb.from("text_templates").select("*").order("sort")),
        all(() => sb.from("text_template_versions").select("*").order("version", { ascending: false })),
      ]);
      return keys.map((k) => { const v = versions.filter((x) => x.key === k.key); return { ...k, current: v[0], history: v }; });
    },
    templateSave: (key, body) => rpc("template_save", { p_key: key, p_body: body }),
    leaveTypes: () => all(() => sb.from("leave_types").select("*").order("sort")),
    async saveLeaveType(x, isNew) { check(isNew ? await sb.from("leave_types").insert(x) : await sb.from("leave_types").update(x).eq("code", x.code)); },
    rejectReasons: () => all(() => sb.from("reject_reasons").select("*").order("sort")),
    async saveRejectReason(x, isNew) { check(isNew ? await sb.from("reject_reasons").insert(x) : await sb.from("reject_reasons").update(x).eq("code", x.code)); },

    // Αιτήματα
    requests({ employee } = {}) {
      return all(() => { let q = sb.from("hr_requests").select(REQ_COLS).order("created_at", { ascending: false }); if (employee) q = q.eq("employee_code", employee); return q; });
    },
    async request(id) {
      const [r, decisions, events, attachments, internal, revisions] = await Promise.all([
        sb.from("hr_requests").select("*").eq("id", id).maybeSingle().then(check),
        sb.from("hr_decisions").select("*").eq("request_id", id).order("decided_at").then(check),
        sb.from("hr_request_events").select("*").eq("request_id", id).order("at").then(check),
        sb.from("hr_attachments").select("id,filename,mime,size,uploaded_by,uploaded_at").eq("request_id", id).order("uploaded_at").then(check),
        sb.from("hr_request_internal").select("*").eq("request_id", id).maybeSingle().then(check),
        sb.from("hr_request_revisions").select("*").eq("request_id", id).order("rev_no").then(check),
      ]);
      if (!r) throw new Error("Το αίτημα δεν βρέθηκε ή δεν έχετε πρόσβαση.");
      return { ...r, decisions, events, attachments, internal, revisions };
    },
    decisionsFor: (ids) => ids.length ? all(() => sb.from("hr_decisions").select("*").in("request_id", ids).is("superseded_at", null)) : [],
    async attachment(id) { return check(await sb.from("hr_attachments").select("*").eq("id", id).single()); },
    reqCreate: (p) => rpc("req_create", { p }),
    reqUpdateDraft: (id, p, v) => rpc("req_update_draft", { p_id: id, p, p_version: v }),
    reqSubmit: (id, v) => rpc("req_submit", { p_id: id, p_version: v }),
    reqDelete: (id, v) => rpc("req_delete_draft", { p_id: id, p_version: v }),
    reqAssign: (id, email, v) => rpc("req_assign", { p_id: id, p_email: email, p_version: v }),
    reqForward: (id, note, v) => rpc("req_forward_gm", { p_id: id, p_note: note, p_version: v }),
    reqWarningDraft: (id, text, send, v) => rpc("req_warning_draft", { p_id: id, p_text: text, p_send: send, p_version: v }),
    reqDecide: (id, outcome, p, v) => rpc("req_decide", { p_id: id, p_outcome: outcome, p, p_version: v }),
    reqProvideInfo: (id, note, v) => rpc("req_provide_info", { p_id: id, p_note: note, p_version: v }),
    reqNotified: (id, at, note, v) => rpc("req_mark_notified", { p_id: id, p_at: at, p_note: note, p_version: v }),
    reqComplete: (id, note, v) => rpc("req_complete", { p_id: id, p_note: note, p_version: v }),
    reqAttach: (id, f) => rpc("req_attach", { p_id: id, p_filename: f.name, p_mime: f.mime, p_data: f.data }),

    // Απομονωμένη συμπλήρωση
    fillStartRequest: (id) => rpc("fill_start_request", { p_request_id: id }),
    fillStartAssessment: (qid, code) => rpc("fill_start_assessment", { p_qid: qid, p_code: code }),
    fillCancel: (sid) => rpc("fill_cancel", { p_session: sid }),
    fillStatus: (sid) => rpc("fill_status", { p_session: sid }),

    // Στατιστικά
    stats({ from, to, store, employee } = {}) {
      return all(() => {
        let q = sb.from("daily_stats").select("*").order("stat_date").order("store").order("employee_code");
        if (from) q = q.gte("stat_date", from); if (to) q = q.lte("stat_date", to);
        if (store) q = q.eq("store", store); if (employee) q = q.eq("employee_code", employee);
        return q;
      });
    },
    statsSave: (date, rows) => rpc("stats_save", { p_date: date, p_rows: rows }),
    statsMembers: (from, to, store, kind) => rpc("stats_members_report", { p_from: from, p_to: to, p_store: store || null, p_kind: kind || "reception" }),
    statLinks: () => rpc("statlink_list"),
    statLinkCreate: (store) => rpc("statlink_create", { p_store: store }),
    statLinkRevoke: (store, reason) => rpc("statlink_revoke", { p_store: store, p_reason: reason || null }),
    statsHistory: (id) => all(() => sb.from("daily_stats_history").select("*").eq("stats_id", id).order("changed_at", { ascending: false })),

    // Αξιολογήσεις
    questionnaires: () => all(() => sb.from("questionnaires").select("*").order("created_at", { ascending: false })),
    async questionnaire(id) {
      const [q, versions, log] = await Promise.all([
        sb.from("questionnaires").select("*").eq("id", id).maybeSingle().then(check),
        sb.from("questionnaire_versions").select("*").eq("questionnaire_id", id).order("version", { ascending: false }).then(check),
        sb.from("questionnaire_window_log").select("*").eq("questionnaire_id", id).order("at", { ascending: false }).then(check),
      ]);
      if (!q) throw new Error("Το ερωτηματολόγιο δεν βρέθηκε.");
      return { ...q, versions, log };
    },
    questions: (versionId) => all(() => sb.from("assessment_questions").select("*").eq("version_id", versionId).order("sort").order("row_no")),
    versionsAll: () => all(() => sb.from("questionnaire_versions").select("id,questionnaire_id,version,status")),
    qCreate: (title, description, kind) => rpc("q_create", { p_title: title, p_description: description, p_kind: kind || "assessment" }),
    qUpdateMeta: (id, m) => rpc("q_update_meta", { p_id: id, p_title: m.title, p_description: m.description, p_specialties: m.specialties, p_participants: m.participants }),
    qParse: (rows) => rpc("q_parse_rows", { p_rows: rows }),
    qSaveQuestions: (id, rows, filename) => rpc("q_save_questions", { p_id: id, p_rows: rows, p_filename: filename }),
    qSetMultiRule: (id, rule) => rpc("q_set_multi_rule", { p_id: id, p_rule: rule }),
    qSetWindow: (id, s, e, note) => rpc("q_set_window", { p_id: id, p_starts: s, p_ends: e, p_note: note }),
    qCheck: (id) => rpc("q_check", { p_id: id }),
    qPublish: (id) => rpc("q_publish", { p_id: id }),
    qClose: (id) => rpc("q_close", { p_id: id }),
    attempts({ questionnaire, employee } = {}) {
      return all(() => {
        let q = sb.from("assessment_attempts").select("id,questionnaire_id,version_id,employee_code,employee_name,store,specialty,company,opened_by,opened_role,started_at,last_saved_at,submitted_at,status,score,max_score,assignment_id,due_at").order("started_at", { ascending: false });
        if (questionnaire) q = q.eq("questionnaire_id", questionnaire); if (employee) q = q.eq("employee_code", employee);
        return q;
      });
    },
    attemptAnswers: (id) => all(() => sb.from("assessment_answers").select("*").eq("attempt_id", id)),
    assessmentGrade: (attempt, question, points) => rpc("assessment_grade", { p_attempt: attempt, p_question: question, p_points: points }),
    assessmentsOpen: () => rpc("assessments_open"),
    assessmentTargets: (qid) => rpc("assessment_targets", { p_qid: qid }),
    employeeAssessments: (code) => rpc("employee_assessments", { p_code: code }),

    // Προσωπικοί σύνδεσμοι αξιολόγησης (διαχείριση: μόνο ΓΔ· ο server ελέγχει τον ρόλο)
    linkList: (qid) => rpc("assessment_links", { p_qid: qid }),
    linkCreate: (qid, codes, s, e, reassess) => rpc("link_create", { p_qid: qid, p_codes: codes, p_starts: s, p_ends: e, p_reassess: !!reassess }),
    linkReissue: (id) => rpc("link_reissue", { p_id: id }),
    linkCancel: (id, note) => rpc("link_cancel", { p_id: id, p_note: note || null }),
    linkSetWindow: (ids, s, e, note) => rpc("link_set_window", { p_ids: ids, p_starts: s, p_ends: e, p_note: note || null }),
    linkHistory: (id) => rpc("link_history", { p_id: id }),
    // Σωστές απαντήσεις, παραδείγματα βαθμολόγησης, αξιολογήσεις AI (ΓΔ)
    keyBegin: (qid) => rpc("q_key_begin", { p_qid: qid }),
    keySave: (id, correct, model, points, status, spoken, note) => rpc("q_key_save", { p_question_id: id, p_correct: correct, p_model: model ?? null, p_points: points ?? null, p_status: status, p_spoken: spoken ?? null, p_note: note ?? null }),
    keyConfirm: (versionId, ids) => rpc("q_key_confirm", { p_version_id: versionId, p_ids: ids }),
    keyPoints: (versionId, pts) => rpc("q_key_points", { p_version_id: versionId, p_points: pts }),
    exAnswers: (qid) => rpc("ex_answers", { p_qid: qid }),
    exForQuestion: (qid) => rpc("ex_for_question", { p_question: qid }),
    exSave: (att, qid, score, reason, spoken, source) => rpc("ex_save", { p_attempt: att, p_question: qid, p_score: score, p_reason: reason ?? null, p_spoken: spoken ?? null, p_source: source }),
    exDelete: (id) => rpc("ex_delete", { p_id: id }),
    evSave: (qid, rows, examples, model) => rpc("ev_save", { p_question: qid, p_rows: rows, p_examples: examples ?? 0, p_model: model ?? null }),
    evReview: (id, action, score, reason) => rpc("ev_review", { p_id: id, p_action: action, p_score: score ?? null, p_reason: reason ?? null }),
    aiKey: (body) => fn("answer-key", body),
    // ── Έκδοση 3: κύκλος ζωής εργαζομένου ──
    workTerms: (code) => all(() => sb.from("employee_work_terms").select("*").eq("employee_code", code).order("valid_from", { ascending: false })),
    lifecycle: (code) => all(() => sb.from("employee_lifecycle").select("*").eq("employee_code", code).order("at", { ascending: false })),
    empSetWorkTerms: (code, ww, hours, from, note) => rpc("emp_set_work_terms", { p_code: code, p_work_week: ww, p_weekly_hours: hours, p_valid_from: from, p_note: note || null }),
    empSetDates: (code, hire, leave, note) => rpc("emp_set_dates", { p_code: code, p_hire: hire || null, p_leave: leave || null, p_note: note || null }),
    empTransfer: (code, store, eff, note) => rpc("emp_transfer", { p_code: code, p_store: store, p_effective: eff, p_note: note || null }),
    // ── Άδειες ──
    leaveCard: (code, asOf) => rpc("leave_card", { p_code: code, p_as_of: asOf || null }),
    leavePreview: (code, s, e, type, req, include) => rpc("leave_preview", { p_code: code, p_start: s, p_end: e, p_leave_type: type, p_request: req || null, p_include: include || null }),
    reqChangeDates: (id, s, e, days, reason, v) => rpc("req_change_dates", { p_id: id, p_start: s, p_end: e, p_days: days, p_reason: reason, p_version: v }),
    leaveCheck: (id) => rpc("leave_check", { p_request: id }),
    leaveApplyBases: (code, note) => rpc("leave_apply_bases", { p_code: code, p_note: note || null }),
    leaveBreakdown: (code, year, upto) => rpc("leave_breakdown", { p_code: code, p_year: year, p_upto: upto || null }),
    tasksAll: (mine) => rpc("tasks_all", { p_mine: mine !== false }),
    taskClaim: (id) => rpc("task_claim", { p_task: Number(id) }),
    taskNote: (kind, ref, note, file) => rpc("task_note", { p_kind: kind, p_ref: String(ref), p_note: note || "", p_file: file || null }),
    taskHistory: (kind, ref) => rpc("task_history", { p_kind: kind, p_ref: String(ref) }),
    taskFile: (id) => rpc("task_file", { p_id: id }),
    srepCreate: (p) => rpc("srep_create", { p }),
    srepList: (store, status) => rpc("srep_list", { p_store: store || null, p_status: status || null }),
    srepGet: (id) => rpc("srep_get", { p_id: Number(id) }),
    srepAct: (id, action, note, file) => rpc("srep_act", { p_id: Number(id), p_action: action, p_note: note || null, p_file: file || null }),
    srepManagers: (store) => rpc("srep_managers", { p_store: store }),
    noticeCount: () => rpc("notice_count"),
    impSettings: () => rpc("imp_settings"),
    impSetDayMode: (m) => rpc("imp_set_day_mode", { p_mode: m }),
    impList: (emp) => rpc("imp_list", { p_employee: emp || null }),
    impGet: (id) => rpc("imp_get", { p_id: id }),
    impCreate: (p) => rpc("imp_create", { p }),
    impUpdate: (id, p, v) => rpc("imp_update", { p_id: id, p, p_version: v }),
    impReview: (id, o, r, d, due, v) => rpc("imp_review", { p_id: id, p_outcome: o, p_reason: r, p_action_date: d, p_new_due: due, p_version: v }),
    impSetStage: (id, st, r, due, v) => rpc("imp_set_stage", { p_id: id, p_stage: st, p_reason: r, p_new_due: due, p_version: v }),
    impLinkWarning: (id, req, v) => rpc("imp_link_warning", { p_id: id, p_request: req, p_version: v }),
    impNote: (id, note, file, kind, form) => rpc("imp_note", { p_id: id, p_note: note || "", p_file: file || null, p_kind: kind || "note", p_form: form ?? null }),
    impFile: (id) => rpc("imp_file", { p_event: id }),
    impSummary: () => rpc("imp_summary"),
    impIssueForm: (id) => rpc("imp_issue_form", { p_id: id }),
    impFormPrint: (id) => rpc("imp_form_print", { p_form: id }),
    formTemplateInfo: (key) => rpc("form_template_info", { p_key: key }),
    formTemplateUpload: (key, file, body, fields) => rpc("form_template_upload", { p_key: key, p_file: file || null, p_body: body || null, p_fields: fields || [] }),
    leaveCalendar: (from, to, store, spec, closed) => rpc("leave_calendar", { p_from: from, p_to: to, p_store: store || null, p_specialty: spec || null, p_include_closed: !!closed }),
    leaveCancel: (id, days, reason) => rpc("leave_cancel", { p_request: id, p_days: days?.length ? days : null, p_reason: reason }),
    leaveAdjust: (code, year, value, asOf, reason) => rpc("leave_adjust", { p_code: code, p_year: year, p_new_value: value, p_as_of: asOf, p_reason: reason }),
    leaveSetBase: (code, days, from, note, replace) => rpc("leave_set_base", { p_code: code, p_annual: days, p_valid_from: from, p_note: note || null, p_replace: !!replace }),
    leaveSuggest: (code) => rpc("leave_suggest_bases", { p_code: code }),
    leaveSettle: (code, year, days, amount, paidOn, doc, note) => rpc("leave_settle", { p_code: code, p_year: year, p_days: days, p_amount: amount, p_paid_on: paidOn, p_doc: doc || null, p_note: note || null }),
    leaveSettleVoid: (id, reason) => rpc("leave_settle_void", { p_id: id, p_reason: reason }),
    leaveToSettle: (year) => rpc("leave_to_settle", { p_year: year || null }),
    settlementDoc: (id) => rpc("leave_settlement_doc", { p_id: id }),
    holidays: () => all(() => sb.from("public_holidays").select("*").order("day")),
    async addHoliday(day, label) { check(await sb.from("public_holidays").insert({ day, label })); },
    async removeHoliday(day) { check(await sb.from("public_holidays").delete().eq("day", day)); },
    // ── Πρόγραμμα ──
    schedWeek: (store, week, spec) => rpc("sched_week", { p_store: store, p_week_start: week, p_specialty: spec || null }),
    schedSetPattern: (code, from, days, reason) => rpc("sched_set_pattern", { p_code: code, p_valid_from: from, p_days: days, p_reason: reason || null }),
    schedSetTemp: (code, days, segs, reason, kind) => rpc("sched_set_temp", { p_code: code, p_days: days, p_segments: segs, p_reason: reason || null, p_kind: kind || null }),
    schedDelete: (code, days, reason) => rpc("sched_delete", { p_code: code, p_days: days, p_reason: reason || null }),
    shiftTemplateDelete: (id) => rpc("shift_template_delete", { p_id: id }),
    schedNight: (store, from, to, spec) => rpc("sched_night", { p_store: store, p_from: from, p_to: to, p_specialty: spec || null }),
    schedAlerts: (all) => rpc("sched_alerts", { p_all: !!all }),
    schedAlertCount: () => rpc("sched_alert_count"),
    schedAlertRead: (id) => rpc("sched_alert_read", { p_id: id ?? null }),
    schedClearTemp: (code, days, reason) => rpc("sched_clear_temp", { p_code: code, p_days: days, p_reason: reason || null }),
    schedFinalize: (store, week) => rpc("sched_finalize", { p_store: store, p_week_start: week }),
    schedHistory: (store, from, to, code) => rpc("sched_history", { p_store: store, p_from: from || null, p_to: to || null, p_employee: code || null }),
    schedPatterns: (code) => all(() => sb.from("schedule_patterns").select("*").eq("employee_code", code).order("valid_from", { ascending: false })),
    shiftTemplates: () => all(() => sb.from("shift_templates").select("*").order("sort").order("id")),
    async saveShiftTemplate(x) { check(x.id ? await sb.from("shift_templates").update(x).eq("id", x.id) : await sb.from("shift_templates").insert(x)); },
    storeHours: (store) => all(() => { let q = sb.from("store_hours").select("*").order("specialty", { nullsFirst: true }).order("weekday").order("valid_from", { ascending: false }); if (store) q = q.eq("store", store); return q; }),
    async addStoreHours(rows) { check(await sb.from("store_hours").insert(rows)); },
    async removeStoreHour(id) { check(await sb.from("store_hours").delete().eq("id", id)); },
    // ── Ρόλοι & δικαιώματα ──
    permMatrix: () => rpc("permissions_matrix"),
    permSave: (changes, scopes, note) => rpc("permissions_save", { p_changes: changes, p_scopes: scopes, p_note: note }),
    // ── Υλοποίηση, ειδοποιήσεις, εργασίες ──
    reqImplClaim: (id, v) => rpc("req_impl_claim", { p_id: id, p_version: v }),
    reqImplComplete: (id, note, file, v) => rpc("req_impl_complete", { p_id: id, p_note: note, p_file: file || null, p_version: v }),
    reqTaskAdd: (id, roleName, text, due) => rpc("req_task_add", { p_id: id, p_role: roleName, p_text: text, p_due: due || null }),
    reqTaskDone: (task, note) => rpc("req_task_done", { p_task: task, p_note: note || null }),
    requestTasks: (id) => all(() => sb.from("request_tasks").select("*").eq("request_id", id).order("created_at")),
    myTasks: () => rpc("my_tasks"),
    notifCount: () => rpc("notif_count"),
    notifList: (allItems) => rpc("notif_list", { p_all: !!allItems }),
    notifRead: (id) => rpc("notif_read_request", { p_request: id }),
    // ── Αποτελέσματα / Exit Interview ──
    assessQuestionnaires: () => rpc("assess_questionnaires"),
    assessResults: (qid, code) => rpc("assess_results", { p_qid: qid || null, p_code: code || null }),
    attemptView: (id) => rpc("attempt_view", { p_attempt: id }),
    exitReport: (qid, from, to) => rpc("exit_report", { p_qid: qid || null, p_from: from || null, p_to: to || null }),
    linkAssignments({ employee } = {}) {
      return all(() => { let q = sb.from("assessment_assignments").select("id,questionnaire_id,version_id,employee_code,employee_name,store,specialty,starts_at,ends_at,status,link_no,round,created_by,created_at,completed_at,cancelled_at").order("created_at", { ascending: false }); if (employee) q = q.eq("employee_code", employee); return q; });
    },
  };
}

/** Σύνδεση για την απομονωμένη οθόνη εργαζομένου: ΧΩΡΙΣ λογαριασμό, μόνο με το κλειδί μίας χρήσης. */
export async function createFillApi(cfg) {
  await loadScript("vendor/supabase.js");
  const sb = window.supabase.createClient(cfg.url, cfg.anonKey, { auth: { persistSession: false, autoRefreshToken: false, storageKey: "mega-fill-none" } });
  const rpc = async (name, args) => check(await sb.rpc(name, args));
  return {
    mode: "live",
    get: (t) => rpc("fill_get", { p_token: t }),
    saveRequest: (t, p) => rpc("fill_save_request", { p_token: t, p }),
    attach: (t, f) => rpc("fill_attach", { p_token: t, p_filename: f.name, p_mime: f.mime, p_data: f.data }),
    finishRequest: (t) => rpc("fill_finish_request", { p_token: t }),
    saveAnswers: (t, a) => rpc("fill_save_answers", { p_token: t, p_answers: a }),
    submitAssessment: (t, a) => rpc("fill_submit_assessment", { p_token: t, p_answers: a }),
    // Επιστροφή του εξουσιοδοτημένου χρήστη: πλήρης είσοδος με κωδικό
    async signIn(email, password) {
      const main = window.supabase.createClient(cfg.url, cfg.anonKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: "mega-payroll-auth" } });
      const { error } = await main.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
      if (error) throw new Error(friendly(error));
      const me = check(await main.rpc("whoami"));
      if (!me?.role) { await main.auth.signOut({ scope: "local" }); throw new Error("Ο λογαριασμός δεν έχει πρόσβαση."); }
      return me;
    },
  };
}
