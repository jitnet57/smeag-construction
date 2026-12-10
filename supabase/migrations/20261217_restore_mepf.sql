-- Site request (2026-12-11): MEPF crew is still active and its team leader
-- (tl.mepf / 1212) must be able to log in. Re-create the crew dropped in
-- 20261216_crew_roster_update and re-activate the login.
-- NANTE / JERRY / ELECTRICAL stay removed (already deactivated).
-- Former MEPF workers are in UNASSIGNED; re-assign them from the Employees screen.
begin;

insert into public.crews (id, name) values ('MEPF', 'MEPF')
on conflict (id) do nothing;

update public.app_accounts set crew_id = 'MEPF', active = true
where username = 'tl.mepf';

commit;
