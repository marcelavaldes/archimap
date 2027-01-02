# Demo Stories

The stories Gui and Marcela use to judge a running demo, chosen on 2026-12-28. Each one is something
they would really do while looking for a place to live, from opening the map to agreeing on a find.

They are played in a real browser by `scripts/dev/user-stories.mjs`:

```bash
bun run test:stories -- --base http://localhost:3000 --out /tmp/stories
```

The script reports each story as `pass`, `known gap` or `FAIL`, and saves a picture of how it ended.
The admin story is `skipped` unless `ADMIN_PASSWORD` is set. Play them against a server with a database:
in fixture mode **commune-link** and **beyond-the-loire** fail, because they need it.

A browser run shows that a story can be finished, not that it feels clear: it comes before the two of
them try the same stories by hand, and does not replace it.

## Stories that work

| Story | A good result |
|---|---|
| **first-look** · Marcela opens the map for the first time and picks a criterion | She finds a criterion and the Loire is coloured by it |
| **cheap-homes** · Gui looks for the cheapest homes in the Loire | Pointing at a commune gives its price; a grey commune says it has none |
| **our-weighting** · They weigh what matters to them and the map recolours | The colour of a commune is the weighted average of its scores, and follows the sliders |
| **name-a-place** · Gui points at a colour to learn which commune it is | Pointing gives the name and score; a click opens the full profile beside the map |
| **share-a-find** · Gui shares a find: one link with the weighting, the commune and its profile | The other person sees the same weights, the same commune outlined, and its profile open |
| **commune-link** · Marcela opens a link to one commune, in the Loire or elsewhere | `/map/commune/<code>` shows the place, outlined, with its profile. Montpellier needs the database: the offline sample data knows only the Loire |
| **edge-link** · A weighted link to the edge of the Loire is opened on a laptop | The commune is on screen, not beyond the edge of the map |
| **broken-profile** · A link is opened while the profile cannot be fetched | The panel says `Profil indisponible`, not that the commune does not exist |
| **climate** · Marcela looks for sunshine and little rain | She finds climate criteria and the map is coloured by them. A database must have its climate data loaded first; the offline sample data already has it |
| **beyond-the-loire** · They switch to another area, and share it | The buttons at the top left draw Mazamet, Limoges or the Pyrénées instead of the Loire, with the same weights; the link opens on the same area. Needs the database: the offline sample data holds only the Loire, and hides the buttons |
| **sample-data-area** · A link to another area is opened on the offline sample data | The map shows the Loire, the only area it holds, instead of nothing |
| **admin-look** · Gui signs in to the admin page and checks the data | He sees the coverage of each criterion and changes nothing |

## Known gaps, in the order they should be closed

| Story | What is missing |
|---|---|
| **search** · Marcela types a town's name to see how it scores | The search box is a placeholder, and `/api/search` does not find "saint etienne" for Saint-Étienne |
| **phone** · Marcela opens the link on her phone | The side panel leaves about 100 of 390 pixels to the map |
| **compare** · They compare two finalists side by side | Nothing is built |
| **leave-out-villages** · They leave out communes under 2,000 inhabitants | There is no population filter, so a weighting is often won by a village of a hundred people |

When a gap is closed, the script says `NOW WORKS`: remove `gap` from the story there and move its
row to the first table.
