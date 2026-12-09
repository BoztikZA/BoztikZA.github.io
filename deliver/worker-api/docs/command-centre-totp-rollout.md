# Command Centre TOTP rollout

## What changed

Command Centre changes from password sign-in to six-digit TOTP after the first successful enrollment. The Worker encrypts the TOTP secret with AES-256-GCM before it reaches D1, accepts the current adjacent 30-second time window for clock tolerance, and atomically records the accepted counter so a code cannot be replayed. Sign-in throttling and the existing opaque, revocable session handling remain in place.

Enrollment is available only to an existing authenticated administrator session. The browser receives the one-time `otpauth://` URI over that session and renders its QR locally with a browser-side QR encoder; it does not call an external QR-generation service or send the secret to one. Confirmation proves the authenticator works, activates TOTP, creates ten single-use recovery codes, and retires password login and password-reset routes. Existing sessions stay valid.

## Required Cloudflare secret

Create `TOTP_ENCRYPTION_KEY` as a Worker **secret**. Its value must be 32 random bytes, base64 encoded. Generate and set it without putting it in Git:

```powershell
$key = [Convert]::ToBase64String([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$key | npx wrangler secret put TOTP_ENCRYPTION_KEY
```

Do not remove or rotate `AUTH_TOKEN_SALT`; existing sessions and recovery-code hashes rely on it. Keep it configured. The existing password-related secrets can remain during the staged enrollment period; they are no longer accepted after TOTP is activated.

## Migration

Two existing migrations are both numbered `0030`, so this feature deliberately uses the unique next filename `0031_command_centre_totp.sql`. Before applying it remotely, inspect the actual D1 history and back up the database:

```powershell
npx wrangler d1 migrations list boztik-deliver --remote
npx wrangler d1 migrations apply boztik-deliver --remote
```

Do not force migration history if production differs. Deploy only after the migration is listed as applied and the reviewed Worker is ready.

## Clint's enrollment steps

1. Configure `TOTP_ENCRYPTION_KEY`, apply migration 0031, and deploy the reviewed Worker and dashboard together.
2. While still signed in with the existing Command Centre session, select **Set up Authenticator**.
3. In Google Authenticator, tap **+**, choose **Scan a QR code**, and scan the displayed QR. If scanning is unavailable, choose manual entry and enter the displayed setup key as a time-based, six-digit account.
4. Enter Google Authenticator's current six-digit code and select **Confirm and activate**.
5. Download the displayed set of ten recovery codes and keep it offline in a secure location. Each one works once.
6. Sign out and test a new six-digit-code login. Test one recovery code only if the remaining-code count and replacement process have also been checked.

Do not remove the old password secrets until this manual test succeeds. After activation, password login, email resets, and the former password-reset backup route return a retirement response; use TOTP or recovery codes instead.

## Validation boundary

Automated tests validate encryption/decryption, invalid TOTP rejection, replay prevention, recovery-code reuse rejection, enrollment, ten recovery codes, and existing session issuance. They do not prove a production Worker deployment, Cloudflare secret configuration, or Google Authenticator scan; those require the rollout steps above.
