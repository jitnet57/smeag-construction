-- Attendance is never locked any more.
--   * no time cutoffs: check-in / check-out (and lunch, OT, night shift) can be
--     recorded at any time of day, by anyone logged in
--   * "confirmed" no longer locks a row: the lock trigger is dropped, rows can
--     never become confirmed again, and every row confirmed so far is unlocked
--   * kept: login required, and one check-in / one check-out per worker per day
--     (a second tap does not overwrite the first; Emmeline, Jaesun, Carlo and
--     Wallace can still correct a saved time)
-- Replaces the guard from 20261214_attendance_all_crews.sql and the lock from
-- 20261211_checkout_while_locked.sql.

drop trigger if exists attendance_lock on public.attendance;

create or replace function public._attendance_checkin_guard()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  me app_accounts;
  old_am numeric;
  old_pm numeric;
begin
  if current_user not in ('anon', 'authenticated') then return new; end if;

  me := _app_request_account();
  if me.username is null then raise exception 'login required'; end if;

  -- A new row has nothing to protect (an upsert that hits an existing row is
  -- checked by the UPDATE trigger).
  if tg_op = 'INSERT' then return new; end if;

  old_am := old.am_in;
  old_pm := old.pm_out;
  if me.username not in ('admin', 'admin1', 'carloongos23@gmail.com', 'wallace.kim') then
    if old_am is not null and new.am_in is distinct from old_am then
      raise exception 'CHECKIN_DONE: % already checked in on %', new.employee_id, new.date;
    end if;
    if old_pm is not null and new.pm_out is distinct from old_pm then
      raise exception 'CHECKOUT_DONE: % already checked out on %', new.employee_id, new.date;
    end if;
  end if;
  return new;
end $$;

-- A row can no longer be confirmed (= locked).
create or replace function public._attendance_confirm_stamp()
returns trigger language plpgsql as $$
begin
  new.confirmed := false;
  new.confirmed_at := null;
  new.confirmed_by := null;
  return new;
end $$;

-- Unlock everything confirmed so far (data is kept).
update public.attendance set confirmed = false where confirmed;
