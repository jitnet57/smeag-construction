-- GPS unlock for a day.
--   Carlo Ongos (and Emmeline / Jaesun / Wallace) can turn the GPS check off
--   for today from the Attendance screen ("🔓 Unlock GPS for today"): a phone
--   whose location is off or blocked can then still press the attendance
--   buttons, and the database stops checking check-in / check-out GPS on that
--   date. It locks again by itself the next day, or with "Lock GPS again".
--   Stored as config.data->'gpsUnlock' = {"date": "YYYY-MM-DD", "by": "<name>"}.
-- Requires 20261221_attendance_gps.sql.

create or replace function public.app_set_gps_unlock(p_unlock boolean)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  me app_accounts := _app_request_account();
  today text := to_char(now() at time zone 'Asia/Manila', 'YYYY-MM-DD');
  v jsonb;
begin
  if me.username is null or me.username not in ('admin', 'admin1', 'carloongos23@gmail.com', 'wallace.kim') then
    raise exception 'NOT_ALLOWED: only Carlo / Emmeline / Jaesun / Wallace can unlock GPS';
  end if;
  v := case when p_unlock then jsonb_build_object('date', today, 'by', coalesce(me.display_name, me.username)) end;
  insert into config(id, data) values (1, '{}'::jsonb) on conflict (id) do nothing;
  update config
     set data = case when v is null then data - 'gpsUnlock' else jsonb_set(data, '{gpsUnlock}', v) end
   where id = 1;
  return v;
end $$;
revoke all on function public.app_set_gps_unlock(boolean) from public;
grant execute on function public.app_set_gps_unlock(boolean) to anon, authenticated;

-- The GPS guard skips a day that is unlocked.
create or replace function public._attendance_gps_guard()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  me app_accounts;
  site jsonb;
  new_in boolean;
  new_out boolean;
  d double precision;
begin
  if current_user not in ('anon', 'authenticated') then return new; end if;

  if tg_op = 'INSERT' and exists (
    select 1 from attendance a where a.employee_id = new.employee_id and a.date = new.date
  ) then
    return new;
  end if;

  new_in  := new.am_in is not null and (tg_op = 'INSERT' or old.am_in is null);
  new_out := new.pm_out is not null and (tg_op = 'INSERT' or old.pm_out is null);
  if not new_in and not new_out then return new; end if;

  me := _app_request_account();
  if me.username in ('admin', 'admin1', 'carloongos23@gmail.com', 'wallace.kim') then
    return new;
  end if;

  -- GPS unlocked for this date (Attendance → 🔓 Unlock GPS for today).
  if exists (select 1 from config where id = 1
              and data->'gpsUnlock'->>'date' = to_char(new.date::date, 'YYYY-MM-DD')) then
    return new;
  end if;

  select data->'siteLocation' into site from config where id = 1;
  if site is not null and (site->>'lat') is null then site := null; end if;

  if new_in then
    if new.checkin_lat is null or new.checkin_lng is null then
      raise exception 'GPS_REQUIRED: % check-in on % has no GPS', new.employee_id, new.date;
    end if;
    if site is not null then
      d := _distance_m((site->>'lat')::float8, (site->>'lng')::float8, new.checkin_lat, new.checkin_lng);
      new.checkin_dist_m := round(d);
      if d > coalesce((site->>'radiusM')::float8, 50) then
        raise exception 'GPS_TOO_FAR: % check-in on % is % m from the site', new.employee_id, new.date, round(d);
      end if;
    end if;
  end if;

  if new_out then
    if new.checkout_lat is null or new.checkout_lng is null then
      raise exception 'GPS_REQUIRED: % check-out on % has no GPS', new.employee_id, new.date;
    end if;
    if site is not null then
      d := _distance_m((site->>'lat')::float8, (site->>'lng')::float8, new.checkout_lat, new.checkout_lng);
      new.checkout_dist_m := round(d);
      if d > coalesce((site->>'radiusM')::float8, 50) then
        raise exception 'GPS_TOO_FAR: % check-out on % is % m from the site', new.employee_id, new.date, round(d);
      end if;
    end if;
  end if;
  return new;
end $$;
