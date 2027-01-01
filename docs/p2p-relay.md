# Flybots P2P relay

The internal endpoint is `https://30.21.200.104:27184`. The server must be reachable from both clients. The website is a separate container on port 27183. Do not restart Docker or change the website to maintain the relay.

On the server, `flybots-relay-27184` runs the VoxLoom `startP2pRelay` implementation with native TLS on the host network, bound only to `30.21.200.104:27184`. The deployment account's `flybots-relay-27184` directory is mounted read-only at `/relay`. It holds `.relay-27184`, its build entry `.relay-27184.ts`, `cert.pem`, `key.pem` and `tls.cnf`. Keep the private key on this machine. The entry imports the sibling VoxLoom checkout at build time. Build it from the Flybots root with `bun build --compile --target=bun-linux-x64-musl .relay-27184.ts --outfile=.relay-next` using Bun 1.4.2. Check the SHA-256 after transfer before replacing the binary by rename.

```sh
cd flybots-relay-27184
docker inspect -f '{{.State.Health.Status}} {{.HostConfig.RestartPolicy.Name}} {{.RestartCount}}' flybots-relay-27184
curl -fsS --cacert cert.pem https://30.21.200.104:27184/relay/v1/health
openssl x509 -in cert.pem -noout -dates -sha256 -fingerprint
docker logs --since 5m flybots-relay-27184
```

The friend-code deployment uses `/relay/.relay-friends` and `/relay/.relay-friends health`. Its build entry is `.relay-friends.ts` on the server. The old container `flybots-relay-27184-p1` remains stopped for rollback. Keep `flybots-relay-friends-data` mounted separately at `/data` writable by UID 975. Back up `/data/friends.sqlite` with SQLite's online backup API. Losing the directory invalidates codes and loses retired-code reservations. The directory stores engine identifiers, public keys and random codes. Profiles and short-lived cards travel inside the peer tunnel. The CLI uses `VOXLOOM_RELAY_DIRECTORY` or `friends.sqlite` in its working directory.

Run `bun scripts/smoke-friends.ts <compiled-engine>` to exercise two fresh profiles, concurrent opens and a local relay restart. Append `--default` to use the configured default TLS relay without restarting it. This creates two persistent test registrations.

`engines` counts registered clients. Logs count forwarded frames per five-second interval with activity. Docker probes the TLS endpoint every 20 seconds with a five-second timeout and three retries. `unless-stopped` restarts an exited process. An unhealthy but running container needs investigation. Restart just this service with `docker restart flybots-relay-27184` if needed.

The original self-signed IP SAN certificate expires 2028-12-21 11:57:09 UTC. Schedule rotation ahead of expiry. Coordinate the new leaf SHA-256 in Flybots `src/main/settings.ts` with deployment. Clients pinned to the old leaf need an update, including profiles with an explicitly saved fingerprint. Never disable verification for rotation.

Profiles without `p2pRelay` use the default. Explicit settings persist across launches. Ship the matching VoxLoom change with Flybots. With a relay configured, mDNS-only names are omitted from new contact and group invitations because other networks cannot resolve them. Routable direct origins still support direct-first delivery.

For acceptance, start two separate empty profiles, confirm both register, exchange a fresh card, accept, open the same DM and verify unique messages in the opposite history in both directions. Repeat with a reachable direct address. Disable both test listeners without deleting their profiles, verify both old ports are closed, then exchange new messages in that existing DM and check the relay frame counts. A relay-only run alone does not test fallback.
