\set ON_ERROR_STOP 1
-- «Εξαγωγή email» εργαζομένων (23/12/2026): μόνο η ΓΔ αρχικά, όλα τα αποτελέσματα των φίλτρων, μία γραμμή ανά
-- εργαζόμενο, χωρίς κενά/υποθετικά email, καμία αλλαγή στοιχείων, καταγραφή στο ιστορικό, απαγόρευση στους άλλους.
-- ΟΛΑ ΤΑ ΣΤΟΙΧΕΙΑ ΕΙΝΑΙ ΕΙΚΟΝΙΚΑ (διευθύνσεις @example.test).
insert into app_users(email,name,role,store) values
 ('owner@x.gr','ΓΔ','owner',null),('hr@x.gr','HR','hr',null),('acc@x.gr','Λογιστήριο','accounting',null),
 ('glyfada@x.gr','Manager Γλυφάδας','manager','Γλυφάδα'),('trainer@x.gr','Εκπαιδευτής','trainer',null);

-- 1.250 εικονικοί εργαζόμενοι σε όλα τα καταστήματα (περισσότεροι από μία «σελίδα» 1.000 γραμμών του REST)
insert into employees(code, first, last, store, company, status, hire_date, leave_date, email)
select 'EX' || lpad(i::text, 5, '0'),
       (array['Γιώργος','Μαρία','Ευάγγελος','Χριστίνα','Ιωάννης','Ελένη','Παναγιώτης','Αικατερίνη'])[1 + i % 8],
       (array['Παπαδόπουλος','Νικολάου','Οικονόμου','Ζαχαρίου','Ψαρρά','Ωραιοπούλου','Θεοδωρίδης','Ξενάκη'])[1 + (i / 8) % 8] || ' ' || i,
       (array['Αγία Παρασκευή','Βριλήσσια - Μελίσσια','Γλυφάδα','Κηφισιά','Μεταμόρφωση','Άλιμος','Γέρακας','Νέα Ιωνία'])[1 + i % 8],
       'BEST GREEK GYMS IKE',
       case when i % 5 = 0 then 'Ανενεργός' else 'Ενεργός' end,
       date '2020-01-01',
       case when i % 11 = 0 then date '2026-06-30'          -- αποχώρησε (κατάσταση ακόμη «Ενεργός») → Ανενεργός / Αποχωρήσας
            when i % 13 = 0 then date '2027-12-31' end,     -- αποχωρεί στο μέλλον → ακόμη ενεργός
       case when i % 7 = 0 then null else 'ypallilos' || i || '@example.test' end
  from generate_series(1, 1250) i;
-- Ελληνικό ονοματεπώνυμο με τόνους, διαλυτικά και παύλα
insert into employees(code, first, last, store, company, status, email)
values ('EX-GR1', 'Ευάγγελος-Ζωή', 'Παπαϊωάννου-Ξενάκη', 'Γλυφάδα', 'BEST GREEK GYMS IKE', 'Ενεργός', 'e.papaioannou@example.test');

