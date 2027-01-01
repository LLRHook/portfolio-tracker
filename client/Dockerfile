FROM node:22-slim

WORKDIR /app

COPY client/package.json client/package-lock.json ./
RUN npm ci --ignore-scripts

COPY client/ .
COPY server/csv.js server/legacy.js server/preview.js server/package.json /server/

CMD ["sh", "-c", "npx vite --host 0.0.0.0 --port ${CLIENT_PORT:-34891}"]
