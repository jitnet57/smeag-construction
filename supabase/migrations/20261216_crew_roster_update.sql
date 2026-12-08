-- Crew roster per the site's handwritten list (2026-12-08):
-- ABEL, ANTHONY, JASON, GERRY, JUNIE, RICO, DANTE, ARNEL, JEFFREY, PABLITO, ARIEL.
-- Workers of removed crews go to UNASSIGNED (kept) for re-assignment;
-- team-leader logins of removed crews are deactivated.
begin;

insert into public.crews (id, name) values
  ('DANTE', 'DANTE'), ('ARNEL', 'ARNEL'), ('JEFFREY', 'JEFFREY'),
  ('PABLITO', 'PABLITO'), ('ARIEL', 'ARIEL')
on conflict (id) do nothing;

update public.employees set crew_id = 'UNASSIGNED'
where crew_id in ('ELECTRICAL', 'MEPF', 'PLUSTERING', 'SCAFFOLDING', 'FOREMAN', 'JERRY', 'NANTE');

update public.app_accounts set active = false
where role = 'team_leader'
  and crew_id in ('ELECTRICAL', 'MEPF', 'PLUSTERING', 'SCAFFOLDING', 'FOREMAN', 'JERRY', 'NANTE');

delete from public.crews
where id in ('ELECTRICAL', 'MEPF', 'PLUSTERING', 'SCAFFOLDING', 'FOREMAN', 'JERRY', 'NANTE');

commit;
