# Πραγματικό Chrome, καθαρή βάση (μόνο εικονικά στοιχεία):
# Α. «Ενεργοί χωρίς email»: λίστα, μετρητές, ανάλυση ανά κατάστημα, φίλτρο, «Συμπλήρωση email» με τα υπάρχοντα
#    δικαιώματα επεξεργασίας, εξαγωγή CSV / PDF μόνο με το δικαίωμα της «Εξαγωγής email», καμία αλλαγή κατάστασης.
# Β. Πρόγραμμα «Ημέρα / Εβδομάδα»: η εβδομάδα δείχνει Δευτέρα–Κυριακή με ΤΟ ΙΔΙΟ ημερήσιο χρονοδιάγραμμα.
from e2e_common import *
import subprocess, csv, io, os, datetime, pypdf

def sql(q):
    p = subprocess.run(["psql", "-h", "localhost", "-U", "postgres", "-d", "mg_e2e", "-X", "-A", "-t", "-q", "-v", "ON_ERROR_STOP=1"], input=q + ";\n", capture_output=True, text=True)
    if p.returncode: raise RuntimeError(p.stderr)
    return [l for l in p.stdout.splitlines() if l.strip()]

sql("""insert into employees(code, first, last, store, company, specialty, status, hire_date, leave_date, email) values
 ('NE1', 'Ευάγγελος', 'Παπαϊωάννου', 'Κηφισιά', 'BEST GREEK GYMS IKE', 'Ρεσεψιόν', 'Ενεργός', '2024-01-01', null, null),
 ('NE2', 'Ελένη', 'Ψαρρά', 'Κηφισιά', 'BEST GREEK GYMS IKE', 'Ρεσεψιόν', 'Ανενεργός', '2024-01-01', null, null),
 ('NE3', 'Ιωάννης', 'Θεοδωρίδης', 'Γλυφάδα', 'BEST GREEK GYMS IKE', 'Ρεσεψιόν', 'Ενεργός', '2024-01-01', '2026-06-30', null),
 ('NE4', 'Χριστίνα', 'Νικολάου', 'Γλυφάδα', 'BEST GREEK GYMS IKE', 'Ρεσεψιόν', 'Ενεργός', '2024-01-01', null, 'x.nikolaou@example.test')""")
TODAY = datetime.date.today()
ACT = "status = 'Ενεργός' and (leave_date is null or leave_date >= (now() at time zone 'Europe/Athens')::date) and nullif(trim(coalesce(email, '')), '') is null"
def missing(store=None): return sorted(sql(f"select code from employees where {ACT}" + (f" and store = '{store}'" if store else "")))
OUT = "/tmp/e2e_noemail/"; os.makedirs(OUT, exist_ok=True)

