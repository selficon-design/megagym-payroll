-- ═══════════════════════════════════════════════════════════════════════════════════════════
-- MEGA GYM · Λίστα «Ενεργοί χωρίς email» (23/12/2026): εξαγωγή σε CSV / PDF με το ΙΔΙΟ δικαίωμα
-- της «Εξαγωγής email» (employees.export_emails, αρχικά μόνο η ΓΔ) και το πεδίο καταστημάτων του ρόλου.
--   Ενεργός = κατάσταση «Ενεργός» χωρίς παρελθούσα ημερομηνία αποχώρησης (όπως στην εξαγωγή email).
--   Χωρίς email = κενό ή μόνο κενά διαστήματα.
--   Κάθε λήψη καταγράφεται στο «Ιστορικό ενεργειών». Η προβολή της λίστας στην οθόνη χρησιμοποιεί τα στοιχεία
--   εργαζομένων που ο χρήστης ήδη βλέπει· η «Συμπλήρωση email» την υπάρχουσα επεξεργασία (employees.edit).
-- ΜΗ ΚΑΤΑΣΤΡΟΦΙΚΗ: μόνο νέα συνάρτηση. Καμία αλλαγή κατάστασης ή email.
-- ═══════════════════════════════════════════════════════════════════════════════════════════

create or replace function public.emp_missing_email_export(p_store text, p_format text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_rows jsonb; v_n int; v_at timestamptz := now();
begin
  perform public.emp_export_check('active', p_store);
  if coalesce(p_format, '') not in ('csv', 'pdf') then raise exception 'Μη έγκυρη μορφή αρχείου.'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('code', e.code, 'name', e.last || ' ' || e.first, 'store', e.store, 'specialty', e.specialty)
                            order by e.store, e.last, e.first, e.code), '[]'), count(*)
    into v_rows, v_n
    from public.employees e
   where (p_store is null or e.store = p_store)
     and public.can_see_store(e.store)
     and public.emp_export_is_active(e.status, e.leave_date)
     and nullif(trim(coalesce(e.email, '')), '') is null;
  insert into public.audit_log(at, actor, action, entity, entity_id, details)
  values (v_at, public.current_email(), 'missing_email_export', 'employees', p_format,
          jsonb_build_object('format', p_format, 'role', public.my_role(),
                             'filters', jsonb_build_object('status', 'active_without_email', 'store', p_store), 'count', v_n));
  return jsonb_build_object('exported_at', v_at, 'actor', public.current_email(), 'format', p_format,
                            'filters', jsonb_build_object('store', p_store), 'count', v_n, 'rows', v_rows);
end $$;

revoke execute on function public.emp_missing_email_export(text, text) from public, anon;
grant execute on function public.emp_missing_email_export(text, text) to authenticated;
