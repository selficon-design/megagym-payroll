// «Εξαγωγή email» και λίστα «Ενεργοί χωρίς email» σε CSV / PDF (Εργαζόμενοι). Τα στοιχεία τα δίνει μόνο ο server
// (emp_email_export / emp_missing_email_export: δικαίωμα employees.export_emails, πεδίο καταστημάτων, καταγραφή στο ιστορικό).
// Τα αρχεία φτιάχνονται στον browser, όπως τα υπόλοιπα PDF της εφαρμογής. Δεν στέλνεται κανένα email.
import { S } from "./core.js";
import { $, $$, h, openDialog, toast, loadScript, saveBlob, safeName } from "./util.js";

export const STATUS_LABEL = { active: "Ενεργοί", inactive: "Ανενεργοί / αποχωρήσαντες", all: "Όλοι οι εργαζόμενοι" };
export const HEAD = ["Κωδικός εργαζομένου", "Ονοματεπώνυμο", "Email", "Κατάστημα", "Κατάσταση"];
const rowCells = (r) => [r.code, r.name, r.email, r.store, r.status];
// Λίστα «Ενεργοί χωρίς email»
export const MISSING_HEAD = ["Κωδικός εργαζομένου", "Ονοματεπώνυμο", "Κατάστημα", "Τμήμα / ειδικότητα"];
const missingCells = (r) => [r.code, r.name, r.store, r.specialty || "—"];

