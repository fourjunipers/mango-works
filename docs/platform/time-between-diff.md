# The time between online bookings: what changed in five functions

Migration `20270101003410_platform_time_between.sql` creates five functions again. This is the real difference between each body on `main` (`7f93c79`) and in the migration, made by a tool from the two texts (`diff`, no lines around it), not typed by hand. Everything not shown is the same to the letter.

| Function | md5 of the body before | after |
| --- | --- | --- |
| `platform_private.reserve_core` | `90111f1738352273e614fd82672a7cfb` | `b0ebbf489dba4247bcee946071932fa8` |
| `platform.availability` | `0c8d3fca05a700591669d85e30ac4c97` | `8ce225b1593d630aa339c484184eb13c` |
| `platform_private.marketplace_peaks` | `5b77d6672bc3cc9e15e5fbb94ab1a8f1` | `cf0e2e93934871e73bd3e752daac56d7` |
| `platform_private.order_caller` | `95de1f5687080be66016743a092a44ba` | `a8ce92a2cef358d66dae984fd5503cf1` |
| `platform.cancel_rental` | `29ef8ddaf2fddff1f26e552ce9bb2d09` | `e19527716ee3e2ed785efe4ecb78b8de` |

New: `platform_private.time_between()`, `platform_private.online_window()`, `platform_private.online_hold()`, `platform.next_pickups()`.

Not changed, on purpose: `return_rental()`, `return_early()`, `pick_up()`, `revert_return()`, `extend_rental()`, `change_rental_dates()`. They carry over the free time a booking stored (the block's end less the rental's end), which is nothing for a booking made since.

In `reserve_core()`: `v_periods` is the rental's own time, and what is stored; `v_search` is the time a bike must be free for (online with the time between on both sides, staff their own). The bikes owed to orders saved short are counted over `v_search` too. Which bike is picked is unchanged.

