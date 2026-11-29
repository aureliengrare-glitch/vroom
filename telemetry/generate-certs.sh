#!/bin/bash
# Generate a 10-year private CA and a server certificate for Fleet Telemetry.
# The certificate DNS SAN must match the partner domain (DOMAIN).
# Usage: DOMAIN=example.duckdns.org ./generate-certs.sh [DEST_DIR]
set -euo pipefail
DEST="${1:-$(cd "$(dirname "$0")" && pwd)/certs}"
DOMAIN="${DOMAIN:-}"
if [[ -z "$DOMAIN" ]]; then
  echo "ERROR: set DOMAIN to your partner hostname (example: example.duckdns.org)" >&2
  exit 1
fi
DAYS="${CERT_DAYS:-3650}"

mkdir -p "$DEST"
chmod 700 "$DEST"
umask 077
cd "$DEST"

if [[ -f ca.pem && -f ca-key.pem && -f server.crt && -f server.key ]]; then
  echo "Certs already exist in $DEST; leaving them in place."
  exit 0
fi

openssl ecparam -name prime256v1 -genkey -noout -out ca-key.pem
openssl req -new -x509 -sha256 -key ca-key.pem -out ca.pem -days "$DAYS" \
  -subj "/CN=Vroom Telemetry CA/O=Personal Fleet Telemetry"

openssl ecparam -name prime256v1 -genkey -noout -out server.key
openssl req -new -sha256 -key server.key -out server.csr \
  -subj "/CN=${DOMAIN}/O=Personal Fleet Telemetry"

SAN="subjectAltName = DNS:${DOMAIN}"
if [[ -n "${CERT_IP:-}" ]]; then
  SAN="${SAN}, IP:${CERT_IP}"
fi

{
  printf '%s\n' "$SAN"
  printf '%s\n' "extendedKeyUsage = serverAuth"
  printf '%s\n' "keyUsage = digitalSignature, keyEncipherment"
} > san.cnf

openssl x509 -req -in server.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial \
  -out server.crt -days "$DAYS" -sha256 -extfile san.cnf

cp -f server.crt tls.crt
cp -f server.key tls.key

chmod 600 ca-key.pem server.key tls.key
chmod 644 ca.pem server.crt tls.crt
rm -f server.csr san.cnf *.srl
echo "Generated CA and server certificate in $DEST"
openssl x509 -in server.crt -noout -subject -dates -ext subjectAltName
