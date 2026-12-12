# syntax=docker/dockerfile:1
# iroh's relay server, for relay.pikibun.com or any relay of its own (docs/relays.md). The version is the one CI tests
# against (IROH_RELAY_VERSION in .github/workflows/ci.yml) and `pikibun connect --serve-relay` names to people
# (apps/runner/src/mesh/relay.ts): tests/mesh-relay.test.ts keeps the three the same. Built from crates.io with the
# crate's own lock file, as CI installs it.
ARG RUST_IMAGE=rust:1.100.0-slim-trixie
ARG RUNTIME_IMAGE=debian:trixie-slim
FROM ${RUST_IMAGE} AS build
ARG IROH_RELAY_VERSION=1.6.0
RUN cargo install iroh-relay --version "$IROH_RELAY_VERSION" --features server --locked --root /out

# It listens on ports 80 and 443 as a user of its own: the binary is given the one capability that needs, and nothing
# else. Let's Encrypt's certificate and account are kept in /var/lib/iroh-relay, a volume.
FROM ${RUNTIME_IMAGE}
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libcap2-bin && rm -rf /var/lib/apt/lists/* \
  && useradd --system --user-group --home-dir /var/lib/iroh-relay --create-home --shell /usr/sbin/nologin relay
COPY --from=build /out/bin/iroh-relay /usr/local/bin/iroh-relay
RUN setcap cap_net_bind_service=+ep /usr/local/bin/iroh-relay
USER relay
WORKDIR /var/lib/iroh-relay
ENTRYPOINT ["iroh-relay", "--config-path", "/etc/iroh-relay/relay.toml"]
