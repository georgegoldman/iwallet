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

# Bake a minimal keyless non-interactive Sui client config so `sui move build` never prompts
# `[Y/n]?` for client.yaml or writes throwaway keys in production containers.
RUN mkdir -p /root/.sui/sui_config \
 && printf '[]\n' > /root/.sui/sui_config/sui.keystore \
 && printf '%s\n' \
      '---' \
      'keystore:' \
      '  File: /root/.sui/sui_config/sui.keystore' \
      'envs:' \
      '  - alias: testnet' \
      '    rpc: "https://fullnode.testnet.sui.io:443"' \
      '    ws: ~' \
      '    basic_auth: ~' \
      '  - alias: mainnet' \
      '    rpc: "https://fullnode.mainnet.sui.io:443"' \
      '    ws: ~' \
      '    basic_auth: ~' \
      'active_env: testnet' \
      'active_address: ~' \
      > /root/.sui/sui_config/client.yaml

# Install pnpm matching lockfileVersion 9.0 without interactive corepack prompts
RUN npm install -g pnpm@10

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm run typecheck && pnpm run build

ENV NODE_ENV=production
ENV SUI_CLI_PATH=/usr/local/bin/sui
ENV MOVE_HOME=/root/.move
ENV SUI_CONFIG_DIR=/root/.sui/sui_config
EXPOSE 3001

CMD ["node", "dist/main.js"]
