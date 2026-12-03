-- Who confirmed a day's attendance, and when.
-- confirmed_by is sent by the app (display name); confirmed_at is stamped
-- here when a row becomes confirmed and cleared when it is unlocked.
-- Neither column is part of the lock check (_attendance_lock).
alter table public.attendance add column if not exists confirmed_by text;
alter table public.attendance add column if not exists confirmed_at timestamptz;

create or replace function public._attendance_confirm_stamp()
returns trigger language plpgsql as $$
begin
  if new.confirmed and (tg_op = 'INSERT' or not coalesce(old.confirmed, false)) then
    new.confirmed_at := now();
  elsif new.confirmed then
    -- already confirmed: keep the original stamp
    new.confirmed_at := old.confirmed_at;
    new.confirmed_by := coalesce(old.confirmed_by, new.confirmed_by);
  else
    new.confirmed_at := null;
    new.confirmed_by := null;
  end if;
  return new;
end $$;

drop trigger if exists attendance_confirm_stamp on public.attendance;
create trigger attendance_confirm_stamp
  before insert or update on public.attendance
  for each row execute function public._attendance_confirm_stamp();
