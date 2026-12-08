-- Trash bin: deleted records can be restored.
--   * a BEFORE DELETE trigger on the user-facing tables copies the row (and the
--     child rows that go with it) into trash_bin before it is removed
--       employees         → attendance, employee_deductions, employee_skills,
--                           payroll_overrides, pay_daily_entries,
--                           task_assignments, attendance_photos
--       tasks             → task_assignments, linked material_requests (ids)
--       material_stock    → material_stock_moves
--       material_requests, room_photos, holidays → the row only
--   * deleting an employee now also removes their attendance and deductions
--     inside the trigger, so the app needs only one DELETE (works offline too)
--   * app_trash_list / app_trash_restore / app_trash_purge (admin, manager)
--   * items older than 30 days are removed when the list is opened
-- Room photo files stay in storage while the photo is in the trash; the app
-- removes the file when the item is purged.

create table if not exists public.trash_bin (
  id          bigserial primary key,
  table_name  text not null,
  label       text not null default '',
  data        jsonb not null,           -- { row: {...}, children: { table: [rows] } }
  deleted_by  text,
  deleted_at  timestamptz not null default now()
);
create index if not exists trash_bin_deleted_at on public.trash_bin (deleted_at desc);
alter table public.trash_bin enable row level security;
-- No policies: the API reaches the table only through the functions below.

