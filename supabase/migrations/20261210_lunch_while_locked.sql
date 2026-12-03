-- Lunch time in / out can still be recorded on a confirmed (locked) day:
-- break_in / break_out are left out of the lock check. Every other field
-- stays locked.
create or replace function public._attendance_lock()
returns trigger language plpgsql as $$
begin
  if old.confirmed and new.confirmed
     and (new.status, new.am_in, new.am_out, new.pm_in, new.pm_out, new.ot_hours,
          new.night_hours, new.late_minutes, new.holiday, new.is_rest_day,
          new.ot_in, new.ot_out, new.night_in, new.night_out)
         is distinct from
         (old.status, old.am_in, old.am_out, old.pm_in, old.pm_out, old.ot_hours,
          old.night_hours, old.late_minutes, old.holiday, old.is_rest_day,
          old.ot_in, old.ot_out, old.night_in, old.night_out)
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
