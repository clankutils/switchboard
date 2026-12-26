FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
COPY migrations ./migrations

ENV NODE_ENV=production
ENV PORT=8787
ENV DATABASE_PATH=/data/switchboard.sqlite

EXPOSE 8787

CMD ["npx", "tsx", "src/node.ts"]
