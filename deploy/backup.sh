#!/bin/sh
# Database and uploaded-file backups.
#   backup.sh once   take one backup now
#   backup.sh loop   take one at about 02:30 every night (used by the backup container)
set -eu
umask 077

DIR=/backups
KEEP="${BACKUP_KEEP_DAYS:-14}"

run_once() {
  stamp=$(date +%Y%m%d-%H%M%S)
  mkdir -p "$DIR"
  tmp="$DIR/.db-$stamp.dump.tmp"
  # Custom format: compressed, and restorable table by table with pg_restore.
  pg_dump --format=custom --no-owner --file="$tmp"
  mv "$tmp" "$DIR/db-$stamp.dump"
  if [ -d /data/storage ]; then
    tar -czf "$DIR/.files-$stamp.tgz.tmp" -C /data storage
    mv "$DIR/.files-$stamp.tgz.tmp" "$DIR/files-$stamp.tgz"
  fi
  find "$DIR" -maxdepth 1 -type f \( -name 'db-*.dump' -o -name 'files-*.tgz' \) -mtime +"$KEEP" -delete
  find "$DIR" -maxdepth 1 -type f -name '.*.tmp' -mmin +120 -delete
  echo "backup: wrote db-$stamp.dump ($(du -h "$DIR/db-$stamp.dump" | cut -f1))"
}

case "${1:-once}" in
  once) run_once ;;
  loop)
    echo "backup: nightly backups enabled, keeping $KEEP days"
    last=""
    while :; do
      today=$(date +%Y%m%d)
      if [ "$(date +%H%M)" -ge 0230 ] && [ "$last" != "$today" ]; then
        if run_once; then last="$today"; else echo "backup: FAILED" >&2; fi
      fi
      sleep 600
    done ;;
  *) echo "usage: backup.sh once|loop" >&2; exit 2 ;;
esac
