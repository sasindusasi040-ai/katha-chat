"""SQLite data layer, phone normalization, and scrypt authentication for Katha Chat."""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
from typing import Any, Optional

DB_PATH = os.environ.get(
    "KATHA_DB_PATH",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "katha.db"),
)

AVATAR_COLORS = [
    "#00a884",
    "#0288d1",
    "#7c4dff",
    "#e91e63",
    "#ff7043",
    "#26a69a",
    "#5c6bc0",
    "#ef5350",
    "#ab47bc",
    "#29b6f6",
]


def now_ms() -> int:
    return int(time.time() * 1000)


def normalize_phone(raw: str, default_country: str = "+94") -> Optional[str]:
    """Normalize any local or international phone number into E.164 format (+digits)."""
    if not raw or not isinstance(raw, str):
        return None
    cleaned = re.sub(r"[\s\-\(\)\.]+", "", raw.strip())
    if not cleaned:
        return None

    cc = re.sub(r"\D", "", default_country or "94") or "94"

    if cleaned.startswith("+"):
        digits = re.sub(r"\D", "", cleaned[1:])
        result = f"+{digits}"
    elif cleaned.startswith("00"):
        digits = re.sub(r"\D", "", cleaned[2:])
        result = f"+{digits}"
    elif cleaned.startswith("0"):
        # Local number e.g. 0771234567 -> +94771234567
        digits = re.sub(r"\D", "", cleaned[1:])
        result = f"+{cc}{digits}"
    else:
        digits = re.sub(r"\D", "", cleaned)
        # If user omitted + on a full international number (11-15 digits) keep it
        if len(digits) >= 11:
            result = f"+{digits}"
        elif digits.startswith(cc) and len(digits) >= len(cc) + 7:
            result = f"+{digits}"
        else:
            result = f"+{cc}{digits}"

    only_digits = result[1:]
    if not only_digits.isdigit() or not (7 <= len(only_digits) <= 15):
        return None
    return result


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, salt_hex, hash_hex = stored.split("$", 2)
        if scheme != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(hash_hex)
        dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
        return hmac.compare_digest(dk, expected)
    except Exception:
        return False


def pick_color(seed: str) -> str:
    digest = hashlib.sha256(seed.encode("utf-8")).digest()
    return AVATAR_COLORS[digest[0] % len(AVATAR_COLORS)]


