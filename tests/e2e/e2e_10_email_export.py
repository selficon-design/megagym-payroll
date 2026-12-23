# «Εξαγωγή email» σε πραγματικό Chrome (καθαρή βάση): μόνο η ΓΔ, πλήθος πριν από τη λήψη, όλοι οι συνδυασμοί
# φίλτρων, CSV (UTF-8 / Excel) και PDF (ελληνικά, επικεφαλίδα σε κάθε σελίδα), πάνω από 1.000 εργαζόμενοι,
# κενά email, καταγραφή στο ιστορικό, απαγόρευση στους άλλους ρόλους, καμία αλλαγή δεδομένων.
# Μόνο εικονικά στοιχεία (βάση mg_e2e, διευθύνσεις @example.test). Δεν στέλνεται κανένα email.
from e2e_common import *
import subprocess, csv, io, os, pypdf

def sql(q):
    p = subprocess.run(["psql", "-h", "localhost", "-U", "postgres", "-d", "mg_e2e", "-X", "-A", "-t", "-q", "-v", "ON_ERROR_STOP=1"], input=q + ";\n", capture_output=True, text=True)
    if p.returncode: raise RuntimeError(p.stderr)
    return [l for l in p.stdout.splitlines() if l.strip()]

# 1.300 εικονικοί εργαζόμενοι (πολλές σελίδες PDF, πάνω από 1.000 γραμμές), ελληνικά ονόματα, κενά email, αποχωρήσαντες
sql("""insert into employees(code, first, last, store, company, status, hire_date, leave_date, email)
select 'EX' || lpad(i::text, 5, '0'),
       (array['Γιώργος','Μαρία','Ευάγγελος','Χριστίνα','Ιωάννης','Ελένη','Παναγιώτης','Αικατερίνη'])[1 + i % 8],
       (array['Παπαδόπουλος','Νικολάου','Οικονόμου','Ζαχαρίου','Ψαρρά','Ωραιοπούλου','Θεοδωρίδης','Ξενάκη'])[1 + (i / 8) % 8],
       (array['Γλυφάδα','Κηφισιά','Αγία Παρασκευή','Νέα Ιωνία'])[1 + i % 4], 'BEST GREEK GYMS IKE',
       case when i % 5 = 0 then 'Ανενεργός' else 'Ενεργός' end, date '2020-01-01',
       case when i % 11 = 0 then date '2026-06-30' end,
       case when i % 7 = 0 then null else 'ypallilos' || i || '@example.test' end
  from generate_series(1, 1300) i""")
sql("""insert into employees(code, first, last, store, company, status, email) values
 ('EX-GR1', 'Ευάγγελος-Ζωή', 'Παπαϊωάννου-Ξενάκη', 'Γλυφάδα', 'BEST GREEK GYMS IKE', 'Ενεργός', 'e.papaioannou@example.test'),
 ('EX-GR2', 'Ανδρέας', 'Δημητρίου', 'Κηφισιά', 'BEST GREEK GYMS IKE', 'Ενεργός', 'a"dim;x@example.test')""")
EMP_MD5 = sql("select md5(string_agg(to_jsonb(e)::text, '' order by code)) from employees e")[0]
ACT = "(status = 'Ενεργός' and (leave_date is null or leave_date >= (now() at time zone 'Europe/Athens')::date))"
def expected(st, store):
    w = [{"active": ACT, "inactive": f"not {ACT}", "all": "true"}[st]]
    if store: w.append(f"store = '{store}'")
    inc, miss = sql(f"select count(*) filter (where email is not null), count(*) filter (where email is null) from employees where {' and '.join(w)}")[0].split("|")
    return int(inc), int(miss)
OUT = "/tmp/e2e_email_export/"; os.makedirs(OUT, exist_ok=True)

