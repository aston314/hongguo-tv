# Homepage recommendation diversity (2026-12-29)

Reference for behavior, independently implemented in the existing Go and webOS
adapters: [tsukiyo-zero/hongguoTV homepage recommendation design](https://github.com/tsukiyo-zero/hongguoTV/blob/main/kotlin-tv/HOME_FEED.md).
No reference implementation source or credentials were copied.

- Default recommendation reads the current tab (16) through its versioned
  metadata endpoint with registered account/guest identity. When the response
  declares template 7 / unlimited flow, preserve the supplied cell, plan,
  version, session and server next-offset for cell continuation. Otherwise
  advance the ordinary tab by the raw number of records (not visible cards).
- Real and comic channels independently use unsorted category discovery with
  server pagination. Existing follow channel is intentionally unchanged.
- Each verified owner/source retains only the latest 540 precise series IDs,
  in a private JSON file (independent of the WebView loopback port). No videos,
  credentials, playback URLs, behavior uploads or account writes are added by
  this history. Each request sends at most 200 recent IDs to bound URL length.
  In-memory cursors are never restored across process/account changes.
- Advance on actual valid cursor even when the recommendation cell's
  has_more is false. Stop after 3 duplicate/empty batches or 100 pages,
  without silently switching to rankings. "Another batch" continues a healthy
  cursor or restarts an exhausted server session, preserving recent IDs.
- Local history is bounded to 54 owner/source entries and each to 540 IDs.
  A write failure retains process memory; the metadata store never touches
  the library, accounts or media cache.

Metadata-only smoke check with the new webOS provider and isolated registered
guest (no personal account and no playback): 13 consecutive default
recommendation batches returned respectively 3,6,6,5,6,6,6,6,6,6,6,6,6 new
series, total 74 unique, last cursor 72 and still has_more. Separate two-page
category probes returned 48 unique comic and 48 unique real series (24 per
batch). These samples do not prove unlimited recommendation, personalized
quality, or real-device playback. Go and webOS fixtures cover dynamic cursors
and persistence; native builds are validated only in GitHub CI.
