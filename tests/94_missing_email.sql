\set ON_ERROR_STOP 1
-- Λίστα «Ενεργοί χωρίς email» (23/12/2026): μόνο ενεργοί (χωρίς παρελθούσα αποχώρηση), κενό ή μόνο κενά διαστήματα,
-- εξαγωγή με το δικαίωμα της «Εξαγωγής email», πεδίο καταστημάτων, καταγραφή, καμία αλλαγή δεδομένων.
-- «Συμπλήρωση email» μέσω της υπάρχουσας επεξεργασίας (employees.edit). ΟΛΑ ΤΑ ΣΤΟΙΧΕΙΑ ΕΙΝΑΙ ΕΙΚΟΝΙΚΑ.
insert into app_users(email,name,role,store) values
 ('owner@x.gr','ΓΔ','owner',null),('hr@x.gr','HR','hr',null),('acc@x.gr','Λογιστήριο','accounting',null),
 ('glyfada@x.gr','Manager Γλυφάδας','manager','Γλυφάδα'),('trainer@x.gr','Εκπαιδευτής','trainer',null);
insert into employees(code, first, last, store, company, specialty, status, hire_date, leave_date, email) values
 ('N1', 'Ευάγγελος', 'Παπαϊωάννου', 'Γλυφάδα', 'BEST GREEK GYMS IKE', 'Ρεσεψιόν', 'Ενεργός', '2024-01-01', null, null),
 ('N2', 'Μαρία', 'Ζαχαρίου', 'Γλυφάδα', 'BEST GREEK GYMS IKE', null, 'Ενεργός', '2024-01-01', '2027-06-30', null),          -- μελλοντική αποχώρηση: ενεργή
 ('N3', 'Νίκος', 'Οικονόμου', 'Κηφισιά', 'BEST GREEK GYMS IKE', 'Ρεσεψιόν', 'Ενεργός', '2024-01-01', null, null),
 ('N4', 'Ελένη', 'Ψαρρά', 'Κηφισιά', 'BEST GREEK GYMS IKE', 'Ρεσεψιόν', 'Ανενεργός', '2024-01-01', null, null),           -- ανενεργή: όχι
 ('N5', 'Ιωάννης', 'Θεοδωρίδης', 'Κηφισιά', 'BEST GREEK GYMS IKE', 'Ρεσεψιόν', 'Ενεργός', '2024-01-01', '2026-06-30', null), -- αποχώρησε: όχι
 ('Y1', 'Χριστίνα', 'Νικολάου', 'Γλυφάδα', 'BEST GREEK GYMS IKE', 'Ρεσεψιόν', 'Ενεργός', '2024-01-01', null, 'x.nikolaou@example.test');
insert into employees(code, first, last, store, company, specialty, status, hire_date, email)
values ('N6', 'Γιώργος', 'Ξενάκης', 'Νέα Ιωνία', 'BEST GREEK GYMS IKE', 'Ρεσεψιόν', 'Ενεργός', '2024-01-01', null);