with sync_playwright() as p:
    b = browser(p)
    # ══ Α1. ΓΔ: λίστα, μετρητές, ανάλυση, εξαγωγή, συμπλήρωση ══
    pg = new_page(b); login(pg, "owner@test.gr"); go(pg, "#/employees")
    exp_all = missing()
    check(pg.locator('[data-st="noemail"] .n').text_content() == str(len(exp_all)), f"επιλογή «Ενεργοί χωρίς email» με πλήθος {len(exp_all)}")
    pg.click('[data-st="noemail"]'); pg.wait_for_selector("#ne-summary")
    check(pg.text_content("#ne-total") == str(len(exp_all)), "συνολικός μετρητής")
    rows = sorted(pg.eval_on_selector_all("#ne-table tbody tr", "r => r.map(x => x.dataset.ne)"))
    check(rows == exp_all, "μόνο ενεργοί χωρίς email (όχι ανενεργοί, αποχωρήσαντες ή με email)")
    check(pg.eval_on_selector_all("#ne-table thead th", "t => t.map(x => x.textContent)")[:4] == ["Κωδικός εργαζομένου", "Ονοματεπώνυμο", "Κατάστημα", "Τμήμα / ειδικότητα"], "στήλες: κωδικός, ονοματεπώνυμο, κατάστημα, τμήμα / ειδικότητα")
    by = {s: int(n) for s, n in (l.split("|") for l in sql(f"select store, count(*) from employees where {ACT} group by store"))}
    chips = {c.get_attribute("data-nestore"): int(c.locator(".n").text_content()) for c in pg.locator("#ne-bystore [data-nestore]").all()}
    check(chips.pop("") == len(exp_all) and chips == by, f"ανάλυση ανά κατάστημα {by}")
    pg.click('#ne-bystore [data-nestore="Κηφισιά"]'); pg.wait_for_selector('#ne-bystore [data-nestore="Κηφισιά"].on')
    check(sorted(pg.eval_on_selector_all("#ne-table tbody tr", "r => r.map(x => x.dataset.ne)")) == missing("Κηφισιά") and pg.text_content("#ne-store") == str(by["Κηφισιά"]), "φίλτρο καταστήματος από την ανάλυση")
    check(pg.input_value("#em-store") == "Κηφισιά", "το φίλτρο καταστήματος της σελίδας ακολουθεί")
    # εξαγωγή CSV / PDF (Κηφισιά)
    with pg.expect_download() as dl: pg.click('[data-nedl="csv"]')
    dl.value.save_as(OUT + "k.csv"); raw = open(OUT + "k.csv", "rb").read()
    data = list(csv.reader(io.StringIO(raw.decode("utf-8-sig")), delimiter=";"))
    check(raw.startswith(b"\xef\xbb\xbf") and data[0] == ["Κωδικός εργαζομένου", "Ονοματεπώνυμο", "Κατάστημα", "Τμήμα / ειδικότητα"] and sorted(r[0] for r in data[1:]) == missing("Κηφισιά"), "CSV: UTF-8, στήλες, μόνο η λίστα του καταστήματος")
    check(["NE1", "Παπαϊωάννου Ευάγγελος", "Κηφισιά", "Ρεσεψιόν"] in data, "CSV: ελληνικά ονόματα αυτούσια")
    with pg.expect_download() as dl: pg.click('[data-nedl="pdf"]')
    dl.value.save_as(OUT + "k.pdf"); t = "\n".join(x.extract_text() for x in pypdf.PdfReader(OUT + "k.pdf").pages)
    check("Ενεργοί εργαζόμενοι χωρίς email" in t and "Κατάστημα: Κηφισιά" in t and f"Εγγραφές: {by['Κηφισιά']}" in t and "Ημερομηνία εξαγωγής" in t and "Παπαϊωάννου Ευάγγελος" in t, "PDF: τίτλος, ημερομηνία, φίλτρο, πλήθος, ελληνικά")
    subprocess.run(["pdftoppm", "-png", "-r", "60", "-f", "1", "-l", "1", OUT + "k.pdf", SHOTS + "11_noemail_pdf"], check=True)
    check(sql("select string_agg(details->>'format' || ':' || coalesce(details->'filters'->>'store', '-') || ':' || (details->>'count'), ',' order by id) from audit_log where action = 'missing_email_export'")[0] == f"csv:Κηφισιά:{by['Κηφισιά']},pdf:Κηφισιά:{by['Κηφισιά']}", "ιστορικό: κάθε λήψη με μορφή, φίλτρο, πλήθος")
    # συμπλήρωση email
    pg.click('#ne-bystore [data-nestore=""]'); pg.wait_for_selector('#ne-bystore [data-nestore=""].on')
    pg.screenshot(path=SHOTS + "11_noemail_list.png")
    pg.click('[data-fill="NE1"]'); pg.wait_for_selector("#fe-email")
    pg.fill("#fe-email", "όχι-email"); pg.click("#fe .btn.primary"); pg.wait_for_timeout(300)
    check(pg.is_visible("#fe-email") and sql("select coalesce(email, '-') from employees where code = 'NE1'") == ["-"], "μη έγκυρο email δεν αποθηκεύεται")
    pg.fill("#fe-email", "  E.Papaioannou@Example.test "); pg.click("#fe .btn.primary")
    pg.wait_for_function("!document.querySelector('[data-ne=\"NE1\"]')", timeout=8000)
    check(sql("select status || '|' || email from employees where code = 'NE1'") == ["Ενεργός|e.papaioannou@example.test"], "αποθηκεύεται μόνο το email (κατάσταση ίδια)")
    check(pg.text_content("#ne-total") == str(len(exp_all) - 1) and pg.locator('[data-st="noemail"] .n').text_content() == str(len(exp_all) - 1), "ο εργαζόμενος φεύγει από τη λίστα και οι μετρητές ενημερώνονται")
    check(pg.locator('#ne-bystore [data-nestore="Κηφισιά"] .n').text_content() == str(by["Κηφισιά"] - 1), "ενημερώνεται και η ανάλυση ανά κατάστημα")
    no_js_errors(pg, "ΓΔ χωρίς email"); pg.context.close()

    # ══ Α2. Άλλοι ρόλοι ══
    hr = new_page(b); login(hr, "hr@test.gr"); go(hr, "#/employees"); hr.click('[data-st="noemail"]'); hr.wait_for_selector("#ne-summary")
    check(hr.query_selector("[data-fill]") is not None and hr.query_selector("[data-nedl]") is None, "HR: «Συμπλήρωση email» (έχει επεξεργασία), χωρίς εξαγωγή")
    no_js_errors(hr, "HR"); hr.context.close()
    mg = new_page(b); login(mg, "glyfada@test.gr"); go(mg, "#/employees"); mg.click('[data-st="noemail"]'); mg.wait_for_selector("#ne-summary")
    codes = mg.eval_on_selector_all("#ne-table tbody tr", "r => r.map(x => x.dataset.ne)")
    check(sorted(codes) == missing("Γλυφάδα") and mg.query_selector("[data-fill]") is None and mg.query_selector("[data-nedl]") is None, "manager: μόνο το κατάστημά του, χωρίς συμπλήρωση και εξαγωγή")
    res = mg.evaluate("""async () => { const s = JSON.parse(localStorage.getItem('mega-payroll-auth'));
      const r = await fetch('/rest/v1/rpc/emp_missing_email_export', { method: 'POST', headers: { apikey: window.MEGA_CONFIG.supabaseAnonKey, Authorization: 'Bearer ' + s.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_store: 'Γλυφάδα', p_format: 'csv' }) });
      return r.status; }""")
    check(res >= 400, f"manager: ο server αρνείται την εξαγωγή ({res})")
    no_js_errors(mg, "manager"); mg.context.close()

    # ══ Β. Πρόγραμμα: Ημέρα / Εβδομάδα ══
    mon = TODAY - datetime.timedelta(days=TODAY.weekday())
    sql("""insert into schedule_patterns(employee_code, store, valid_from, days, created_by) values
      ('T100', 'Γλυφάδα', '2026-01-05', '{"1":[["07:00","15:00"]],"2":[["07:00","15:00"]],"3":[["14:00","22:00"]],"4":[["07:00","11:00"],["17:00","21:00"]],"5":[["07:00","15:00"]],"6":[],"7":[]}', 'e2e'),
      ('T101', 'Γλυφάδα', '2026-01-05', '{"1":[["14:00","22:00"]],"2":[],"3":[["07:00","15:00"]],"4":[["14:00","22:00"]],"5":[["14:00","22:00"]],"6":[["09:00","13:00"]],"7":[]}', 'e2e')""")
    gm = new_page(b); login(gm, "owner@test.gr"); go(gm, "#/schedule"); gm.wait_for_selector(".sc-days")
    if gm.input_value("#sc-store") != "Γλυφάδα": gm.select_option("#sc-store", "Γλυφάδα"); gm.wait_for_selector(".sc-grid")
    check(gm.locator(".sc-grid").count() == 1 and gm.query_selector('#sc-mode [data-mode="day"].on') and gm.query_selector("#sc-prev"), "προεπιλογή «Ημέρα»: η υπάρχουσα προβολή αμετάβλητη")
    days = [(mon + datetime.timedelta(days=i)).isoformat() for i in range(7)]
    day_html = {}
    for d in days:
        gm.click(f'.sc-days [data-day="{d}"]'); gm.wait_for_selector(f'.sc-days [data-day="{d}"].on')
        day_html[d] = gm.inner_html(".sc-wrap")
    gm.click('#sc-mode [data-mode="week"]'); gm.wait_for_selector(".sc-weekday")
    secs = gm.locator(".sc-weekday")
    check(secs.count() == 7 and gm.locator(".sc-grid").count() == 7, "«Εβδομάδα»: 7 ημέρες, η καθεμία με το ημερήσιο χρονοδιάγραμμα")
    names = ["Δευτέρα", "Τρίτη", "Τετάρτη", "Πέμπτη", "Παρασκευή", "Σάββατο", "Κυριακή"]
    heads = [secs.nth(i).locator(".sc-dayhead").text_content() for i in range(7)]
    check(all(heads[i].startswith(f"{names[i]} {datetime.date.fromisoformat(days[i]).strftime('%d/%m/%Y')}") for i in range(7)), f"σαφής επικεφαλίδα ημερομηνίας Δευτέρα–Κυριακή ({heads[0]} … {heads[6]})")
    same = [secs.nth(i).locator(".sc-wrap").inner_html() == day_html[days[i]] for i in range(7)]
    check(all(same), "ίδια ακριβώς εμφάνιση: στήλες εργαζομένων, κλίμακα ωρών, μπάρες, χρώματα και κάλυψη ίδια με την ημερήσια προβολή")
    check(secs.nth(3).locator(".sc-bar", has_text="07:00–11:00").count() == 1 and secs.nth(3).locator(".sc-bar", has_text="17:00–21:00").count() == 1, "Πέμπτη: σπαστό ωράριο σωστό")
    check(gm.query_selector("#sc-spec") and gm.query_selector("#sc-store"), "τα υπάρχοντα φίλτρα παραμένουν")
    gm.screenshot(path=SHOTS + "11_week_view.png", full_page=True)
    h1 = lambda: gm.text_content(".page-head h1")
    cur = h1()
    gm.click("#sc-wnext"); gm.wait_for_function(f"document.querySelector('.page-head h1').textContent !== {cur!r}")
    nxt = (mon + datetime.timedelta(days=7)).strftime("%d/%m/%Y")
    check(nxt in h1() and gm.locator(".sc-weekday").count() == 7, "«Επόμενη εβδομάδα» (παραμένει η εβδομαδιαία προβολή)")
    gm.click("#sc-wprev"); gm.wait_for_function(f"document.querySelector('.page-head h1').textContent === {cur!r}")
    gm.click("#sc-wprev"); gm.wait_for_function(f"document.querySelector('.page-head h1').textContent !== {cur!r}")
    check((mon - datetime.timedelta(days=7)).strftime("%d/%m/%Y") in h1(), "«Προηγούμενη εβδομάδα»")
    gm.click("#sc-wcur"); gm.wait_for_function(f"document.querySelector('.page-head h1').textContent === {cur!r}")
    check(gm.is_disabled("#sc-wcur"), "«Τρέχουσα εβδομάδα»")
    pick = (mon + datetime.timedelta(days=17)).isoformat()
    gm.fill("#sc-date", pick); gm.dispatch_event("#sc-date", "change"); gm.wait_for_function(f"document.querySelector('.page-head h1').textContent !== {cur!r}")
    check((mon + datetime.timedelta(days=14)).strftime("%d/%m/%Y") in h1(), "επιλογή εβδομάδας από ημερομηνία")
    gm.click("#sc-wcur"); gm.wait_for_function(f"document.querySelector('.page-head h1').textContent === {cur!r}")
    gm.click('#sc-mode [data-mode="day"]'); gm.wait_for_selector("#sc-prev")
    check(gm.locator(".sc-grid").count() == 1, "επιστροφή στην «Ημέρα»")
    no_js_errors(gm, "πρόγραμμα"); gm.context.close()
    # manager και εβδομάδα
    mg = new_page(b); login(mg, "glyfada@test.gr"); go(mg, "#/schedule"); mg.wait_for_selector(".sc-grid")
    mg.click('#sc-mode [data-mode="week"]'); mg.wait_for_selector(".sc-weekday")
    check(mg.locator(".sc-weekday").count() == 7 and mg.query_selector("#sc-store") is None and "Γλυφάδα" in mg.text_content(".page-head"), "manager: εβδομάδα μόνο για το κατάστημά του")
    # προβολή ανά εργαζόμενο από την Τετάρτη (ίδιο παράθυρο αλλαγής προγράμματος)
    mg.locator(".sc-weekday").nth(2).locator('[data-emp="T100"]').click(); mg.wait_for_selector("#dlg[open] .td")
    check(mg.eval_on_selector_all(".td:checked", "x => x.map(i => i.value)") == [days[2]], "manager: παράθυρο εργαζομένου από την εβδομάδα με προεπιλεγμένη την ημέρα της στήλης")
    mg.click("#dlg [data-close] >> nth=0")
    check(mg.locator(".sc-weekday").count() == 7, "μετά το κλείσιμο μένει η εβδομαδιαία προβολή")
    no_js_errors(mg, "manager πρόγραμμα"); mg.context.close()
    b.close()
print("ΟΛΑ ΤΑ TESTS ΠΕΡΑΣΑΝ")
