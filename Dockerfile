FROM node:26-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
COPY test ./test
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:26-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends bash ca-certificates curl fd-find git passwd python3 ripgrep util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 65532 wormtamer-review \
    && useradd --system --uid 65532 --gid 65532 --home-dir /nonexistent --shell /usr/sbin/nologin wormtamer-review \
    && ln -s /usr/bin/fdfind /usr/local/bin/fd \
    && install -d -m 0700 -o root -g root /var/lib/wormtamer /etc/wormtamer \
    && install -d -m 0711 -o root -g root /var/lib/wormtamer-reviews
WORKDIR /app
COPY --from=build /app/dist/src ./dist/src
COPY --from=build /app/dist/test/container.test.js ./dist/test/container.test.js
COPY --from=build /app/node_modules ./node_modules
COPY vendor ./vendor
COPY package.json LICENSE ./
COPY --chmod=755 scripts/wormtamer /usr/local/bin/wormtamer
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
STOPSIGNAL SIGTERM
USER root
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["--config", "/etc/wormtamer/config.json"]
