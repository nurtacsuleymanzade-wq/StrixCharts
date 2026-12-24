# Publishing this copy of StrixCharts

This is a modified copy of StrixCharts by Strix Systems (https://github.com/strix-systems/StrixCharts).
The LICENSE (MIT + Commons Clause: free to share, not to sell) and the attribution are unchanged.

Split, like the NCE site:

- **Frontend** (static): the docs/ folder is the built app. GitHub Pages setting:
  Settings -> Pages -> Build and deployment -> Source: **Deploy from a branch**, Branch: **main**, Folder: **/docs**.
  Site: https://nurtacsuleymanzade-wq.github.io/StrixCharts/ . No GitHub Actions workflow is needed.
  docs/.nojekyll stops GitHub from processing the files. docs/ is a copy of web/.
- **Backend** (Python): runs on the Oracle server as strixcharts-api.service (127.0.0.1:8795, public mode),
  reached at https://130-61-29-131.sslip.io/strixcharts-api/ through Caddy.

Frontend behaviour (frontend/src/backend.ts): on *.github.io the page calls the Oracle backend; anywhere else
(Start.bat, start.sh, localhost) it calls its own origin as before. ?api=<url> overrides the backend for testing
(remembered in that browser; ?api= clears it).

After changing the frontend: cd frontend && npm ci && npm run build, then copy web/ to docs/
(rm -rf docs && cp -r web docs && touch docs/.nojekyll) and commit.

Public backend mode (STRIX_PUBLIC=1, see server/public.py): CORS only for
https://nurtacsuleymanzade-wq.github.io (change with STRIX_ALLOWED_ORIGINS), browser WebSockets only from that
origin, /api/local/*, PUT /api/drawings and /api/test/* off, Telegram proxy kept but validated and rate limited,
request bodies max 256 KB, client error log max 5 MB, date range limited to 2019-09-01 .. today, data folder capped
at STRIX_DATA_MAX_MB (3000) by deleting the oldest cached days. Without STRIX_PUBLIC the server behaves as before.

Not in the repository: data/ (downloaded market data, client_errors.log, saved drawings), .venv, .tools,
node_modules.
