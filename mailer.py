"""Outgoing email. Uses SMTP when configured; otherwise logs (dev only)."""
import logging
import os
import smtplib
import ssl
import threading
from email.message import EmailMessage

log = logging.getLogger("tfinder.mail")


def _deliver(msg: EmailMessage):
    host = os.environ["SMTP_HOST"]
    port = int(os.environ.get("SMTP_PORT", "587"))
    user = os.environ.get("SMTP_USER", "")
    password = os.environ.get("SMTP_PASSWORD", "")
    try:
        if port == 465:
            with smtplib.SMTP_SSL(host, port, context=ssl.create_default_context(), timeout=15) as s:
                if user:
                    s.login(user, password)
                s.send_message(msg)
        else:
            with smtplib.SMTP(host, port, timeout=15) as s:
                s.starttls(context=ssl.create_default_context())
                if user:
                    s.login(user, password)
                s.send_message(msg)
    except Exception:  # never crash a request because mail failed
        log.exception("Failed to send email to %s", msg["To"])


def send_email(to: str, subject: str, body: str, is_production: bool) -> bool:
    """Returns True if handed to an SMTP server (async), False if only logged."""
    if not os.environ.get("SMTP_HOST"):
        if is_production:
            log.error("SMTP_HOST is not set: email to %s was NOT sent.", to)
        else:
            log.warning("SMTP not configured. Email to %s\nSubject: %s\n%s", to, subject, body)
        return False
    msg = EmailMessage()
    msg["From"] = os.environ.get("MAIL_FROM", "TFinder <no-reply@tfinder.app>")
    msg["To"] = to
    msg["Subject"] = subject
    msg.set_content(body)
    threading.Thread(target=_deliver, args=(msg,), daemon=True).start()
    return True