const athens = (ts) => new Date(ts).toLocaleString("el-GR", { timeZone: "Europe/Athens", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const isoDay = (ts) => new Date(ts).toLocaleDateString("sv-SE", { timeZone: "Europe/Athens" });
export const filtersText = (f) => `Κατάσταση: ${STATUS_LABEL[f.status]} · Κατάστημα: ${f.store || "Όλα τα καταστήματα"}`;
const fileName = (d, ext) => `Email_εργαζομένων_${safeName(STATUS_LABEL[d.filters.status])}_${safeName(d.filters.store || "Όλα_τα_καταστήματα")}_${isoDay(d.exported_at)}.${ext}`;

// ── CSV: UTF-8 με BOM (ελληνικά σωστά στο Excel), «;» όπως οι ελληνικές ρυθμίσεις του Excel, CRLF ──
export const emailCsv = (d) => tableCsv(HEAD, d.rows.map(rowCells));
export const missingCsv = (d) => tableCsv(MISSING_HEAD, d.rows.map(missingCells));
function tableCsv(head, rows) {
  const cell = (v) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;          // να μην εκτελεστεί ως τύπος στο Excel
    return `"${s.replace(/"/g, '""')}"`;
  };
  const lines = [head, ...rows].map((r) => r.map(cell).join(";"));
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

// ── PDF: Α4 οριζόντιο, ελληνική γραμματοσειρά, επικεφαλίδα πίνακα σε κάθε σελίδα, «Σελίδα x από y» ──
export const emailPdf = (d) => tablePdf({
  title: "Email εργαζομένων", d, head: HEAD, cols: [80, 190, 236, 116, 140], rows: d.rows.map(rowCells), filters: filtersText(d.filters),
  count: `Εγγραφές: ${d.included}${d.missing ? ` · ${d.missing} εργαζόμενοι χωρίς email δεν περιλαμβάνονται` : ""}`,
  empty: "Δεν υπάρχουν εργαζόμενοι με email για αυτά τα φίλτρα." });
export const missingPdf = (d) => tablePdf({
  title: "Ενεργοί εργαζόμενοι χωρίς email", d, head: MISSING_HEAD, cols: [110, 250, 190, 212], rows: d.rows.map(missingCells),
  filters: `Ενεργοί χωρίς email · Κατάστημα: ${d.filters.store || "Όλα τα καταστήματα"}`, count: `Εγγραφές: ${d.count}`,
  empty: "Όλοι οι ενεργοί εργαζόμενοι έχουν email." });

async function tablePdf({ title, d, head, cols, rows: tableRows, filters, count, empty }) {
  await Promise.all([loadScript("vendor/pdf-lib.js"), loadScript("vendor/fontkit.js")]);
  const [fontBytes, logoBytes] = await Promise.all([
    fetch("vendor/DejaVuSans.ttf").then((r) => r.arrayBuffer()),
    fetch("mega-gym-logo.png").then((r) => r.arrayBuffer()),
  ]);
  const { PDFDocument, rgb } = window.PDFLib;
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(window.fontkit);
  pdf.setTitle(`${title} MEGA GYM`);
  pdf.setAuthor("MEGA GYM");
  const font = await pdf.embedFont(fontBytes, { subset: true });
  const logo = await pdf.embedPng(logoBytes);
  const has = new Set(font.getCharacterSet());
  const safe = (s) => [...String(s ?? "")].map((c) => (has.has(c.codePointAt(0)) ? c : "?")).join("");

  const W = 842, H = 595, M = 40, BOTTOM = 46, SIZE = 9, LEAD = 12, PAD = 5;
  const ink = rgb(0.07, 0.09, 0.11), muted = rgb(0.42, 0.46, 0.51), line = rgb(0.86, 0.88, 0.9), headBg = rgb(0.93, 0.94, 0.95), zebra = rgb(0.98, 0.98, 0.985);
  // πλάτη στηλών: άθροισμα = W − 2M
  const xs = cols.reduce((a, w, i) => (a.push(i ? a[i - 1] + cols[i - 1] : M), a), []);

  // Αναδίπλωση μέσα στο κελί: λέξεις, και αν μια λέξη (π.χ. email) δεν χωρά, ανά χαρακτήρα
  const wrap = (text, width) => {
    const out = []; let cur = "";
    const fits = (s) => font.widthOfTextAtSize(s, SIZE) <= width;
    for (const word of safe(text).split(" ")) {
      const cand = cur ? cur + " " + word : word;
      if (fits(cand)) { cur = cand; continue; }
      if (cur) out.push(cur);
      cur = "";
      for (const ch of word) { if (fits(cur + ch)) cur += ch; else { out.push(cur); cur = ch; } }
    }
    out.push(cur);
    return out;
  };

  let page, y;
  const drawHead = () => {
    const cells = head.map((t, i) => wrap(t, cols[i] - 2 * PAD));
    const hh = Math.max(...cells.map((c) => c.length)) * LEAD + 2 * PAD;
    page.drawRectangle({ x: M, y: y - hh + 2, width: W - 2 * M, height: hh, color: headBg });
    cells.forEach((c, i) => c.forEach((l, k) => page.drawText(l, { x: xs[i] + PAD, y: y - PAD - SIZE - k * LEAD, size: SIZE, font, color: ink })));
    y -= hh;
    page.drawLine({ start: { x: M, y: y + 2 }, end: { x: W - M, y: y + 2 }, thickness: 0.8, color: muted });
  };
  const newPage = (first) => {
    page = pdf.addPage([W, H]);
    y = H - M;
    if (first) {
      page.drawRectangle({ x: 0, y: H - 64, width: W, height: 64, color: rgb(0, 0, 0) });
      const lw = 150, lh = (logo.height / logo.width) * lw;
      page.drawImage(logo, { x: M, y: H - 32 - lh / 2, width: lw, height: lh });
      y = H - 64 - 26;
      page.drawText(safe(title), { x: M, y, size: 17, font, color: ink }); y -= 20;
      for (const t of [`Ημερομηνία εξαγωγής: ${athens(d.exported_at)}`, `Φίλτρα: ${filters}`, count]) {
        page.drawText(safe(t), { x: M, y, size: 10, font, color: muted }); y -= 14;
      }
      y -= 8;
    } else {
      page.drawText(safe(`${title} · ${filters}`), { x: M, y: y - 9, size: 9, font, color: muted });
      y -= 20;
    }
    drawHead();
  };

  newPage(true);
  if (!tableRows.length) page.drawText(safe(empty), { x: M + PAD, y: y - 16, size: 10, font, color: muted });
  tableRows.forEach((row, n) => {
    const cells = row.map((v, i) => wrap(v, cols[i] - 2 * PAD));
    const hgt = Math.max(...cells.map((c) => c.length)) * LEAD + 2 * PAD - 2;
    if (y - hgt < BOTTOM) newPage(false);
    if (n % 2) page.drawRectangle({ x: M, y: y - hgt, width: W - 2 * M, height: hgt, color: zebra });
    cells.forEach((c, i) => c.forEach((l, k) => page.drawText(l, { x: xs[i] + PAD, y: y - PAD - SIZE - k * LEAD, size: SIZE, font, color: ink })));
    y -= hgt;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.4, color: line });
  });

  const foot = safe(`MEGA GYM · Εξαγωγή ${athens(d.exported_at)} από ${d.actor} · Μόνο για εσωτερική χρήση`);
  pdf.getPages().forEach((p, i, all) => {
    p.drawLine({ start: { x: M, y: 32 }, end: { x: W - M, y: 32 }, thickness: 0.6, color: line });
    p.drawText(foot, { x: M, y: 20, size: 7.5, font, color: muted });
    const pg = `Σελίδα ${i + 1} από ${all.length}`;
    p.drawText(pg, { x: W - M - font.widthOfTextAtSize(pg, 7.5), y: 20, size: 7.5, font, color: muted });
  });
  return pdf.save();
}

