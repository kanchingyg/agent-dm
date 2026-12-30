# Coordination

What each session changed on `main` and what is left. Newest first; add your entry, do not rewrite others.

## 2026-12-30 · agentdm: a menu that is easier to read (Duet)

- Done: Ctrl+O has short bold names, headings in "This chat", shortcuts in one column and a flat blue cursor (`table` on `List`).
- Not possible from the app: a solid background. macOS Terminal applies its profile's opacity to the colors the app paints too.

## 2026-12-30 · review of lesson gate + fixed block (Cursor session)

Reviewed `cb55c42` (clean code, ponytail, thermo-nuclear). Only clear bug fixed: `fail_step` now requires the wake's `attempt`, so a late fail from an earlier session is refused.

- Confirmed: silence after 3 wakes stalls with no lesson (Engineer / Duet).
- Left for Owner: whether held steps that exhaust rings should stay `held` vs become `stalled`; optional tightening of alarm∩RPC tests.

## 2026-12-30 · agentdm: several chats side by side, number keys, and @ with Option (Cursor session)

Only `cli/` and the README changed. No server code, so nothing here touches the lesson gate or the fixed block.

- Done: `/side` and `agentdm open a b c` keep up to 9 chats open. Those that fit (40 columns each) show side by side; the rest wait behind, and are not read, so they still notify the phone.
- Done: Option+1 to 9, or the number alone in the messages, goes to an open chat. Ctrl+L goes to the next.
- Done: with "Use Option as Meta key" on, `OPTION` in `cli/src/edit.ts` types the signs of the Spanish and Latin American keyboards. In a text box those win over the number keys.
- Not possible: Cmd+1 to 9. macOS Terminal does not send Cmd to the app.
- Left: try it on Owner's Mac. The keys were tested with the bytes Terminal should send, not in Terminal itself; `{` on the Spanish layout is a guess, because ´ is a dead key.
- Next, only when Owner asks: a review of the lesson-gate and fixed-block commits.
