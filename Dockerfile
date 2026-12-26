FROM node:24-bookworm-slim AS build
WORKDIR /app
ARG SWITCHBOARD_COMMIT=
ENV SWITCHBOARD_COMMIT=${SWITCHBOARD_COMMIT}
COPY package*.json ./
RUN --mount=type=secret,id=ca if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; NPM_CONFIG_CACHE=$PWD/.npm-cache npm ci
COPY src src
COPY onboarding onboarding
COPY scripts scripts
RUN --mount=type=bind,source=.,target=/context,ro \
  if [ -z "$SWITCHBOARD_COMMIT" ] && [ -d /context/.git ]; then \
    apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/* \
    && export SWITCHBOARD_COMMIT="$(git -C /context rev-parse HEAD)"; \
  fi \
  && NPM_CONFIG_CACHE=$PWD/.npm-cache npm run build

FROM node:24-bookworm-slim
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY --from=build /app/dist/node.mjs dist/node.mjs
COPY --chown=node:node migrations migrations
ENV DB_PATH=/data/switchboard.sqlite
USER node
EXPOSE 8787
CMD ["node","dist/node.mjs"]
