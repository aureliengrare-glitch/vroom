# Security policy

## Reporting a vulnerability

Please **do not** open a public GitHub issue for a security vulnerability.

Use [GitHub’s private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing/privately-reporting-a-security-vulnerability) on this repository, or contact the maintainer privately.

Include enough detail to reproduce the issue. Do not attach production tokens, private keys, or other secrets.

## Scope

In scope: the Vroom dashboard, the companion telemetry helpers in this repository, authentication (WebAuthn, sessions, reverse pairing), and the documented deployment defaults.

Out of scope: Tesla’s own services and the official Fleet API; leaked **your** developer credentials, OAuth tokens, or vehicle keys (rotate them immediately); physical access to a host you already control.

A short pairing code shown on `/setup` is a temporary secret (10 minutes). Never approve a code you did not see on the owner’s own screen.

## Deployment reminders

- Keep `data/`, `.env`, certificates and private keys off public repositories and out of images.
- Do not bind the dashboard or the ingestor API to a public address.
- Set a Tesla Fleet API billing limit so a runaway client cannot create a large bill. If the limit is hit, Tesla may remove Fleet Telemetry configurations and they are not restored automatically.
