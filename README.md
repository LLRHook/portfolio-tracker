# Portfolio Tracker

A self-hosted, single-user dashboard for snapshots from Fidelity positions CSVs. Compare saved days, review allocations, and filter holdings. The app uses the values in the imported file and can fetch a comparison series. It does not place orders.

![Node.js](https://img.shields.io/badge/Node.js-24-green)
![React](https://img.shields.io/badge/React-19-blue)
![Docker](https://img.shields.io/badge/Docker-ready-blue)
![License](https://img.shields.io/badge/License-MIT-yellow)

## Compare two exports without installing the dashboard

Open **Compare two CSVs** from the import screen or dashboard. The comparison runs in a separate tab, works offline and never submits either file. To make a standalone copy using Node 24, run the following from the repository root.

```bash
npm --prefix client ci --ignore-scripts
npm --prefix client run compare
```

Open `client/public/compare.html` directly, even on a machine without Node. Use **Try a sample** to see fictional exports that add up to a $415 difference.

1. Choose two original UTF-8 positions CSVs with the same currency, up to 10 MiB each. The first is the starting point. Review any missing dates or accounts. Swap the files if needed.
2. Check the change for positions in both files and the amounts present in only one. Missing positions count as zero for this arithmetic. A change in value can reflect transfers or an incomplete statement. It does not establish a trade or investment return.
3. Filter by account, symbol or change. Expand a position for quantity, value and total cost. The cards stay tied to the complete files. The subtotal follows your filters.
4. **Save comparison JSON** includes all rows, account aliases, symbols, quantities and amounts in cents. Keep it private. **Clear files** forgets the tab’s selections and results. It leaves your original files and downloads alone.

The comparison uses the account number **only in the local worker** to match symbols across files. This keeps same-name accounts distinct. Aliases start at Account 1 in order of appearance. The dashboard checks for duplicate names before a saved import and lets you assign separate nicknames. This tool handles USD amounts and rounds grouped values to cents.

## Features

- **CSV Import** — drag-and-drop upload, parses Fidelity export format out of the box
- **Snapshot prices** — retain values from each export and compare them with a market benchmark when available
- **Dashboard** — holdings table, allocation donut chart, stat cards (total value, day change, gain/loss)
- **Local storage** — the single-user dashboard opens directly. The SQLite data and backup JSON contain readable portfolio values. Keep both private.
- **Dockerized** — one command to run everything

## Tech Stack

| Layer | Tech |
|-------|------|
| Frontend | React 19, Vite, Tailwind CSS v4, SVG |
| Backend | Express 5, better-sqlite3 |
| Local mode | Personal profile on loopback |
| Infra | Docker Compose, Node 24 |

## Run the packaged dashboard

The packaged version serves the dashboard and API together on loopback. It starts with an empty, project-specific SQLite volume and does not contact a quote provider. Use this version for local, offline snapshot history.

```bash
docker compose -f compose.packaged.yml up --build -d --wait
```

Open **http://127.0.0.1:34893**. Set `TRACKER_PORT` to change the host port. To stop without deleting the named volume, run `docker compose -f compose.packaged.yml down`.

**Existing users** should export a JSON backup and stop the older app before copying its database directory. Development uses `server/portfolio.db` by default. The packaged service writes to `/app/data/portfolio.db` in `local_data`. It never mounts or migrates the development directory. Restore the JSON through the review screen, check the counts and keep the originals until verified.

Keep the server on a trusted machine. The local profile opens automatically. The database and backup files contain readable portfolio data.

## Development

Use Node 24. From the root, install the three locked dependency sets and start the development servers.

```bash
npm ci
npm --prefix client ci --ignore-scripts
npm --prefix server ci
npm run dev
```

The client uses port 34891 and proxies the API to 127.0.0.1 on port 34892. Set `BENCHMARK_MODE=offline` in the server environment to skip external price lookups. An alternative is `docker compose up --build` for the two development containers. These use separate Node 24 dependency volumes and preserve the previous database path. Do not run a native server at the same time.

## Usage

1. Open the local dashboard
2. **Export your holdings** from Fidelity as CSV (`Accounts & Trade > Positions > Download`)
3. **Review the CSV** and check the before and after counts, then confirm the import
4. **View your dashboard** with snapshot values, allocation breakdown, and performance stats

Use the chart cursor with a pointer, touch or keyboard. The arrow keys step one observation, Home and End jump to the limits, and Page Up and Page Down move about 10%. The graph keeps local peaks and troughs when drawing long series. The cursor reads every original observation. A zero benchmark is not substituted for a missing one. In offline mode, the second chart shows file-to-file changes.

Holdings sort and filter across all rows before paging. Closed positions load on expansion in pages of 50. For existing integrations, `GET /api/holdings` and `GET /api/closed-positions` still return full arrays. Add `?summary=1` to the first for counts and benchmark mode, or `?page=1&limit=50` to the second for an ordered page. The page size is capped at 100.

### Import and recovery

- Treat the dashboard as a personal, local tool. The existing single-user mode auto-selects a local account. Keep it on loopback and do not expose it to the public internet.
- Choose **Import CSV** or **Restore**. On an empty dashboard, use **Restore Backup** for a version 1 JSON export. A browser worker checks the selected file using the same validation as the local server. The review reads current counts and, for CSVs, the account and symbol keys needed to predict changes. The file stays in the browser until you apply it.
- Compare holdings, saved dates, snapshot rows and closed positions. A restore replaces all four. Check the replacement box and click the final action to apply changes. Cancel discards the selection. If the portfolio or Eastern date changes, review the file again. Empty backups cannot erase an existing portfolio.
- Include the account number column in CSVs. SQLite identifies each position by account name and symbol. The browser asks for nicknames if different account numbers share a name or if several accounts are unnamed. A direct import with unresolved names is rejected before any quote or write.
- Use complete snapshots in ascending date order. The downloaded date controls the snapshot, with US Eastern time as the fallback when the footer is missing. An older file is rejected without writes. A correction for the latest date replaces the entire date. Back up before any import. Missing accounts on a same-day correction require confirmation. Clear retains saved dates. To deliberately restart with earlier dates, use Back up and reset history and verify that the download was saved before confirming.
- For lots missing some costs, the combined basis is unknown. Cost-based totals only include known positions. Positive allocation percentages exclude negative balances. The comparison series estimates contributions from increases in known basis. When a quote or cost is missing, the comparison resumes with the next fully priced import. It is an approximation, and a change between snapshots may include deposits or withdrawals.
- Size limits are 10 MiB for a positions CSV and 128 MiB for a JSON backup. Before upgrading a legacy installation, stop the app and copy the data directory. Unnamed lots are combined in current holdings. Same-day duplicate snapshots are combined only when current quantities or the daily total corroborate them. Otherwise the latest row is shown and earlier originals remain in SQLite tables named `legacy_*_duplicates` outside the ordinary JSON export.
- Use Node 24 for parity with CI. Run `npm ci` and `npm test` in each of `client` and `server`. The client production build is `npm run build`. For a browser check use `npm run test:e2e` from the built client with Playwright Core and Chromium available. The fixture uses a direct local HTML file, loopback and mocked data. CI also restores a 1,300-row backup in a disposable, network-isolated container with a read-only root.

### Keep two accounts with the same name separate

Use a **new, empty test dashboard** or the offline comparison for the two
fictional files below. Each CSV is a full snapshot.

1. [First day](examples/same-name-first.csv) has two accounts named Plan. In the dashboard, give record 2 the nickname North and record 3 the nickname South. Record 4 belongs to North. Choose **Preview with names**. Check for seven units under North and five under South.
2. [Next day](examples/same-name-next.csv) reverses their order. Match record 2 to South and record 3 to North. The saved positions should stay open. The two files total $60 and $72 respectively.
3. If only one account appears on a later day, use **Edit account names** before confirming. Keep the original nickname to avoid recording a closure. Check the figures and omitted-account warning before replacing any holdings.

Record numbers count the header as 1 and skip empty lines. A quoted multiline description belongs to one record. The file stays in the browser until you confirm. Confirmation sends the full CSV and any chosen names to your local server. Account numbers from the identifier column are used during parsing and discarded. Nicknames are stored in the database and backups, so keep identifiers out of them. Names already in old data stay unchanged.

The editor accepts up to 128 assignments of 96 characters each. For larger sets with duplicate names, work on a copy and provide distinct account names in the CSV. The dashboard never splits previously combined positions automatically.

### Supported CSV Format

Use a full Fidelity positions export with Account Number, Symbol, Quantity, and Current Value or Last Price. If a Current Value column exists, fill it for every position. A quoted position must have a nonzero quantity. A missing quote remains distinct from zero.

```
Account Number,Account Name,Symbol,Description,Quantity,Last Price,...,Cost Basis Total,Average Cost Basis,Type
```

Money market positions (e.g., SPAXX), dollar signs, percentage symbols, and disclaimer rows are all handled automatically.

## Project Structure

```
portfolio-tracker/
├── client/                 # React frontend (Vite)
│   ├── src/
│   │   ├── components/     # Dashboard, HoldingsTable, Charts, Login, CsvUpload
│   │   ├── compare/        # Offline worker and comparison page
│   │   └── api.js          # API client
│   └── Dockerfile
├── server/                 # Express backend
│   ├── server.js           # API routes, CSV parser, Yahoo Finance integration
│   ├── db.js               # SQLite schema, encryption helpers, CRUD
│   └── Dockerfile
├── Dockerfile              # Packaged dashboard and API
├── compose.packaged.yml    # Loopback server and isolated storage
├── docker-compose.yml
└── .env.example
```

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `CLIENT_PORT` | Frontend port | `34891` |
| `SERVER_PORT` | Backend port | `34892` |
| `ENCRYPTION_KEY` | Used only by legacy helpers | Optional |
| `SESSION_SECRET` | Optional local session key | Random per start when unset |
| `BENCHMARK_MODE` | `offline` disables all external price lookups | Offline in packaged, online in development |
| `TRACKER_PORT` | Packaged loopback port | `34893` |
| `DB_PATH` | SQLite file | See storage locations above |
| `CLIENT_DIST` | Built client to serve | `/app/public` in the packaged image |

## License

[MIT](LICENSE)
