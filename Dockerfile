# syntax=docker/dockerfile:1
# Builds the web client (Native Shell, apps/nsh) and what is left of the Pikibun server, which serves it and signs
# people in, then runs as a non-root user with /data for the SQLite database (override with DATABASE_URL).

# Node 24, as in .node-version, CI and the connector's engines, so CI tests the Node the image ships. Images a FROM names
# are arguments declared here, before the first FROM: one declared later is only that stage's.
ARG NODE_IMAGE=node:24-bookworm-slim
# The web stage's (below).
ARG WEB_BUILD_IMAGE=node:24-trixie-slim
# The Rust release packages/mesh-wasm/rust-toolchain.toml pins, for the stage that compiles iroh for a browser.
ARG RUST_IMAGE=rust:1.100.0-slim-trixie
FROM ${NODE_IMAGE} AS base
WORKDIR /app
# pnpm from npm, not corepack (gone from Node 25+ images), at the version packageManager in package.json names (without
# any +sha suffix, which npm doesn't take), so the two can't drift apart.
COPY package.json ./
RUN npm install -g "$(node -p 'require("./package.json").packageManager.split("+")[0]')" && npm cache clean --force

# iroh for a browser (packages/mesh-wasm, docs/design/mesh-browser.md): the web app is a peer of the mesh, and the
# WebAssembly it loads is compiled here, with the versions the crate pins, as packages/mesh-wasm/build.mjs does where
# Rust is installed. The same for every platform the image is built for, so it runs once on the builder's own. clang
# compiles the C in ring, which iroh's TLS uses, to WebAssembly: the image's own gcc can't.
FROM --platform=$BUILDPLATFORM ${RUST_IMAGE} AS mesh-wasm
RUN apt-get update && apt-get install -y --no-install-recommends clang && rm -rf /var/lib/apt/lists/*
WORKDIR /app/packages/mesh-wasm
COPY packages/mesh-wasm/Cargo.toml packages/mesh-wasm/Cargo.lock packages/mesh-wasm/rust-toolchain.toml ./
RUN rustup target add wasm32-unknown-unknown \
  && cargo install wasm-bindgen-cli --version "$(sed -n 's/^wasm-bindgen = "=\(.*\)"$/\1/p' Cargo.toml)" --locked
COPY packages/mesh-wasm/src src
RUN cargo build --release --locked --target wasm32-unknown-unknown \
  && wasm-bindgen --target web --no-typescript --remove-name-section --remove-producers-section --out-dir pkg --out-name mesh_wasm \
    target/wasm32-unknown-unknown/release/pikibun_mesh_wasm.wasm

# The client as a web app: static files, the same for every platform the image is built for, so this stage runs once on
# the builder's own platform. Native Shell publishes its Linux CLI for x86_64 only, built against glibc 2.39, hence
# Debian 13 here (the runtime image doesn't need it). scripts/nsh.mjs downloads the pinned CLI and its web runtime (a
# component of its own since NSH 0.5) and checks their SHA-256.
FROM --platform=$BUILDPLATFORM ${WEB_BUILD_IMAGE} AS web
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/cli/package.json packages/cli/
RUN npm install -g "$(node -p 'require("./package.json").packageManager.split("+")[0]')" && pnpm install --frozen-lockfile --ignore-scripts
COPY scripts/nsh.mjs scripts/nsh-web-fixes.mjs scripts/sign-web.mjs scripts/sign-update.mjs scripts/web-build.mjs scripts/relay-token.mjs scripts/
# Cache the verified SDK independently of client sources; frontend edits should not redownload a large release.
RUN node --input-type=module -e "import { nshBinary, nshComponent } from './scripts/nsh.mjs'; await nshBinary(); await nshComponent('web');"
COPY apps/nsh apps/nsh
COPY packages/shared packages/shared
COPY packages/client packages/client
COPY scripts/mesh-page.ts scripts/web-guard.ts scripts/web-keeper.ts scripts/web-worker.ts scripts/
COPY packages/mesh-wasm/build.mjs packages/mesh-wasm/
COPY packages/mesh-wasm/src packages/mesh-wasm/src
COPY --from=mesh-wasm /app/packages/mesh-wasm/pkg packages/mesh-wasm/pkg
# The release's version goes into the build's manifest (web-build.json), which the service worker reads to refuse an
# older build; a local build has none, and is a development build (docs/design/mesh-web-signed.md).
ARG PIKIBUN_VERSION=
# The token relay.pikibun.com admits Pikibun's own builds by, from the secret pikibun_relay_token (release-server.yml),
# which the page and the console bundle (scripts/relay-token.mjs). Without it the build carries none, and the relay
# refuses it, unless RELAY_TOKEN=required, which the release sets so that a missing secret fails it.
ARG RELAY_TOKEN=optional
RUN --mount=type=secret,id=pikibun_relay_token,env=PIKIBUN_RELAY_TOKEN \
  node scripts/relay-token.mjs $([ "$RELAY_TOKEN" = required ] && echo --required) \
  && PIKIBUN_VERSION="$PIKIBUN_VERSION" pnpm build:client
# The release signs the manifest with the key the desktop updates are signed with, passed as the secret
# app_update_signing_key (release-server.yml); scripts/sign-web.mjs checks it against the public key the page carries
# first. Without the secret the build stays unsigned, as any build of one's own is, unless WEB_SIGNING=required, which
# the release sets so that a missing secret fails it instead of shipping an unsigned page.
ARG WEB_SIGNING=optional
RUN --mount=type=secret,id=app_update_signing_key,env=APP_UPDATE_SIGNING_KEY \
  if [ -n "$APP_UPDATE_SIGNING_KEY" ]; then node scripts/sign-web.mjs dist/client; \
  elif [ "$WEB_SIGNING" = required ]; then echo "WEB_SIGNING=required, and no app_update_signing_key secret was passed: the web build would be unsigned." >&2; exit 1; \
  else echo "The web build is unsigned: no app_update_signing_key secret was passed."; fi

FROM base AS build
# Only the server's and the host's manifests: pnpm installs just the workspaces present.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/cli/package.json packages/cli/
RUN pnpm install --frozen-lockfile
COPY apps/server apps/server
COPY packages/shared packages/shared
COPY packages/client packages/client
# The few files of the host's code the server bundles (iroh's transport and a device's files for the mesh console, and
# Web Push's keys for the push gateway), and nothing else of apps/runner, which .dockerignore leaves out but for these:
# tests/mesh-console.test.ts keeps the list complete.
COPY apps/runner/src/failure-log.ts apps/runner/src/private-file.ts apps/runner/src/program-path.ts apps/runner/src/
COPY apps/runner/src/mesh/iroh-transport.ts apps/runner/src/mesh/storage.ts apps/runner/src/mesh/sealed.ts apps/runner/src/mesh/web-push.ts apps/runner/src/mesh/
COPY tsconfig.json ./
COPY scripts/build-server.mjs scripts/relay-token.mjs scripts/
ARG RELAY_TOKEN=optional
RUN --mount=type=secret,id=pikibun_relay_token,env=PIKIBUN_RELAY_TOKEN \
  node scripts/relay-token.mjs $([ "$RELAY_TOKEN" = required ] && echo --required) && pnpm build:server
COPY --from=web /app/dist/client dist/client

# The server is one bundle with its dependencies (scripts/build-server.mjs), so the runtime image installs no packages:
# not the root manifest's, which also holds a host's Pi packages.
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ENV NODE_ENV=production
# The release this image is, which /api/health reports and the web app's settings show: release-server.yml passes the
# tag's version; a local build reports none.
ARG PIKIBUN_VERSION=
ENV PIKIBUN_VERSION=${PIKIBUN_VERSION}
# dist/server/migrations is produced by `pnpm build:server`; the server resolves it next to the bundle.
COPY --from=build /app/dist ./dist
# iroh's Node.js binding, the one package the bundle loads from beside it, for the mesh console (MESH_CONSOLE=on,
# docs/design/mesh-console.md): a native module for the image's platform, at the version package.json pins.
COPY --from=build /app/package.json /tmp/root-package.json
RUN npm install --no-save --no-package-lock --omit=dev --ignore-scripts \
    "@number0/iroh@$(node -p 'require("/tmp/root-package.json").dependencies["@number0/iroh"]')" \
  && rm /tmp/root-package.json && npm cache clean --force
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
# People sign in with a username and password (and with GitHub, once its OAuth app is set), and no new account is
# taken, GitHub's neither, so a server the internet reaches takes nobody its operator didn't add; the first
# administrator comes from --create-admin. Set PASSWORD_AUTH=false, or SIGNUP=open, to change that.
ENV HOST=0.0.0.0 PORT=8787 DATABASE_URL=sqlite:///data/pikibun.sqlite \
  PASSWORD_AUTH=true SIGNUP=off
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/api/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "dist/server/main.js"]