create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin reset role; perform set_config('request.jwt.claims', json_build_object('email',e)::text, false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.eq(a anyelement, b anyelement, label text) returns void language plpgsql as $$
begin if a is distinct from b then raise exception 'ΑΠΟΤΥΧΙΑ % : % != %', label, a, b; end if; raise notice 'OK %', label; end $$;
create or replace function pg_temp.expect_fail(q text, label text) returns void language plpgsql as $$
begin execute q; raise exception 'ΑΠΟΤΥΧΙΑ: έπρεπε να μπλοκαριστεί: %', label;
exception when others then if sqlerrm like 'ΑΠΟΤΥΧΙΑ%' then raise; end if; raise notice 'OK μπλοκαρίστηκε (%): %', label, sqlerrm; end $$;
create or replace function pg_temp.codes(j jsonb) returns text language sql as $$
  select coalesce(string_agg(r->>'code', ',' order by r->>'code'), '') from jsonb_array_elements(j->'rows') r $$;

-- Ο έλεγχος μορφής email κανονικά απαγορεύει τα σκέτα κενά· για τον έλεγχο «μόνο κενά» τον παρακάμπτουμε
-- μόνο σε αυτή τη δοκιμαστική βάση, με ενημέρωση ως postgres.
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.employees'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%email%' loop
    execute format('alter table public.employees drop constraint %I', c);
  end loop;
end $$;
update employees set email = '   ' where code = 'N6';
select md5(string_agg(to_jsonb(e)::text, '' order by code)) as emp_before from employees e \gset

-- ═══ ΓΔ: εξαγωγή όλων / ανά κατάστημα, CSV και PDF ═══
select pg_temp.as_user('owner@x.gr');
select pg_temp.eq(pg_temp.codes(emp_missing_email_export(null, 'csv')), 'N1,N2,N3,N6', 'μόνο ενεργοί χωρίς email (και με μόνο κενά διαστήματα)· όχι ανενεργοί ή αποχωρήσαντες');
select pg_temp.eq(pg_temp.codes(emp_missing_email_export('Γλυφάδα', 'pdf')), 'N1,N2', 'φίλτρο καταστήματος');
select pg_temp.eq(pg_temp.codes(emp_missing_email_export('Κηφισιά', 'csv')), 'N3', 'Κηφισιά: μόνο ο ενεργός');
select pg_temp.eq(pg_temp.codes(emp_missing_email_export('Άλιμος', 'csv')) || '|' || (emp_missing_email_export('Άλιμος', 'pdf')->>'count'), '|0', 'κατάστημα χωρίς ελλείψεις: κενή λίστα');
select emp_missing_email_export(null, 'csv') as x \gset
select pg_temp.eq((select r->>'name' || '|' || (r->>'store') || '|' || coalesce(r->>'specialty', '—') from jsonb_array_elements(:'x'::jsonb->'rows') r where r->>'code' = 'N1'), 'Παπαϊωάννου Ευάγγελος|Γλυφάδα|Ρεσεψιόν', 'στήλες: κωδικός, ονοματεπώνυμο, κατάστημα, ειδικότητα');
select pg_temp.eq((select count(*)::int from jsonb_array_elements(:'x'::jsonb->'rows') r where r ? 'email'), 0, 'η λίστα δεν περιέχει (ούτε υποθετικά) email');
select pg_temp.expect_fail($$select emp_missing_email_export(null, 'xlsx')$$, 'άγνωστη μορφή');
select pg_temp.expect_fail($$select emp_missing_email_export('Ανύπαρκτο', 'csv')$$, 'άγνωστο κατάστημα');

-- ═══ Ιστορικό ═══
reset role;
select pg_temp.eq((select count(*)::int from audit_log where action = 'missing_email_export'), 6, 'κάθε λήψη καταγράφεται (6), οι αποτυχημένες όχι');
select pg_temp.eq((select actor || '|' || (details->>'format') || '|' || coalesce(details->'filters'->>'store', 'όλα') || '|' || (details->>'count') from audit_log where action = 'missing_email_export' order by id limit 1 offset 1),
  'owner@x.gr|pdf|Γλυφάδα|2', 'ιστορικό: χρήστης, μορφή, φίλτρο, πλήθος');

-- ═══ Άλλοι ρόλοι: όχι εξαγωγή (ίδιο δικαίωμα με την εξαγωγή email) ═══
do $$ declare u text; begin
  foreach u in array array['hr@x.gr','acc@x.gr','glyfada@x.gr','trainer@x.gr','intruder@x.gr'] loop
    perform pg_temp.as_user(u);
    perform pg_temp.expect_fail($q$select emp_missing_email_export(null, 'csv')$q$, u || ' · CSV');
    perform pg_temp.expect_fail($q$select emp_missing_email_export('Γλυφάδα', 'pdf')$q$, u || ' · PDF');
  end loop;
end $$;
reset role; set role anon;
select pg_temp.expect_fail($$select emp_missing_email_export(null, 'csv')$$, 'ανώνυμος');
reset role;
select pg_temp.eq((select md5(string_agg(to_jsonb(e)::text, '' order by code)) from employees e), :'emp_before', 'καμία αλλαγή κατάστασης ή email από τη λίστα / εξαγωγή');

-- ═══ «Συμπλήρωση email»: υπάρχον δικαίωμα επεξεργασίας ═══
select pg_temp.as_user('glyfada@x.gr');
update employees set email = 'n1@example.test' where code = 'N1';   -- manager: χωρίς employees.edit → καμία γραμμή
reset role;
select pg_temp.eq((select email from employees where code = 'N1'), null::text, 'manager (χωρίς επεξεργασία στοιχείων): δεν αλλάζει email');
select pg_temp.as_user('hr@x.gr');
update employees set email = 'n1@example.test' where code = 'N1';
select pg_temp.as_user('owner@x.gr');
select pg_temp.eq(pg_temp.codes(emp_missing_email_export(null, 'csv')), 'N2,N3,N6', 'μετά τη συμπλήρωση ο εργαζόμενος φεύγει από τη λίστα');
reset role;
select pg_temp.eq((select status || '|' || email from employees where code = 'N1'), 'Ενεργός|n1@example.test', 'η κατάσταση δεν αλλάζει· μόνο το email που καταχωρίστηκε');

reset role;
\echo ΟΛΑ ΤΑ TESTS ΠΕΡΑΣΑΝ
