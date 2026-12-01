-- Check-in Helper ('checkin.helper'): helps workers check in, like a team
-- leader (e.g. Bruno), but for every crew. Logs in with the 4 digits 4321.
-- Role team_leader with no crew: team-leader screens and check-in time rules
-- (no changes after the cutoffs), crew limit lifted.
-- Keep in sync with ALL_CREW_USERS in apps/web/src/auth.tsx.
-- Note: re-saving this account in the Accounts screen asks for a crew and
-- would limit it to that crew again.
-- Requires 20261128_team_leader_crew_rls.sql and 20261208_wallace_time_override.sql.

-- Accounts that see and check in every crew despite role team_leader.
create or replace function public._app_all_crew_users()
returns text[] language sql immutable as $$
  select array['checkin.helper']
$$;

do $$
begin
  if (select count(*) from public.app_accounts
      where active and username <> 'checkin.helper' and public._app_phone_last4(phone) = '4321') > 0 then
    raise exception '4321 is already used by another active account';
  end if;
end $$;

-- The account. Its password is random: it logs in with phone digits only.
insert into public.app_accounts(username, display_name, role, crew_id, password_hash, phone)
values ('checkin.helper', 'Check-in Helper', 'team_leader', null,
        extensions.crypt(extensions.gen_random_uuid()::text, extensions.gen_salt('bf')), '4321')
on conflict (username) do update
  set role = 'team_leader', crew_id = null, active = true, phone = '4321';

-- Crew scope: '' (no limit) for the helper.
create or replace function public._app_sees_employee(p_employee_id text)
returns boolean language plpgsql stable security definer set search_path = public
as $$
declare me app_accounts;
begin
  me := _app_request_account();
  if me.username is null then return false; end if;
  if me.role <> 'team_leader' or me.username = any(_app_all_crew_users()) then return true; end if;
  return exists (
    select 1 from employees e
    where e.id = p_employee_id
      and upper(e.crew_id) = upper(coalesce(me.crew_id, '')));
end $$;

create or replace function public._app_request_crew_scope()
returns text language sql stable security definer set search_path = public
as $$
  select case
    when a.username is null then null
    when a.role = 'team_leader' and not (a.username = any(public._app_all_crew_users()))
      then upper(coalesce(a.crew_id, ''))
    else '' end
  from (select (public._app_request_account()).*) a
$$;

-- Check-in guard: same as 20261208_wallace_time_override.sql, except the
-- team-leader crew check skips the helper.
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

  if me.role = 'team_leader' and not (me.username = any(_app_all_crew_users())) and not exists (
       select 1 from employees where id = new.employee_id and crew_id = me.crew_id) then
    raise exception 'team leader % can only edit crew %', me.username, me.crew_id;
  end if;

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
