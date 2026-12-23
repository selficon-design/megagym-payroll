# «⇩ Excel» Εργαζομένων: η στήλη Email ακολουθεί το δικαίωμα «Εξαγωγή email εργαζομένων (CSV / PDF)».
# Επανεισαγωγή αρχείου χωρίς στήλη Email δεν σβήνει / δεν αλλάζει τα email. Μόνο εικονικά στοιχεία (mg_e2e).
from e2e_common import *
import subprocess, os, openpyxl

def sql(q):
    p = subprocess.run(["psql", "-h", "localhost", "-U", "postgres", "-d", "mg_e2e", "-X", "-A", "-t", "-q", "-v", "ON_ERROR_STOP=1"], input=q + ";\n", capture_output=True, text=True)
    if p.returncode: raise RuntimeError(p.stderr)
    return [l for l in p.stdout.splitlines() if l.strip()]

sql("update employees set email = 'eleni.dokimi@example.test', phone = '2100000001' where code = 'T100'")
sql("update employees set email = 'kostas.p@example.test' where code = 'T200'")
EMAILS = sql("select string_agg(code || ':' || coalesce(email, '-') || ':' || coalesce(phone, '-'), ',' order by code) from employees")[0]
OUT = "/tmp/e2e_excel_email/"; os.makedirs(OUT, exist_ok=True)

def download(pg, name):
    go(pg, "#/employees"); pg.wait_for_selector("#em-export")
    pg.click('[data-st=""]'); pg.wait_for_selector('[data-st=""].on')
    with pg.expect_download() as dl: pg.click("#em-export")
    dl.value.save_as(OUT + name)
    ws = openpyxl.load_workbook(OUT + name).active
    rows = [[c.value for c in r] for r in ws.iter_rows()]
    return rows[0], {r[0]: r for r in rows[1:]}

with sync_playwright() as p:
    b = browser(p)
    pg = new_page(b); login(pg, "owner@test.gr")
    head, data = download(pg, "owner.xlsx")
    check("Email" in head and data["T100"][head.index("Email")] == "eleni.dokimi@example.test" and data["T100"][head.index("Τηλέφωνο")] == "2100000001", "ΓΔ (με το δικαίωμα): το Excel έχει στήλη Email")
    no_js_errors(pg, "ΓΔ"); pg.context.close()

    for who in ["hr@test.gr", "accounting@test.gr", "glyfada@test.gr", "trainer@test.gr"]:
        x = new_page(b); login(x, who)
        if not x.query_selector('#nav [href="#/employees"]'): x.context.close(); continue
        head, data = download(x, who + ".xlsx")
        flat = " ".join(str(v) for r in data.values() for v in r)
        check("Email" not in head and "@example.test" not in flat and "Τηλέφωνο" in head, f"{who} (χωρίς το δικαίωμα): Excel χωρίς στήλη Email, οι άλλες στήλες μένουν")
        if who == "hr@test.gr":
            check(data["T100"][head.index("Τηλέφωνο")] == "2100000001", "HR: το τηλέφωνο στη σωστή στήλη")
            # επανεισαγωγή του ίδιου αρχείου (χωρίς στήλη Email)
            go(x, "#/employees"); x.set_input_files("#em-file", OUT + who + ".xlsx"); x.wait_for_selector("#im-ok")
            x.click("#im-ok"); x.wait_for_timeout(1500)
            check(sql("select string_agg(code || ':' || coalesce(email, '-') || ':' || coalesce(phone, '-'), ',' order by code) from employees")[0] == EMAILS,
                  "HR: επανεισαγωγή αρχείου χωρίς στήλη Email — τα email και τα τηλέφωνα μένουν ίδια")
        no_js_errors(x, who); x.context.close()

    # Η ΓΔ δίνει το δικαίωμα στο HR από «Ρόλοι & Δικαιώματα» → το Excel του HR αποκτά Email
    sql("update role_permissions set allowed = true where role = 'hr' and perm = 'employees.export_emails'")
    x = new_page(b); login(x, "hr@test.gr")
    head, data = download(x, "hr_granted.xlsx")
    check("Email" in head and data["T200"][head.index("Email")] == "kostas.p@example.test", "με το δικαίωμα στο HR: το Excel του HR έχει στήλη Email")
    check(x.query_selector("#em-emails") is not None, "και το κουμπί «✉ Εξαγωγή email» εμφανίζεται (ίδια ρύθμιση)")
    # επανεισαγωγή με στήλη Email: εξακολουθεί να λειτουργεί
    go(x, "#/employees"); x.set_input_files("#em-file", OUT + "hr_granted.xlsx"); x.wait_for_selector("#im-ok"); x.click("#im-ok"); x.wait_for_timeout(1500)
    check(sql("select string_agg(code || ':' || coalesce(email, '-') || ':' || coalesce(phone, '-'), ',' order by code) from employees")[0] == EMAILS, "επανεισαγωγή αρχείου με στήλη Email: ίδια στοιχεία")
    no_js_errors(x, "HR με δικαίωμα"); x.context.close()
    sql("update role_permissions set allowed = false where role = 'hr' and perm = 'employees.export_emails'")
    b.close()
print("ΟΛΑ ΤΑ TESTS ΠΕΡΑΣΑΝ")
