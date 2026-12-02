# Multi-stage Dockerfile for iWallet Backend (Railway backend/ root)
# Stage 1 installs pinned Linux Sui CLI + pre-warms /root/.move framework cache
# so Generic Move 2024 NFT Templates compile offline in ~1-3s in production.

FROM debian:bookworm-slim AS sui-toolchain

ARG SUI_RELEASE_TAG=testnet-v1.85.1
ARG TARGETARCH=amd64

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git tar \
    && rm -rf /var/lib/apt/lists/*

RUN set -eux; \
    SUI_ARCH="x86_64"; \
    if [ "${TARGETARCH}" = "arm64" ]; then SUI_ARCH="aarch64"; fi; \
    curl -fsSL "https://github.com/MystenLabs/sui/releases/download/${SUI_RELEASE_TAG}/sui-${SUI_RELEASE_TAG}-ubuntu-${SUI_ARCH}.tgz" \
      -o /tmp/sui.tgz; \
    tar -xzf /tmp/sui.tgz -C /tmp; \
    SUI_BIN="$(find /tmp -maxdepth 3 -type f -name sui | head -n 1)"; \
    cp "${SUI_BIN}" /usr/local/bin/sui; \
    chmod +x /usr/local/bin/sui; \
    rm -rf /tmp/sui*; \
    /usr/local/bin/sui --version

# Pre-warm Sui Move 2024 framework cache in /root/.move
COPY move_templates/nft/seed /tmp/nft_seed
COPY move_templates/nft/Move.lock /tmp/nft_seed/Move.lock
RUN /usr/local/bin/sui move build --path /tmp/nft_seed && rm -rf /tmp/nft_seed

FROM node:22-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates git \
    && rm -rf /var/lib/apt/lists/*

# Copy pre-installed Sui CLI + pre-warmed Move framework cache
COPY --from=sui-toolchain /usr/local/bin/sui /usr/local/bin/sui
COPY --from=sui-toolchain /root/.move /root/.move

# Install pnpm matching lockfileVersion 9.0 without interactive corepack prompts
RUN npm install -g pnpm@10

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm run typecheck && pnpm run build

ENV NODE_ENV=production
ENV SUI_CLI_PATH=/usr/local/bin/sui
ENV MOVE_HOME=/root/.move
EXPOSE 3001

CMD ["node", "dist/main.js"]
