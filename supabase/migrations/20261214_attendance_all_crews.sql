-- Attendance across crews: team leaders may check workers of any crew in and
-- out (Attendance → crew filter), like admins / managers already can.
--   * attendance rows are readable by every logged-in account
--   * app_attendance_roster(): every employee's id, name, crew and position
--     (no pay data) for the Attendance screen; the employees table itself stays
--     limited to the team leader's own crew
--   * the check-in guard no longer limits team leaders to their own crew; the
--     time rules (cutoffs, once per day, override accounts, unlock) are unchanged
-- Replaces the guard from 20261209_checkin_helper.sql.

create or replace function public.app_attendance_roster()
returns table (id text, name text, nickname text, crew_id text, "position" text, active boolean)
language plpgsql stable security definer set search_path = public
as $$
begin
  if (_app_request_account()).username is null then raise exception 'login required'; end if;
  return query
    select e.id::text, e.name::text, e.nickname::text, e.crew_id::text, e.position::text, e.active
      from employees e
     order by e.name;
end $$;
revoke all on function public.app_attendance_roster() from public;
grant execute on function public.app_attendance_roster() to anon, authenticated;

drop policy if exists attendance_read on public.attendance;
create policy attendance_read on public.attendance
  for select to anon, authenticated
  using ((public._app_request_account()).username is not null);

create or replace function public._attendance_checkin_guard()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  me app_accounts;
  old_am numeric;
  old_pm numeric;
  old_confirmed boolean := false;
  win record;
begin
  -- Only requests coming through the API as anon/authenticated are checked.
  if current_user not in ('anon', 'authenticated') then return new; end if;

  me := _app_request_account();
  if me.username is null then raise exception 'login required'; end if;

  if tg_op = 'INSERT' then
    -- An upsert that hits an existing row is checked by the UPDATE trigger.
    if exists (select 1 from attendance
               where employee_id = new.employee_id and date = new.date) then
      return new;
    end if;
    old_am := null;
    old_pm := null;
  else
    old_am := old.am_in;
    old_pm := old.pm_out;
    old_confirmed := old.confirmed;
  end if;

  -- (No crew limit: any team leader may check in workers of any crew.)

  select * into win from _attendance_times();

  if me.username not in ('admin', 'admin1', 'carloongos23@gmail.com', 'wallace.kim') then
    if old_am is not null and new.am_in is distinct from old_am then
      raise exception 'CHECKIN_DONE: % already checked in on %', new.employee_id, new.date;
    end if;
    if old_pm is not null and new.pm_out is distinct from old_pm then
      raise exception 'CHECKOUT_DONE: % already checked out on %', new.employee_id, new.date;
    end if;
    if new.am_in is distinct from old_am
       and now() >= ((new.date::date + win.check_in) at time zone 'Asia/Manila') then
      raise exception 'CHECKIN_CLOSED: AM IN for % on % closed at %; only Emmeline Hwang, Jaesun Hwang, Carlo or Wallace Kim can change it',
        new.employee_id, new.date, to_char(win.check_in, 'HH24:MI');
    end if;
    if new.pm_out is distinct from old_pm
       and now() >= ((new.date::date + win.check_out_close) at time zone 'Asia/Manila') then
      raise exception 'CHECKOUT_CLOSED: PM OUT for % on % closed at %; only Emmeline Hwang, Jaesun Hwang, Carlo or Wallace Kim can change it',
        new.employee_id, new.date, to_char(win.check_out_close, 'HH24:MI');
    end if;
  end if;

  if old_confirmed and not new.confirmed and me.role <> 'admin' then
    raise exception 'only an admin can unlock confirmed attendance';
  end if;
  return new;
end $$;
