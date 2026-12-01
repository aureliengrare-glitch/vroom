#!/usr/bin/env bash
# Maintainer-only script: downloads the official GeoNames cities500 dump,
# builds a compact SQLite gazetteer (table `p`), and gzips it into the repo.
# Never run at container start or from the web app.
#
# Attribution: GeoNames (https://www.geonames.org/), licensed CC BY 4.0.
#
# Usage:
#   ./scripts/build-geonames-gazetteer.sh [output.sqlite.gz]

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
OUT_GZ="${1:-$ROOT_DIR/data/geonames/cities500.sqlite.gz}"
URL="https://download.geonames.org/export/dump/cities500.zip"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Downloading $URL ..."
curl -fsSL "$URL" -o "$TMP_DIR/cities500.zip"

echo "Extracting cities500.txt ..."
unzip -q -o "$TMP_DIR/cities500.zip" cities500.txt -d "$TMP_DIR"

SQLITE_PATH="$TMP_DIR/cities500.sqlite"
echo "Building SQLite gazetteer ..."

node - "$TMP_DIR/cities500.txt" "$SQLITE_PATH" <<'NODE'
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';

const [txtPath, dbPath] = process.argv.slice(2);
if (!txtPath || !dbPath) {
  console.error('Usage: node - <cities500.txt> <cities500.sqlite>');
  process.exit(1);
}

const db = new DatabaseSync(dbPath);
db.exec(`
  PRAGMA journal_mode = OFF;
  PRAGMA synchronous = OFF;
  CREATE TABLE p (
    id INTEGER PRIMARY KEY,
    name TEXT,
    lat REAL,
    lon REAL,
    fcode TEXT,
    cc TEXT,
    pop INTEGER
  );
`);

const insert = db.prepare('INSERT INTO p (id, name, lat, lon, fcode, cc, pop) VALUES (?, ?, ?, ?, ?, ?, ?)');

const rl = createInterface({ input: createReadStream(txtPath, 'utf8'), crlfDelay: Infinity });
let count = 0;

db.exec('BEGIN');
for await (const line of rl) {
  if (!line) continue;
  const cols = line.split('\t');
  if (cols.length < 15) continue;

  const fclass = cols[6];
  const fcode = cols[7];
  // Keep populated places (PPL* and settlements already present in cities500).
  if (fclass !== 'P' && !fcode.startsWith('PPL')) continue;

  const id = Number(cols[0]);
  const name = cols[1].trim();
  const lat = Number(cols[4]);
  const lon = Number(cols[5]);
  const cc = cols[8].trim();
  const pop = Number.parseInt(cols[14], 10) || 0;

  if (!Number.isInteger(id) || !name || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
  insert.run(id, name, lat, lon, fcode, cc, pop);
  count += 1;
}
db.exec('COMMIT');
db.exec('CREATE INDEX p_cc ON p(cc)');
db.exec('VACUUM');

const countries = db.prepare('SELECT COUNT(DISTINCT cc) AS c FROM p').get();
db.close();
console.log(`Inserted ${count} places across ${countries.c} countries.`);
NODE

mkdir -p "$(dirname "$OUT_GZ")"
gzip -9 -n -c "$SQLITE_PATH" > "$OUT_GZ"
ls -lh "$OUT_GZ"