def get_conn() -> sqlite3.Connection:
    parent = os.path.dirname(os.path.abspath(DB_PATH))
    if parent:
        os.makedirs(parent, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    phone TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    about TEXT NOT NULL DEFAULT 'Hey there! I am using Katha.',
    avatar_url TEXT NOT NULL DEFAULT '',
    avatar_color TEXT NOT NULL DEFAULT '#00a884',
    password_hash TEXT NOT NULL,
    last_seen INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL CHECK (type IN ('direct', 'group')),
    title TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    avatar_url TEXT NOT NULL DEFAULT '',
    avatar_color TEXT NOT NULL DEFAULT '#00a884',
    created_by INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS conversation_members (
    conversation_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
    joined_at INTEGER NOT NULL,
    last_read_msg_id INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (conversation_id, user_id),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL,
    sender_id INTEGER,
    msg_type TEXT NOT NULL DEFAULT 'text' CHECK (msg_type IN ('text', 'image', 'voice', 'call', 'system')),
    body TEXT NOT NULL DEFAULT '',
    media_url TEXT NOT NULL DEFAULT '',
    media_meta TEXT NOT NULL DEFAULT '{}',
    reply_to_id INTEGER,
    created_at INTEGER NOT NULL,
    edited_at INTEGER,
    deleted_for_all INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (reply_to_id) REFERENCES messages(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS message_receipts (
    message_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    delivered_at INTEGER,
    read_at INTEGER,
    PRIMARY KEY (message_id, user_id),
    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS message_reactions (
    message_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    emoji TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id),
    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS call_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER,
    caller_id INTEGER NOT NULL,
    callee_id INTEGER NOT NULL,
    call_type TEXT NOT NULL CHECK (call_type IN ('audio', 'video')),
    status TEXT NOT NULL CHECK (status IN ('completed', 'missed', 'declined', 'busy')),
    duration_sec INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL,
    FOREIGN KEY (caller_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (callee_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_conv_id ON messages(conversation_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_conv_members_user ON conversation_members(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_call_logs_users ON call_logs(caller_id, callee_id, created_at DESC);
"""


def init_db() -> sqlite3.Connection:
    conn = get_conn()
    conn.executescript(SCHEMA_SQL)
    conn.commit()
    return conn


def public_user(row: sqlite3.Row, online_ids: Optional[set[int]] = None) -> dict[str, Any]:
    uid = int(row["id"])
    return {
        "id": uid,
        "phone": row["phone"],
        "name": row["name"],
        "about": row["about"],
        "avatar_url": row["avatar_url"] or "",
        "avatar_color": row["avatar_color"] or "#00a884",
        "last_seen": row["last_seen"],
        "online": (uid in online_ids) if online_ids is not None else False,
    }


def _safe_json(raw: str) -> dict[str, Any]:
    try:
        parsed = json.loads(raw or "{}")
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


class Database:
    def __init__(self, conn: sqlite3.Connection):
        self.conn = conn

    # ---- Auth & Users ----

    def create_user(self, phone: str, name: str, password: str) -> dict[str, Any]:
        ts = now_ms()
        color = pick_color(phone)
        cur = self.conn.execute(
            """INSERT INTO users (phone, name, avatar_color, password_hash, last_seen, created_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (phone, name.strip()[:60], color, hash_password(password), ts, ts),
        )
        self.conn.commit()
        return self.get_user_by_id(cur.lastrowid)

    def authenticate_user(self, phone: str, password: str) -> Optional[dict[str, Any]]:
        row = self.conn.execute("SELECT * FROM users WHERE phone = ?", (phone,)).fetchone()
        if not row or not verify_password(password, row["password_hash"]):
            return None
        return public_user(row)

    def get_user_by_id(self, user_id: int, online_ids: Optional[set[int]] = None) -> Optional[dict[str, Any]]:
        row = self.conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return public_user(row, online_ids) if row else None

    def get_user_by_phone(self, phone: str, online_ids: Optional[set[int]] = None) -> Optional[dict[str, Any]]:
        row = self.conn.execute("SELECT * FROM users WHERE phone = ?", (phone,)).fetchone()
        return public_user(row, online_ids) if row else None

    def update_user_profile(
        self,
        user_id: int,
        name: Optional[str] = None,
        about: Optional[str] = None,
        avatar_url: Optional[str] = None,
        online_ids: Optional[set[int]] = None,
    ) -> Optional[dict[str, Any]]:
        fields = []
        vals: list[Any] = []
        if name is not None and name.strip():
            fields.append("name = ?")
            vals.append(name.strip()[:60])
        if about is not None:
            fields.append("about = ?")
            vals.append(about.strip()[:160])
        if avatar_url is not None:
            fields.append("avatar_url = ?")
            vals.append(avatar_url)
        if fields:
            vals.append(user_id)
            self.conn.execute(f"UPDATE users SET {', '.join(fields)} WHERE id = ?", vals)
            self.conn.commit()
        return self.get_user_by_id(user_id, online_ids)

    def touch_last_seen(self, user_id: int) -> int:
        ts = now_ms()
        self.conn.execute("UPDATE users SET last_seen = ? WHERE id = ?", (ts, user_id))
        self.conn.commit()
        return ts

    def create_session(self, user_id: int) -> str:
        token = secrets.token_urlsafe(32)
        self.conn.execute(
            "INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)",
            (token, user_id, now_ms()),
        )
        self.conn.commit()
        return token

    def get_user_by_token(self, token: str) -> Optional[dict[str, Any]]:
        if not token:
            return None
        row = self.conn.execute(
            """SELECT u.* FROM sessions s
               JOIN users u ON u.id = s.user_id
               WHERE s.token = ?""",
            (token,),
        ).fetchone()
        return public_user(row) if row else None

    def delete_session(self, token: str) -> None:
        if token:
            self.conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
            self.conn.commit()

    # ---- Conversations & Membership ----

    def is_member(self, conversation_id: int, user_id: int) -> bool:
        row = self.conn.execute(
            "SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?",
            (conversation_id, user_id),
        ).fetchone()
        return row is not None

    def get_member_role(self, conversation_id: int, user_id: int) -> Optional[str]:
        row = self.conn.execute(
            "SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?",
            (conversation_id, user_id),
        ).fetchone()
        return row["role"] if row else None

    def get_member_ids(self, conversation_id: int) -> list[int]:
        rows = self.conn.execute(
            "SELECT user_id FROM conversation_members WHERE conversation_id = ?",
            (conversation_id,),
        ).fetchall()
        return [int(r["user_id"]) for r in rows]

    def get_contact_ids(self, user_id: int) -> set[int]:
        rows = self.conn.execute(
            """SELECT DISTINCT m2.user_id
               FROM conversation_members m1
               JOIN conversation_members m2 ON m1.conversation_id = m2.conversation_id
               WHERE m1.user_id = ? AND m2.user_id != ?""",
            (user_id, user_id),
        ).fetchall()
        return {int(r["user_id"]) for r in rows}

    def get_or_create_direct(self, user_a: int, user_b: int) -> tuple[int, bool]:
        """Returns (conversation_id, created)."""
        if user_a == user_b:
            row = self.conn.execute(
                """SELECT c.id FROM conversations c
                   JOIN conversation_members m ON m.conversation_id = c.id
                   WHERE c.type = 'direct' AND m.user_id = ?
                   AND (SELECT COUNT(*) FROM conversation_members cm WHERE cm.conversation_id = c.id) = 1
                   LIMIT 1""",
                (user_a,),
            ).fetchone()
        else:
            row = self.conn.execute(
                """SELECT c.id FROM conversations c
                   JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = ?
                   JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = ?
                   WHERE c.type = 'direct'
                   LIMIT 1""",
                (user_a, user_b),
            ).fetchone()
        if row:
            return int(row["id"]), False

        ts = now_ms()
        cur = self.conn.execute(
            """INSERT INTO conversations (type, created_by, created_at, updated_at)
               VALUES ('direct', ?, ?, ?)""",
            (user_a, ts, ts),
        )
        cid = int(cur.lastrowid)
        self.conn.execute(
            "INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'admin', ?)",
            (cid, user_a, ts),
        )
        if user_a != user_b:
            self.conn.execute(
                "INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)",
                (cid, user_b, ts),
            )
        self.conn.commit()
        return cid, True

    def create_group(
        self,
        creator_id: int,
        title: str,
        description: str,
        member_ids: list[int],
    ) -> int:
        ts = now_ms()
        color = pick_color(f"group-{title}-{ts}")
        cur = self.conn.execute(
            """INSERT INTO conversations (type, title, description, avatar_color, created_by, created_at, updated_at)
               VALUES ('group', ?, ?, ?, ?, ?, ?)""",
            (title.strip()[:80], description.strip()[:240], color, creator_id, ts, ts),
        )
        cid = int(cur.lastrowid)
        unique_members = [creator_id] + [uid for uid in dict.fromkeys(member_ids) if uid != creator_id]
        for uid in unique_members:
            role = "admin" if uid == creator_id else "member"
            self.conn.execute(
                "INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)",
                (cid, uid, role, ts),
            )
        self.conn.commit()
        return cid

    def update_group(
        self,
        conversation_id: int,
        title: Optional[str] = None,
        description: Optional[str] = None,
        avatar_url: Optional[str] = None,
    ) -> None:
        fields = []
        vals: list[Any] = []
        if title is not None and title.strip():
            fields.append("title = ?")
            vals.append(title.strip()[:80])
        if description is not None:
            fields.append("description = ?")
            vals.append(description.strip()[:240])
        if avatar_url is not None:
            fields.append("avatar_url = ?")
            vals.append(avatar_url)
        if fields:
            fields.append("updated_at = ?")
            vals.append(now_ms())
            vals.append(conversation_id)
            self.conn.execute(f"UPDATE conversations SET {', '.join(fields)} WHERE id = ?", vals)
            self.conn.commit()

    def add_member(self, conversation_id: int, user_id: int) -> bool:
        if self.is_member(conversation_id, user_id):
            return False
        self.conn.execute(
            "INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)",
            (conversation_id, user_id, now_ms()),
        )
        self.conn.commit()
        return True

    def remove_member(self, conversation_id: int, user_id: int) -> None:
        self.conn.execute(
            "DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?",
            (conversation_id, user_id),
        )
        # Ensure at least one admin remains if group still has members
        rem = self.conn.execute(
            "SELECT user_id, role FROM conversation_members WHERE conversation_id = ? ORDER BY joined_at ASC",
            (conversation_id,),
        ).fetchall()
        if rem and not any(r["role"] == "admin" for r in rem):
            self.conn.execute(
                "UPDATE conversation_members SET role = 'admin' WHERE conversation_id = ? AND user_id = ?",
                (conversation_id, rem[0]["user_id"]),
            )
        self.conn.commit()

    def get_conversation_detail(
        self, conversation_id: int, viewer_id: int, online_ids: set[int]
    ) -> Optional[dict[str, Any]]:
        conv = self.conn.execute("SELECT * FROM conversations WHERE id = ?", (conversation_id,)).fetchone()
        if not conv:
            return None

        members_rows = self.conn.execute(
            """SELECT u.*, cm.role, cm.last_read_msg_id
               FROM conversation_members cm
               JOIN users u ON u.id = cm.user_id
               WHERE cm.conversation_id = ?
               ORDER BY CASE WHEN cm.role = 'admin' THEN 0 ELSE 1 END, u.name ASC""",
            (conversation_id,),
        ).fetchall()
        members = []
        other_user = None
        viewer_last_read = 0
        for r in members_rows:
            u = public_user(r, online_ids)
            u["role"] = r["role"]
            members.append(u)
            if int(r["id"]) == viewer_id:
                viewer_last_read = int(r["last_read_msg_id"] or 0)
            elif other_user is None:
                other_user = u

        # Self chat ("Saved Messages / You")
        if conv["type"] == "direct" and other_user is None and members:
            other_user = members[0]

        last_msg_row = self.conn.execute(
            "SELECT id FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1",
            (conversation_id,),
        ).fetchone()
        last_message = (
            self.get_message_by_id(int(last_msg_row["id"]), viewer_id) if last_msg_row else None
        )

        unread_row = self.conn.execute(
            """SELECT COUNT(*) AS cnt FROM messages
               WHERE conversation_id = ?
                 AND id > ?
                 AND sender_id != ?
                 AND msg_type != 'system'""",
            (conversation_id, viewer_last_read, viewer_id),
        ).fetchone()
        unread_count = int(unread_row["cnt"]) if unread_row else 0

        if conv["type"] == "direct" and other_user:
            title = other_user["name"]
            avatar_url = other_user["avatar_url"]
            avatar_color = other_user["avatar_color"]
            is_self = other_user["id"] == viewer_id
        else:
            title = conv["title"] or "Group"
            avatar_url = conv["avatar_url"] or ""
            avatar_color = conv["avatar_color"] or "#00a884"
            is_self = False

        return {
            "id": int(conv["id"]),
            "type": conv["type"],
            "title": title,
            "description": conv["description"] or "",
            "avatar_url": avatar_url,
            "avatar_color": avatar_color,
            "created_by": conv["created_by"],
            "updated_at": conv["updated_at"],
            "is_self": is_self,
            "other_user": other_user if conv["type"] == "direct" else None,
            "members": members,
            "member_count": len(members),
            "last_message": last_message,
            "unread_count": unread_count,
        }

    def list_conversations(self, user_id: int, online_ids: set[int]) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            """SELECT c.id FROM conversations c
               JOIN conversation_members cm ON cm.conversation_id = c.id
               WHERE cm.user_id = ?
               ORDER BY c.updated_at DESC, c.id DESC""",
            (user_id,),
        ).fetchall()
        out = []
        for r in rows:
            detail = self.get_conversation_detail(int(r["id"]), user_id, online_ids)
            if detail:
                out.append(detail)
        return out

    # ---- Messages, Receipts, Reactions ----

    def _compute_receipt_status(self, message_id: int, conversation_id: int, sender_id: Optional[int]) -> str:
        if not sender_id:
            return "sent"
        recipient_rows = self.conn.execute(
            "SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?",
            (conversation_id, sender_id),
        ).fetchall()
        if not recipient_rows:
            return "read"  # Self chat
        recipient_ids = [int(r["user_id"]) for r in recipient_rows]
        placeholders = ",".join("?" for _ in recipient_ids)
        rec = self.conn.execute(
            f"""SELECT
                   SUM(CASE WHEN read_at IS NOT NULL THEN 1 ELSE 0 END) AS read_cnt,
                   SUM(CASE WHEN delivered_at IS NOT NULL THEN 1 ELSE 0 END) AS deliv_cnt
                FROM message_receipts
                WHERE message_id = ? AND user_id IN ({placeholders})""",
            [message_id, *recipient_ids],
        ).fetchone()
        read_cnt = int(rec["read_cnt"] or 0)
        deliv_cnt = int(rec["deliv_cnt"] or 0)
        if read_cnt >= len(recipient_ids):
            return "read"
        if deliv_cnt >= len(recipient_ids) or read_cnt > 0:
            return "delivered"
        return "sent"

    def _serialize_message(self, row: sqlite3.Row, viewer_id: int) -> dict[str, Any]:
        mid = int(row["id"])
        cid = int(row["conversation_id"])
        sender_id = row["sender_id"]

        reactions_rows = self.conn.execute(
            """SELECT r.emoji, r.user_id, u.name
               FROM message_reactions r
               JOIN users u ON u.id = r.user_id
               WHERE r.message_id = ?
               ORDER BY r.created_at ASC""",
            (mid,),
        ).fetchall()
        reactions = [
            {"emoji": rr["emoji"], "user_id": int(rr["user_id"]), "name": rr["name"]}
            for rr in reactions_rows
        ]

        reply_preview = None
        if row["reply_to_id"]:
            rp = self.conn.execute(
                """SELECT m.id, m.sender_id, m.msg_type, m.body, m.deleted_for_all, u.name AS sender_name
                   FROM messages m
                   LEFT JOIN users u ON u.id = m.sender_id
                   WHERE m.id = ?""",
                (row["reply_to_id"],),
            ).fetchone()
            if rp:
                reply_preview = {
                    "id": int(rp["id"]),
                    "sender_id": rp["sender_id"],
                    "sender_name": rp["sender_name"] or "",
                    "msg_type": rp["msg_type"],
                    "body": "" if rp["deleted_for_all"] else rp["body"][:140],
                    "deleted_for_all": bool(rp["deleted_for_all"]),
                }

        sender_name = row["sender_name"] if "sender_name" in row.keys() else ""
        sender_color = row["sender_color"] if "sender_color" in row.keys() else "#00a884"
        sender_avatar = row["sender_avatar"] if "sender_avatar" in row.keys() else ""
        deleted = bool(row["deleted_for_all"])

        return {
            "id": mid,
            "conversation_id": cid,
            "sender_id": sender_id,
            "sender_name": sender_name or "",
            "sender_color": sender_color or "#00a884",
            "sender_avatar": sender_avatar or "",
            "msg_type": row["msg_type"],
            "body": "" if deleted else row["body"],
            "media_url": "" if deleted else (row["media_url"] or ""),
            "media_meta": {} if deleted else _safe_json(row["media_meta"]),
            "reply_to": reply_preview,
            "reactions": reactions,
            "status": self._compute_receipt_status(mid, cid, sender_id) if sender_id == viewer_id else "read",
            "created_at": row["created_at"],
            "edited_at": row["edited_at"],
            "deleted_for_all": deleted,
        }

    def get_message_by_id(self, message_id: int, viewer_id: int) -> Optional[dict[str, Any]]:
        row = self.conn.execute(
            """SELECT m.*, u.name AS sender_name, u.avatar_color AS sender_color, u.avatar_url AS sender_avatar
               FROM messages m
               LEFT JOIN users u ON u.id = m.sender_id
               WHERE m.id = ?""",
            (message_id,),
        ).fetchone()
        return self._serialize_message(row, viewer_id) if row else None

    def get_messages(
        self, conversation_id: int, viewer_id: int, before_id: Optional[int] = None, limit: int = 60
    ) -> list[dict[str, Any]]:
        limit = max(1, min(150, limit))
        if before_id:
            rows = self.conn.execute(
                """SELECT m.*, u.name AS sender_name, u.avatar_color AS sender_color, u.avatar_url AS sender_avatar
                   FROM messages m
                   LEFT JOIN users u ON u.id = m.sender_id
                   WHERE m.conversation_id = ? AND m.id < ?
                   ORDER BY m.id DESC
                   LIMIT ?""",
                (conversation_id, before_id, limit),
            ).fetchall()
        else:
            rows = self.conn.execute(
                """SELECT m.*, u.name AS sender_name, u.avatar_color AS sender_color, u.avatar_url AS sender_avatar
                   FROM messages m
                   LEFT JOIN users u ON u.id = m.sender_id
                   WHERE m.conversation_id = ?
                   ORDER BY m.id DESC
                   LIMIT ?""",
                (conversation_id, limit),
            ).fetchall()
        rows = list(reversed(rows))
        return [self._serialize_message(r, viewer_id) for r in rows]

    def create_message(
        self,
        conversation_id: int,
        sender_id: Optional[int],
        msg_type: str,
        body: str,
        media_url: str = "",
        media_meta: Optional[dict[str, Any]] = None,
        reply_to_id: Optional[int] = None,
        online_recipient_ids: Optional[set[int]] = None,
    ) -> dict[str, Any]:
        ts = now_ms()
        if reply_to_id:
            valid = self.conn.execute(
                "SELECT 1 FROM messages WHERE id = ? AND conversation_id = ?",
                (reply_to_id, conversation_id),
            ).fetchone()
            if not valid:
                reply_to_id = None
        cur = self.conn.execute(
            """INSERT INTO messages (conversation_id, sender_id, msg_type, body, media_url, media_meta, reply_to_id, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                conversation_id,
                sender_id,
                msg_type,
                (body or "")[:4000],
                media_url or "",
                json.dumps(media_meta or {}),
                reply_to_id,
                ts,
            ),
        )
        mid = int(cur.lastrowid)
        self.conn.execute("UPDATE conversations SET updated_at = ? WHERE id = ?", (ts, conversation_id))

        # Update sender's last read pointer & seed receipts for other members
        if sender_id is not None:
            self.conn.execute(
                """UPDATE conversation_members SET last_read_msg_id = MAX(last_read_msg_id, ?)
                   WHERE conversation_id = ? AND user_id = ?""",
                (mid, conversation_id, sender_id),
            )
            members = self.get_member_ids(conversation_id)
            for uid in members:
                if uid == sender_id:
                    continue
                delivered_ts = ts if (online_recipient_ids and uid in online_recipient_ids) else None
                self.conn.execute(
                    """INSERT OR IGNORE INTO message_receipts (message_id, user_id, delivered_at, read_at)
                       VALUES (?, ?, ?, NULL)""",
                    (mid, uid, delivered_ts),
                )

        self.conn.commit()
        return self.get_message_by_id(mid, sender_id or 0)

    def mark_undelivered_for_user(self, user_id: int) -> list[tuple[int, int]]:
        """Marks all pending incoming messages for user as delivered. Returns list of (conversation_id, sender_id)."""
        ts = now_ms()
        rows = self.conn.execute(
            """SELECT DISTINCT m.conversation_id, m.sender_id
               FROM messages m
               JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
               LEFT JOIN message_receipts mr ON mr.message_id = m.id AND mr.user_id = ?
               WHERE m.sender_id IS NOT NULL
                 AND m.sender_id != ?
                 AND m.msg_type != 'system'
                 AND (mr.message_id IS NULL OR mr.delivered_at IS NULL)""",
            (user_id, user_id, user_id),
        ).fetchall()
        if not rows:
            return []

        msg_rows = self.conn.execute(
            """SELECT m.id FROM messages m
               JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
               LEFT JOIN message_receipts mr ON mr.message_id = m.id AND mr.user_id = ?
               WHERE m.sender_id IS NOT NULL
                 AND m.sender_id != ?
                 AND m.msg_type != 'system'
                 AND (mr.message_id IS NULL OR mr.delivered_at IS NULL)""",
            (user_id, user_id, user_id),
        ).fetchall()
        for mr in msg_rows:
            self.conn.execute(
                """INSERT INTO message_receipts (message_id, user_id, delivered_at, read_at)
                   VALUES (?, ?, ?, NULL)
                   ON CONFLICT(message_id, user_id) DO UPDATE SET delivered_at = COALESCE(delivered_at, excluded.delivered_at)""",
                (int(mr["id"]), user_id, ts),
            )
        self.conn.commit()
        return [(int(r["conversation_id"]), int(r["sender_id"])) for r in rows]

    def mark_conversation_read(self, conversation_id: int, user_id: int) -> list[int]:
        """Marks all unread messages in conversation as delivered+read. Returns updated message IDs."""
        ts = now_ms()
        rows = self.conn.execute(
            """SELECT m.id FROM messages m
               LEFT JOIN message_receipts mr ON mr.message_id = m.id AND mr.user_id = ?
               WHERE m.conversation_id = ?
                 AND m.sender_id IS NOT NULL
                 AND m.sender_id != ?
                 AND m.msg_type != 'system'
                 AND (mr.read_at IS NULL)""",
            (user_id, conversation_id, user_id),
        ).fetchall()
        max_row = self.conn.execute(
            "SELECT MAX(id) AS mx FROM messages WHERE conversation_id = ?",
            (conversation_id,),
        ).fetchone()
        max_id = int(max_row["mx"] or 0)
        self.conn.execute(
            """UPDATE conversation_members SET last_read_msg_id = MAX(last_read_msg_id, ?)
               WHERE conversation_id = ? AND user_id = ?""",
            (max_id, conversation_id, user_id),
        )
        updated_ids = []
        for r in rows:
            mid = int(r["id"])
            updated_ids.append(mid)
            self.conn.execute(
                """INSERT INTO message_receipts (message_id, user_id, delivered_at, read_at)
                   VALUES (?, ?, ?, ?)
                   ON CONFLICT(message_id, user_id) DO UPDATE SET
                     delivered_at = COALESCE(delivered_at, excluded.delivered_at),
                     read_at = COALESCE(read_at, excluded.read_at)""",
                (mid, user_id, ts, ts),
            )
        self.conn.commit()
        return updated_ids

    def message_status_map(self, conversation_id: int, viewer_id: int) -> dict[int, str]:
        rows = self.conn.execute(
            "SELECT id, sender_id FROM messages WHERE conversation_id = ? AND sender_id = ? ORDER BY id DESC LIMIT 120",
            (conversation_id, viewer_id),
        ).fetchall()
        return {
            int(r["id"]): self._compute_receipt_status(int(r["id"]), conversation_id, viewer_id)
            for r in rows
        }

    def edit_message(self, message_id: int, user_id: int, new_body: str) -> Optional[dict[str, Any]]:
        row = self.conn.execute("SELECT * FROM messages WHERE id = ?", (message_id,)).fetchone()
        if not row or row["sender_id"] != user_id or row["msg_type"] != "text" or row["deleted_for_all"]:
            return None
        ts = now_ms()
        self.conn.execute(
            "UPDATE messages SET body = ?, edited_at = ? WHERE id = ?",
            (new_body.strip()[:4000], ts, message_id),
        )
        self.conn.commit()
        return self.get_message_by_id(message_id, user_id)

    def delete_message(self, message_id: int, user_id: int) -> Optional[dict[str, Any]]:
        row = self.conn.execute("SELECT * FROM messages WHERE id = ?", (message_id,)).fetchone()
        if not row or row["sender_id"] != user_id or row["msg_type"] == "system":
            return None
        self.conn.execute(
            "UPDATE messages SET deleted_for_all = 1, body = '', media_url = '', media_meta = '{}' WHERE id = ?",
            (message_id,),
        )
        self.conn.commit()
        return self.get_message_by_id(message_id, user_id)

    def toggle_reaction(self, message_id: int, user_id: int, emoji: str) -> Optional[dict[str, Any]]:
        row = self.conn.execute("SELECT conversation_id FROM messages WHERE id = ?", (message_id,)).fetchone()
        if not row or not self.is_member(int(row["conversation_id"]), user_id):
            return None
        emoji = (emoji or "").strip()[:12]
        if not emoji:
            return None
        existing = self.conn.execute(
            "SELECT emoji FROM message_reactions WHERE message_id = ? AND user_id = ?",
            (message_id, user_id),
        ).fetchone()
        if existing and existing["emoji"] == emoji:
            self.conn.execute(
                "DELETE FROM message_reactions WHERE message_id = ? AND user_id = ?",
                (message_id, user_id),
            )
        else:
            self.conn.execute(
                """INSERT INTO message_reactions (message_id, user_id, emoji, created_at)
                   VALUES (?, ?, ?, ?)
                   ON CONFLICT(message_id, user_id) DO UPDATE SET emoji = excluded.emoji, created_at = excluded.created_at""",
                (message_id, user_id, emoji, now_ms()),
            )
        self.conn.commit()
        return self.get_message_by_id(message_id, user_id)

    # ---- Calls ----

    def create_call_log(
        self,
        conversation_id: Optional[int],
        caller_id: int,
        callee_id: int,
        call_type: str,
        status: str,
        duration_sec: int = 0,
    ) -> dict[str, Any]:
        ts = now_ms()
        cur = self.conn.execute(
            """INSERT INTO call_logs (conversation_id, caller_id, callee_id, call_type, status, duration_sec, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (conversation_id, caller_id, callee_id, call_type, status, max(0, int(duration_sec)), ts),
        )
        self.conn.commit()
        return {
            "id": int(cur.lastrowid),
            "conversation_id": conversation_id,
            "caller_id": caller_id,
            "callee_id": callee_id,
            "call_type": call_type,
            "status": status,
            "duration_sec": max(0, int(duration_sec)),
            "created_at": ts,
        }

    def list_call_logs(self, user_id: int, online_ids: set[int], limit: int = 50) -> list[dict[str, Any]]:
        rows = self.conn.execute(
            """SELECT cl.*,
                      cu.name AS caller_name, cu.phone AS caller_phone, cu.avatar_url AS caller_avatar, cu.avatar_color AS caller_color,
                      eu.name AS callee_name, eu.phone AS callee_phone, eu.avatar_url AS callee_avatar, eu.avatar_color AS callee_color
               FROM call_logs cl
               JOIN users cu ON cu.id = cl.caller_id
               JOIN users eu ON eu.id = cl.callee_id
               WHERE cl.caller_id = ? OR cl.callee_id = ?
               ORDER BY cl.created_at DESC
               LIMIT ?""",
            (user_id, user_id, limit),
        ).fetchall()
        out = []
        for r in rows:
            outgoing = int(r["caller_id"]) == user_id
            peer_id = int(r["callee_id"]) if outgoing else int(r["caller_id"])
            out.append(
                {
                    "id": int(r["id"]),
                    "conversation_id": r["conversation_id"],
                    "direction": "outgoing" if outgoing else "incoming",
                    "call_type": r["call_type"],
                    "status": r["status"],
                    "duration_sec": int(r["duration_sec"]),
                    "created_at": r["created_at"],
                    "peer": {
                        "id": peer_id,
                        "name": r["callee_name"] if outgoing else r["caller_name"],
                        "phone": r["callee_phone"] if outgoing else r["caller_phone"],
                        "avatar_url": (r["callee_avatar"] if outgoing else r["caller_avatar"]) or "",
                        "avatar_color": (r["callee_color"] if outgoing else r["caller_color"]) or "#00a884",
                        "online": peer_id in online_ids,
                    },
                }
            )
        return out
