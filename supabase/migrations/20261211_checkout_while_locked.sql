-- On a confirmed (locked) day a worker who has not checked out yet can still
-- check out once: pm_out may go from empty to a time. A saved check-out stays
-- locked, and so does every other field except the lunch times
-- (20261210_lunch_while_locked.sql).
create or replace function public._attendance_lock()
returns trigger language plpgsql as $$
begin
  if old.confirmed and new.confirmed
     and ((new.status, new.am_in, new.am_out, new.pm_in, new.ot_hours,
           new.night_hours, new.late_minutes, new.holiday, new.is_rest_day,
           new.ot_in, new.ot_out, new.night_in, new.night_out)
          is distinct from
          (old.status, old.am_in, old.am_out, old.pm_in, old.ot_hours,
           old.night_hours, old.late_minutes, old.holiday, old.is_rest_day,
           old.ot_in, old.ot_out, old.night_in, old.night_out)
          or (old.pm_out is not null and new.pm_out is distinct from old.pm_out))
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
