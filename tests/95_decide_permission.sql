\set ON_ERROR_STOP 1
-- Απόφαση αιτήματος / άδειας σύμφωνα με τον πίνακα δικαιωμάτων («Έγκριση / απόρριψη» = requests.decide).
-- ΟΛΑ ΤΑ ΣΤΟΙΧΕΙΑ ΕΙΝΑΙ ΕΙΚΟΝΙΚΑ.
insert into app_users(email,name,role,store) values
 ('owner@x.gr','ΓΔ','owner',null),('hr@x.gr','HR','hr',null),('acc@x.gr','Λογιστήριο','accounting',null),
 ('glyfada@x.gr','Manager Γλυφάδας','manager','Γλυφάδα'),('trainer@x.gr','Εκπαιδευτής','trainer',null);
insert into employees(code,first,last,store,company,specialty,work_week,hire_date) values
 ('D1','Νίκος','Αλεξίου','Γλυφάδα','BEST GREEK GYMS IKE','Ρεσεψιόν',5,'2024-03-16');

create or replace function pg_temp.as_user(e text) returns void language plpgsql as $$
begin reset role; perform set_config('request.jwt.claims', json_build_object('email',e)::text, false); execute 'set role authenticated'; end $$;
create or replace function pg_temp.eq(a anyelement, b anyelement, label text) returns void language plpgsql as $$
begin if a is distinct from b then raise exception 'ΑΠΟΤΥΧΙΑ % : % != %', label, a, b; end if; raise notice 'OK %', label; end $$;
create or replace function pg_temp.expect_fail(q text, label text) returns void language plpgsql as $$
begin execute q; raise exception 'ΑΠΟΤΥΧΙΑ: έπρεπε να μπλοκαριστεί: %', label;
exception when others then if sqlerrm like 'ΑΠΟΤΥΧΙΑ%' then raise; end if; raise notice 'OK μπλοκαρίστηκε (%): %', label, sqlerrm; end $$;
create or replace function pg_temp.leave(s date, e date, n text) returns uuid language plpgsql as $$
declare v uuid;
begin
  v := (req_create(jsonb_build_object('category','leave','employee_code','D1','entry_mode','manager_record','leave_type','annual',
        'start_date',s,'end_date',e,'days_requested',n,'body','Παρακαλώ να εγκρίνετε την άδεια του εργαζομένου.'))->>'id')::uuid;
  perform req_submit(v, 1);
  return v;
end $$;
create or replace function pg_temp.approve_sql(v uuid) returns text language sql as $$
  select format($q$select req_decide(%L, 'approve', '{"message":"Το αίτημά σας για κανονική άδεια εγκρίθηκε."}', (select version from hr_requests where id = %L))$q$, v, v) $$;

select pg_temp.as_user('hr@x.gr'); select leave_apply_bases('D1');
select pg_temp.eq((select string_agg(r, ',' order by r) from unnest(array['owner','hr','accounting','manager','trainer']) r where role_has_perm(r, 'requests.decide')), 'hr,owner', 'προεπιλογή αμετάβλητη: ΓΔ και HR');

-- ═══ Λογιστήριο χωρίς το δικαίωμα: όχι ═══
select pg_temp.as_user('glyfada@x.gr'); select pg_temp.leave('2026-12-07', '2026-12-08', '2') as l1 \gset
reset role; update role_permissions set allowed = true where role = 'accounting' and perm = 'requests.view';   -- βλέπει αιτήματα
select pg_temp.as_user('acc@x.gr');
select pg_temp.expect_fail(pg_temp.approve_sql(:'l1'), 'λογιστήριο χωρίς «Έγκριση / απόρριψη»');