with sync_playwright() as p:
    b = browser(p)
    # ══ 1. ΓΔ: παράθυρο, πλήθη για όλους τους συνδυασμούς φίλτρων ══
    pg = new_page(b); login(pg, "owner@test.gr"); go(pg, "#/employees")
    check(pg.is_visible("#em-emails"), "ΓΔ: κουμπί «Εξαγωγή email» στους Εργαζόμενους")
    pg.click("#em-emails"); pg.wait_for_selector("#ex-inc")
    stores = pg.eval_on_selector_all("#ex-store option", "o => o.map(x => x.value)")
    check(stores[0] == "" and len(stores) >= 9, "επιλογή «Όλα τα καταστήματα» + κάθε κατάστημα")
    combos = 0
    for st in ["active", "inactive", "all"]:
        pg.click(f'[data-es="{st}"]')
        for store in stores:
            pg.select_option("#ex-store", store); pg.wait_for_timeout(150); pg.wait_for_selector("#ex-inc")
            inc, miss = expected(st, store)
            got = (int(pg.text_content("#ex-inc")), int(pg.text_content("#ex-miss")))
            if got != (inc, miss): raise AssertionError(f"ΑΠΟΤΥΧΙΑ πλήθος {st}/{store or 'όλα'}: {got} != {(inc, miss)}")
            check_btn = pg.is_disabled("#ex-csv") == (inc == 0)
            if not check_btn: raise AssertionError(f"ΑΠΟΤΥΧΙΑ κουμπιά {st}/{store}")
            combos += 1
    check(combos == 3 * len(stores), f"πριν από τη λήψη: σωστό πλήθος με email / χωρίς email σε όλους τους {combos} συνδυασμούς")
    check("δεν έχουν email και δεν περιλαμβάνονται" in pg.inner_text("#ex-count"), "εμφανίζεται πόσοι δεν έχουν email")

    # ══ 2. CSV: όλοι · όλα τα καταστήματα ══
    pg.click('[data-es="all"]'); pg.select_option("#ex-store", ""); pg.wait_for_timeout(200); pg.wait_for_selector("#ex-inc")
    inc_all, miss_all = expected("all", "")
    pg.screenshot(path=SHOTS + "10_email_export_dialog.png")
    with pg.expect_download() as dl: pg.click("#ex-csv")
    f = dl.value; path = OUT + f.suggested_filename; f.save_as(path)
    raw = open(path, "rb").read()
    check(raw.startswith(b"\xef\xbb\xbf"), "CSV: UTF-8 με BOM (σωστά ελληνικά στο Excel)")
    check(f.suggested_filename.endswith(".csv") and "Όλοι" in f.suggested_filename, f"CSV: όνομα αρχείου {f.suggested_filename}")
    txt = raw.decode("utf-8-sig"); check("\r\n" in txt, "CSV: γραμμές CRLF")
    rows = list(csv.reader(io.StringIO(txt), delimiter=";"))
    check(rows[0] == ["Κωδικός εργαζομένου", "Ονοματεπώνυμο", "Email", "Κατάστημα", "Κατάσταση"], "CSV: στήλες κωδικός, ονοματεπώνυμο, email, κατάστημα, κατάσταση")
    data = rows[1:]
    check(len(data) == inc_all and inc_all > 1000, f"CSV: όλα τα αποτελέσματα ({len(data)} > 1.000), όχι μόνο μία σελίδα")
    check(len({r[0] for r in data}) == len(data), "CSV: κάθε εργαζόμενος μία φορά")
    check(all(r[2] for r in data), "CSV: κανένα κενό email")
    check(["EX-GR1", "Παπαϊωάννου-Ξενάκη Ευάγγελος-Ζωή", "e.papaioannou@example.test", "Γλυφάδα", "Ενεργός"] in data, "CSV: ελληνικό ονοματεπώνυμο αυτούσιο")
    check(["EX-GR2", "Δημητρίου Ανδρέας", 'a"dim;x@example.test', "Κηφισιά", "Ενεργός"] in data, "CSV: εισαγωγικά και «;» μέσα στο email διατηρούνται")
    check(not [r for r in data if r[0] == "EX00007"], "CSV: ο εργαζόμενος χωρίς email δεν περιλαμβάνεται (καμία υποθετική διεύθυνση)")
    check(next(r for r in data if r[0] == "EX00022")[4] == "Ανενεργός / Αποχωρήσας", "CSV: αποχωρήσας με κατάσταση «Ενεργός» → Ανενεργός / Αποχωρήσας")
    db_emails = dict(l.split("|") for l in sql("select code, email from employees where email is not null"))
    check(all(db_emails.get(r[0]) == r[2] for r in data), "CSV: τα email είναι ακριβώς τα καταχωρισμένα")

    # ══ 3. PDF: όλοι · όλα τα καταστήματα (πολλές σελίδες) ══
    with pg.expect_download(timeout=60000) as dl: pg.click("#ex-pdf")
    f = dl.value; pdfp = OUT + f.suggested_filename; f.save_as(pdfp)
    r = pypdf.PdfReader(pdfp); pages = [pg_.extract_text() for pg_ in r.pages]
    check(len(pages) > 20, f"PDF: σελιδοποίηση ({len(pages)} σελίδες)")
    check(all(re.search(r"Κωδικός\s+εργαζομένου", t) and "Ονοματεπώνυμο" in t and "Κατάσταση" in t for t in pages), "PDF: επικεφαλίδα πίνακα σε κάθε σελίδα")
    check(all(f"Σελίδα {i + 1} από {len(pages)}" in t for i, t in enumerate(pages)), "PDF: «Σελίδα x από y» σε κάθε σελίδα")
    p1 = pages[0]
    check("Ημερομηνία εξαγωγής:" in p1 and "Φίλτρα: Κατάσταση: Όλοι οι εργαζόμενοι · Κατάστημα: Όλα τα καταστήματα" in p1 and f"Εγγραφές: {inc_all}" in p1, "PDF: ημερομηνία εξαγωγής, φίλτρα και πλήθος εγγραφών")
    alltext = "\n".join(pages)
    check("Παπαϊωάννου-Ξενάκη Ευάγγελος-Ζωή" in alltext and "e.papaioannou@example.test" in alltext, "PDF: ελληνικά ονόματα με ελληνική γραμματοσειρά")
    codes = re.findall(r"\bEX(?:\d{5}|-GR\d)\b", alltext)
    check(len(codes) == len(set(codes)) == inc_all and set(codes) == {x[0] for x in data}, f"PDF: κάθε εργαζόμενος με email ακριβώς μία φορά ({len(codes)})")
    check("Ανενεργός / Αποχωρήσας" in alltext, "PDF: η κατάσταση σε μία γραμμή")
    subprocess.run(["pdftoppm", "-png", "-r", "60", "-f", "1", "-l", "2", pdfp, SHOTS + "10_email_pdf"], check=True)

    # ══ 4. Συγκεκριμένο κατάστημα / ανενεργοί · PDF και CSV ══
    pg.click('[data-es="inactive"]'); pg.select_option("#ex-store", "Κηφισιά"); pg.wait_for_timeout(200); pg.wait_for_selector("#ex-inc")
    inc_k, miss_k = expected("inactive", "Κηφισιά")
    with pg.expect_download() as dl: pg.click("#ex-csv")
    f = dl.value; f.save_as(OUT + "k.csv")
    d = list(csv.reader(io.StringIO(open(OUT + "k.csv", encoding="utf-8-sig").read()), delimiter=";"))[1:]
    check(len(d) == inc_k and all(x[3] == "Κηφισιά" and x[4] == "Ανενεργός / Αποχωρήσας" for x in d), f"CSV Κηφισιά · ανενεργοί: {inc_k} γραμμές, μόνο αυτό το φίλτρο")
    with pg.expect_download() as dl: pg.click("#ex-pdf")
    f = dl.value; f.save_as(OUT + "k.pdf")
    t = "\n".join(x.extract_text() for x in pypdf.PdfReader(OUT + "k.pdf").pages)
    check(f"Εγγραφές: {inc_k}" in t and f"{miss_k} εργαζόμενοι χωρίς email δεν περιλαμβάνονται" in t and "Κατάστημα: Κηφισιά" in t and "Ανενεργοί / αποχωρήσαντες" in t, "PDF Κηφισιά · ανενεργοί: φίλτρα και πλήθος")
    pg.click("#dlg [data-close] >> nth=0")

    # ══ 5. Ιστορικό ══
    log = sql("select actor || '|' || (details->>'format') || '|' || (details->'filters'->>'status') || '|' || coalesce(details->'filters'->>'store', '-') || '|' || (details->>'count') from audit_log where action = 'email_export' order by id")
    check(log == [f"owner@test.gr|csv|all|-|{inc_all}", f"owner@test.gr|pdf|all|-|{inc_all}", f"owner@test.gr|csv|inactive|Κηφισιά|{inc_k}", f"owner@test.gr|pdf|inactive|Κηφισιά|{inc_k}"],
          "ιστορικό: χρήστης, μορφή, φίλτρα και πλήθος κάθε λήψης (οι προεπισκοπήσεις δεν καταγράφονται)")
    go(pg, "#/audit"); check("Εξαγωγή email σε PDF" in pg.inner_text("#au-list") and "Κηφισιά" in pg.inner_text("#au-list"), "«Ιστορικό ενεργειών»: η εξαγωγή φαίνεται με μορφή και φίλτρα")
    no_js_errors(pg, "ΓΔ εξαγωγή"); pg.context.close()

    # ══ 6. Άλλοι ρόλοι: ούτε κουμπί ούτε πρόσβαση από τον server ══
    for who in ["hr@test.gr", "accounting@test.gr", "glyfada@test.gr", "trainer@test.gr"]:
        x = new_page(b); login(x, who)
        if x.query_selector('#nav [href="#/employees"]'):
            go(x, "#/employees"); check(not x.query_selector("#em-emails"), f"{who}: δεν βλέπει «Εξαγωγή email»")
        res = x.evaluate("""async () => { const s = JSON.parse(localStorage.getItem('mega-payroll-auth')); const k = window.MEGA_CONFIG.supabaseAnonKey;
          const call = (fn, body) => fetch('/rest/v1/rpc/' + fn, { method: 'POST', headers: { apikey: k, Authorization: 'Bearer ' + s.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => [r.status, await r.text()]);
          return [await call('emp_email_export', { p_status: 'all', p_store: null, p_format: 'csv' }), await call('emp_email_export', { p_status: 'active', p_store: 'Γλυφάδα', p_format: 'pdf' }), await call('emp_email_export_preview', { p_status: 'all', p_store: null })]; }""")
        check(all(r[0] >= 400 and "@example.test" not in r[1] for r in res), f"{who}: ο server αρνείται CSV, PDF και πλήθος ({[r[0] for r in res]})")
        no_js_errors(x, who); x.context.close()
    anon = new_page(b); anon.goto(BASE); anon.wait_for_selector("#login-email:visible")
    res = anon.evaluate("""async () => { const k = window.MEGA_CONFIG.supabaseAnonKey;
      const r = await fetch('/rest/v1/rpc/emp_email_export', { method: 'POST', headers: { apikey: k, Authorization: 'Bearer ' + k, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_status: 'all', p_store: null, p_format: 'csv' }) });
      return [r.status, await r.text()]; }""")
    check(res[0] in (401, 403) and "@example.test" not in res[1], f"χωρίς σύνδεση: απαγόρευση ({res[0]})")
    anon.context.close()
    check(len(sql("select 1 from audit_log where action = 'email_export'")) == 4, "οι απορριφθείσες προσπάθειες δεν δίνουν αρχείο ούτε εγγραφή λήψης")
    check(sql("select md5(string_agg(to_jsonb(e)::text, '' order by code)) from employees e")[0] == EMP_MD5, "τα στοιχεία των εργαζομένων (και τα email) δεν άλλαξαν")
    b.close()
print("ΟΛΑ ΤΑ TESTS ΠΕΡΑΣΑΝ")
