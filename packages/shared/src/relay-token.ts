// The token Pikibun's own builds present to relay.pikibun.com, which admits only connections that carry it
// (access.shared_token in deploy/relay/relay.toml, docs/relays.md). Empty in the repository: a release writes it here
// from the PIKIBUN_RELAY_TOKEN secret before it builds (scripts/relay-token.mjs), so a build of one's own carries none
// and is turned away by relay.pikibun.com, falling back to iroh's public relays (RelayFollower). It keeps other iroh
// programs off the relay, and is no secret from anyone who has a release: rate limits on the relay do the rest.
export const PIKIBUN_RELAY_TOKEN: string = "";
