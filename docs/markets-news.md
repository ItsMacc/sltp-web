# Markets news decision

Checked: `backend/scripts/news_probe.py` pulls 5 days of Alpaca headlines,
keeps only tickers in the tradable catalog, and `store_lines()` writes them
to the shared `news_articles` table. `backend/app/users/markets.py` serves
`GET /api/markets/news` from that table and reads empty as `[]`, never 500.

Decision:
- Keep the shared `news_articles` table, the probe, and the endpoint as is.
- Keep the Markets News tile as an honest empty state ("Quiet for now")
  until a nightly ingest fills the table.
- Wire the tile to the endpoint and add the nightly ingest on the
  `dev/markets-full` branch. No storage migration; `/api/user/watchlist`
  stays unchanged in phase 1.
