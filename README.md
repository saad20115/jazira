# Al Jazira website — database and media backup (2026-11-14)

Owner decision (2026-11-29): the backups go to GitHub; the repository becomes private after
production. The content is test and placeholder data: quote requests use `@example.test`
addresses, and staff will replace the content from the dashboard after launch.

The dumps include three staff accounts (`@aljazira.co`) with their password hashes. Do not reuse
those accounts or passwords in production: create new admin and staff accounts there.

## Files
| File | What it is |
|---|---|
| `db/aljazira-p5t1-db-1__aljazira_p2t7_e2e.dump` | Latest dashboard state (branch `owner-latest` / `p2-t7-dashboard-ux`) |
| `db/aljazira-cto-db-1__aljazira_verify.dump` | Site preview database (branch `cto-preview-3d`) |
| `db/aljazira-db-1__aljazira_dev.dump` | Older development database |
| `db/aljazira-p5t1-db-1__aljazira_verify.dump` | Empty P5 verification database |
| `media/jazira-p2t7-media.tar.gz` | Uploaded images for the dashboard database |
| `media/jazira-cto-media.tar.gz` | Uploaded images for the preview database |
| `SHA256SUMS.txt` | Checksums: `sha256sum -c SHA256SUMS.txt` |

Format: PostgreSQL 18 custom dumps (`pg_restore`).

## Restore (with the code from branch `owner-latest`)
```bash
git clone -b owner-latest https://github.com/saad20115/jazira.git
cd jazira && git lfs pull
cp .env.example .env            # fill it as REVIEWER.md says
docker compose -p aljazira-review -f docker-compose.dev.yml --env-file .env up -d
# get the backup branch next to it
git fetch origin data-backup-2026-11-14
git worktree add ../jazira-data data-backup-2026-11-14
# restore the latest dashboard state into the app database named in .env (APP_DB_NAME)
docker exec -i aljazira-review-db-1 sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_restore -h 127.0.0.1 -U "$POSTGRES_USER" -d "$APP_DB_NAME" --no-owner --role="$APP_DB_USER" --clean --if-exists' < ../jazira-data/db/aljazira-p5t1-db-1__aljazira_p2t7_e2e.dump
tar -xzf ../jazira-data/media/jazira-p2t7-media.tar.gz -C .     # creates media/
pnpm install --frozen-lockfile && pnpm payload migrate && pnpm build && pnpm start
```
