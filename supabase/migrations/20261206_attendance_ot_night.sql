-- Overtime and night shift camera checks on the attendance row, as 24h
-- decimal hours like am_in:
--   ot_in / ot_out        "Overtime in / out"   (buttons from 17:00 / 18:00)
--   night_in / night_out  "Night shift in / out" (buttons from 18:00 / 20:00)
-- Confirmed rows lock these times too.
-- Requires 20261130_attendance_break.sql.

alter table public.attendance
  add column if not exists ot_in numeric,
  add column if not exists ot_out numeric,
  add column if not exists night_in numeric,
  add column if not exists night_out numeric;

create or replace function public._attendance_lock()
returns trigger language plpgsql as $$
begin
  if old.confirmed and new.confirmed
     and (new.status, new.am_in, new.am_out, new.pm_in, new.pm_out, new.ot_hours,
          new.night_hours, new.late_minutes, new.holiday, new.is_rest_day,
          new.break_in, new.break_out, new.ot_in, new.ot_out, new.night_in, new.night_out)
         is distinct from
         (old.status, old.am_in, old.am_out, old.pm_in, old.pm_out, old.ot_hours,
          old.night_hours, old.late_minutes, old.holiday, old.is_rest_day,
          old.break_in, old.break_out, old.ot_in, old.ot_out, old.night_in, old.night_out)
  then
    raise exception 'attendance % % is confirmed and locked', old.employee_id, old.date;
  end if;
  if old.confirmed and not new.confirmed
     and (new.status, new.am_in, new.am_out, new.pm_in, new.pm_out, new.ot_hours,
          new.night_hours, new.late_minutes, new.holiday, new.is_rest_day,
          new.break_in, new.break_out, new.ot_in, new.ot_out, new.night_in, new.night_out)
         is distinct from
         (old.status, old.am_in, old.am_out, old.pm_in, old.pm_out, old.ot_hours,
          old.night_hours, old.late_minutes, old.holiday, old.is_rest_day,
          old.break_in, old.break_out, old.ot_in, old.ot_out, old.night_in, old.night_out)
  then
    raise exception 'unlock attendance % % before editing it', old.employee_id, old.date;
  end if;
  return new;
end $$;
