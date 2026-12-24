# 0009: The password and a recovery code set up a new authenticator app

## Status
accepted

## Date
2026-12-24

## Context
A lost phone was a permanent lockout once the 8 recovery codes ran out: a recovery code signed in once, but nothing could replace the authenticator app. The same held if `SECRET_KEY_BASE` changed, since the stored second-factor secret could then not be read. The owner approved on 2026-12-24: "password plus a recovery code may set up a new authenticator app".

## Options considered
- Password plus a recovery code, confirmed by a code from the new app: uses what the owner already keeps. Those two together can take the account over.
- Only from a signed-in session: no help once every device is signed out.
- A reset by email or by hand in the database: a new channel to protect, or not usable by the owner alone.

For where the unfinished setup lives:
- In a signed, 15-minute token the client holds: starting changes nothing in the database.
- In new columns on the account: needs a migration and a clean-up, for no gain.

## Decision
We will let the password and an unspent recovery code start a new authenticator app, signed in or not, and switch over only when a code from the new app confirms it. The switch replaces the secret and all recovery codes and ends every session in one transaction. Starting is limited and answered exactly like signing in. The recovery code is not spent by starting.

## Consequences
A lost phone, or an unreadable stored secret, is no longer a lockout while one recovery code is left. With none left it still is. The recovery codes are now worth more to a thief than one sign-in, so they should not be kept beside the password.

## Revisit if
Passkeys or a second person's access are added.
