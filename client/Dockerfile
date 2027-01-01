FROM node:24-bookworm-slim

WORKDIR /app

COPY client/package.json client/package-lock.json ./
RUN npm ci --ignore-scripts

COPY client/ .
COPY server/accounts.js server/csv.js server/legacy.js server/preview.js server/package.json /server/

CMD ["sh", "-c", "npm run dev -- --host 0.0.0.0 --port ${CLIENT_PORT:-34891}"]
