import hashlib
import hmac
import logging
import os
import re
import secrets
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from functools import wraps
from flask import Flask, jsonify, render_template, request, session
from flask.json.provider import DefaultJSONProvider
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash
from db import get_conn, init_db
from mailer import send_email

IS_PROD = os.environ.get("TFINDER_ENV", "").lower() == "production" or bool(os.environ.get("RENDER"))
ALLOWED_DOMAINS = [d.strip().lower() for d in os.environ.get("TFINDER_ALLOWED_DOMAINS", "nu.edu.pk").split(",") if d.strip()]
ROLL_EMAIL_RE = re.compile(r"^[a-z]\d{6}@")  # student roll-number mailboxes, e.g. f240597@cfd.nu.edu.pk
RESET_TTL_MIN = 15


def load_or_create_secret():
    env_secret = os.environ.get("TFINDER_SECRET")
    if env_secret:
        return env_secret
    secret_file = os.path.join(os.path.dirname(__file__), ".env.local")
    if os.path.exists(secret_file):
        with open(secret_file, "r", encoding="utf-8") as f:
            for line in f:
                if line.startswith("TFINDER_SECRET="):
                    return line.split("=", 1)[1].strip()
    generated = secrets.token_hex(32)
    try:
        with open(secret_file, "w", encoding="utf-8") as f:
            f.write(f"TFINDER_SECRET={generated}\n")
    except OSError:
        pass
    return generated


ISO_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
TS_KEYS = {"created_at", "updated_at", "last_time", "faculty_updated"}


def utcnow():
    return datetime.now(timezone.utc)


def now_iso():
    return utcnow().strftime("%Y-%m-%dT%H:%M:%SZ")


def humanize(value):
    """Turn a stored UTC timestamp into 'just now', '5m ago', 'Yesterday', 'Mar 4'."""
    try:
        ts = datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except ValueError:
        return value
    secs = (utcnow() - ts).total_seconds()
    if secs < 60:
        return "just now"
    if secs < 3600:
        return f"{int(secs // 60)}m ago"
    if secs < 86400:
        return f"{int(secs // 3600)}h ago"
    if secs < 172800:
        return "Yesterday"
    if secs < 7 * 86400:
        return f"{int(secs // 86400)} days ago"
    return ts.strftime("%b %-d") if os.name != "nt" else ts.strftime("%b %d")


def _humanize_tree(obj):
    if isinstance(obj, dict):
        return {k: (humanize(v) if k in TS_KEYS and isinstance(v, str) and ISO_RE.match(v) else _humanize_tree(v)) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_humanize_tree(v) for v in obj]
    return obj


class TFinderJSON(DefaultJSONProvider):
    def dumps(self, obj, **kwargs):
        return super().dumps(_humanize_tree(obj), **kwargs)


app = Flask(__name__)
app.json = TFinderJSON(app)
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
app.secret_key = load_or_create_secret()
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = IS_PROD
app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(days=14)
app.config["MAX_CONTENT_LENGTH"] = 4 * 1024 * 1024  # profile photos etc.
logging.basicConfig(level=logging.INFO)


@app.after_request
def security_headers(resp):
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "same-origin"
    resp.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    if IS_PROD:
        resp.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    if request.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    return resp


# ---- tiny in-memory rate limiter (per process) ----
_hits = defaultdict(deque)


def rate_limited(key, limit, window_sec):
    now = time.time()
    q = _hits[key]
    while q and now - q[0] > window_sec:
        q.popleft()
    if len(q) >= limit:
        return True
    q.append(now)
    return False


def clear_hits(key):
    _hits.pop(key, None)


DUMMY_HASH = generate_password_hash(secrets.token_hex(8))


def email_allowed(email):
    domain = email.rsplit("@", 1)[-1]
    return any(domain == d or domain.endswith("." + d) for d in ALLOWED_DOMAINS)


def password_problem(pw):
    if len(pw) < 8:
        return "Password must be at least 8 characters."
    if not re.search(r"[A-Za-z]", pw) or not re.search(r"\d", pw):
        return "Use at least one letter and one number."
    if len(pw) > 128:
        return "Password is too long."
    return None

init_db()

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def now_label():
    return now_iso()


def make_initials(name: str) -> str:
    parts = [p for p in name.replace("Dr.", "").replace("Prof.", "").replace("Mr.", "").replace("Ms.", "").split() if p]
    if not parts:
        return "TF"
    if len(parts) == 1:
        return parts[0][:2].upper()
    return (parts[0][0] + parts[-1][0]).upper()


def current_user(conn):
    uid = session.get("user_id")
    if not uid:
        return None
    row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
    if not row:
        return None
    user = dict(row)
    user["active_role"] = session.get("active_role", user["role"])
    return user


def require_auth(roles=None):
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            conn = get_conn()
            user = current_user(conn)
            if not user:
                conn.close()
                return jsonify({"error": "Your session expired. Please log in again."}), 401
            if roles and user["active_role"] not in roles:
                conn.close()
                return jsonify({"error": f"Requires {' or '.join(roles)} workspace."}), 403
            try:
                return fn(conn, user, *args, **kwargs)
            finally:
                conn.close()
        return wrapper
    return decorator


@app.route("/health")
def health():
    return jsonify({"ok": True})


@app.route("/")
def index():
    return render_template("index.html")


# ---------------- AUTH ENDPOINTS ----------------

@app.route("/api/auth/me", methods=["GET"])
def api_me():
    conn = get_conn()
    try:
        user = current_user(conn)
        if not user:
            return jsonify({"authenticated": False}), 200
        unread_notifs = conn.execute(
            "SELECT COUNT(*) FROM notifications WHERE user_id = ? AND is_read = 0", (user["id"],)
        ).fetchone()[0]
        unread_msgs = conn.execute(
            "SELECT COUNT(*) FROM messages WHERE receiver_id = ? AND is_read = 0", (user["id"],)
        ).fetchone()[0]
        return jsonify({
            "authenticated": True,
            "user": {
                "id": user["id"],
                "name": user["name"],
                "email": user["email"],
                "role": user["role"],
                "active_role": user["active_role"],
                "can_switch_ta": bool(user["can_switch_ta"]),
                "roll_or_id": user["roll_or_id"],
                "department": user["department"],
                "university": user["university"],
                "initials": user["initials"],
                "avatar_data": user["avatar_data"],
                "notify_enabled": bool(user["notify_enabled"]),
                "unread_notifs": unread_notifs,
                "unread_msgs": unread_msgs,
            },
        })
    finally:
        conn.close()


