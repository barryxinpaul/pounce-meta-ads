# Status, Dec 24, 2026
**Done:** imported 0.1.0; closed the holes below; added cached creative tags; README leads with the paused-only rule; CI.
**Evidence:** 49 tests pass. 20 of the 26 attack tests failed on 0.1.0.
**Holes found in 0.1.0:** a status hidden in an object ID passed the guard; edits, copies and reads by ID skipped the account list; an empty ID reached Meta's batch endpoint; new or unlisted budget fields and live targeting weren't blocked; paging could send the token to another host; a failed create was repeated and could make duplicates; any local file could be uploaded as an "image".
**Not verified:** nothing has run against the real Meta API.
**Next, for Barry:** dry run with a real token and one allowed account, then merge.
