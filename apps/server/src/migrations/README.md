# Database migrations

Each database change gets a numbered TypeScript file exporting an Effect. Import it
statically and register it in `../Migrations.ts` with the same `<number>_<name>` key.
Choose a number higher than every existing migration; resolve collisions when rebasing.
Never edit, rename, or remove a migration that has shipped, except in a squash. Corrections
get a new migration.

A squash replaces the oldest migrations with one baseline that creates the schema they
produced. It is allowed once every install has run all of them. The baseline takes the id of
the last migration it replaces, never `0001`: Effect skips ids at or below the highest one
recorded, so existing installs skip the baseline and run only the migrations above it. An
install that missed a replaced migration fails to start with its data unchanged, and needs a
build from before the squash.

`DatabaseLive` runs pending migrations automatically before dependent backend services
are available. Effect tracks completed IDs in `effect_sql_migrations` and applies the
pending batch in a transaction. A failure rolls back that batch and fails startup.

Fresh installs run the baseline, then every migration above it. Before merging a migration,
check it against a populated copy of the previous schema in a temporary database, making
sure existing data survives. Don't keep that check as a test: Glass has one user, so once
their database has run a migration, no database is left for the test to protect.
Reverting app code does not reverse a committed migration; migrations only run forward.
