-- ROLLBACK for migrations/0057_spotlight_membership.sql. NOT a migration: it lives outside migrations/ so it can never
-- be applied by `wrangler d1 migrations apply`. D1 has no down-migrations; run this by hand, deliberately, only after
-- exporting the database.
--
-- WARNING: this DELETES every Spotlight payment, membership, receipt and serial. It is only appropriate BEFORE any
-- real (live) payment has been taken, for example if 0057 was applied and the feature is being abandoned in testing.
-- Once real payments exist, do NOT run it: those rows are financial records. Instead leave the schema in place and
-- switch the feature off (SPOTLIGHT_PAYMENTS_ENABLED unset), which stops all new sales and activations.
--
-- It touches only the tables created by 0057. It never reads or writes spotlight_profiles or any other existing table,
-- so every profile, its listing_expires_at and its URL are unchanged by running it.
-- Indexes belonging to these tables are dropped with them.
--
-- After running it, also delete the 0057 row from d1_migrations if the migration should be allowed to apply again:
--   DELETE FROM d1_migrations WHERE name = '0057_spotlight_membership.sql';
DROP TABLE IF EXISTS spotlight_paypal_events;
DROP TABLE IF EXISTS spotlight_receipts;
DROP TABLE IF EXISTS spotlight_membership_events;
DROP TABLE IF EXISTS spotlight_memberships;
DROP TABLE IF EXISTS spotlight_purchases;
DROP TABLE IF EXISTS spotlight_customers;
DROP TABLE IF EXISTS spotlight_counters;