@app.route("/api/auth/login", methods=["POST"])
def api_login():
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    selected_role = (data.get("role") or "").strip().lower()

    if not EMAIL_RE.match(email):
        return jsonify({"error": "Enter a valid university email address.", "field": "email"}), 400
    if not password:
        return jsonify({"error": "Enter your password.", "field": "password"}), 400

    ip = request.remote_addr or "?"
    key = f"login:{ip}:{email}"
    if rate_limited(key, 8, 15 * 60):
        return jsonify({"error": "Too many sign-in attempts. Try again in 15 minutes or reset your password."}), 429

    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM users WHERE LOWER(email) = ?", (email,)).fetchone()
        if not row:
            check_password_hash(DUMMY_HASH, password)  # keep timing similar
            return jsonify({"error": "Incorrect email or password."}), 401
        if not check_password_hash(row["password_hash"], password):
            return jsonify({"error": "Incorrect email or password."}), 401

        if selected_role in ("student", "faculty", "ta"):
            if row["role"] != selected_role and not (selected_role == "ta" and row["can_switch_ta"]) and not (selected_role == "student" and row["role"] == "ta"):
                return jsonify({"error": f"This account is registered as {'a TA' if row['role'] == 'ta' else 'a ' + row['role']}. Choose the {row['role'].upper() if row['role'] == 'ta' else row['role'].capitalize()} tab to sign in."}), 403
            active_role = selected_role
        else:
            active_role = row["role"]

        clear_hits(key)
        session.clear()
        session.permanent = True
        session["user_id"] = row["id"]
        session["active_role"] = active_role
        return jsonify({"ok": True, "active_role": active_role, "name": row["name"]})
    finally:
        conn.close()


@app.route("/api/auth/signup", methods=["POST"])
def api_signup():
    data = request.get_json(silent=True) or {}
    name = re.sub(r"\s+", " ", (data.get("name") or "")).strip()
    roll_or_id = (data.get("roll_or_id") or "").strip().upper()
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    role = (data.get("role") or "student").strip().lower()
    department = (data.get("department") or "Computer Science").strip()[:80]
    university = (data.get("university") or "FAST-NUCES (Chiniot-Faisalabad)").strip()[:80]

    if rate_limited(f"signup:{request.remote_addr}", 10, 3600):
        return jsonify({"error": "Too many sign-up attempts from this network. Try again later."}), 429
    if len(name) < 2 or len(name) > 80:
        return jsonify({"error": "Please enter your full name.", "field": "name"}), 400
    if not re.match(r"^[A-Za-z0-9\-]{3,20}$", roll_or_id):
        return jsonify({"error": "Enter a valid roll number or faculty ID (letters, numbers and dashes).", "field": "roll_or_id"}), 400
    if not EMAIL_RE.match(email):
        return jsonify({"error": "Enter a valid university email.", "field": "email"}), 400
    if not email_allowed(email):
        return jsonify({"error": "Use your official university email (for example name@cfd.nu.edu.pk).", "field": "email"}), 400
    problem = password_problem(password)
    if problem:
        return jsonify({"error": problem, "field": "password"}), 400
    if role not in ("student", "faculty", "ta"):
        return jsonify({"error": "Invalid role selected."}), 400
    if role == "faculty" and ROLL_EMAIL_RE.match(email):
        return jsonify({"error": "Student roll-number emails can't register as faculty. Use your staff email.", "field": "email"}), 400

    conn = get_conn()
    try:
        exists = conn.execute("SELECT id FROM users WHERE LOWER(email) = ?", (email,)).fetchone()
        if exists:
            return jsonify({"error": "An account with this email already exists. Try signing in instead.", "field": "email"}), 409

        initials = make_initials(name)
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO users (name, email, password_hash, role, can_switch_ta, roll_or_id, department, university, initials, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (name, email, generate_password_hash(password), role, 1 if role == "ta" else 0, roll_or_id, department, university, initials, now_iso()),
        )
        new_id = cur.lastrowid

        if role == "faculty":
            # Starts as "Away" with no fake details; the teacher sets status, room and slots themselves.
            cur.execute(
                """
                INSERT INTO faculty_profiles (user_id, status, status_note, expected_free_time, room, show_room, allow_visitors, office_hours, updated_at)
                VALUES (?, 'Away', '', '', '', 1, 1, '', ?)
                """,
                (new_id, now_iso()),
            )

        conn.commit()
        session.clear()
        session.permanent = True
        session["user_id"] = new_id
        session["active_role"] = role
        return jsonify({"ok": True, "active_role": role, "name": name}), 201
    finally:
        conn.close()


def _code_hash(email, code):
    return hashlib.sha256(f"{email}:{code}:{app.secret_key}".encode()).hexdigest()


@app.route("/api/auth/forgot-password", methods=["POST"])
def api_forgot_password():
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip().lower()
    if not EMAIL_RE.match(email):
        return jsonify({"error": "Enter a valid university email address."}), 400
    if rate_limited(f"forgot-ip:{request.remote_addr}", 10, 3600):
        return jsonify({"error": "Too many requests. Try again later."}), 429

    generic = {"ok": True, "message": f"If an account exists for {email}, we've emailed a 6-digit code. It expires in {RESET_TTL_MIN} minutes."}
    conn = get_conn()
    try:
        user = conn.execute("SELECT id, name FROM users WHERE LOWER(email) = ?", (email,)).fetchone()
        if not user or rate_limited(f"forgot:{email}", 1, 60):
            return jsonify(generic)  # same response whether or not the account exists
        code = f"{secrets.randbelow(10**6):06d}"
        conn.execute("UPDATE password_resets SET used = 1 WHERE LOWER(email) = ? AND used = 0", (email,))
        conn.execute(
            "INSERT INTO password_resets (email, token, created_at, attempts) VALUES (?, ?, ?, 0)",
            (email, _code_hash(email, code), now_iso()),
        )
        conn.commit()
        first = user["name"].split()[0] if user["name"] else "there"
        send_email(
            email,
            "Your TFinder password reset code",
            f"Hi {first},\n\nYour TFinder password reset code is {code}.\n"
            f"It expires in {RESET_TTL_MIN} minutes. If you didn't ask for this, you can ignore this email.\n\n- TFinder",
            IS_PROD,
        )
        return jsonify(generic)
    finally:
        conn.close()


