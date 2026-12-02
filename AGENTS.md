# AGENTS.md

## Interface (UI / UX / CSS / composants)

Pour tout travail d'interface, applique les skills installés (niveau utilisateur) :

- `impeccable` : conception, critique, audit, polish de l'interface (mode Operate pour un dashboard/app : lisibilité et cohérence avant l'expression).
- `anti-ui-slop` : contrat de design, états requis, contrôle de fin de tâche.
- `emil-design-eng` : détails d'interaction et d'animation.
- `web-design-guidelines` : revue accessibilité / UX des fichiers modifiés.
- `design-taste-frontend` : UNIQUEMENT pour une page vitrine ou landing marketing, jamais pour les écrans de l'app.

Règles :

- Vérifie le rendu réel (mobile et desktop) avant de conclure.
- N'exécute pas `scripts/impeccable` ni `impeccable login`, n'active aucun hook, ne connecte aucun MCP externe (ThinkUI, Uizze).
- Garde le système de style existant du projet ; n'en introduis pas un second.
