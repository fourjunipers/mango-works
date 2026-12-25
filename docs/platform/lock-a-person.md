# Locking a person, and letting them back in

For whoever holds the database's owner address (Mark, or a chat he asks). Everything here is run by hand, in
the SQL editor (Supabase today) or with the removal script on a local database. No app role can do any of it.
Write down who, when and why; put no personal details in an issue or a pull request.

## Lock

1. Find the id: `select id, email, disabled_at from platform.users where email = '<address>';`
2. `select platform_private.disable_user('<id>');`
   Answered `55P03`, `57014` or `40P01`: nothing was changed, send it again. Any other answer: the lock holds.
   The answer names shops, each a list of ids:

   | Key | Meaning | What to do |
   | --- | --- | --- |
   | `last_owner` | The person is the only owner who can sign in. The shop keeps the membership; it opens nothing. | Agree with the shop who owns it now, make that person an owner, send the lock again: the membership goes. |
   | `kept` | Somebody was changing that shop's team at that moment. The membership opens nothing. | Send the lock again. |
   | `market_shops` | A Moto Mangos shop has no owner now. | Add an owner by hand in `public.shop_members`. |

3. **On Supabase, end the sessions now, not only at the unlock:**
   `delete from auth.sessions where user_id = '<id>';`
   A token given before lives for up to an hour more. On the new stack the lock ends the sessions itself.
4. **Read what was changed.** In each shop the person was on: the team list, and History for members, roles and
   invitation links added since the day in question. Remove a member who should not be there on the Team screen,
   as an owner.

## Unlock

Only for a person who was locked. **Never for one who was wiped** (their `email` in `platform.users` is empty):
that person signs up again.

1. Change the password (Supabase: Authentication › Users; send the person a reset link afterwards, never the
   password), and check the person's own mailbox and Google account are theirs again.
2. End the sessions once more (step 3 above).
3. Wait an hour, so that no token from before still works.
4. `select platform_private.enable_user('<id>');`
   It first withdraws every open invitation link the person made (`withdrawn` lists them), then lets them in.
5. A membership the lock removed does not come back: an owner invites the person again. The admin right on Moto
   Mangos and a row in `public.shop_members` are put back by hand.
