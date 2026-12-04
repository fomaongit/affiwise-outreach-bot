# Considering — TODO

Ideas and follow-ups parked for later consideration. Nothing here is implemented.

## 1. Content variation beyond template variants (anti-spam)

**Context.** Outreach messages already vary via the 8 opening variants (A–H) plus the
lead's unique `[Channel Name]` / `[niche]` tokens, and the scheduler now staggers sends
so accounts sharing a proxy don't fire together.

**Why consider it.** Variant-per-lead randomization satisfies the *letter* of
"no two accounts send identical text" (every message embeds a unique handle), but not the
*spirit*. Only ~6 variants are in use, and the wording **within** a variant is fixed — so
the same structure/sentences repeat thousands of times. Telegram's spam classifiers key on
templated *similarity*, not exact duplicates.

**Possible approach.** Add an optional per-send (or per-batch) Claude rewrite step that
paraphrases within the chosen variant while keeping fixed anchors: names (James, Affiwise,
Tobias), the CTA, and the button. Gate behind a flag so English leads don't always incur an
API call. Combined with variant diversity + unique tokens + staggering, this would make
"vary content" genuinely hold.

**Status:** left as-is for now to observe current performance. Revisit if delivery/health
signals degrade.

## 2. Accounts-per-proxy ceiling

**Context.** ISP proxies share one gateway; all accounts exit from the same range.

**Consideration.** Correlation risk (not per-IP volume) is the driver. At 3 msgs/day/account,
per-IP load is trivial; the risk is a cluster of look-alike accounts on one IP. A smaller
cluster (~3–5 accounts/proxy) lowers blast radius if one account gets flagged. Currently 7/proxy.

**Status:** deferred for budget reasons; mitigations (stagger, variance, PEER_FLOOD
quarantine) are in place.
