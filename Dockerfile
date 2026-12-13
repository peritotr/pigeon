# Web build: static frontend (dist/) + Node.js proxy in one image.
#   docker build -t pigeon-web .
#   docker run --rm -p 127.0.0.1:8787:8787 pigeon-web   →  http://localhost:8787
# The proxy forwards requests to any URL: publish the port on localhost, or set PROXY_TOKEN
# (and PROXY_BLOCK_PRIVATE=1) when exposing it — see README › Web (Docker).

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY server/package.json server/package-lock.json server/
RUN npm --prefix server ci --ignore-scripts
COPY . .
RUN npm run build:web

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
COPY server/package.json server/package-lock.json server/
RUN npm --prefix server ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/dist dist
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8787/api/health || exit 1
CMD ["node", "server/dist/index.js"]
