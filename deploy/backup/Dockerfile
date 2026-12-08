# Backup worker: pg_dump (same major version as the database) + restic.
FROM restic/restic:0.18.1 AS restic

FROM postgres:16-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY --from=restic /usr/bin/restic /usr/local/bin/restic
COPY backup.sh restore.sh restore-test.sh run-nightly.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/*.sh
ENTRYPOINT []
CMD ["run-nightly.sh"]
