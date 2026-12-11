-- When Carlo Ongos changes a time or an amount, Emmeline Hwang ('admin') and
-- Jaesun Hwang ('admin1') get an in-app message (Messages screen, unread
-- badge) listing every change: who / what / old → new.
--   attendance         AM IN / LUNCH / PM OUT / OT / night times, OT hours,
--                      night hours, late minutes, status — only adjustments:
--                      an existing value changed or cleared, a value entered
--                      for an earlier day, or AM IN / PM OUT entered after the
--                      cutoff (an ordinary same-day check-in is not reported)
--   employees          daily rate, incentive rate, canteen debt, adjustment,
--                      adjustment deduction, SSS / Pag-IBIG / PhilHealth,
--                      SSS / Pag-IBIG salary and calamity loans
--   pay_daily_entries  OT hours, canteen charge (OT · Canteen screen)
-- Changes made close together are gathered into one message: a line is added
-- to Carlo's last notice while it is under 30 minutes old and nobody has read
-- it yet; otherwise a new notice is sent.
-- Requires 20261205_app_messages.sql.

alter table public.app_messages add column if not exists auto_kind text;

create or replace function public._fmt_time(v numeric)
returns text language sql immutable as $$
  select case when v is null then '—'
    else lpad(floor(v)::int::text, 2, '0') || ':' ||
         lpad(round((v - floor(v)) * 60)::int::text, 2, '0') end
$$;

create or replace function public._fmt_num(v numeric)
returns text language sql immutable as $$
  select case when v is null then '—' else trim(to_char(v, 'FM999,999,990.##')) end
$$;

-- Add one line to the current Carlo notice (or start a new one).
create or replace function public._carlo_notice(p_line text)
returns void language plpgsql security definer set search_path = public
as $$
declare
  me app_accounts := _app_request_account();
  m app_messages;
  stamp text := to_char(now() at time zone 'Asia/Manila', 'MM-DD HH24:MI');
begin
  if me.username is distinct from 'carloongos23@gmail.com' then return; end if;

  select * into m from app_messages
   where sender = me.username and auto_kind = 'carlo_change'
     and created_at > now() - interval '30 minutes'
     and not exists (select 1 from app_message_recipients r
                     where r.message_id = app_messages.id and r.read_at is not null)
   order by created_at desc limit 1;

  if m.id is not null and length(m.body) + length(p_line) < 3900 then
    update app_messages set body = body || E'\n• ' || stamp || '  ' || p_line
     where id = m.id;
  else
    insert into app_messages(sender, sender_name, body, auto_kind)
    values (me.username, me.display_name,
            '[Auto] Changes by Carlo Ongos' || E'\n• ' || stamp || '  ' || p_line,
            'carlo_change')
    returning * into m;
    insert into app_message_recipients(message_id, username, recipient_name)
    select m.id, a.username, a.display_name from app_accounts a
     where a.username in ('admin', 'admin1');
  end if;
end $$;
revoke all on function public._carlo_notice(text) from public, anon, authenticated;

create or replace function public._carlo_change_capture()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  me app_accounts;
  who text;
  parts text[] := '{}';
  o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end;
  n jsonb := to_jsonb(new);
  f record;
  win record;
