FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN --mount=type=secret,id=ca if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; NPM_CONFIG_CACHE=$PWD/.npm-cache npm ci
COPY src src
COPY onboarding onboarding
COPY scripts scripts
RUN NPM_CONFIG_CACHE=$PWD/.npm-cache npm run build

FROM node:24-bookworm-slim
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY --from=build /app/dist/node.mjs dist/node.mjs
COPY --chown=node:node migrations migrations
ENV DB_PATH=/data/switchboard.sqlite
USER node
EXPOSE 8787
CMD ["node","dist/node.mjs"]
