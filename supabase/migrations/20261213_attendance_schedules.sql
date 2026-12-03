-- Dated attendance schedules (Settings → Work schedule by start date).
-- config.data -> 'attendanceSchedules' is an array of
--   { "from": "2026-12-11", "checkIn": "07:00", "checkOut": "18:00",
--     "checkOutGraceMin": 15, ... }
-- The schedule in effect on a date is the one with the latest "from" on or
-- before it; before every "from" the plain 'attendanceTimes' applies.
--
-- The check-in guard only needs today's windows: a past date is closed at any
-- window time and a future date is open at any, so _attendance_times() picks
-- the schedule in effect today (Asia/Manila). The guard itself is unchanged.
-- Replaces _attendance_times() from 20261201_attendance_times.sql.

create or replace function public._attendance_times()
returns table (check_in time, check_out_close time)
language plpgsql stable security definer set search_path = public
as $$
declare
  cfg jsonb;
  a jsonb;
  today text := to_char(now() at time zone 'Asia/Manila', 'YYYY-MM-DD');
  ci text; co text; grace int;
begin
  select c.data::jsonb into cfg from config c where c.id = 1;
  a := cfg -> 'attendanceTimes';
  if jsonb_typeof(cfg -> 'attendanceSchedules') = 'array' then
    select e.v into a
      from jsonb_array_elements(cfg -> 'attendanceSchedules') as e(v)
     where e.v ->> 'from' ~ '^\d{4}-\d{2}-\d{2}$' and e.v ->> 'from' <= today
     order by e.v ->> 'from' desc
     limit 1;
    if a is null then a := cfg -> 'attendanceTimes'; end if;
  end if;
  ci := a ->> 'checkIn';
  co := a ->> 'checkOut';
  if ci is null or ci !~ '^([01]\d|2[0-3]):[0-5]\d$' then ci := '07:00'; end if;
  if co is null or co !~ '^([01]\d|2[0-3]):[0-5]\d$' then co := '17:00'; end if;
  begin
    grace := round((a ->> 'checkOutGraceMin')::numeric);
  exception when others then grace := null;
  end;
  if grace is null or grace < 0 then grace := 15; end if;
  check_in := ci::time;
  -- Capped at 23:59 so a large grace never wraps past midnight.
  check_out_close := time '00:00' + make_interval(mins => least(
    extract(hour from co::time)::int * 60 + extract(minute from co::time)::int + grace,
    23 * 60 + 59));
  return next;
end $$;
revoke all on function public._attendance_times() from public;