create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin reset role; perform set_config('request.jwt.claims', json_build_object('email',e)::text, false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.eq(a anyelement, b anyelement, label text) returns void language plpgsql as $$
begin if a is distinct from b then raise exception 'ΑΠΟΤΥΧΙΑ % : % != %', label, a, b; end if; raise notice 'OK %', label; end $$;
create or replace function pg_temp.expect_fail(q text, label text) returns void language plpgsql as $$
begin execute q; raise exception 'ΑΠΟΤΥΧΙΑ: έπρεπε να μπλοκαριστεί: %', label;
exception when others then if sqlerrm like 'ΑΠΟΤΥΧΙΑ%' then raise; end if; raise notice 'OK μπλοκαρίστηκε (%): %', label, sqlerrm; end $$;

-- Ανεξάρτητος υπολογισμός «αναμενόμενων» (για σύγκριση)
create temp table expect as
select e.code, e.email, e.store,
       (e.status = 'Ενεργός' and (e.leave_date is null or e.leave_date >= (now() at time zone 'Europe/Athens')::date)) as active
  from employees e;
grant select on expect to authenticated;
select md5(string_agg(to_jsonb(e)::text, '' order by code)) as emp_before from employees e \gset
select count(*) as audit_before from audit_log \gset

-- ═══ Δικαίωμα: αρχικά μόνο η ΓΔ ═══
select pg_temp.eq((select string_agg(role, ',' order by role) from role_permissions where perm = 'employees.export_emails' and allowed), 'owner', 'αρχικά μόνο η Γενική Διεύθυνση');
select pg_temp.eq((select count(*)::int from role_permissions where perm = 'employees.export_emails'), 5, 'ρητή γραμμή για κάθε ρόλο (οι άλλοι: όχι)');
select pg_temp.eq((select string_agg(role, ',' order by role) from role_permissions where perm = 'payroll.pdf' and allowed), 'accounting,owner', 'οι υπάρχοντες περιορισμοί PDF μένουν ίδιοι');
select pg_temp.eq((select string_agg(role, ',' order by role) from role_permissions where perm = 'guide.view' and allowed), 'accounting,hr,manager,owner,trainer', 'ο οδηγός (PDF) μένει όπως ήταν');

-- ═══ Όλοι οι συνδυασμοί φίλτρων: κατάσταση × (όλα τα καταστήματα + κάθε κατάστημα) × μορφή ═══
select pg_temp.as_user('owner@x.gr');
select pg_temp.eq((whoami()->'perms') ? 'employees.export_emails', true, 'ΓΔ: το δικαίωμα φαίνεται στην οθόνη');
do $$
declare st text; sto text; fmt text; pv jsonb; ex jsonb; n_inc int; n_miss int; k int := 0;
begin
  foreach st in array array['active','inactive','all'] loop
    for sto in select null union all select name from stores loop
      select count(*) filter (where email is not null), count(*) filter (where email is null) into n_inc, n_miss
        from expect where (sto is null or store = sto) and (st = 'all' or active = (st = 'active'));
      pv := emp_email_export_preview(st, sto);
      if (pv->>'included')::int <> n_inc or (pv->>'missing')::int <> n_miss or (pv->>'total')::int <> n_inc + n_miss then
        raise exception 'ΑΠΟΤΥΧΙΑ προεπισκόπηση % / % : % (αναμένεται % / %)', st, coalesce(sto, 'όλα'), pv, n_inc, n_miss; end if;
      foreach fmt in array array['csv','pdf'] loop
        ex := emp_email_export(st, sto, fmt);
        if jsonb_array_length(ex->'rows') <> n_inc or (ex->>'included')::int <> n_inc or (ex->>'missing')::int <> n_miss then
          raise exception 'ΑΠΟΤΥΧΙΑ εξαγωγή % / % / %: % γραμμές (αναμένονται %)', st, coalesce(sto, 'όλα'), fmt, jsonb_array_length(ex->'rows'), n_inc; end if;
        if (select count(distinct r->>'code') from jsonb_array_elements(ex->'rows') r) <> n_inc then
          raise exception 'ΑΠΟΤΥΧΙΑ διπλός εργαζόμενος % / %', st, sto; end if;
        if exists (select 1 from jsonb_array_elements(ex->'rows') r join expect x on x.code = r->>'code'
                    where r->>'email' is distinct from x.email or r->>'store' <> x.store
                       or (sto is not null and r->>'store' <> sto)
                       or r->>'status' <> case when x.active then 'Ενεργός' else 'Ανενεργός / Αποχωρήσας' end
                       or (st <> 'all' and x.active <> (st = 'active'))) then
          raise exception 'ΑΠΟΤΥΧΙΑ λάθος γραμμή % / %', st, sto; end if;
        if exists (select 1 from jsonb_array_elements(ex->'rows') r where coalesce(r->>'email', '') = '') then
          raise exception 'ΑΠΟΤΥΧΙΑ κενό email στην εξαγωγή'; end if;
        k := k + 1;
      end loop;
    end loop;
  end loop;
  raise notice 'OK % εξαγωγές (3 καταστάσεις × 9 επιλογές καταστήματος × CSV/PDF) ταιριάζουν ακριβώς με τα δεδομένα', k;
end $$;

select emp_email_export('all', null, 'csv') as allx \gset
select pg_temp.eq(jsonb_array_length(:'allx'::jsonb->'rows') > 1000, true, 'όλα τα αποτελέσματα σε μία λήψη (πάνω από 1.000 γραμμές)');
select pg_temp.eq((:'allx'::jsonb->>'included')::int + (:'allx'::jsonb->>'missing')::int, 1251, 'περιλαμβάνονται + χωρίς email = όλοι οι εργαζόμενοι');
select pg_temp.eq((select count(*)::int from expect where email is null), (:'allx'::jsonb->>'missing')::int, 'σωστό πλήθος χωρίς email');
select pg_temp.eq((select r->>'name' || '|' || (r->>'email') || '|' || (r->>'store') || '|' || (r->>'status') from jsonb_array_elements(:'allx'::jsonb->'rows') r where r->>'code' = 'EX-GR1'),
  'Παπαϊωάννου-Ξενάκη Ευάγγελος-Ζωή|e.papaioannou@example.test|Γλυφάδα|Ενεργός', 'ελληνικό ονοματεπώνυμο αυτούσιο');
select pg_temp.eq((select r->>'status' from jsonb_array_elements(:'allx'::jsonb->'rows') r where r->>'code' = 'EX00022'), 'Ανενεργός / Αποχωρήσας', 'παρελθούσα αποχώρηση → Ανενεργός / Αποχωρήσας');
select pg_temp.eq((select r->>'status' from jsonb_array_elements(:'allx'::jsonb->'rows') r where r->>'code' = 'EX00013'), 'Ενεργός', 'μελλοντική αποχώρηση → ακόμη Ενεργός');
select pg_temp.eq((select count(*)::int from jsonb_array_elements(:'allx'::jsonb->'rows') r where r->>'code' = 'EX00007'), 0, 'χωρίς email: δεν μπαίνει υποθετική διεύθυνση');

-- ═══ Καταγραφή στο ιστορικό ═══
reset role;
select pg_temp.eq((select count(*)::int from audit_log where action = 'email_export'), 55, 'κάθε λήψη καταγράφεται (54 + 1), οι προεπισκοπήσεις όχι');
select pg_temp.eq((select actor || '|' || entity_id || '|' || (details->>'format') || '|' || (details->'filters'->>'status') || '|' || coalesce(details->'filters'->>'store', 'όλα') || '|' || (details->>'count') || '|' || (details->>'role')
                     from audit_log where action = 'email_export' order by id desc limit 1),
  'owner@x.gr|csv|csv|all|όλα|' || (:'allx'::jsonb->>'included') || '|owner', 'ιστορικό: χρήστης, μορφή, φίλτρα, πλήθος');
select pg_temp.eq((select count(*)::int from audit_log where action = 'email_export' and details->'filters'->>'store' = 'Γλυφάδα' and details->>'format' = 'pdf'), 3, 'ιστορικό με το κατάστημα του φίλτρου');
select pg_temp.eq((select count(*)::int from audit_log where action = 'email_export' and details::text like '%@example.test%'), 0, 'το ιστορικό δεν αντιγράφει διευθύνσεις email');

-- ═══ Καμία αλλαγή δεδομένων ═══
select pg_temp.eq((select md5(string_agg(to_jsonb(e)::text, '' order by code)) from employees e), :'emp_before', 'τα στοιχεία των εργαζομένων (και τα email) δεν άλλαξαν');
select pg_temp.eq((select count(*)::int from audit_log where action <> 'email_export') , :audit_before::int, 'καμία άλλη εγγραφή ιστορικού (π.χ. αλλαγή εργαζομένου)');

-- ═══ Μη έγκυρα φίλτρα ═══
select pg_temp.as_user('owner@x.gr');
select pg_temp.expect_fail($$select emp_email_export('all', null, 'xlsx')$$, 'άγνωστη μορφή αρχείου');
select pg_temp.expect_fail($$select emp_email_export('ενεργοί', null, 'csv')$$, 'άγνωστο φίλτρο κατάστασης');
select pg_temp.expect_fail($$select emp_email_export_preview('all', 'Ανύπαρκτο')$$, 'άγνωστο κατάστημα');

-- ═══ Απαγόρευση: HR, λογιστήριο, manager, εκπαιδευτής, ανώνυμος, άγνωστος λογαριασμός ═══
do $$
declare u text;
begin
  foreach u in array array['hr@x.gr','acc@x.gr','glyfada@x.gr','trainer@x.gr','intruder@x.gr'] loop
    perform pg_temp.as_user(u);
    if (whoami()->'perms') ? 'employees.export_emails' then raise exception 'ΑΠΟΤΥΧΙΑ: % έχει το δικαίωμα', u; end if;
    perform pg_temp.expect_fail($q$select emp_email_export('all', null, 'csv')$q$, u || ' · CSV');
    perform pg_temp.expect_fail($q$select emp_email_export('active', 'Γλυφάδα', 'pdf')$q$, u || ' · PDF');
    perform pg_temp.expect_fail($q$select emp_email_export_preview('all', null)$q$, u || ' · πλήθος');
    perform pg_temp.expect_fail($q$select * from emp_export_rows('all', null)$q$, u || ' · εσωτερική συνάρτηση');
  end loop;
end $$;
reset role;
set role anon;
select pg_temp.expect_fail($$select emp_email_export('all', null, 'csv')$$, 'ανώνυμος (χωρίς σύνδεση)');
select pg_temp.expect_fail($$select emp_email_export_preview('all', null)$$, 'ανώνυμος · πλήθος');
reset role;
select pg_temp.eq((select count(*)::int from audit_log where action = 'email_export'), 55, 'οι αποτυχημένες προσπάθειες δεν δίνουν αρχείο');

-- ═══ Αν η ΓΔ το δώσει αργότερα σε manager: μόνο το δικό του κατάστημα ═══
select pg_temp.as_user('owner@x.gr');
select permissions_save('[{"role":"manager","perm":"employees.export_emails","allowed":true}]', null, 'Δοκιμή πεδίου καταστήματος');
select pg_temp.as_user('glyfada@x.gr');
select pg_temp.eq((select count(*)::int from jsonb_array_elements(emp_email_export('all', null, 'csv')->'rows') r where r->>'store' <> 'Γλυφάδα'), 0, 'manager: ακόμη και με «όλα» βλέπει μόνο τη Γλυφάδα');
select pg_temp.expect_fail($$select emp_email_export('all', 'Κηφισιά', 'csv')$$, 'manager: άλλο κατάστημα');
select pg_temp.as_user('owner@x.gr');
select permissions_save('[{"role":"manager","perm":"employees.export_emails","allowed":false}]', null, 'Επαναφορά μετά τη δοκιμή');
select pg_temp.as_user('glyfada@x.gr');
select pg_temp.expect_fail($$select emp_email_export('all', null, 'csv')$$, 'μετά την αφαίρεση: πάλι απαγόρευση');

reset role;
\echo ΟΛΑ ΤΑ TESTS ΠΕΡΑΣΑΝ