```diff
--- order_caller before
+++ order_caller after
@@ -25,0 +26,5 @@
+  -- A booking of the shop's own page that is still held: the team may cancel
+  -- it, and nothing else (online_hold()).
+  if p_rule <> 'cancel' and platform_private.online_hold(p_tenant_id, p_order_id) then
+    return 'online_hold';
+  end if;
@@ -35,0 +41,6 @@
+  -- An order from the shop's own booking page is the team's to change, like
+  -- any other (Mark, 24 Dec 2026), once it is confirmed (above). Moto
+  -- Mangos' orders, and the api's, stay the server's.
+  if v_channel = 'booking_page' and v_staff and p_action <> 'confirm' then
+    return 'ok';
+  end if;

--- marketplace_peaks before
+++ marketplace_peaks after
@@ -8 +8,4 @@
-    select r.block_period, r.mode, r.quantity
+    -- Each with the time between after it: two rentals closer than that need
+    -- two bikes. (An older booking keeps the longer time it stored.)
+    select range_merge(r.block_period, tstzrange(r.starts_at, r.ends_at + g.gap, '[)'))
+      as block_period, r.mode, r.quantity
@@ -9,0 +13 @@
+    cross join (select platform_private.time_between(p_product_id) as gap) g
@@ -15 +19 @@
-      and r.block_period && p_period
+      and r.block_period && tstzrange(lower(p_period) - g.gap, upper(p_period), '[)')

--- availability before
+++ availability after
@@ -8,0 +9,3 @@
+  -- Asked for an online customer: always by the server, by a member who says so.
+  v_server boolean := (select platform_private.app_role()) is not distinct from 'service_role';
+  v_online boolean;
@@ -40 +43 @@
-      if v_key not in ('product_id', 'location_id', 'starts_at', 'ends_at') then
+      if v_key not in ('product_id', 'location_id', 'starts_at', 'ends_at', 'online') then
@@ -43,0 +47,4 @@
+    if v_item ? 'online' and jsonb_typeof(v_item -> 'online') <> 'boolean' then
+      raise exception 'invalid_request' using errcode = '22023';
+    end if;
+    v_online := v_server or coalesce((v_item ->> 'online')::boolean, false);
@@ -55,7 +62 @@
-    -- The buffers in force: the product's own, else for a vehicle the shop's.
-    select p.id, p.type,
-      coalesce(p.buffer_before_minutes,
-        case when p.type = 'vehicle' then t.buffer_before_minutes end) as buffer_before_minutes,
-      coalesce(p.buffer_after_minutes,
-        case when p.type = 'vehicle' then t.buffer_after_minutes end) as buffer_after_minutes
-    into v_product
+    select p.id, p.type into v_product
@@ -63 +63,0 @@
-    join platform.tenants t on t.id = p.tenant_id
@@ -75,5 +75,5 @@
-    -- The window as reserve() widens it.
-    v_period := tstzrange(
-      v_start - make_interval(mins => coalesce(v_product.buffer_before_minutes, 0)),
-      v_end + make_interval(mins => coalesce(v_product.buffer_after_minutes, 0)),
-      '[)');
+    -- The time a bike must be free, as reserve_core() asks: for an online
+    -- customer with the time between on both sides, for staff the rental's own.
+    v_period := case when v_online
+      then platform_private.online_window(v_product_id, v_start, v_end)
+      else tstzrange(v_start, v_end, '[)') end;
@@ -109 +109,2 @@
-    cross join lateral platform_private.marketplace_peaks(l.product_id, v_period) k
+    cross join lateral platform_private.marketplace_peaks(
+      l.product_id, tstzrange(v_start, upper(v_period), '[)')) k

--- reserve_core before
+++ reserve_core after
@@ -43,0 +44,2 @@
+  -- The rental's own time (what is stored), and the time this call must find
+  -- a bike free for: online, with the time between on both sides.
@@ -44,0 +47 @@
+  v_search tstzrange[] := '{}';
@@ -88,3 +90,0 @@
-  -- The shop's default buffers, for a vehicle with none of its own.
-  v_shop_before integer;
-  v_shop_after integer;
@@ -235 +235,10 @@
-  -- the phone are a signed-in member's. Neither may use the other's.
+  -- the phone are a signed-in member's. Neither may use the other's, but
+  -- that the team adds to an order from the booking page as to one of its
+  -- own (order_caller() says the same): then by the counter's rules,
+  -- and only once it is confirmed (save_order() asks no one else for lines).
+  if v_add and v_channel = 'booking_page' and v_staff and not v_service then
+    if platform_private.online_hold(p_tenant_id, v_order_id) then
+      return jsonb_build_object('ok', false, 'reason', 'online_hold', 'line', null);
+    end if;
+    v_online := false;
+  end if;
@@ -305,3 +314,2 @@
-  select t.allow_overbooking and not v_online, t.hold_minutes,
-    t.buffer_before_minutes, t.buffer_after_minutes, t.currency
-  into v_overbook, v_hold_minutes, v_shop_before, v_shop_after, v_currency
+  select t.allow_overbooking and not v_online, t.hold_minutes, t.currency
+  into v_overbook, v_hold_minutes, v_currency
@@ -357 +365 @@
-    select p.id, p.type, p.tracking, p.buffer_before_minutes, p.buffer_after_minutes
+    select p.id, p.type, p.tracking
@@ -380,10 +388,7 @@
-    -- The window, widened by the product's own buffers, else for a vehicle
-    -- the shop's default buffers, else not at all.
-    v_periods[v_i] := tstzrange(
-      v_starts[v_i] - make_interval(mins => coalesce(
-        v_product.buffer_before_minutes,
-        case when v_product.type = 'vehicle' then v_shop_before end, 0)),
-      v_ends[v_i] + make_interval(mins => coalesce(
-        v_product.buffer_after_minutes,
-        case when v_product.type = 'vehicle' then v_shop_after end, 0)),
-      '[)');
+    -- The rental's own time is what a booking stores. An online booking must
+    -- find the bike free with the time between on both sides as well, by the
+    -- one rule availability() asks too; staff are not bound by it.
+    v_periods[v_i] := tstzrange(v_starts[v_i], v_ends[v_i], '[)');
+    v_search[v_i] := case when v_online
+      then platform_private.online_window(v_product_ids[v_i], v_starts[v_i], v_ends[v_i])
+      else v_periods[v_i] end;
@@ -609 +614 @@
-                v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i])
+                v_product_ids[v_i], v_location_ids[v_i], v_search[v_i])
@@ -617 +622 @@
-          v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i]);
+          v_product_ids[v_i], v_location_ids[v_i], v_search[v_i]);
@@ -621 +626 @@
-            v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i]) f(id)
+            v_product_ids[v_i], v_location_ids[v_i], v_search[v_i]) f(id)
@@ -625 +630 @@
-              where t.u = f.id and t.period && v_periods[v_i]
+              where t.u = f.id and t.period && v_search[v_i]
@@ -649 +654 @@
-            v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i])
+            v_product_ids[v_i], v_location_ids[v_i], v_search[v_i])
@@ -656 +661 @@
-              and v_periods[j] && v_periods[v_i]
+              and v_periods[j] && v_search[v_i]
@@ -666 +671 @@
-            v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i]) f(id)
+            v_product_ids[v_i], v_location_ids[v_i], v_search[v_i]) f(id)
@@ -674 +679 @@
-                t.period && v_periods[v_i]
+                t.period && v_search[v_i]
@@ -693 +698 @@
-          || v_periods[v_i]::text;
+          || v_search[v_i]::text;
@@ -700 +705 @@
-            v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i]) f(id)
+            v_product_ids[v_i], v_location_ids[v_i], v_search[v_i]) f(id)
@@ -704 +709 @@
-            where b.unit_id = f.id and upper(b.period) <= lower(v_periods[v_i])
+            where b.unit_id = f.id and upper(b.period) <= lower(v_search[v_i])
@@ -709 +714 @@
-            where b.unit_id = f.id and lower(b.period) >= upper(v_periods[v_i])
+            where b.unit_id = f.id and lower(b.period) >= upper(v_search[v_i])
@@ -721 +726 @@
-                t.period && v_periods[v_i]
+                t.period && v_search[v_i]
@@ -900 +905 @@
-            platform_private.unit_free_except(t.u, v_periods[v_i], '{}')
+            platform_private.unit_free_except(t.u, v_search[v_i], '{}')
@@ -957 +962,2 @@
-          from platform_private.marketplace_peaks(v_product_ids[v_i], v_periods[v_i]) k;
+          from platform_private.marketplace_peaks(
+            v_product_ids[v_i], tstzrange(v_starts[v_i], upper(v_search[v_i]), '[)')) k;
@@ -962 +968 @@
-            and v_periods[j] && v_periods[v_i];
+            and v_periods[j] && v_search[v_i];

--- cancel_rental before
+++ cancel_rental after
@@ -27,0 +28,5 @@
+  -- One rental off a held booking of the shop's own page changes the price
+  -- the customer is about to pay: the whole order is canceled, or nothing.
+  if platform_private.online_hold(p_tenant_id, p_order_id) then
+    return jsonb_build_object('ok', false, 'reason', 'online_hold');
+  end if;
```
