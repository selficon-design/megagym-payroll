-- ═══════════════════════════════════════════════════════════════════════════════════════════
-- MEGA GYM · «Εξαγωγή email» εργαζομένων σε CSV / PDF (23/12/2026)
--   Νέο δικαίωμα employees.export_emails: αρχικά ΜΟΝΟ η Γενική Διεύθυνση (owner, πεδίο «όλα τα καταστήματα»).
--   Κανένας άλλος ρόλος δεν το παίρνει αυτόματα· η ΓΔ μπορεί αργότερα να το δώσει από «Ρόλοι & Δικαιώματα»
--   (τότε ισχύει και το πεδίο καταστημάτων του ρόλου).
--   Τα στοιχεία δίνονται μόνο από τις συναρτήσεις παρακάτω, που ελέγχουν δικαίωμα και πεδίο στον server
--   και καταγράφουν κάθε λήψη (χρήστης, χρόνος, μορφή, φίλτρα, πλήθος) στο «Ιστορικό ενεργειών».
-- ΜΗ ΚΑΤΑΣΤΡΟΦΙΚΗ: μόνο προσθήκες. Δεν αλλάζει κανένα στοιχείο εργαζομένου, κανένα υπάρχον δικαίωμα
-- και κανένας υπάρχων περιορισμός PDF. Δεν στέλνεται κανένα email.
-- ═══════════════════════════════════════════════════════════════════════════════════════════

insert into public.permissions(code, module, label, description, fixed_roles, sort)
values ('employees.export_emails', 'Προσωπικό', 'Εξαγωγή email εργαζομένων (CSV / PDF)',
        'Λήψη λίστας email εργαζομένων· καταγράφεται στο ιστορικό. Αρχικά μόνο η Γενική Διεύθυνση.', null, 22)
on conflict (code) do nothing;

insert into public.role_permissions(role, perm, allowed)
select r, 'employees.export_emails', r = 'owner' from unnest(array['owner','hr','accounting','manager','trainer']) r
on conflict (role, perm) do nothing;

-- Κατάσταση για την εξαγωγή: «Ανενεργός / Αποχωρήσας» = κατάσταση Ανενεργός ή παρελθούσα ημερομηνία αποχώρησης
create or replace function public.emp_export_is_active(p_status text, p_leave date) returns boolean
language sql stable set search_path = public as $$
  select p_status = 'Ενεργός' and (p_leave is null or p_leave >= (now() at time zone 'Europe/Athens')::date)
$$;

-- Έλεγχος δικαιώματος και φίλτρων (κοινός για προεπισκόπηση και λήψη)
create or replace function public.emp_export_check(p_status text, p_store text) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_perm('employees.export_emails');
  if coalesce(p_status, '') not in ('active', 'inactive', 'all') then raise exception 'Μη έγκυρο φίλτρο κατάστασης.'; end if;
  if p_store is not null then
    if not exists (select 1 from public.stores s where s.name = p_store) then raise exception 'Το κατάστημα δεν βρέθηκε.'; end if;
    if not public.can_see_store(p_store) then raise exception 'Δεν έχετε πρόσβαση σε αυτό το κατάστημα.'; end if;
  end if;
end $$;

-- Όλοι οι εργαζόμενοι των φίλτρων (μία γραμμή ανά εργαζόμενο: ο κωδικός είναι μοναδικός)
create or replace function public.emp_export_rows(p_status text, p_store text)
returns table(code text, first text, last text, email text, store text, active boolean)
language sql stable security definer set search_path = public as $$
  select e.code, e.first, e.last, nullif(trim(e.email), ''), e.store, public.emp_export_is_active(e.status, e.leave_date)
    from public.employees e
   where (p_store is null or e.store = p_store)
     and public.can_see_store(e.store)
     and case p_status when 'active' then public.emp_export_is_active(e.status, e.leave_date)
                       when 'inactive' then not public.emp_export_is_active(e.status, e.leave_date)
                       else true end
$$;
revoke execute on function public.emp_export_rows(text, text) from public, anon, authenticated;
revoke execute on function public.emp_export_check(text, text) from public, anon, authenticated;
revoke execute on function public.emp_export_is_active(text, date) from public, anon;

-- Προεπισκόπηση: πόσοι περιλαμβάνονται και πόσοι δεν έχουν email (δεν δίνει διευθύνσεις, δεν καταγράφεται)
create or replace function public.emp_email_export_preview(p_status text, p_store text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  perform public.emp_export_check(p_status, p_store);
  select jsonb_build_object('total', count(*), 'included', count(*) filter (where r.email is not null),
                            'missing', count(*) filter (where r.email is null))
    into v from public.emp_export_rows(p_status, p_store) r;
  return v;
end $$;

-- Λήψη: όλες οι γραμμές των φίλτρων με email (όχι μόνο μία σελίδα) + καταγραφή στο ιστορικό
create or replace function public.emp_email_export(p_status text, p_store text, p_format text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_rows jsonb; v_inc int; v_miss int; v_at timestamptz := now();
begin
  perform public.emp_export_check(p_status, p_store);
  if coalesce(p_format, '') not in ('csv', 'pdf') then raise exception 'Μη έγκυρη μορφή αρχείου.'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('code', r.code, 'name', r.last || ' ' || r.first, 'email', r.email, 'store', r.store,
                                               'status', case when r.active then 'Ενεργός' else 'Ανενεργός / Αποχωρήσας' end)
                            order by r.store, r.last, r.first, r.code) filter (where r.email is not null), '[]'),
         count(*) filter (where r.email is not null), count(*) filter (where r.email is null)
    into v_rows, v_inc, v_miss
    from public.emp_export_rows(p_status, p_store) r;
  insert into public.audit_log(at, actor, action, entity, entity_id, details)
  values (v_at, public.current_email(), 'email_export', 'employees', p_format,
          jsonb_build_object('format', p_format, 'role', public.my_role(),
                             'filters', jsonb_build_object('status', p_status, 'store', p_store),
                             'count', v_inc, 'missing', v_miss));
  return jsonb_build_object('exported_at', v_at, 'actor', public.current_email(), 'format', p_format,
                            'filters', jsonb_build_object('status', p_status, 'store', p_store),
                            'included', v_inc, 'missing', v_miss, 'rows', v_rows);
end $$;

revoke execute on function public.emp_email_export_preview(text, text), public.emp_email_export(text, text, text) from public, anon;
grant execute on function public.emp_email_export_preview(text, text), public.emp_email_export(text, text, text) to authenticated;