-- ═══ Η ΓΔ δίνει «Έγκριση / απόρριψη» στο λογιστήριο → εγκρίνει την άδεια ═══
select pg_temp.as_user('owner@x.gr');
select permissions_save('[{"role":"accounting","perm":"requests.decide","allowed":true}]', null, 'Έγκριση αδειών από το λογιστήριο');
select pg_temp.as_user('acc@x.gr');
select pg_temp.eq((whoami()->'perms') ? 'requests.decide', true, 'το λογιστήριο έχει το δικαίωμα');
select (req_decide(:'l1', 'approve', '{"message":"Το αίτημά σας για κανονική άδεια εγκρίθηκε."}', (select version from hr_requests where id = :'l1'))->>'status') as st \gset
select pg_temp.eq(:'st'::text, 'approved', 'λογιστήριο με το δικαίωμα: η άδεια εγκρίνεται');
reset role;
select pg_temp.eq((select decided_by || '|' || decided_role from hr_decisions where request_id = :'l1'), 'acc@x.gr|accounting', 'καταγράφεται ποιος αποφάσισε');
select pg_temp.eq((select count(*)::int from leave_days where request_id = :'l1' and status = 'active') || '|' || leave_charged('D1', 2026), '2|2.00', 'καταγραφή ημερών και χρέωση όπως πάντα');

-- ═══ Κανόνες μόνο της ΓΔ μένουν ═══
select pg_temp.as_user('acc@x.gr');
select pg_temp.expect_fail(pg_temp.approve_sql(:'l1'), 'αναθεώρηση απόφασης: μόνο ΓΔ');
select pg_temp.as_user('glyfada@x.gr'); select pg_temp.leave('2026-01-12', '2026-01-16', '5') as l2 \gset
select pg_temp.as_user('acc@x.gr');
select pg_temp.expect_fail(format($q$select req_decide(%L, 'approve', '{"message":"Εγκρίνεται με υπέρβαση αναλογίας.","overdraw_ok":true}', (select version from hr_requests where id = %L))$q$, :'l2', :'l2'), 'υπέρβαση υπολοίπου: μόνο ΓΔ');
select req_decide(:'l2', 'reject', '{"message":"Το αίτημα δεν μπορεί να εγκριθεί.","reason_code":"balance","reason_text":"Δεν επαρκεί το διαθέσιμο υπόλοιπο άδειας."}', (select version from hr_requests where id = :'l2')) is not null as rej \gset
reset role;
select pg_temp.eq((select status from hr_requests where id = :'l2'), 'rejected', 'απόρριψη με το ίδιο δικαίωμα');

-- ═══ Χωρίς το δικαίωμα: όχι (ακόμη και HR αν αφαιρεθεί) ═══
select pg_temp.as_user('glyfada@x.gr'); select pg_temp.leave('2026-12-09', '2026-12-09', '1') as l3 \gset
select pg_temp.as_user('trainer@x.gr'); select pg_temp.expect_fail(pg_temp.approve_sql(:'l3'), 'εκπαιδευτής');
select pg_temp.as_user('glyfada@x.gr'); select pg_temp.expect_fail(pg_temp.approve_sql(:'l3'), 'manager');
select pg_temp.as_user('owner@x.gr');
select permissions_save('[{"role":"hr","perm":"requests.decide","allowed":false},{"role":"accounting","perm":"requests.decide","allowed":false}]', null, 'Δοκιμή αφαίρεσης');
select pg_temp.as_user('hr@x.gr'); select pg_temp.expect_fail(pg_temp.approve_sql(:'l3'), 'HR μετά την αφαίρεση του δικαιώματος');
select pg_temp.as_user('acc@x.gr'); select pg_temp.expect_fail(pg_temp.approve_sql(:'l3'), 'λογιστήριο μετά την αφαίρεση');
select pg_temp.as_user('owner@x.gr');
select permissions_save('[{"role":"hr","perm":"requests.decide","allowed":true}]', null, 'Επαναφορά');
select pg_temp.as_user('hr@x.gr');
select pg_temp.eq((req_decide(:'l3', 'approve', '{"message":"Το αίτημά σας για κανονική άδεια εγκρίθηκε."}', (select version from hr_requests where id = :'l3'))->>'status'), 'approved', 'HR με το δικαίωμα: εγκρίνει όπως πριν');

reset role;
\echo ΟΛΑ ΤΑ TESTS ΠΕΡΑΣΑΝ
