"""Administrative console for a trusted Compose host. Requires Python 3."""
import argparse
import getpass
import json
import os
from pathlib import Path
import subprocess
import tempfile
import uuid

ROOT = Path(__file__).resolve().parent
COMPOSE = ["docker", "compose", "--env-file", str(ROOT / ".env"), "-f", str(ROOT / "docker-compose.yml")]


def main():
    parser = argparse.ArgumentParser(description="Back up the server or restore a dump to a new database.")
    parser.add_argument("action", choices=["backup", "restore"])
    parser.add_argument("path", type=Path, help="Existing backup directory or server dump to restore")
    args = parser.parse_args()
    os.umask(0o077)
    credentials = {"email": input("Account email: "), "password": getpass.getpass(),
                   "code": input("Two-factor code (empty if not enabled): ").strip(), "action": args.action}
    auth = (ROOT / "server-backup-auth.mjs").read_text(encoding="utf-8")
    subprocess.run(COMPOSE + ["exec", "-T", "api", "node", "--input-type=module", "-e", auth],
                   input=json.dumps(credentials).encode(), check=True)
    if args.action == "backup":
        directory = args.path.resolve(strict=True)
        with tempfile.NamedTemporaryFile(dir=directory, prefix=".partial-", delete=False) as output:
            partial = Path(output.name)
        try:
            with partial.open("wb") as output:
                command = 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"'
                subprocess.run(COMPOSE + ["exec", "-T", "postgres", "sh", "-ec", command], stdout=output, check=True)
            with partial.open("rb") as source:
                subprocess.run(COMPOSE + ["exec", "-T", "postgres", "pg_restore", "--file=/dev/null"], stdin=source, check=True)
            final = directory / ("passwshare-" + uuid.uuid4().hex + ".dump")
            partial.rename(final)
            print("Server dump:", final)
        finally:
            partial.unlink(missing_ok=True)
        return
    database = "passwshare_restore_" + uuid.uuid4().hex
    # createdb fails if the name exists. pg_restore publishes its changes in one transaction.
    with args.path.open("rb") as dump:
        command = 'createdb -U "$POSTGRES_USER" -T template0 "$1" && pg_restore --exit-on-error --single-transaction --no-owner --no-acl -U "$POSTGRES_USER" -d "$1"'
        subprocess.run(COMPOSE + ["exec", "-T", "postgres", "sh", "-ec", command, "restore", database],
                       stdin=dump, check=True)
    print("Restored database:", database)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        step = "Authorization" if "node" in error.cmd else "Database command"
        raise SystemExit(f"{step} failed (exit code {error.returncode}). Check the account, its permissions and the Compose stack.")
    except KeyboardInterrupt:
        raise SystemExit("Cancelled.")