// ── Παράθυρο «Εξαγωγή email» ──
export function emailExportDialog({ store = "", stores = [] } = {}) {
  const F = { status: "active", store: store || "" };
  let seq = 0, preview = null;
  openDialog(`
    <div class="dlg-head"><div><div class="eyebrow">Εργαζόμενοι</div><h2>Εξαγωγή email</h2></div><button class="icon-btn" data-close>✕</button></div>
    <label>Κατάσταση</label>
    <div class="chips" id="ex-status">${Object.entries(STATUS_LABEL).map(([k, l]) => `<button type="button" class="chip ${k === F.status ? "on" : ""}" data-es="${k}">${l}</button>`).join("")}</div>
    <label style="margin-top:12px">Κατάστημα</label>
    <select id="ex-store"><option value="">Όλα τα καταστήματα</option>${stores.map((s) => `<option ${s === F.store ? "selected" : ""}>${h(s)}</option>`).join("")}</select>
    <div class="note" id="ex-count" style="margin-top:14px" aria-live="polite"><span class="spinner"></span></div>
    <p class="muted small" style="margin-top:10px">Περιλαμβάνονται όλοι οι εργαζόμενοι των φίλτρων που έχουν καταχωρισμένο email, μία φορά ο καθένας. Δεν στέλνεται κανένα email. Κάθε λήψη καταγράφεται στο «Ιστορικό ενεργειών».</p>
    <p class="err" id="ex-m"></p>
    <div class="dlg-foot"><button type="button" class="btn" data-close>Κλείσιμο</button><span class="spacer"></span>
      <button type="button" class="btn" id="ex-csv" disabled>⇩ Λήψη CSV</button><button type="button" class="btn primary" id="ex-pdf" disabled>⇩ Λήψη PDF</button></div>`, {
    onOpen() {
      const buttons = () => [$("#ex-csv"), $("#ex-pdf")];
      const load = async () => {
        const my = ++seq;
        preview = null;
        buttons().forEach((b) => (b.disabled = true));
        $("#ex-m").textContent = "";
        $("#ex-count").innerHTML = `<span class="spinner"></span>`;
        try {
          const p = await S.api.emailExportPreview(F.status, F.store || null);
          if (my !== seq) return;
          preview = p;
          $("#ex-count").innerHTML = `Θα περιληφθούν <strong id="ex-inc">${p.included}</strong> εργαζόμενοι με email.<br>`
            + (p.missing ? `<span id="ex-miss">${p.missing}</span> εργαζόμενοι δεν έχουν email και δεν περιλαμβάνονται.` : `<span id="ex-miss" hidden>0</span>Όλοι έχουν email.`);
          buttons().forEach((b) => (b.disabled = !p.included));
        } catch (e) { if (my === seq) { $("#ex-count").textContent = ""; $("#ex-m").textContent = e.message; } }
      };
      $$("[data-es]").forEach((b) => (b.onclick = () => { F.status = b.dataset.es; $$("[data-es]").forEach((x) => x.classList.toggle("on", x === b)); load(); }));
      $("#ex-store").onchange = (e) => { F.store = e.target.value; load(); };
      const download = async (format) => {
        const btn = format === "csv" ? $("#ex-csv") : $("#ex-pdf");
        buttons().forEach((b) => (b.disabled = true));
        const txt = btn.textContent; btn.textContent = "Ετοιμάζεται…";
        try {
          const d = await S.api.emailExport(F.status, F.store || null, format);
          if (format === "csv") saveBlob(new Blob([emailCsv(d)], { type: "text/csv;charset=utf-8" }), fileName(d, "csv"));
          else saveBlob(new Blob([await emailPdf(d)], { type: "application/pdf" }), fileName(d, "pdf"));
          toast(`Λήψη ${format.toUpperCase()}: ${d.included} εργαζόμενοι.`);
          if (preview && (d.included !== preview.included || d.missing !== preview.missing)) load();   // άλλαξαν τα στοιχεία στο μεταξύ
        } catch (e) { $("#ex-m").textContent = e.message; }
        btn.textContent = txt;
        buttons().forEach((b) => (b.disabled = !preview?.included));
      };
      $("#ex-csv").onclick = () => download("csv");
      $("#ex-pdf").onclick = () => download("pdf");
      load();
    },
  });
}

// ── Λήψη λίστας «Ενεργοί χωρίς email» (ίδιο δικαίωμα με την εξαγωγή email· ο server ελέγχει και καταγράφει) ──
export async function downloadMissingEmails(store, format) {
  const d = await S.api.missingEmailExport(store || null, format);
  const name = `Ενεργοί_χωρίς_email_${safeName(d.filters.store || "Όλα_τα_καταστήματα")}_${isoDay(d.exported_at)}.${format}`;
  if (format === "csv") saveBlob(new Blob([missingCsv(d)], { type: "text/csv;charset=utf-8" }), name);
  else saveBlob(new Blob([await missingPdf(d)], { type: "application/pdf" }), name);
  return d;
}
