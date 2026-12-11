-- Carlo Ongos (manager) may open Accounts: list every account and create /
-- edit (password included) / delete non-admin accounts. Admin accounts and
-- the admin role stay admin-only, so he cannot raise anyone (or himself) to
-- admin. Admins keep full rights as before.

create or replace function public._app_account_manager(me app_accounts)
returns boolean language sql immutable set search_path = public
as $$ select me.role = 'admin' or me.username = 'carloongos23@gmail.com' $$;

create or replace function public.app_list_accounts(p_token uuid)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare me app_accounts;
begin
  me := _app_account_for(p_token);
  if me.username is null or not _app_account_manager(me) then raise exception 'not authorized'; end if;
  return coalesce((select jsonb_agg(_app_account_json(a) order by
      case a.role when 'admin' then 0 when 'manager' then 1 else 2 end, a.username)
    from app_accounts a), '[]'::jsonb);
end $$;

create or replace function public.app_save_account(
  p_token uuid, p_username text, p_display_name text, p_role text,
  p_crew_id text, p_password text, p_active boolean, p_phone text)
returns jsonb language plpgsql security definer set search_path = public, extensions
as $$
declare me app_accounts; a app_accounts; u text := lower(trim(p_username));
        ph text := nullif(trim(coalesce(p_phone, '')), '');
begin
  me := _app_account_for(p_token);
  if me.username is null or not _app_account_manager(me) then raise exception 'not authorized'; end if;
  if me.role <> 'admin' and (p_role = 'admin' or exists (
    select 1 from app_accounts where username = u and role = 'admin'
  )) then
    raise exception 'only an admin can manage admin accounts';
  end if;
  if u !~ '^[a-z0-9._@+-]{3,64}$' then raise exception 'invalid username'; end if;
  if p_role = 'team_leader' and coalesce(p_crew_id, '') = '' then
    raise exception 'team leader needs a crew';
  end if;
  if u = me.username and (p_role <> me.role or not p_active) then
    raise exception 'cannot demote or disable yourself';
  end if;
  if ph is not null and _app_phone_last4(ph) = '' then
    raise exception 'phone needs at least 4 digits';
  end if;
  if ph is not null and p_active and exists (
    select 1 from app_accounts
    where username <> u and active and _app_phone_last4(phone) = _app_phone_last4(ph)
  ) then
    raise exception 'phone last 4 digits already used';
  end if;
  if exists (select 1 from app_accounts where username = u) then
    update app_accounts set
      display_name = p_display_name, role = p_role,
      crew_id = case when p_role = 'team_leader' then p_crew_id else null end,
      phone = ph,
      active = p_active,
      password_hash = case when coalesce(p_password, '') = '' then password_hash
                           else crypt(p_password, gen_salt('bf')) end
    where username = u returning * into a;
    if not p_active then delete from app_sessions where username = u; end if;
  else
    if length(coalesce(p_password, '')) < 6 then raise exception 'password too short'; end if;
    insert into app_accounts(username, display_name, role, crew_id, phone, password_hash, active)
    values (u, p_display_name, p_role,
            case when p_role = 'team_leader' then p_crew_id else null end,
            ph, crypt(p_password, gen_salt('bf')), p_active)
    returning * into a;
  end if;
  return _app_account_json(a);
end $$;

create or replace function public.app_delete_account(p_token uuid, p_username text)
returns void language plpgsql security definer set search_path = public
as $$
declare me app_accounts;
begin
  me := _app_account_for(p_token);
  if me.username is null or not _app_account_manager(me) then raise exception 'not authorized'; end if;
  if lower(p_username) = me.username then raise exception 'cannot delete yourself'; end if;
  if me.role <> 'admin' and exists (
    select 1 from app_accounts where username = lower(p_username) and role = 'admin'
  ) then
    raise exception 'only an admin can manage admin accounts';
  end if;
  delete from app_accounts where username = lower(p_username);
end $$;

revoke execute on function public._app_account_manager(app_accounts) from public, anon, authenticated;