@app.route("/api/auth/reset-password", methods=["POST"])
def api_reset_password():
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip().lower()
    code = re.sub(r"\D", "", data.get("code") or "")
    new_password = data.get("new_password") or ""

    problem = password_problem(new_password)
    if problem:
        return jsonify({"error": problem}), 400
    if rate_limited(f"reset-ip:{request.remote_addr}", 20, 3600):
        return jsonify({"error": "Too many attempts. Try again later."}), 429

    bad = jsonify({"error": "That code is invalid or has expired. Request a new one."}), 400
    conn = get_conn()
    try:
        row = conn.execute(
            "SELECT * FROM password_resets WHERE LOWER(email) = ? AND used = 0 ORDER BY id DESC LIMIT 1", (email,)
        ).fetchone()
        if not row:
            return bad
        try:
            created = datetime.strptime(row["created_at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        except ValueError:
            created = utcnow() - timedelta(days=1)
        if utcnow() - created > timedelta(minutes=RESET_TTL_MIN) or row["attempts"] >= 5:
            conn.execute("UPDATE password_resets SET used = 1 WHERE id = ?", (row["id"],))
            conn.commit()
            return bad
        if not hmac.compare_digest(row["token"], _code_hash(email, code)):
            conn.execute("UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?", (row["id"],))
            conn.commit()
            return bad

        conn.execute("UPDATE users SET password_hash = ? WHERE LOWER(email) = ?", (generate_password_hash(new_password), email))
        conn.execute("UPDATE password_resets SET used = 1 WHERE LOWER(email) = ?", (email,))
        conn.commit()
        clear_hits(f"login:{request.remote_addr}:{email}")
        return jsonify({"ok": True, "message": "Password updated. You can now sign in."})
    finally:
        conn.close()


@app.route("/api/auth/logout", methods=["POST"])
def api_logout():
    session.clear()
    return jsonify({"ok": True})


@app.route("/api/auth/switch-role", methods=["POST"])
@require_auth()
def api_switch_role(conn, user):
    data = request.get_json(silent=True) or {}
    target = (data.get("role") or "").strip().lower()
    if target not in ("student", "ta", "faculty"):
        return jsonify({"error": "Invalid role."}), 400
    if target == "faculty" and user["role"] != "faculty":
        return jsonify({"error": "Only faculty accounts can switch to the Faculty workspace."}), 403
    if target == "ta" and user["role"] != "ta" and not user["can_switch_ta"]:
        return jsonify({"error": "Your account does not have an active TA assignment."}), 403
    if target == "student" and user["role"] == "faculty":
        return jsonify({"error": "Faculty accounts cannot switch to Student mode."}), 403
    session["active_role"] = target
    return jsonify({"ok": True, "active_role": target})


# ---------------- VISITOR REQUEST (FR-02) ----------------

@app.route("/api/public/faculty-list", methods=["GET"])
def api_public_faculty_list():
    conn = get_conn()
    try:
        rows = conn.execute(
            """
            SELECT u.id, u.name, u.department, fp.status, fp.allow_visitors
            FROM users u
            JOIN faculty_profiles fp ON fp.user_id = u.id
            WHERE u.role = 'faculty' AND fp.allow_visitors = 1
            ORDER BY u.name
            """
        ).fetchall()
        return jsonify({"faculty": [dict(r) for r in rows]})
    finally:
        conn.close()


@app.route("/api/visitor-request", methods=["POST"])
def api_visitor_request():
    data = request.get_json(silent=True) or {}
    visitor_name = (data.get("name") or "").strip()
    visitor_contact = (data.get("contact") or "").strip()
    faculty_id = data.get("faculty_id")
    reason = (data.get("reason") or "").strip()

    if len(visitor_name) < 2 or len(visitor_contact) < 4 or not faculty_id or len(reason) < 5:
        return jsonify({"error": "Please fill in your name, contact info, faculty member, and a brief reason."}), 400

    conn = get_conn()
    try:
        fac = conn.execute(
            "SELECT u.id, u.name, fp.allow_visitors FROM users u JOIN faculty_profiles fp ON fp.user_id = u.id WHERE u.id = ?",
            (faculty_id,),
        ).fetchone()
        if not fac:
            return jsonify({"error": "Selected faculty member was not found."}), 404
        if not fac["allow_visitors"]:
            return jsonify({"error": f"{fac['name']} is currently not accepting outside visitor requests."}), 403

        conn.execute(
            """
            INSERT INTO meeting_requests (student_id, visitor_name, visitor_contact, faculty_id, slot_label, reason, description, status, created_at)
            VALUES (NULL, ?, ?, ?, 'Visitor Inquiry', 'Outside Visitor', ?, 'Pending', ?)
            """,
            (visitor_name, visitor_contact, faculty_id, reason, now_label()),
        )
        conn.execute(
            "INSERT INTO notifications (user_id, title, body, notif_type, created_at) VALUES (?, ?, ?, 'request', ?)",
            (faculty_id, "Visitor Contact Request", f"{visitor_name} ({visitor_contact}): {reason}", now_label()),
        )
        conn.commit()
        return jsonify({"ok": True, "faculty_name": fac["name"]}), 201
    finally:
        conn.close()


# ---------------- STUDENT ENDPOINTS ----------------

@app.route("/api/student/home", methods=["GET"])
@require_auth()
def api_student_home(conn, user):
    rows = conn.execute(
        """
        SELECT u.id, u.name, u.department, u.initials, u.avatar_data, fp.status, fp.expected_free_time, fp.room, fp.show_room, fp.updated_at
        FROM follows f
        JOIN users u ON u.id = f.faculty_id
        JOIN faculty_profiles fp ON fp.user_id = u.id
        WHERE f.student_id = ?
        ORDER BY CASE fp.status WHEN 'Available' THEN 0 WHEN 'In Class' THEN 1 WHEN 'In Meeting' THEN 2 ELSE 3 END, u.name
        """,
        (user["id"],),
    ).fetchall()
    return jsonify({"followed": [dict(r) for r in rows]})


@app.route("/api/faculty/search", methods=["GET"])
@require_auth()
def api_faculty_search(conn, user):
    q = (request.args.get("q") or "").strip().lower()
    dept = (request.args.get("dept") or "").strip().lower()

    sql = """
        SELECT u.id, u.name, u.department, u.initials, u.avatar_data, fp.status, fp.expected_free_time, fp.room, fp.show_room, fp.updated_at
        FROM users u
        JOIN faculty_profiles fp ON fp.user_id = u.id
        WHERE u.role = 'faculty'
    """
    params = []
    if q:
        sql += " AND (LOWER(u.name) LIKE ? OR LOWER(u.department) LIKE ?)"
        params.extend([f"%{q}%", f"%{q}%"])
    if dept and dept != "all":
        sql += " AND LOWER(u.department) = ?"
        params.append(dept)
    sql += " ORDER BY u.name"
    rows = conn.execute(sql, params).fetchall()
    return jsonify({"results": [dict(r) for r in rows]})


@app.route("/api/faculty/<int:faculty_id>", methods=["GET"])
@require_auth()
def api_faculty_detail(conn, user, faculty_id):
    fac = conn.execute(
        """
        SELECT u.id, u.name, u.email, u.department, u.initials, u.avatar_data,
               fp.status, fp.status_note, fp.expected_free_time, fp.room, fp.show_room, fp.office_hours, fp.updated_at
        FROM users u
        JOIN faculty_profiles fp ON fp.user_id = u.id
        WHERE u.id = ? AND u.role = 'faculty'
        """,
        (faculty_id,),
    ).fetchone()
    if not fac:
        return jsonify({"error": "Faculty member not found."}), 404

    is_following = conn.execute(
        "SELECT 1 FROM follows WHERE student_id = ? AND faculty_id = ?", (user["id"], faculty_id)
    ).fetchone() is not None
    notify_on = conn.execute(
        "SELECT 1 FROM notify_subscriptions WHERE student_id = ? AND faculty_id = ?", (user["id"], faculty_id)
    ).fetchone() is not None

    booked = {
        r["slot_label"]
        for r in conn.execute(
            "SELECT slot_label FROM meeting_requests WHERE faculty_id = ? AND status IN ('Pending', 'Accepted')",
            (faculty_id,),
        ).fetchall()
    }
    slots = [
        {**dict(s), "is_booked": s["slot_label"] in booked}
        for s in conn.execute(
            "SELECT id, day_label, slot_label, block_type, room, open_for_meetings FROM timetable_slots WHERE faculty_id = ? ORDER BY id",
            (faculty_id,),
        ).fetchall()
    ]

    data = dict(fac)
    if not data["show_room"]:
        data["room"] = "Hidden by faculty privacy settings"
    data["is_following"] = is_following
    data["notify_on"] = notify_on
    data["slots"] = slots
    return jsonify({"faculty": data})


@app.route("/api/faculty/<int:faculty_id>/follow", methods=["POST"])
@require_auth()
def api_toggle_follow(conn, user, faculty_id):
    exists = conn.execute("SELECT 1 FROM follows WHERE student_id = ? AND faculty_id = ?", (user["id"], faculty_id)).fetchone()
    if exists:
        conn.execute("DELETE FROM follows WHERE student_id = ? AND faculty_id = ?", (user["id"], faculty_id))
        following = False
    else:
        conn.execute("INSERT INTO follows (student_id, faculty_id) VALUES (?, ?)", (user["id"], faculty_id))
        following = True
    conn.commit()
    return jsonify({"ok": True, "is_following": following})


@app.route("/api/faculty/<int:faculty_id>/notify", methods=["POST"])
@require_auth()
def api_toggle_notify(conn, user, faculty_id):
    exists = conn.execute("SELECT 1 FROM notify_subscriptions WHERE student_id = ? AND faculty_id = ?", (user["id"], faculty_id)).fetchone()
    if exists:
        conn.execute("DELETE FROM notify_subscriptions WHERE student_id = ? AND faculty_id = ?", (user["id"], faculty_id))
        notify_on = False
    else:
        conn.execute("INSERT INTO notify_subscriptions (student_id, faculty_id) VALUES (?, ?)", (user["id"], faculty_id))
        notify_on = True
    conn.commit()
    return jsonify({"ok": True, "notify_on": notify_on})


@app.route("/api/faculty/<int:faculty_id>/at-office", methods=["POST"])
@require_auth()
def api_at_office(conn, user, faculty_id):
    fac = conn.execute("SELECT name FROM users WHERE id = ?", (faculty_id,)).fetchone()
    if not fac:
        return jsonify({"error": "Faculty not found."}), 404
    msg = f"I'm outside your office now ({user['roll_or_id']})."
    conn.execute(
        "INSERT INTO messages (sender_id, receiver_id, body, created_at) VALUES (?, ?, ?, ?)",
        (user["id"], faculty_id, msg, now_label()),
    )
    conn.execute(
        "INSERT INTO notifications (user_id, title, body, notif_type, created_at) VALUES (?, ?, ?, 'arrival', ?)",
        (faculty_id, "Student Outside Office", f"{user['name']} ({user['roll_or_id']}) is outside your office.", now_label()),
    )
    conn.commit()
    return jsonify({"ok": True, "message": f"Notification sent to {fac['name']}."})


@app.route("/api/meetings", methods=["POST"])
@require_auth()
def api_create_meeting(conn, user):
    data = request.get_json(silent=True) or {}
    faculty_id = data.get("faculty_id")
    slot_label = (data.get("slot_label") or "").strip()
    reason = (data.get("reason") or "").strip()
    description = (data.get("description") or "").strip()

    if not faculty_id or not slot_label or not reason:
        return jsonify({"error": "Please select a free time slot and a meeting reason."}), 400

    # FR-14: check slot is open and not already booked
    slot = conn.execute(
        "SELECT id FROM timetable_slots WHERE faculty_id = ? AND slot_label = ? AND open_for_meetings = 1",
        (faculty_id, slot_label),
    ).fetchone()
    if not slot:
        return jsonify({"error": "Selected slot is not open for student meetings."}), 400

    conflict = conn.execute(
        "SELECT id FROM meeting_requests WHERE faculty_id = ? AND slot_label = ? AND status IN ('Pending', 'Accepted')",
        (faculty_id, slot_label),
    ).fetchone()
    if conflict:
        return jsonify({"error": "This slot was already requested or booked. Pick another free slot."}), 409

    cur = conn.cursor()
    cur.execute(
        """
        INSERT INTO meeting_requests (student_id, faculty_id, slot_label, reason, description, status, created_at)
        VALUES (?, ?, ?, ?, ?, 'Pending', ?)
        """,
        (user["id"], faculty_id, slot_label, reason, description, now_label()),
    )
    req_id = cur.lastrowid
    cur.execute(
        "INSERT INTO notifications (user_id, title, body, notif_type, created_at) VALUES (?, ?, ?, 'request', ?)",
        (faculty_id, "New Meeting Request", f"{user['name']} ({user['roll_or_id']}) requested {slot_label} for {reason}.", now_label()),
    )
    conn.commit()
    return jsonify({"ok": True, "request_id": req_id}), 201


@app.route("/api/student/meetings", methods=["GET"])
@require_auth()
def api_student_meetings(conn, user):
    rows = conn.execute(
        """
        SELECT mr.*, u.name AS faculty_name, u.initials AS faculty_initials, u.department, fp.room, fp.show_room
        FROM meeting_requests mr
        JOIN users u ON u.id = mr.faculty_id
        JOIN faculty_profiles fp ON fp.user_id = u.id
        WHERE mr.student_id = ? AND mr.status != 'Cancelled'
        ORDER BY mr.id DESC
        """,
        (user["id"],),
    ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        if not d["show_room"]:
            d["room"] = "Hidden"
        out.append(d)
    return jsonify({"meetings": out})


@app.route("/api/meetings/<int:req_id>", methods=["PUT"])
@require_auth()
def api_edit_meeting(conn, user, req_id):
    data = request.get_json(silent=True) or {}
    reason = (data.get("reason") or "").strip()
    description = (data.get("description") or "").strip()
    mr = conn.execute("SELECT * FROM meeting_requests WHERE id = ? AND student_id = ?", (req_id, user["id"])).fetchone()
    if not mr:
        return jsonify({"error": "Meeting request not found."}), 404
    if mr["status"] != "Pending":
        return jsonify({"error": "Only pending requests can be edited."}), 400
    if not reason:
        return jsonify({"error": "Please select a meeting reason."}), 400
    conn.execute(
        "UPDATE meeting_requests SET reason = ?, description = ? WHERE id = ?",
        (reason, description, req_id),
    )
    conn.commit()
    return jsonify({"ok": True})


@app.route("/api/meetings/<int:req_id>/cancel", methods=["POST"])
@require_auth()
def api_cancel_meeting(conn, user, req_id):
    mr = conn.execute("SELECT * FROM meeting_requests WHERE id = ? AND student_id = ?", (req_id, user["id"])).fetchone()
    if not mr:
        return jsonify({"error": "Meeting request not found."}), 404
    conn.execute("UPDATE meeting_requests SET status = 'Cancelled' WHERE id = ?", (req_id,))
    conn.execute(
        "INSERT INTO notifications (user_id, title, body, notif_type, created_at) VALUES (?, ?, ?, 'info', ?)",
        (mr["faculty_id"], "Meeting Cancelled", f"{user['name']} cancelled the {mr['slot_label']} request.", now_label()),
    )
    conn.commit()
    return jsonify({"ok": True})


@app.route("/api/meetings/<int:req_id>/respond-suggestion", methods=["POST"])
@require_auth()
def api_respond_suggestion(conn, user, req_id):
    data = request.get_json(silent=True) or {}
    decision = (data.get("decision") or "").strip().lower()
    mr = conn.execute("SELECT * FROM meeting_requests WHERE id = ? AND student_id = ?", (req_id, user["id"])).fetchone()
    if not mr:
        return jsonify({"error": "Meeting request not found."}), 404
    if decision == "accept":
        new_slot = mr["suggested_slot"] or mr["slot_label"]
        conn.execute("UPDATE meeting_requests SET status = 'Accepted', slot_label = ? WHERE id = ?", (new_slot, req_id))
    else:
        conn.execute("UPDATE meeting_requests SET status = 'Declined' WHERE id = ?", (req_id,))
    conn.commit()
    return jsonify({"ok": True})


# ---------------- FACULTY ENDPOINTS ----------------

@app.route("/api/faculty/home", methods=["GET"])
@require_auth(roles=("faculty",))
def api_faculty_home(conn, user):
    prof = conn.execute("SELECT * FROM faculty_profiles WHERE user_id = ?", (user["id"],)).fetchone()
    reqs = conn.execute(
        """
        SELECT mr.*, u.name AS student_name, u.roll_or_id
        FROM meeting_requests mr
        LEFT JOIN users u ON u.id = mr.student_id
        WHERE mr.faculty_id = ? AND mr.status != 'Cancelled'
        ORDER BY CASE mr.status WHEN 'Pending' THEN 0 WHEN 'Suggested Time' THEN 1 WHEN 'Accepted' THEN 2 ELSE 3 END, mr.id DESC
        """,
        (user["id"],),
    ).fetchall()
    tas = conn.execute("SELECT id, name, roll_or_id FROM users WHERE role = 'ta' OR can_switch_ta = 1").fetchall()
    free_slots = conn.execute(
        "SELECT id, day_label, slot_label, room FROM timetable_slots WHERE faculty_id = ? AND open_for_meetings = 1 ORDER BY id",
        (user["id"],),
    ).fetchall()
    return jsonify({
        "profile": dict(prof) if prof else {},
        "requests": [dict(r) for r in reqs],
        "tas": [dict(t) for t in tas],
        "free_slots": [dict(s) for s in free_slots],
    })


@app.route("/api/faculty/status", methods=["POST"])
@require_auth(roles=("faculty",))
def api_faculty_update_status(conn, user):
    data = request.get_json(silent=True) or {}
    status = (data.get("status") or "").strip()
    expected_free_time = (data.get("expected_free_time") or "").strip()
    room = (data.get("room") or "").strip()
    status_note = (data.get("status_note") or "").strip()
    show_room = 1 if data.get("show_room", True) else 0

    allowed = {"Available", "In Class", "In Meeting", "Busy", "Away", "Not Specified"}
    if status not in allowed:
        return jsonify({"error": "Select a valid availability status."}), 400
    if status != "Available" and expected_free_time == "REQUIRED":
        return jsonify({"error": "Enter an expected return time before saving."}), 400

    office_hours = (data.get("office_hours") or "").strip()
    if office_hours:
        conn.execute(
            """
            UPDATE faculty_profiles
            SET status = ?, expected_free_time = ?, room = ?, status_note = ?, show_room = ?, office_hours = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
            WHERE user_id = ?
            """,
            (status, expected_free_time, room, status_note, show_room, office_hours, user["id"]),
        )
    else:
        conn.execute(
            """
            UPDATE faculty_profiles
            SET status = ?, expected_free_time = ?, room = ?, status_note = ?, show_room = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')
            WHERE user_id = ?
            """,
            (status, expected_free_time, room, status_note, show_room, user["id"]),
        )

    if status == "Available":
        subs = conn.execute("SELECT student_id FROM notify_subscriptions WHERE faculty_id = ?", (user["id"],)).fetchall()
        for s in subs:
            conn.execute(
                "INSERT INTO notifications (user_id, title, body, notif_type, created_at) VALUES (?, ?, ?, 'availability', ?)",
                (s["student_id"], "Faculty Now Available", f"{user['name']} is now Available.", now_label()),
            )
        conn.execute("DELETE FROM notify_subscriptions WHERE faculty_id = ?", (user["id"],))

    conn.commit()
    return jsonify({"ok": True, "status": status})


@app.route("/api/faculty/requests/<int:req_id>/respond", methods=["POST"])
@require_auth(roles=("faculty",))
def api_faculty_respond_request(conn, user, req_id):
    data = request.get_json(silent=True) or {}
    action = (data.get("action") or "").strip().lower()
    suggested_slot = (data.get("suggested_slot") or "").strip()

    mr = conn.execute("SELECT * FROM meeting_requests WHERE id = ? AND faculty_id = ?", (req_id, user["id"])).fetchone()
    if not mr:
        return jsonify({"error": "Request not found."}), 404

    if action == "accept":
        conn.execute("UPDATE meeting_requests SET status = 'Accepted' WHERE id = ?", (req_id,))
        if mr["student_id"]:
            conn.execute(
                "INSERT INTO notifications (user_id, title, body, notif_type, created_at) VALUES (?, ?, ?, 'meeting', ?)",
                (mr["student_id"], "Meeting Accepted", f"{user['name']} accepted your {mr['slot_label']} meeting.", now_label()),
            )
    elif action == "decline":
        conn.execute("UPDATE meeting_requests SET status = 'Declined' WHERE id = ?", (req_id,))
        if mr["student_id"]:
            conn.execute(
                "INSERT INTO notifications (user_id, title, body, notif_type, created_at) VALUES (?, ?, ?, 'meeting', ?)",
                (mr["student_id"], "Meeting Declined", f"{user['name']} declined your {mr['slot_label']} request.", now_label()),
            )
    elif action == "suggest":
        if not suggested_slot:
            return jsonify({"error": "Choose an alternate slot to suggest."}), 400
        conn.execute("UPDATE meeting_requests SET status = 'Suggested Time', suggested_slot = ? WHERE id = ?", (suggested_slot, req_id))
        if mr["student_id"]:
            conn.execute(
                "INSERT INTO notifications (user_id, title, body, notif_type, created_at) VALUES (?, ?, ?, 'meeting', ?)",
                (mr["student_id"], "Alternate Time Suggested", f"{user['name']} suggested {suggested_slot}.", now_label()),
            )
    elif action == "undo":
        conn.execute("UPDATE meeting_requests SET status = 'Pending' WHERE id = ?", (req_id,))
    else:
        return jsonify({"error": "Invalid action."}), 400

    conn.commit()
    return jsonify({"ok": True})


@app.route("/api/faculty/schedule", methods=["GET"])
@require_auth(roles=("faculty",))
def api_faculty_schedule(conn, user):
    slots = conn.execute(
        "SELECT * FROM timetable_slots WHERE faculty_id = ? ORDER BY id", (user["id"],)
    ).fetchall()
    prof = conn.execute(
        "SELECT post_lecture_reminder, office_hours FROM faculty_profiles WHERE user_id = ?", (user["id"],)
    ).fetchone()
    return jsonify({
        "slots": [dict(s) for s in slots],
        "post_lecture_reminder": bool(prof["post_lecture_reminder"]) if prof else True,
        "office_hours": prof["office_hours"] if prof else "",
    })


@app.route("/api/faculty/schedule/add", methods=["POST"])
@require_auth(roles=("faculty",))
def api_faculty_schedule_add(conn, user):
    data = request.get_json(silent=True) or {}
    day_label = (data.get("day_label") or "").strip()
    time_label = (data.get("time_label") or "").strip()
    block_type = (data.get("block_type") or "Office Hours").strip()
    room = (data.get("room") or "Room 204").strip()
    if day_label not in ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat"):
        return jsonify({"error": "Select a valid day (Mon–Sat)."}), 400
    if len(time_label) < 3:
        return jsonify({"error": "Enter a valid time (e.g., 2:30 PM)."}), 400
    if block_type not in ("Office Hours", "Lecture", "Busy"):
        return jsonify({"error": "Invalid slot type."}), 400
    slot_label = time_label if time_label.startswith(day_label) else f"{day_label} {time_label}"
    exists = conn.execute(
        "SELECT id FROM timetable_slots WHERE faculty_id = ? AND slot_label = ?",
        (user["id"], slot_label),
    ).fetchone()
    if exists:
        return jsonify({"error": f"{slot_label} is already on your timetable."}), 409
    open_for_meetings = 1 if block_type == "Office Hours" else 0
    cur = conn.cursor()
    cur.execute(
        "INSERT INTO timetable_slots (faculty_id, day_label, slot_label, block_type, room, open_for_meetings) VALUES (?, ?, ?, ?, ?, ?)",
        (user["id"], day_label, slot_label, block_type, room, open_for_meetings),
    )
    conn.commit()
    return jsonify({"ok": True, "slot_id": cur.lastrowid}), 201


@app.route("/api/faculty/schedule/<int:slot_id>", methods=["DELETE"])
@require_auth(roles=("faculty",))
def api_faculty_schedule_delete(conn, user, slot_id):
    slot = conn.execute("SELECT * FROM timetable_slots WHERE id = ? AND faculty_id = ?", (slot_id, user["id"])).fetchone()
    if not slot:
        return jsonify({"error": "Slot not found."}), 404
    booked = conn.execute(
        "SELECT id FROM meeting_requests WHERE faculty_id = ? AND slot_label = ? AND status = 'Accepted'",
        (user["id"], slot["slot_label"]),
    ).fetchone()
    if booked:
        return jsonify({"error": "Cannot delete a slot with an accepted meeting. Decline or reschedule the meeting first."}), 409
    conn.execute("DELETE FROM timetable_slots WHERE id = ?", (slot_id,))
    conn.commit()
    return jsonify({"ok": True})


@app.route("/api/faculty/schedule/reminder", methods=["POST"])
@require_auth(roles=("faculty",))
def api_faculty_schedule_reminder(conn, user):
    data = request.get_json(silent=True) or {}
    enabled = 1 if data.get("enabled", True) else 0
    conn.execute("UPDATE faculty_profiles SET post_lecture_reminder = ? WHERE user_id = ?", (enabled, user["id"]))
    conn.commit()
    return jsonify({"ok": True, "enabled": bool(enabled)})


@app.route("/api/faculty/schedule/toggle", methods=["POST"])
@require_auth(roles=("faculty",))
def api_faculty_schedule_toggle(conn, user):
    data = request.get_json(silent=True) or {}
    slot_id = data.get("slot_id")
    slot = conn.execute("SELECT * FROM timetable_slots WHERE id = ? AND faculty_id = ?", (slot_id, user["id"])).fetchone()
    if not slot:
        return jsonify({"error": "Slot not found."}), 404
    if slot["block_type"] == "Lecture":
        return jsonify({"error": "Scheduled lectures cannot be opened for student meetings."}), 400
    new_val = 0 if slot["open_for_meetings"] else 1
    new_type = "Office Hours" if new_val else "Busy"
    conn.execute("UPDATE timetable_slots SET open_for_meetings = ?, block_type = ? WHERE id = ?", (new_val, new_type, slot_id))
    conn.commit()
    return jsonify({"ok": True, "open_for_meetings": bool(new_val)})


@app.route("/api/faculty/privacy", methods=["POST"])
@require_auth(roles=("faculty",))
def api_faculty_privacy(conn, user):
    data = request.get_json(silent=True) or {}
    show_room = 1 if data.get("show_room", True) else 0
    allow_visitors = 1 if data.get("allow_visitors", True) else 0
    conn.execute(
        "UPDATE faculty_profiles SET show_room = ?, allow_visitors = ? WHERE user_id = ?",
        (show_room, allow_visitors, user["id"]),
    )
    conn.commit()
    return jsonify({"ok": True})


@app.route("/api/faculty/tasks", methods=["GET"])
@require_auth(roles=("faculty",))
def api_faculty_list_tasks(conn, user):
    rows = conn.execute(
        """
        SELECT t.*, ta.name AS ta_name, ta.roll_or_id AS ta_roll
        FROM tasks t
        JOIN users ta ON ta.id = t.ta_id
        WHERE t.faculty_id = ?
        ORDER BY t.id DESC
        """,
        (user["id"],),
    ).fetchall()
    return jsonify({"tasks": [dict(r) for r in rows]})


@app.route("/api/faculty/tasks", methods=["POST"])
@require_auth(roles=("faculty",))
def api_faculty_create_task(conn, user):
    data = request.get_json(silent=True) or {}
    ta_id = data.get("ta_id")
    course = (data.get("course") or "CS3014 • Section 5F").strip()
    title = (data.get("title") or "").strip()
    instructions = (data.get("instructions") or "").strip()
    due_label = (data.get("due_label") or "").strip()

    if len(title) < 4 or not due_label or not ta_id:
        return jsonify({"error": "Please select a TA, enter a task title (min 4 chars), and specify a due date."}), 400

    conn.execute(
        """
        INSERT INTO tasks (faculty_id, ta_id, course, title, instructions, due_label, status, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'Not completed', strftime('%Y-%m-%dT%H:%M:%SZ','now'))
        """,
        (user["id"], ta_id, course, title, instructions or "Follow course rubric guidelines.", due_label, ),
    )
    conn.execute(
        "INSERT INTO notifications (user_id, title, body, notif_type, created_at) VALUES (?, ?, ?, 'task', ?)",
        (ta_id, "New TA Task Assigned", f"{user['name']} assigned '{title}' (Due {due_label}).", now_label()),
    )
    conn.commit()
    return jsonify({"ok": True}), 201


@app.route("/api/faculty/tasks/<int:task_id>", methods=["PUT"])
@require_auth(roles=("faculty",))
def api_faculty_edit_task(conn, user, task_id):
    data = request.get_json(silent=True) or {}
    t = conn.execute("SELECT * FROM tasks WHERE id = ? AND faculty_id = ?", (task_id, user["id"])).fetchone()
    if not t:
        return jsonify({"error": "Task not found."}), 404
    course = (data.get("course") or t["course"]).strip()
    title = (data.get("title") or "").strip()
    instructions = (data.get("instructions") or "").strip()
    due_label = (data.get("due_label") or "").strip()
    ta_id = data.get("ta_id") or t["ta_id"]
    if len(title) < 4 or not due_label:
        return jsonify({"error": "Task title (min 4 chars) and due date are required."}), 400
    conn.execute(
        "UPDATE tasks SET ta_id = ?, course = ?, title = ?, instructions = ?, due_label = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?",
        (ta_id, course, title, instructions or t["instructions"], due_label, task_id),
    )
    conn.commit()
    return jsonify({"ok": True})


@app.route("/api/faculty/tasks/<int:task_id>", methods=["DELETE"])
@require_auth(roles=("faculty",))
def api_faculty_delete_task(conn, user, task_id):
    t = conn.execute("SELECT * FROM tasks WHERE id = ? AND faculty_id = ?", (task_id, user["id"])).fetchone()
    if not t:
        return jsonify({"error": "Task not found."}), 404
    conn.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
    conn.commit()
    return jsonify({"ok": True})


# ---------------- TA ENDPOINTS ----------------

@app.route("/api/ta/home", methods=["GET"])
@require_auth(roles=("ta",))
def api_ta_home(conn, user):
    tasks = conn.execute(
        """
        SELECT t.*, f.name AS faculty_name, fp.status AS faculty_status, fp.room AS faculty_room, fp.updated_at AS faculty_updated
        FROM tasks t
        JOIN users f ON f.id = t.faculty_id
        JOIN faculty_profiles fp ON fp.user_id = f.id
        WHERE t.ta_id = ?
        ORDER BY CASE t.status WHEN 'Not completed' THEN 0 WHEN 'In Progress' THEN 1 ELSE 2 END, t.id DESC
        """,
        (user["id"],),
    ).fetchall()
    supervisor = None
    if tasks:
        supervisor = conn.execute(
            """
            SELECT u.id, u.name, u.department, fp.status, fp.room, fp.show_room, fp.updated_at
            FROM users u
            JOIN faculty_profiles fp ON fp.user_id = u.id
            WHERE u.id = ?
            """,
            (tasks[0]["faculty_id"],),
        ).fetchone()
    if not supervisor:
        supervisor = conn.execute(
            """
            SELECT u.id, u.name, u.department, fp.status, fp.room, fp.show_room, fp.updated_at
            FROM users u
            JOIN faculty_profiles fp ON fp.user_id = u.id
            WHERE u.role = 'faculty'
            ORDER BY CASE WHEN u.department = ? THEN 0 ELSE 1 END, u.id
            LIMIT 1
            """,
            (user["department"],),
        ).fetchone()
    return jsonify({
        "tasks": [dict(t) for t in tasks],
        "supervisor": dict(supervisor) if supervisor else None,
    })


@app.route("/api/ta/tasks/<int:task_id>/status", methods=["POST"])
@require_auth(roles=("ta",))
def api_ta_update_task(conn, user, task_id):
    data = request.get_json(silent=True) or {}
    status = (data.get("status") or "").strip()
    note = (data.get("completion_note") or "").strip()
    if status not in ("Not completed", "In Progress", "Done"):
        return jsonify({"error": "Invalid task status."}), 400
    t = conn.execute("SELECT * FROM tasks WHERE id = ? AND ta_id = ?", (task_id, user["id"])).fetchone()
    if not t:
        return jsonify({"error": "Task not found."}), 404
    conn.execute(
        "UPDATE tasks SET status = ?, completion_note = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ','now') WHERE id = ?",
        (status, note, task_id),
    )
    if status == "Done":
        conn.execute(
            "INSERT INTO notifications (user_id, title, body, notif_type, created_at) VALUES (?, ?, ?, 'task', ?)",
            (t["faculty_id"], "TA Task Completed", f"{user['name']} marked '{t['title']}' as Done.", now_label()),
        )
    conn.commit()
    return jsonify({"ok": True})


# ---------------- MESSAGES, NOTIFICATIONS & PROFILE ----------------

@app.route("/api/messages", methods=["GET"])
@require_auth()
def api_conversations(conn, user):
    peers = conn.execute(
        """
        SELECT DISTINCT u.id, u.name, u.role, u.can_switch_ta, u.initials, u.avatar_data, u.department,
               COALESCE(fp.status, '') AS faculty_status
        FROM users u
        LEFT JOIN faculty_profiles fp ON fp.user_id = u.id
        WHERE u.id != ?
        ORDER BY CASE u.role WHEN 'faculty' THEN 0 ELSE 1 END, u.name
        """,
        (user["id"],),
    ).fetchall()

    convs = []
    for p in peers:
        last_msg = conn.execute(
            """
            SELECT body, created_at, sender_id, is_read FROM messages
            WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
            ORDER BY id DESC LIMIT 1
            """,
            (user["id"], p["id"], p["id"], user["id"]),
        ).fetchone()
        unread = conn.execute(
            "SELECT COUNT(*) FROM messages WHERE sender_id = ? AND receiver_id = ? AND is_read = 0",
            (p["id"], user["id"]),
        ).fetchone()[0]
        if last_msg or p["role"] == "faculty" or (user["active_role"] == "faculty" and (p["role"] == "ta" or p["can_switch_ta"])):
            convs.append({
                "peer_id": p["id"],
                "name": p["name"],
                "role": p["role"].capitalize(),
                "initials": p["initials"],
                "avatar_data": p["avatar_data"],
                "faculty_status": p["faculty_status"],
                "last_body": last_msg["body"] if last_msg else "Start an academic conversation",
                "last_time": last_msg["created_at"] if last_msg else "",
                "unread": unread,
            })
    return jsonify({"conversations": convs})


@app.route("/api/messages/<int:peer_id>", methods=["GET"])
@require_auth()
def api_thread(conn, user, peer_id):
    peer = conn.execute(
        """
        SELECT u.id, u.name, u.role, u.initials, u.avatar_data, COALESCE(fp.status, '') AS faculty_status, COALESCE(fp.room, '') AS room, COALESCE(fp.show_room, 1) AS show_room
        FROM users u LEFT JOIN faculty_profiles fp ON fp.user_id = u.id
        WHERE u.id = ?
        """,
        (peer_id,),
    ).fetchone()
    if not peer:
        return jsonify({"error": "User not found."}), 404
    conn.execute("UPDATE messages SET is_read = 1 WHERE sender_id = ? AND receiver_id = ?", (peer_id, user["id"]))
    conn.commit()
    msgs = conn.execute(
        """
        SELECT * FROM messages
        WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
        ORDER BY id ASC
        """,
        (user["id"], peer_id, peer_id, user["id"]),
    ).fetchall()
    return jsonify({"peer": dict(peer), "messages": [dict(m) for m in msgs]})


@app.route("/api/messages/<int:peer_id>", methods=["POST"])
@require_auth()
def api_send_message(conn, user, peer_id):
    data = request.get_json(silent=True) or {}
    body = (data.get("body") or "").strip()
    if not body or len(body) > 300:
        return jsonify({"error": "Message must be between 1 and 300 characters."}), 400
    conn.execute(
        "INSERT INTO messages (sender_id, receiver_id, body, created_at) VALUES (?, ?, ?, ?)",
        (user["id"], peer_id, body, now_label()),
    )
    conn.commit()
    return jsonify({"ok": True}), 201


@app.route("/api/notifications", methods=["GET"])
@require_auth()
def api_notifications(conn, user):
    rows = conn.execute(
        "SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 30", (user["id"],)
    ).fetchall()
    return jsonify({"notifications": [dict(r) for r in rows]})


@app.route("/api/notifications/read-all", methods=["POST"])
@require_auth()
def api_notifications_read_all(conn, user):
    conn.execute("UPDATE notifications SET is_read = 1 WHERE user_id = ?", (user["id"],))
    conn.commit()
    return jsonify({"ok": True})


@app.route("/api/profile/preferences", methods=["POST"])
@require_auth()
def api_profile_prefs(conn, user):
    data = request.get_json(silent=True) or {}
    notify_enabled = 1 if data.get("notify_enabled", True) else 0
    conn.execute("UPDATE users SET notify_enabled = ? WHERE id = ?", (notify_enabled, user["id"]))
    conn.commit()
    return jsonify({"ok": True, "notify_enabled": bool(notify_enabled)})


@app.route("/api/profile/update", methods=["POST"])
@require_auth()
def api_profile_update(conn, user):
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or user["name"]).strip()
    department = (data.get("department") or user["department"]).strip()
    university = (data.get("university") or user["university"]).strip()
    avatar_data = data.get("avatar_data")
    if len(name) < 2:
        return jsonify({"error": "Full name must be at least 2 characters."}), 400
    if len(department) < 2:
        return jsonify({"error": "Department is required."}), 400
    initials = make_initials(name)
    if avatar_data is not None:
        if len(avatar_data) > 700000:
            return jsonify({"error": "Profile photo is too large (max ~500 KB)."}), 400
        conn.execute(
            "UPDATE users SET name = ?, department = ?, university = ?, initials = ?, avatar_data = ? WHERE id = ?",
            (name, department, university, initials, avatar_data, user["id"]),
        )
    else:
        conn.execute(
            "UPDATE users SET name = ?, department = ?, university = ?, initials = ? WHERE id = ?",
            (name, department, university, initials, user["id"]),
        )
    conn.commit()
    return jsonify({"ok": True, "name": name, "initials": initials})


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5055))
    host = "0.0.0.0" if os.environ.get("PORT") else "127.0.0.1"
    app.run(host=host, port=port, debug=False)
