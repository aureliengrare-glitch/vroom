# Contributing

Thank you for your interest in Vroom. The product name, license and public release are decided by the maintainer; please do not change the license or add affiliation with Tesla, Inc.

## Development

- Node 24 is required.
- `npm install`, then `npm run dev:mock` for a local UI with fixture data.
- `npm test`, `npm run typecheck` and `npm run lint` must stay green.
- Do not commit secrets, tokens, keys, certificates, `.env` files, databases, real vehicle identifiers, or personal hostnames. Use `example.duckdns.org` and the synthetic fixture VIN in docs and tests.

## Pull requests

- Work on a feature branch and open a pull request against `main`.
- Keep changes focused. Update tests and docs with the code.
- User-facing copy, comments and tests are in English. Locale and time zone are configuration, not hard-coded product language.

## Security

Please see [SECURITY.md](SECURITY.md) for vulnerability reports. Do not file public issues for undisclosed vulnerabilities.
