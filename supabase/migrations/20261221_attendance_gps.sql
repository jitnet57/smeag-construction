-- GPS check-in / check-out.
--   * The app reads the phone's GPS when Check in / Check out is pressed: with
--     GPS off or location not allowed the camera does not open.
--   * Settings → Site location stores the site centre and radius in
--     config.data->'siteLocation' = {"lat":…, "lng":…, "radiusM": 50}.
--   * The database checks it too: a first check-in (am_in) or first check-out
--     (pm_out) is refused without a GPS reading (GPS_REQUIRED) or when the
--     reading is farther from the site than the radius (GPS_TOO_FAR).
--   * Emmeline, Jaesun, Carlo and Wallace (admin accounts) are not checked, so
--     they can still correct times by hand.

alter table public.attendance
  add column if not exists checkin_lat     double precision,
  add column if not exists checkin_lng     double precision,
  add column if not exists checkin_acc     double precision,
  add column if not exists checkin_dist_m  double precision,
  add column if not exists checkout_lat    double precision,
  add column if not exists checkout_lng    double precision,
  add column if not exists checkout_acc    double precision,
  add column if not exists checkout_dist_m double precision;

-- Metres between two points (haversine).
create or replace function public._distance_m(lat1 double precision, lng1 double precision,
                                              lat2 double precision, lng2 double precision)
returns double precision language sql immutable as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2)
    + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)
  ))
$$;

create or replace function public._attendance_gps_guard()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  me app_accounts;
  site jsonb;
  new_in boolean;
  new_out boolean;
  d double precision;
begin
  if current_user not in ('anon', 'authenticated') then return new; end if;

  -- An upsert that hits an existing row is checked by the UPDATE trigger
  -- (the INSERT trigger fires first with the whole payload).
  if tg_op = 'INSERT' and exists (
    select 1 from attendance a where a.employee_id = new.employee_id and a.date = new.date
  ) then
    return new;
  end if;

  new_in  := new.am_in is not null and (tg_op = 'INSERT' or old.am_in is null);
  new_out := new.pm_out is not null and (tg_op = 'INSERT' or old.pm_out is null);
  if not new_in and not new_out then return new; end if;

  me := _app_request_account();
  if me.username in ('admin', 'admin1', 'carloongos23@gmail.com', 'wallace.kim') then
    return new;
  end if;

  select data->'siteLocation' into site from config where id = 1;
  if site is not null and (site->>'lat') is null then site := null; end if;

  if new_in then
    if new.checkin_lat is null or new.checkin_lng is null then
      raise exception 'GPS_REQUIRED: % check-in on % has no GPS', new.employee_id, new.date;
    end if;
    if site is not null then
      d := _distance_m((site->>'lat')::float8, (site->>'lng')::float8, new.checkin_lat, new.checkin_lng);
      new.checkin_dist_m := round(d);
      if d > coalesce((site->>'radiusM')::float8, 50) then
        raise exception 'GPS_TOO_FAR: % check-in on % is % m from the site', new.employee_id, new.date, round(d);
      end if;
    end if;
  end if;

  if new_out then
    if new.checkout_lat is null or new.checkout_lng is null then
      raise exception 'GPS_REQUIRED: % check-out on % has no GPS', new.employee_id, new.date;
    end if;
    if site is not null then
      d := _distance_m((site->>'lat')::float8, (site->>'lng')::float8, new.checkout_lat, new.checkout_lng);
      new.checkout_dist_m := round(d);
      if d > coalesce((site->>'radiusM')::float8, 50) then
        raise exception 'GPS_TOO_FAR: % check-out on % is % m from the site', new.employee_id, new.date, round(d);
      end if;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists attendance_gps_guard on public.attendance;
create trigger attendance_gps_guard before insert or update on public.attendance
  for each row execute function public._attendance_gps_guard();
