# Έγκριση άδειας από το λογιστήριο όταν η ΓΔ του δώσει «Έγκριση / απόρριψη» στα «Ρόλοι & Δικαιώματα».
# Χωρίς το δικαίωμα: ούτε κουμπί ούτε απόφαση από τον server. Μόνο εικονικά στοιχεία (mg_e2e).
from e2e_common import *
import subprocess, datetime

def sql(q):
    p = subprocess.run(["psql", "-h", "localhost", "-U", "postgres", "-d", "mg_e2e", "-X", "-A", "-t", "-q", "-v", "ON_ERROR_STOP=1"], input=q + ";\n", capture_output=True, text=True)
    if p.returncode: raise RuntimeError(p.stderr)
    return [l for l in p.stdout.splitlines() if l.strip()]
d = lambda n: (datetime.date.today() + datetime.timedelta(days=14 + n)).isoformat()

with sync_playwright() as p:
    b = browser(p)
    m = new_page(b); login(m, "glyfada@test.gr"); go(m, "#/request-new?kind=employee")
    m.select_option("#rf-emp", "T100"); m.click("[data-mode=manager_record]")
    m.select_option("#rf-lt", "annual"); m.fill("#rf-days", "2"); m.fill("#rf-start", d(0)); m.fill("#rf-end", d(1)); m.dispatch_event("#rf-end", "input")
    m.wait_for_timeout(500); m.click("#rf-submit"); confirm_dialog(m) if m.is_visible("#cb-ok") else None
    m.wait_for_selector("[data-act=redate]")
    req = m.evaluate("location.hash").split("id=")[1].split("&")[0]
    m.context.close()

    # Η ΓΔ ανοίγει στο λογιστήριο «Προβολή αιτημάτων» και «Έγκριση / απόρριψη» (όπως από «Ρόλοι & Δικαιώματα»)
    sql("update role_permissions set allowed = true where role = 'accounting' and perm = 'requests.view'")
    a = new_page(b); login(a, "accounting@test.gr"); go(a, f"#/request?id={req}"); a.wait_for_selector("#view .page-head")
    check(a.query_selector("[data-act=decide]") is None, "λογιστήριο χωρίς «Έγκριση / απόρριψη»: χωρίς κουμπί απόφασης")
    a.context.close()
    sql("update role_permissions set allowed = true where role = 'accounting' and perm = 'requests.decide'")
    a = new_page(b); login(a, "accounting@test.gr"); go(a, f"#/request?id={req}")
    a.click("[data-act=decide]"); a.wait_for_selector("#dd-plan select")
    a.click("#dd-ok"); a.wait_for_timeout(1200)
    check(sql(f"select status from hr_requests where id = '{req}'") == ["approved"], "λογιστήριο με το δικαίωμα: η άδεια εγκρίνεται από την οθόνη")
    check(sql(f"select decided_role from hr_decisions where request_id = '{req}'") == ["accounting"] and sql(f"select count(*) from leave_days where request_id = '{req}' and status = 'active'") == ["2"], "καταγράφεται η απόφαση και οι ημέρες άδειας")
    check(not a.is_visible("#dlg[open]") and "Εγκρίθηκε" in a.inner_text("#view"), "η οθόνη δείχνει «Εγκρίθηκε»")
    no_js_errors(a, "λογιστήριο"); a.context.close()
    b.close()
print("ΟΛΑ ΤΑ TESTS ΠΕΡΑΣΑΝ")
