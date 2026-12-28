---
quick_id: 261228-cvk
status: complete
issue: myfeeder-w4p
commit: 7a49175
---

# Summary: Clear feed errors on a 304 poll

- `FeedPollingService` treats a 304 as a success (error count, last error, last success time).
- ETag and Last-Modified are stored only after a full ingest. Before, a failed parse stored them, so the next poll was a 304.
- Existing stale counts clear on each feed's next good poll; no migration.

**Verified:** both new tests failed before the fix. Backend 725 run, 723 passed, 2 skipped (opt-in live Jev); frontend 423 passed; `tsc -b` clean.
