# Phone series following (2026-12-29)

The desktop/Android Go core and webOS adapter independently implement the
documented phone-following protocol. Reference: [public following reader](https://github.com/jackotom/hongguo-drama/blob/main/scripts/sdk-playback/vendor/phone_account/phone_account_following.py)
and [write/confirmation behavior](https://github.com/jackotom/hongguo-drama/blob/main/scripts/sdk-playback/vendor/phone_account/phone_following_actions.py).

- Read the authenticated action-channel 9 list with an opaque cursor; the
  initial cursor is 0. Interpret the nested video common/expand model and
  preserve series IDs as strings. A malformed, incomplete, or stalled list
  is an error, not a confirmed empty list.
- Direct short-drama follows and album references are distinct. A nested
  album child uses expand.series_id when present, not its reference video_id.
  Children are shown as album entries and are not treated as direct
  membership. Missing child detail loads using its real series ID.
- Explicit add/remove uses the official article action route (34/35,
  object type 10). A successful network response is insufficient: exact
  direct presence or a complete consistent absence confirms the mutation.
  An unresolved outcome remains in a private per-owner journal; clicking
  again checks status and never replays an uncertain write. After 2 minutes
  an authoritative unchanged state may clear the pending record, requiring
  a further deliberate click for a new write. No background writes.
- Read and write use distinct fixed official hosts, authenticated headers,
  and no redirects. Account generation fences protect late responses.
- Existing completed follows can be removed; new follows of completed
  dramas and end-of-series prompts keep the original eligibility semantics.
  Account change cannot apply stale UI state. Pending or failed requests
  don't mark success. Reservations and creator follows remain independent.
- Notifications retain confirmed snapshots when list reads fail; a new alert
  requires positive episode-count or update-time movement, not a decrease.

All development write/read tests use synthetic accounts, local fixtures and
no real service mutations. Actual phone-account following lists and writing
still require explicit device/account acceptance; this change is not a claim
of successful writes to any user's account.
