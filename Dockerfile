FROM node:24-bookworm-slim AS frontend
WORKDIR /src/client
COPY client/package.json client/package-lock.json ./
RUN npm ci --ignore-scripts
COPY client/ .
COPY server/accounts.js server/csv.js server/legacy.js server/preview.js server/package.json /src/server/
RUN npm run build

FROM node:24-bookworm AS backend
WORKDIR /src/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production CLIENT_DIST=/app/public BENCHMARK_MODE=offline LISTEN_HOST=0.0.0.0 PORT=34892
# SQLite needs a writable temp path for multi-page restore savepoints.
# Keep its scratch files in the only writable mount on read-only hosts.
ENV SQLITE_TMPDIR=/app/data
RUN mkdir -p /app/data && chown node:node /app/data
COPY --from=backend /src/server/node_modules ./node_modules
COPY server/*.js server/package.json ./
COPY --from=frontend /src/client/dist/ ./public/
USER node
EXPOSE 34892
HEALTHCHECK --interval=15s --timeout=4s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.js"]
