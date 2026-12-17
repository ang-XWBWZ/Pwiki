"""Offline experiment; invoke only from a trusted local wrapper."""
import argparse
import json
import sqlite3
import sys
from pathlib import Path
import re
import hashlib

CHECKS = {"table-structure", "fresh-rebuild", "second-network", "read-only-audit"}
FIELDS = {"id", "project", "persona", "check", "evidence", "sha256", "devices"}
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
HASH = re.compile(r"[a-f0-9]{64}")

def valid_id(value):
    return isinstance(value, str) and ID.fullmatch(value) is not None

def require(condition, reason):
    if not condition:
        raise ValueError(reason)

def open_log(path):
    db = sqlite3.connect(path, isolation_level=None)
    db.execute("""CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL
    )""")
    for action in ("UPDATE", "DELETE"):
        db.execute(f"""CREATE TRIGGER IF NOT EXISTS no_{action.lower()}
            BEFORE {action} ON events BEGIN SELECT RAISE(ABORT, 'append only'); END""")
    return db

def replay(db):
    history = {}
    for event, key, payload in db.execute("SELECT kind,id,payload FROM events ORDER BY seq"):
        body = json.loads(payload)
        if event == "candidate":
            require(key not in history, "duplicate history entry")
            history[key] = {"state": "candidate", "body": body}
        elif event == "approve":
            require(history[key]["state"] == "candidate", "invalid approval history")
            prior = body["supersedes"]
            if prior is not None:
                require(history[prior]["state"] == "approved", "invalid supersession history")
                history[prior]["state"] = "superseded"
            history[key]["state"] = "approved"
        elif event == "revoke":
            require(history[key]["state"] == "approved", "invalid revocation history")
            history[key]["state"] = "revoked"
        else:
            raise ValueError("unknown history event")
    return history

def scope(record):
    return tuple(record[k] for k in ("project", "persona", "check"))

def append(db, cmd, key, payload):
    db.execute("BEGIN IMMEDIATE")
    current = replay(db)
    if cmd == "candidate":
        require(set(payload) == FIELDS, "unexpected candidate fields")
        require(all(valid_id(payload[k]) for k in ("id","project","persona","evidence")), "invalid candidate ID")
        require(key not in current and payload["check"] in CHECKS, "duplicate candidate or unknown check")
        require(isinstance(payload["devices"], list) and all(valid_id(x) for x in payload["devices"]), "invalid devices")
        require(isinstance(payload["sha256"], str) and HASH.fullmatch(payload["sha256"]), "invalid revision")
    elif cmd == "approve":
        require(current[key]["state"] == "candidate", "candidate not awaiting approval")
        body = current[key]["body"]
        match = [i for i,x in current.items() if x["state"] == "approved" and scope(x["body"]) == scope(body)]
        require(match == ([payload["supersedes"]] if payload["supersedes"] else []), "must explicitly supersede current approval")
    elif cmd == "revoke":
        require(current[key]["state"] == "approved", "only an approved item can be revoked")
    db.execute("INSERT INTO events(kind,id,payload) VALUES(?,?,?)", (cmd,key,json.dumps(payload,sort_keys=True)))
    db.commit()

def select(db, host_config, binding):
    # Binding is selected by the trusted fixture launcher, never a request parameter.
    contexts = json.loads(host_config.read_text(encoding="utf-8"))
    context = contexts.get(binding, {})
    if context.get("enabled") is not True:
        return []
    project, persona, device = (context.get(k) for k in ("project", "persona", "device"))
    require(all(valid_id(x) for x in (project, persona, device)), "invalid host binding")
    evidence_dir = host_config.parent / "evidence" / project
    eligible = set()
    for item in replay(db).values():
        body = item["body"]
        if (item["state"] != "approved" or (body["project"], body["persona"]) != (project, persona)
                or (body["devices"] and device not in body["devices"])):
            continue
        evidence = evidence_dir / (body["evidence"] + ".txt")
        try:
            if evidence.is_symlink() or evidence.resolve().parent != evidence_dir.absolute():
                continue
            with evidence.open("rb") as f:
                digest = hashlib.file_digest(f, "sha256").hexdigest()
        except OSError:
            continue
        if digest == body["sha256"]:
            eligible.add(body["check"])
    return sorted(eligible)

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--log", type=Path, required=True)
    commands = p.add_subparsers(dest="cmd", required=True)
    commands.add_parser("candidate").add_argument("record", type=Path)
    approve = commands.add_parser("approve")
    approve.add_argument("id")
    approve.add_argument("--supersedes")
    commands.add_parser("revoke").add_argument("id")
    select_cmd = commands.add_parser("select")
    select_cmd.add_argument("host_config", type=Path)
    select_cmd.add_argument("binding")
    args = p.parse_args()
    db = None
    try:
        db = (sqlite3.connect(args.log.absolute().as_uri() + "?mode=ro", uri=True)
              if args.cmd == "select" else open_log(args.log))
        if args.cmd == "select":
            print(json.dumps({"checks": select(db, args.host_config.absolute(), args.binding)}))
        elif args.cmd == "candidate":
            body = json.loads(args.record.read_text(encoding="utf-8"))
            append(db, args.cmd, body["id"], body)
        else:
            append(db, args.cmd, args.id, {"supersedes": args.supersedes} if args.cmd == "approve" else {})
    except (ValueError, OSError, sqlite3.Error, KeyError, TypeError) as e:
        if args.cmd == "select":
            print('{"checks":[]}')
        print(f"lifecycle: {e}", file=sys.stderr)
        return 1
    finally:
        if db is not None:
            db.close()
    return 0

if __name__ == "__main__":
    sys.exit(main())
