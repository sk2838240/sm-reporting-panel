-- 0008: readable client slugs.
--
-- URLs become /app/clients/<slug>/... instead of /app/clients/<id>/....
-- Slug-only: server/clients.js resolves URLs by slug with no numeric
-- fallback and no redirects — no pre-slug links were ever shared. Numeric
-- primary keys remain the internal identifier for API bodies. Slugs are
-- generated at client creation (server/clients.js) and backfilled here from
-- company_name for every existing client. They are immutable afterwards:
-- renaming a company must not orphan bookmarked or shared dashboard links.
--
-- The backfill lowercases company_name, replaces every run of non-alphanumeric
-- characters with a single dash, trims leading/trailing dashes, and falls back
-- to 'client' when nothing alphanumeric remains. Duplicates get -2, -3, ...
-- suffixes in id order, matching the collision scheme the server uses for new
-- clients. (The server's slugify additionally folds accented letters; the
-- backfill dashes them instead — both yield valid, unique, stable slugs.)

alter table clients add column if not exists slug text;

with base as (
  select id,
         nullif(trim(both '-' from regexp_replace(lower(company_name), '[^a-z0-9]+', '-', 'g')), '') as s
  from clients
),
numbered as (
  select id,
         coalesce(s, 'client') as s,
         row_number() over (partition by coalesce(s, 'client') order by id) as rn
  from base
)
update clients c
set slug = case when n.rn = 1 then n.s else n.s || '-' || n.rn end
from numbered n
where c.id = n.id;

alter table clients alter column slug set not null;

create unique index if not exists clients_slug_key on clients (slug);