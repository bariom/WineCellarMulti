"""Read merchant newsletters from the Vinaris mailbox into offer drafts (systemd timer)."""

from __future__ import annotations

import json
import logging
import sys

from app.db.session import SessionLocal
from app.services.offer_mail import MailboxError, collect_offer_mail, configured


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if not configured():
        print(json.dumps({"status": "not_configured"}))
        return 0
    with SessionLocal() as db:
        try:
            run = collect_offer_mail(db)
        except MailboxError as exc:
            print(json.dumps({"status": "failed", "error": str(exc)}))
            return 1
    print(json.dumps({"status": "ok", **run.as_dict()}, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main())
