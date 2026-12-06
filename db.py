import os
import sqlite3
from datetime import datetime, timedelta, timezone
from werkzeug.security import generate_password_hash

DB_PATH = os.environ.get("TFINDER_DB_PATH") or (
    "/tmp/tfinder.db"
    if os.environ.get("VERCEL")
    else os.path.join(os.path.dirname(__file__), "tfinder.db")
)


def get_conn():
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 15000;")
    return conn


def _iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def ago(minutes):
    return _iso(datetime.now(timezone.utc) - timedelta(minutes=minutes))


def init_db():
    os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
    conn = get_conn()
    cur = conn.cursor()
    cur.execute("PRAGMA journal_mode = WAL;")

    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('student','faculty','ta')),
            can_switch_ta INTEGER NOT NULL DEFAULT 0,
            roll_or_id TEXT NOT NULL,
            department TEXT NOT NULL,
            university TEXT NOT NULL DEFAULT 'FAST-NUCES (Chiniot-Faisalabad)',
            initials TEXT NOT NULL,
            avatar_data TEXT NOT NULL DEFAULT '',
            notify_enabled INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS faculty_profiles (
            user_id INTEGER PRIMARY KEY,
            status TEXT NOT NULL DEFAULT 'Available',
            status_note TEXT NOT NULL DEFAULT '',
            expected_free_time TEXT NOT NULL DEFAULT '',
            room TEXT NOT NULL DEFAULT '',
            show_room INTEGER NOT NULL DEFAULT 1,
            allow_visitors INTEGER NOT NULL DEFAULT 1,
            post_lecture_reminder INTEGER NOT NULL DEFAULT 1,
            office_hours TEXT NOT NULL DEFAULT 'Mon–Wed, 1:00–3:00 PM',
            updated_at TEXT NOT NULL,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS follows (
            student_id INTEGER NOT NULL,
            faculty_id INTEGER NOT NULL,
            PRIMARY KEY(student_id, faculty_id),
            FOREIGN KEY(student_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY(faculty_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS notify_subscriptions (
            student_id INTEGER NOT NULL,
            faculty_id INTEGER NOT NULL,
            PRIMARY KEY(student_id, faculty_id),
            FOREIGN KEY(student_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY(faculty_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS timetable_slots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            faculty_id INTEGER NOT NULL,
            day_label TEXT NOT NULL,
            slot_label TEXT NOT NULL,
            block_type TEXT NOT NULL DEFAULT 'Office Hours',
            room TEXT NOT NULL DEFAULT '',
            open_for_meetings INTEGER NOT NULL DEFAULT 1,
            FOREIGN KEY(faculty_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS meeting_requests (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_id INTEGER,
            visitor_name TEXT,
            visitor_contact TEXT,
            faculty_id INTEGER NOT NULL,
            slot_label TEXT NOT NULL,
            reason TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            suggested_slot TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'Pending',
            created_at TEXT NOT NULL,
            FOREIGN KEY(student_id) REFERENCES users(id) ON DELETE SET NULL,
            FOREIGN KEY(faculty_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            faculty_id INTEGER NOT NULL,
            ta_id INTEGER NOT NULL,
            course TEXT NOT NULL,
            title TEXT NOT NULL,
            instructions TEXT NOT NULL,
            due_label TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'Not completed',
            completion_note TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL,
            FOREIGN KEY(faculty_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY(ta_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sender_id INTEGER NOT NULL,
            receiver_id INTEGER NOT NULL,
            body TEXT NOT NULL,
            created_at TEXT NOT NULL,
            is_read INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY(sender_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY(receiver_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            title TEXT NOT NULL,
            body TEXT NOT NULL,
            notif_type TEXT NOT NULL DEFAULT 'info',
            is_read INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS password_resets (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT NOT NULL,
            token TEXT NOT NULL,
            used INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        """
    )

    user_cols = {r[1] for r in cur.execute("PRAGMA table_info(users)").fetchall()}
    if "avatar_data" not in user_cols:
        cur.execute("ALTER TABLE users ADD COLUMN avatar_data TEXT NOT NULL DEFAULT ''")
    fp_cols = {r[1] for r in cur.execute("PRAGMA table_info(faculty_profiles)").fetchall()}
    if "post_lecture_reminder" not in fp_cols:
        cur.execute("ALTER TABLE faculty_profiles ADD COLUMN post_lecture_reminder INTEGER NOT NULL DEFAULT 1")

    pr_cols = {r[1] for r in cur.execute("PRAGMA table_info(password_resets)").fetchall()}
    if "attempts" not in pr_cols:
        cur.execute("ALTER TABLE password_resets ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0")
    cur.executescript(
        """
        CREATE INDEX IF NOT EXISTS idx_users_email ON users(LOWER(email));
        CREATE INDEX IF NOT EXISTS idx_requests_faculty ON meeting_requests(faculty_id, status);
        CREATE INDEX IF NOT EXISTS idx_requests_student ON meeting_requests(student_id);
        CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages(receiver_id, sender_id);
        CREATE INDEX IF NOT EXISTS idx_notifs_user ON notifications(user_id, is_read);
        CREATE INDEX IF NOT EXISTS idx_tasks_ta ON tasks(ta_id);
        CREATE INDEX IF NOT EXISTS idx_slots_faculty ON timetable_slots(faculty_id);
        """
    )

    # Sample data is for local development only. Production starts empty.
    existing = cur.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    if existing == 0 and os.environ.get("TFINDER_SEED_DEMO") == "1":
        now = ago(0)
        demo_pw = generate_password_hash(os.environ.get("TFINDER_SEED_PASSWORD", "tfinder123"))

        users = [
            ("Hira Malik", "f240597@cfd.nu.edu.pk", demo_pw, "student", 1, "24F-0597", "Computer Science", "HM", now),
            ("Dr. Nadia Rauf", "nadia.rauf@cfd.nu.edu.pk", demo_pw, "faculty", 0, "FAC-204", "Computer Science", "NR", now),
            ("Dr. Hamid Raza", "hamid.raza@cfd.nu.edu.pk", demo_pw, "faculty", 0, "FAC-118", "Mathematics", "HR", now),
            ("Prof. Sana Iqbal", "sana.iqbal@cfd.nu.edu.pk", demo_pw, "faculty", 0, "FAC-302", "Software Engineering", "SI", now),
            ("Mr. Hannan Farooq", "hannan.farooq@cfd.nu.edu.pk", demo_pw, "faculty", 0, "FAC-105", "Computer Science", "HF", now),
            ("Abdur Raheem Subhani", "abdur.rahim@cfd.nu.edu.pk", demo_pw, "ta", 1, "24F-0514", "Computer Science", "AR", now),
            ("Muhammad Ali Irfan", "f240517@cfd.nu.edu.pk", demo_pw, "student", 0, "24F-0517", "Computer Science", "MA", now),
        ]
        cur.executemany(
            """
            INSERT INTO users (name, email, password_hash, role, can_switch_ta, roll_or_id, department, initials, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            users,
        )

        uid = {row["email"]: row["id"] for row in cur.execute("SELECT id, email FROM users")}

        faculty_rows = [
            (uid["nadia.rauf@cfd.nu.edu.pk"], "Available", "In Room 204 for office hours until 2:00 PM. Walk-ins welcome for CS3014 queries.", "Until 2:00 PM", "CS Faculty Block, Room 204", 1, 1, "Mon–Wed, 1:00–3:00 PM", ago(5)),
            (uid["hamid.raza@cfd.nu.edu.pk"], "In Class", "Teaching Linear Algebra lecture in Hall B.", "Free at 12:30 PM", "Academic Block, Room 118", 1, 1, "Tue–Thu, 11:00–1:00 PM", ago(60)),
            (uid["sana.iqbal@cfd.nu.edu.pk"], "Away", "Attending department curriculum meeting.", "Free tomorrow 10:00 AM", "SE Block, Room 302", 0, 1, "Mon–Fri, 10:00–11:30 AM", ago(2880)),
            (uid["hannan.farooq@cfd.nu.edu.pk"], "Available", "Available for project evaluations and CS3014 queries.", "Until 4:00 PM", "CS Faculty Block, Room 105", 1, 1, "Mon–Thu, 2:00–4:00 PM", ago(12)),
        ]
        cur.executemany(
            """
            INSERT INTO faculty_profiles (user_id, status, status_note, expected_free_time, room, show_room, allow_visitors, office_hours, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            faculty_rows,
        )

        hira_id = uid["f240597@cfd.nu.edu.pk"]
        ali_id = uid["f240517@cfd.nu.edu.pk"]
        nadia_id = uid["nadia.rauf@cfd.nu.edu.pk"]
        hamid_id = uid["hamid.raza@cfd.nu.edu.pk"]
        sana_id = uid["sana.iqbal@cfd.nu.edu.pk"]
        hannan_id = uid["hannan.farooq@cfd.nu.edu.pk"]
        ta_id = uid["abdur.rahim@cfd.nu.edu.pk"]

        cur.executemany(
            "INSERT INTO follows (student_id, faculty_id) VALUES (?, ?)",
            [(hira_id, nadia_id), (hira_id, hamid_id), (hira_id, sana_id)],
        )

        slots = [
            (nadia_id, "Tue", "Tue 10:30 AM", "Office Hours", "Room 204", 1),
            (nadia_id, "Tue", "Tue 11:30 AM", "Office Hours", "Room 204", 1),
            (nadia_id, "Tue", "Tue 1:00 PM", "Lecture", "CS-3014 Lab 2", 0),
            (nadia_id, "Wed", "Wed 9:00 AM", "Office Hours", "Room 204", 1),
            (nadia_id, "Wed", "Wed 1:30 PM", "Office Hours", "Room 204", 1),
            (hamid_id, "Tue", "Tue 12:30 PM", "Office Hours", "Room 118", 1),
            (hamid_id, "Thu", "Thu 11:00 AM", "Office Hours", "Room 118", 1),
            (hannan_id, "Wed", "Wed 2:30 PM", "Office Hours", "Room 105", 1),
            (hannan_id, "Thu", "Thu 3:00 PM", "Office Hours", "Room 105", 1),
        ]
        cur.executemany(
            "INSERT INTO timetable_slots (faculty_id, day_label, slot_label, block_type, room, open_for_meetings) VALUES (?, ?, ?, ?, ?, ?)",
            slots,
        )

        cur.executemany(
            """
            INSERT INTO meeting_requests (student_id, visitor_name, visitor_contact, faculty_id, slot_label, reason, description, suggested_slot, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (hira_id, None, None, nadia_id, "Tue 10:30 AM", "Assignment help", "Quiz 2 rubric clarification for CS3014 Section 5F.", "", "Pending", ago(10)),
                (hira_id, None, None, hannan_id, "Wed 2:30 PM", "Project advice", "Project demo feedback and review of the working app.", "", "Accepted", ago(1500)),
                (hira_id, None, None, hamid_id, "Tue 12:30 PM", "Grade query", "Midterm question 3 partial credit review.", "Thu 11:00 AM", "Suggested Time", ago(180)),
                (ali_id, None, None, nadia_id, "Tue 11:30 AM", "Project advice", "Final year project proposal feedback and group sign-off.", "", "Pending", ago(25)),
                (None, "Bilal Tariq (Parent)", "0300-7654321", nadia_id, "Visitor Inquiry", "Outside Visitor", "Regarding CS3014 semester attendance policy inquiry.", "", "Pending", ago(60)),
            ],
        )

        cur.executemany(
            """
            INSERT INTO tasks (faculty_id, ta_id, course, title, instructions, due_label, status, completion_note, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (nadia_id, ta_id, "CS3014 • Section 5F", "Grade Quiz 2 — Chapters 3–4", "Check all 45 Quiz 2 scripts using the updated rubric posted in Room 204. Flag any borderline scores under 50% for review before uploading marks.", "Today, 5:00 PM", "Not completed", "", ago(120)),
                (nadia_id, ta_id, "CS3014 • Section 5F", "Prepare Lab 6 Starter Repo", "Push starter templates and test cases for heuristic evaluation exercise.", "Tomorrow, 10:00 AM", "In Progress", "Repo created, adding sample rubric", ago(240)),
                (nadia_id, ta_id, "CS3014 • Section 5F", "Upload Lab 5 Solutions", "Post annotated PDF solutions on Google Classroom.", ago(1500), "Done", "Uploaded and announced to 5F", ago(1440)),
            ],
        )

        cur.executemany(
            "INSERT INTO messages (sender_id, receiver_id, body, created_at, is_read) VALUES (?, ?, ?, ?, ?)",
            [
                (hira_id, nadia_id, "Assalam-o-Alaikum Dr. Nadia, may I visit your office for Quiz 2 rubric clarification?", ago(75), 1),
                (nadia_id, hira_id, "Yes, please bring the Quiz 2 rubric to Room 204. I am available until 2:00 PM.", ago(73), 0),
                (hannan_id, hira_id, "I'll be free after the 11:30 CS3014 lecture.", ago(18), 0),
                (sana_id, hira_id, "Confirmed for Thursday at 2:00 PM.", ago(1500), 1),
            ],
        )

        cur.executemany(
            "INSERT INTO notifications (user_id, title, body, notif_type, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            [
                (nadia_id, "New Meeting Request", "Hira Malik (24F-0597) requested Tue 10:30 AM for Assignment help.", "request", 0, ago(10)),
                (nadia_id, "TA Task Completed", "Abdur Raheem marked 'Upload Lab 5 Solutions' as Done.", "task", 0, ago(1440)),
                (hira_id, "Meeting Accepted", "Mr. Hannan Farooq accepted your Wed 2:30 PM meeting request.", "meeting", 0, ago(1500)),
                (ta_id, "New TA Task Assigned", "Dr. Nadia Rauf assigned 'Grade Quiz 2 — Chapters 3–4' (Due Today, 5:00 PM).", "task", 0, ago(120)),
            ],
        )

    conn.commit()
    conn.close()
