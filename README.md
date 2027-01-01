# Portfolio Tracker

A self-hosted, single-user dashboard for snapshots from Fidelity positions CSVs. Compare saved days, review allocations, and filter holdings. The app uses the values in the imported file and can fetch a comparison series. It does not place orders.

![Node.js](https://img.shields.io/badge/Node.js-22-green)
![React](https://img.shields.io/badge/React-19-blue)
![Docker](https://img.shields.io/badge/Docker-ready-blue)
![License](https://img.shields.io/badge/License-MIT-yellow)

## Features

- **CSV Import** — drag-and-drop upload, parses Fidelity export format out of the box
- **Snapshot prices** — retain values from each export and compare them with a market benchmark when available
- **Dashboard** — holdings table, allocation donut chart, stat cards (total value, day change, gain/loss)
- **Local storage** — the single-user dashboard opens directly. The SQLite data and backup JSON contain readable portfolio values. Keep both private.
- **Dockerized** — one command to run everything

## Tech Stack

| Layer | Tech |
|-------|------|
| Frontend | React 19, Vite, Tailwind CSS v4, Recharts |
| Backend | Express 5, better-sqlite3 |
| Local mode | Personal profile on loopback |
| Infra | Docker Compose, Node 22 |

## Quick Start (Docker)

```bash
# Clone the repo
git clone https://github.com/LLRHook/portfolio-tracker.git
cd portfolio-tracker

# Create your env file
cp .env.example .env

# Start everything
docker compose up --build
```

Open **http://localhost:34891** to see your local profile.

## Quick Start (Local)

```bash
# Install dependencies
npm install
cd client && npm install && cd ../server && npm install && cd ..

# Create env files
cp .env.example .env
cp server/.env.example server/.env

# Start dev servers
npm run dev
```

Client runs on `:34891`, server on `:34892`. Use `127.0.0.1` for the local server proxy.

## Usage

1. Open the local dashboard
2. **Export your holdings** from Fidelity as CSV (`Accounts & Trade > Positions > Download`)
3. **Review the CSV** and check the before and after counts, then confirm the import
4. **View your dashboard** with snapshot values, allocation breakdown, and performance stats

### Import and recovery

- Treat the dashboard as a personal, local tool. The existing single-user mode auto-selects a local account. Keep it on loopback and do not expose it to the public internet.
- Choose **Import CSV** or **Restore**. On an empty dashboard, use **Restore Backup** for a version 1 JSON export. A browser worker checks the selected file using the same validation as the local server. The review reads current counts and, for CSVs, the account and symbol keys needed to predict changes. The file stays in the browser until you apply it.
- Compare holdings, saved dates, snapshot rows and closed positions. A restore replaces all four. Check the replacement box and click the final action to apply changes. Cancel discards the selection. If the portfolio or Eastern date changes, review the file again. Empty backups cannot erase an existing portfolio.
- Include the account number column in CSVs. Positions are grouped by account name and symbol. Use unique account names if you need separate totals. Raw account numbers are not retained as identifiers.
- Use complete snapshots in ascending date order. The downloaded date controls the snapshot, with US Eastern time as the fallback when the footer is missing. An older file is rejected without writes. A correction for the latest date replaces the entire date. Back up before any import. Missing accounts on a same-day correction require confirmation. Clear retains saved dates. To deliberately restart with earlier dates, use Back up and reset history and verify that the download was saved before confirming.
- For lots missing some costs, the combined basis is unknown. Cost-based totals only include known positions. Positive allocation percentages exclude negative balances. The comparison series estimates contributions from increases in known basis. When a quote or cost is missing, the comparison resumes with the next fully priced import. It is an approximation, and a change between snapshots may include deposits or withdrawals.
- Size limits are 10 MiB for a positions CSV and 128 MiB for a JSON backup. Before upgrading a legacy installation, stop the app and copy the data directory. Unnamed lots are combined in current holdings. Same-day duplicate snapshots are combined only when current quantities or the daily total corroborate them. Otherwise the latest row is shown and earlier originals remain in SQLite tables named `legacy_*_duplicates` outside the ordinary JSON export.
- Use Node 22.12 or newer. Run `npm ci` and `npm test` in each of `client` and `server`. The client production build is `npm run build`. For a browser check use `npm run test:e2e` from the built client with Playwright Core and Chromium available. The fixture uses loopback and mocked data.

### Supported CSV Format

The parser handles Fidelity's standard positions export:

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
│   │   ├── context/        # AuthContext
│   │   └── api.js          # API client
│   └── Dockerfile
├── server/                 # Express backend
│   ├── server.js           # API routes, CSV parser, Yahoo Finance integration
│   ├── db.js               # SQLite schema, encryption helpers, CRUD
│   └── Dockerfile
├── docker-compose.yml
└── .env.example
```

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `CLIENT_PORT` | Frontend port | `34891` |
| `SERVER_PORT` | Backend port | `34892` |
| `ENCRYPTION_KEY` | Used only by legacy helpers | Optional |
| `SESSION_SECRET` | Express session secret | `dev-secret-change-me` |

## License

[MIT](LICENSE)