begin
  if current_user not in ('anon', 'authenticated') then return new; end if;
  me := _app_request_account();
  if me.username is distinct from 'carloongos23@gmail.com' then return new; end if;

  if tg_table_name = 'attendance' then
    select * into win from _attendance_times();
    for f in select * from (values
        ('am_in', 'AM IN', 't'), ('break_in', 'LUNCH OUT', 't'), ('break_out', 'LUNCH IN', 't'),
        ('am_out', 'AM OUT', 't'), ('pm_in', 'PM IN', 't'), ('pm_out', 'PM OUT', 't'),
        ('ot_in', 'OT IN', 't'), ('ot_out', 'OT OUT', 't'),
        ('night_in', 'NIGHT IN', 't'), ('night_out', 'NIGHT OUT', 't'),
        ('ot_hours', 'OT hrs', 'n'), ('night_hours', 'Night hrs', 'n'),
        ('late_minutes', 'Late min', 'n'), ('status', 'Status', 's')) v(col, label, kind)
    loop
      if (o -> f.col) is distinct from (n -> f.col)
         and not (tg_op = 'INSERT' and jsonb_typeof(n -> f.col) = 'null')
         and (
           -- an existing value was changed or cleared
           coalesce(jsonb_typeof(o -> f.col), 'null') <> 'null'
           -- or entered for an earlier day
           or new.date::date < (now() at time zone 'Asia/Manila')::date
           -- or AM IN / PM OUT entered after the cutoff
           or (f.col = 'am_in' and now() >= ((new.date::date + win.check_in) at time zone 'Asia/Manila'))
           or (f.col = 'pm_out' and now() >= ((new.date::date + win.check_out_close) at time zone 'Asia/Manila'))
         ) then
        parts := parts || (f.label || ' ' ||
          case f.kind
            when 't' then _fmt_time((o ->> f.col)::numeric) || ' → ' || _fmt_time((n ->> f.col)::numeric)
            when 'n' then _fmt_num((o ->> f.col)::numeric) || ' → ' || _fmt_num((n ->> f.col)::numeric)
            else coalesce(o ->> f.col, '—') || ' → ' || coalesce(n ->> f.col, '—') end);
      end if;
    end loop;
    select name into who from employees where id = new.employee_id;
    if array_length(parts, 1) > 0 then
      perform _carlo_notice(format('Time · %s · %s: %s',
        coalesce(who, new.employee_id), new.date, array_to_string(parts, ', ')));
    end if;

  elsif tg_table_name = 'employees' then
    if tg_op <> 'UPDATE' then return new; end if;
    for f in select * from (values
        ('rate_per_day', 'Daily rate'), ('incentive_daily_rate', 'Incentive rate'),
        ('canteen_debt', 'Canteen debt'), ('adjustment', 'Adjustment'),
        ('adjustment_deduction', 'Adj. deduction'), ('sss_deduction', 'SSS'),
        ('pagibig_deduction', 'Pag-IBIG'), ('philhealth_deduction', 'PhilHealth'),
        ('sss_salary_loan', 'SSS loan'), ('sss_calamity_loan', 'SSS calamity loan'),
        ('pagibig_salary_loan', 'Pag-IBIG loan'), ('pagibig_calamity_loan', 'Pag-IBIG calamity loan')) v(col, label)
    loop
      if (o -> f.col) is distinct from (n -> f.col) then
        parts := parts || (f.label || ' ' || _fmt_num((o ->> f.col)::numeric)
                           || ' → ' || _fmt_num((n ->> f.col)::numeric));
      end if;
    end loop;
    if array_length(parts, 1) > 0 then
      perform _carlo_notice(format('Amount · %s: %s', new.name, array_to_string(parts, ', ')));
    end if;

  elsif tg_table_name = 'pay_daily_entries' then
    for f in select * from (values ('ot_hours', 'OT hrs'), ('canteen', 'Canteen')) v(col, label) loop
      -- a new entry with an empty / zero value is not a change
      if coalesce((o ->> f.col)::numeric, 0) is distinct from coalesce((n ->> f.col)::numeric, 0) then
        parts := parts || (f.label || ' ' || _fmt_num((o ->> f.col)::numeric)
                           || ' → ' || _fmt_num((n ->> f.col)::numeric));
      end if;
    end loop;
    select name into who from employees where id = new.employee_id;
    if array_length(parts, 1) > 0 then
      perform _carlo_notice(format('Amount · %s · %s: %s',
        coalesce(who, new.employee_id), new.date, array_to_string(parts, ', ')));
    end if;
  end if;
  return new;
end $$;
revoke all on function public._carlo_change_capture() from public, anon, authenticated;

-- AFTER triggers: only changes that were actually saved are reported. An
-- upsert that hits an existing row fires the UPDATE trigger (with old values).
do $$
declare t text;
begin
  foreach t in array array['attendance', 'employees', 'pay_daily_entries'] loop
    execute format('drop trigger if exists carlo_change_notice on public.%I', t);
    execute format('create trigger carlo_change_notice after insert or update on public.%I
                    for each row execute function public._carlo_change_capture()', t);
  end loop;
end $$;

-- Deleted OT · Canteen entries are reported too.
create or replace function public._carlo_change_delete()
returns trigger language plpgsql security definer set search_path = public
as $$
declare who text;
begin
  if current_user not in ('anon', 'authenticated') then return old; end if;
  if (_app_request_account()).username is distinct from 'carloongos23@gmail.com' then return old; end if;
  select name into who from employees where id = old.employee_id;
  perform _carlo_notice(format('Amount · %s · %s: entry removed (OT hrs %s, Canteen %s)',
    coalesce(who, old.employee_id), old.date, _fmt_num(old.ot_hours), _fmt_num(old.canteen)));
  return old;
end $$;
revoke all on function public._carlo_change_delete() from public, anon, authenticated;

drop trigger if exists carlo_change_notice_del on public.pay_daily_entries;
create trigger carlo_change_notice_del after delete on public.pay_daily_entries
  for each row execute function public._carlo_change_delete();