create or replace function public._trash_rows(p_sql text, p_key text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare r jsonb;
begin
  execute format('select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from (%s) t', p_sql)
    into r using p_key;
  return r;
end $$;
revoke all on function public._trash_rows(text, text) from public, anon, authenticated;

create or replace function public._trash_capture()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  me app_accounts;
  kids jsonb := '{}'::jsonb;
  lbl text := '';
begin
  me := _app_request_account();

  if tg_table_name = 'employees' then
    lbl := old.name;
    kids := jsonb_build_object(
      'attendance',          _trash_rows('select * from attendance where employee_id = $1', old.id),
      'employee_deductions', _trash_rows('select * from employee_deductions where employee_id = $1', old.id),
      'employee_skills',     _trash_rows('select * from employee_skills where employee_id = $1', old.id),
      'payroll_overrides',   _trash_rows('select * from payroll_overrides where employee_id = $1', old.id),
      'pay_daily_entries',   _trash_rows('select * from pay_daily_entries where employee_id = $1', old.id),
      'task_assignments',    _trash_rows('select * from task_assignments where employee_id = $1', old.id),
      'attendance_photos',   _trash_rows('select * from attendance_photos where employee_id = $1', old.id));
    -- These two do not cascade; remove them so the employee delete succeeds.
    delete from attendance where employee_id = old.id;
    delete from employee_deductions where employee_id = old.id;
  elsif tg_table_name = 'tasks' then
    lbl := concat_ws(' · ', old.name, old.work_date::text);
    kids := jsonb_build_object(
      'task_assignments',  _trash_rows('select * from task_assignments where task_id::text = $1', old.id::text),
      'material_requests', _trash_rows('select id from material_requests where task_id::text = $1', old.id::text));
  elsif tg_table_name = 'material_stock' then
    lbl := old.name;
    kids := jsonb_build_object(
      'material_stock_moves', _trash_rows('select * from material_stock_moves where stock_id::text = $1', old.id::text));
  elsif tg_table_name = 'material_requests' then
    lbl := concat_ws(' · ', nullif(old.request_no, ''), nullif(old.requester, ''), old.request_date::text);
  elsif tg_table_name = 'room_photos' then
    lbl := format('%sF · %s', old.floor, old.room);
  elsif tg_table_name = 'holidays' then
    lbl := concat_ws(' · ', old.date::text, nullif(old.name, ''));
  end if;

  insert into trash_bin (table_name, label, data, deleted_by)
  values (tg_table_name, coalesce(lbl, ''),
          jsonb_build_object('row', to_jsonb(old), 'children', kids),
          coalesce(me.display_name, me.username, current_user::text));
  return old;
end $$;
revoke all on function public._trash_capture() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['employees','tasks','material_stock','material_requests','room_photos','holidays'] loop
    execute format('drop trigger if exists trash_capture on public.%I', t);
    execute format('create trigger trash_capture before delete on public.%I
                    for each row execute function public._trash_capture()', t);
  end loop;
end $$;

-- Who may use the trash bin.
create or replace function public._trash_check()
returns void language plpgsql stable security definer set search_path = public
as $$
begin
  if current_user in ('anon', 'authenticated')
     and coalesce(_app_request_role(), '') not in ('admin', 'manager') then
    raise exception 'TRASH_FORBIDDEN: only admins and managers can use the trash bin';
  end if;
end $$;
revoke all on function public._trash_check() from public, anon, authenticated;

create or replace function public.app_trash_list()
returns table (id bigint, table_name text, label text, deleted_by text,
               deleted_at timestamptz, child_count int, photo_path text)
language plpgsql security definer set search_path = public
as $$
begin
  perform _trash_check();
  delete from trash_bin t where t.deleted_at < now() - interval '30 days';
  return query
    select t.id, t.table_name, t.label, t.deleted_by, t.deleted_at,
           coalesce((select sum(jsonb_array_length(v))::int
                       from jsonb_each(t.data->'children') c(k, v)
                      where jsonb_typeof(v) = 'array' and k <> 'material_requests'), 0),
           case when t.table_name = 'room_photos' then t.data->'row'->>'path' end
      from trash_bin t
     order by t.deleted_at desc
     limit 500;
end $$;
revoke all on function public.app_trash_list() from public;
grant execute on function public.app_trash_list() to anon, authenticated;

create or replace function public.app_trash_restore(p_id bigint)
returns text language plpgsql security definer set search_path = public
as $$
declare
  item trash_bin;
  r jsonb;
  k text;
  ord text[] := array['attendance','employee_deductions','employee_skills','payroll_overrides',
                      'pay_daily_entries','task_assignments','attendance_photos',
                      'material_stock_moves'];
begin
  perform _trash_check();
  select * into item from trash_bin where id = p_id for update;
  if not found then raise exception 'TRASH_NOT_FOUND'; end if;
  r := item.data->'row';

  -- Main row: refuse when a row with the same key exists again.
  begin
    execute format('insert into public.%I select * from jsonb_populate_record(null::public.%I, $1)',
                   item.table_name, item.table_name) using r;
  exception when unique_violation then
    raise exception 'TRASH_EXISTS: % already exists', item.label;
  end;

  -- Child rows (skip any that came back in the meantime or whose parent,
  -- e.g. a pay period or task, no longer exists).
  foreach k in array ord loop
    if item.data->'children' ? k then
      for r in select * from jsonb_array_elements(item.data->'children'->k) loop
        begin
          execute format('insert into public.%I select * from jsonb_populate_record(null::public.%I, $1) on conflict do nothing',
                         k, k) using r;
        exception when foreign_key_violation then null;
        end;
      end loop;
    end if;
  end loop;

  -- A restored task gets its material requests linked again.
  if item.table_name = 'tasks' and item.data->'children' ? 'material_requests' then
    update material_requests m set task_id = (item.data->'row'->>'id')::uuid
     where m.task_id is null
       and m.id::text in (select e->>'id' from jsonb_array_elements(item.data->'children'->'material_requests') e);
  end if;

  delete from trash_bin where id = p_id;
  return item.table_name;
end $$;
revoke all on function public.app_trash_restore(bigint) from public;
grant execute on function public.app_trash_restore(bigint) to anon, authenticated;

-- Permanently remove an item (p_id null = empty the whole bin). Returns the
-- storage paths of room photos so the app can delete the files.
create or replace function public.app_trash_purge(p_id bigint default null)
returns setof text language plpgsql security definer set search_path = public
as $$
begin
  perform _trash_check();
  return query
    delete from trash_bin t
     where p_id is null or t.id = p_id
    returning case when t.table_name = 'room_photos' then t.data->'row'->>'path' end;
end $$;
revoke all on function public.app_trash_purge(bigint) from public;
grant execute on function public.app_trash_purge(bigint) to anon, authenticated;
