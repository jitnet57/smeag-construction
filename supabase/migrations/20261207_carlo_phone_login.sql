-- Carlo Ongos (manager) logs in with the 4 digits 1432, like the admins and
-- team leaders. Only set if no other active account already uses 1432.
-- Requires 20261129_admin_phone_login.sql.
update public.app_accounts a set phone = '1432'
where a.username = 'carloongos23@gmail.com'
  and not exists (
    select 1 from public.app_accounts o
    where o.username <> a.username and o.active
      and public._app_phone_last4(o.phone) = '1432');
