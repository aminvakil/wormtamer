FROM node:26-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM dependencies AS guest
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates cpio e2fsprogs lz4 \
    && rm -rf /var/lib/apt/lists/*
COPY src/build-guest.ts ./src/
RUN node src/build-guest.ts && chmod -R a+rX guest

FROM dependencies AS build
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:26-bookworm-slim
RUN case "$(dpkg --print-architecture)" in \
        amd64) qemu="qemu-system-x86" ;; \
        arm64) qemu="qemu-system-arm" ;; \
        *) exit 1 ;; \
    esac \
    && apt-get update \
    && apt-get install -y --no-install-recommends bash ca-certificates git ipxe-qemu passwd util-linux "$qemu" \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 65532 wormtamer-review \
    && useradd --system --uid 65532 --gid 65532 --create-home --shell /usr/sbin/nologin wormtamer-review \
    && install -d -m 0700 -o root -g root /var/lib/wormtamer /etc/wormtamer \
    && install -d -m 0711 -o root -g root /var/lib/wormtamer-reviews
WORKDIR /app
COPY --from=guest /app/guest ./guest
ENV GONDOLIN_GUEST_DIR=/app/guest
COPY --from=build /app/dist/src ./dist/src
COPY --from=build /app/node_modules ./node_modules
COPY vendor ./vendor
COPY package.json LICENSE ./
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
STOPSIGNAL SIGTERM
USER root
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["--config", "/etc/wormtamer/config.json"]
