# Interaction audit

**Input to the [handoff](../HANDOFF.md), not a list of decisions.** Made before the owner settled several points: tours that split, whole-wall hiding and Studio have moved on since. In `families.json`, "you" is the owner. Its `accepted` means accepted in some design document.

`families.json` holds 46 interaction families from A House of Impressions, checked against the code on main (ea045dbc5) and the programme branch (8bcf01f45). Made 2026-12-22.

## What is in the file
- `families`: one entry each. `state` is works, accepted, proposed or missing, for the family as a whole. `parts` says what is true inside it, so a family can be "works" with a missing piece. `trying_to`, `gap`, `weight` (3 is highest), `shares_with`, `principles`, `evidence` (path and branch), and `specimen` with a `treatment` or `why_wait`. `mentioned_by_user: false` marks families the brief didn't name.
- `principles`: five, each with what to draw and which families it covers.
- `specimens`: eight scenes suggested for drawing, in order.
- `wait`: families to leave alone, with the reason.
- `contradictions` and `vocabulary`: where documents, code and the user's words disagree.
- `limits`: what was not checked.

## Easy to get wrong
- Sloped roofs are not missing controls. Rise, direction, ridge offset, stage handles, Add ridge and four fit actions ship. The Card is the problem.
- Light Card, Finish reach, Height Sheet and the live Revolve edge are already good. Extend them.
- The Observatory design is accepted and has a working specimen. Reuse it.
- Painting, layers and nodes belong to the materials exploration.

## Not decided here
Linked copies, and what happens to the programme's 1 m stub are the user's decisions. The suggestions are only suggestions.
