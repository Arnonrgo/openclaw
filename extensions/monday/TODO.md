# monday channel — open follow-ups

## Re-check monday's webhook signing situation

Researched 2026-05-16. Conclusions held by two independent sources
(hookdeck.com guide; monday-client readthedocs):

- Webhooks created via the monday UI or with a **personal API token**
  are **not signed** at all. No HMAC header, no JWT, no per-request
  authenticity. Just the one-time `{challenge: ...}` handshake at
  registration.
- Webhooks created via a monday **integration-app OAuth token** include
  a JWT in the `Authorization` header, verifiable against the app's
  signing secret.

Because this channel currently uses personal API tokens, the per-event
authenticity defense is `webhookPathSecret` (URL-secrecy, see
`src/webhook-handler.ts`). It is optional; absent = unauthenticated
events with only path-guessability + HTTPS protecting the endpoint.

### What to recheck periodically

1. Has monday added HMAC support for personal-token webhooks?
   - Check https://developer.monday.com/api-reference/reference/webhooks
   - Check https://developer-community.monday.com/ for an updated
     resolution to "Webhooks with HMAC verification".
2. If yes: deprecate `webhookPathSecret`, add HMAC verification (likely
   `x-monday-signature` header) before body parsing.
3. Independently — when this channel grows OAuth/integration-app
   support, add JWT verification using the app's signing secret. Make
   it required when the registering token is an OAuth token (we'll know
   from the registration flow).

### Nice-to-haves

- README section documenting the signing situation so operators don't
  assume monday signs events.
- Doc the `webhookPathSecret` setup recipe (`openssl rand -hex 32`,
  paste into config, append `?s=<secret>` to webhookUrl).
- Setup helper that generates the secret and prints the right
  webhookUrl shape.
