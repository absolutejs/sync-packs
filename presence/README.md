# @absolutejs/sync-pack-presence 0.8

Presence is ephemeral and belongs to one supervisor. Route all connections for a shared channel to the same instance. On restart discard cached rows, leave records and queued commands together. Require new host-issued connections before accepting traffic. Never restore old heartbeats.

```ts
const presence = createManagedPresence({
  identify, authorize, maxLifetimeMs: 3_600_000,
  maxRows: 5000, ttlMs: 30000, typingMs: 5000
})
engine.registerPack(presence.pack)
const binding = await presence.binding(ctx, channel)
await presence.send(ctx, {binding, channel, sequence: 1, action: "heartbeat", state: {}})
```

Return verified tenant, workspace, actor, session, connection and fixed expires (epoch milliseconds) from identify. Assign each tab or socket its own unrepeatable connection ID. Authorize each channel operation and recheck the originating session on visible. A viewer also needs read permission. Treat published state as untrusted public data for the channel. Never place credentials in state or binding inputs intended for clients.

Subscribe to managed_presence by channel. Send managed_presence:send with increasing positive integer sequences per channel and connection. A heartbeat sets state, cursor replaces cursor, typing sets a boolean typing flag and leave closes the connection for that channel. Only heartbeats extend presence. Exact last-sequence retries do nothing. Changed retries, delayed pulses, expired sessions and writes after leave fail.

Each command is limited to 8 KiB. maxRows includes pending leave and sequence records until session expiry. Overflow rejects new entries. Call sweep and invalidate the collection at TTL boundaries, on session or permission changes and after direct API writes. Clients should hide expired rows and typing indicators locally. Sync mutations emit change notifications automatically. Old createPresencePack and its memory factory require synthetic: true for offline tests.
