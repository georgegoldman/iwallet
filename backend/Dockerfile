FROM node:22-slim

WORKDIR /app

# Install pnpm matching lockfileVersion 9.0 without interactive corepack prompts
RUN npm install -g pnpm@10

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm run typecheck && pnpm run build

ENV NODE_ENV=production
EXPOSE 3001

CMD ["node", "dist/main.js"]
