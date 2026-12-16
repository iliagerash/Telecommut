-- The admin Traffic page is gone (D1_OPTIMIZATION_PLAN.md step 11; monitoring moves to Manager). traffic_rules held its "hidden
-- sources"; the gate stopped reading it on 2026-12-15. traffic_state stays: the gate keeps chrome_stable and the zone id there.
DROP TABLE IF EXISTS traffic_rules;
