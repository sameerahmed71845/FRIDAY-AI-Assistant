"""
Friday – MongoDB database layer (PyMongo)

Collections in MongoDB (database: friday)
-----------------------------------------
users          – registered accounts
user_profiles  – personal info (age, profession, call_name, wake_command, routine...)
schedules      – 1-week Sunday-to-Sunday timetable items (classes, work, meetings...)
diet_plans     – meal + lifestyle entries
tasks          – daily to-do items
reminders      – one-off or weekly spoken reminders (Sunday-to-Sunday)
contacts       – quick-dial contacts synced per account
conversations  – persistent chat memory for natural flow
"""

import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from bson import ObjectId
from bson.errors import InvalidId
from dotenv import load_dotenv
from pymongo import ASCENDING, DESCENDING, MongoClient
from pymongo.errors import DuplicateKeyError, PyMongoError

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

MONGO_URI = os.getenv("MONGO_URI", "mongodb://127.0.0.1:27017").strip() or "mongodb://127.0.0.1:27017"
MONGO_DB = os.getenv("MONGO_DB", "friday").strip() or "friday"

WEEKDAYS = [
    ("Sun", "Sunday"),
    ("Mon", "Monday"),
    ("Tue", "Tuesday"),
    ("Wed", "Wednesday"),
    ("Thu", "Thursday"),
    ("Fri", "Friday"),
    ("Sat", "Saturday"),
]

_client: Optional[MongoClient] = None


class DatabaseUnavailableError(RuntimeError):
    """Raised when MongoDB cannot be reached."""


def get_client() -> MongoClient:
    global _client
    if _client is None:
        _client = MongoClient(MONGO_URI, serverSelectionTimeoutMS=2500, connectTimeoutMS=2500)
    return _client


def get_db():
    return get_client()[MONGO_DB]


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _oid(value: str) -> ObjectId:
    try:
        return ObjectId(str(value))
    except (InvalidId, TypeError) as exc:
        raise ValueError("Invalid record id.") from exc


def _serialize(doc: Optional[dict]) -> Optional[dict]:
    if not doc:
        return None
    out = dict(doc)
    if "_id" in out:
        out["id"] = str(out.pop("_id"))
    return out


def init_db() -> bool:
    """Verify MongoDB connectivity and ensure indexes exist. Safe on startup."""
    try:
        client = get_client()
        client.admin.command("ping")
        db = client[MONGO_DB]
        db.users.create_index([("email", ASCENDING)], unique=True)
        db.user_profiles.create_index([("user_id", ASCENDING)], unique=True)
        db.schedules.create_index([("user_id", ASCENDING), ("is_active", ASCENDING)])
        db.diet_plans.create_index([("user_id", ASCENDING), ("is_active", ASCENDING)])
        db.tasks.create_index([("user_id", ASCENDING), ("id", ASCENDING)], unique=True)
        db.reminders.create_index([("user_id", ASCENDING), ("done", ASCENDING)])
        db.contacts.create_index([("user_id", ASCENDING), ("id", ASCENDING)], unique=True)
        db.conversations.create_index([("user_id", ASCENDING), ("created_at", DESCENDING)])
        print(f"[db] MongoDB connected ({MONGO_URI} / db={MONGO_DB})")
        return True
    except PyMongoError as exc:
        print(f"[db] WARNING: MongoDB not reachable at {MONGO_URI}: {exc}")
        print("[db] Start MongoDB Server or MongoDB Compass so accounts and saved data work.")
        return False


def _ensure_connected():
    try:
        get_client().admin.command("ping")
    except PyMongoError as exc:
        raise DatabaseUnavailableError(
            "MongoDB is not running. Start the MongoDB service on port 27017 (or check MONGO_URI in .env)."
        ) from exc


# ---------------------------------------------------------------------------
# User helpers
# ---------------------------------------------------------------------------
def create_user(email: str, password_hash: str, full_name: str) -> str:
    """Insert a new user and return their string id. Raises ValueError if email taken."""
    _ensure_connected()
    db = get_db()
    clean_email = email.strip().lower()
    clean_name = full_name.strip()
    try:
        res = db.users.insert_one({
            "email": clean_email,
            "password_hash": password_hash,
            "full_name": clean_name,
            "created_at": _now_iso(),
            "last_login": _now_iso(),
        })
        user_id = str(res.inserted_id)
        db.user_profiles.update_one(
            {"user_id": user_id},
            {"$setOnInsert": {
                "user_id": user_id,
                "call_name": clean_name.split()[0] if clean_name else "boss",
                "assistant_name": "Friday",
                "wake_command": "Wake up Friday",
                "updated_at": _now_iso(),
            }},
            upsert=True,
        )
        return user_id
    except DuplicateKeyError as exc:
        raise ValueError("That email is already registered.") from exc


def get_user_by_email(email: str) -> Optional[dict]:
    _ensure_connected()
    doc = get_db().users.find_one({"email": email.strip().lower()})
    return _serialize(doc)


def get_user_by_id(user_id: str) -> Optional[dict]:
    _ensure_connected()
    try:
        doc = get_db().users.find_one({"_id": _oid(user_id)})
    except ValueError:
        return None
    return _serialize(doc)


def touch_last_login(user_id: str) -> None:
    _ensure_connected()
    try:
        get_db().users.update_one(
            {"_id": _oid(user_id)},
            {"$set": {"last_login": _now_iso()}},
        )
    except ValueError:
        pass


# ---------------------------------------------------------------------------
# Profile helpers
# ---------------------------------------------------------------------------
def get_profile(user_id: str) -> dict:
    _ensure_connected()
    doc = get_db().user_profiles.find_one({"user_id": str(user_id)}, {"_id": 0})
    return doc or {}


def upsert_profile(user_id: str, data: dict) -> None:
    _ensure_connected()
    allowed = {
        "age", "profession", "occupation", "interests",
        "daily_routine", "call_name", "wake_command", "assistant_name",
    }
    fields = {k: v for k, v in data.items() if k in allowed}
    if not fields:
        return
    fields["updated_at"] = _now_iso()
    get_db().user_profiles.update_one(
        {"user_id": str(user_id)},
        {"$set": fields, "$setOnInsert": {"user_id": str(user_id)}},
        upsert=True,
    )


# ---------------------------------------------------------------------------
# Schedule helpers (Sunday-to-Sunday 1-week timetable)
# ---------------------------------------------------------------------------
def get_schedules(user_id: str) -> list[dict]:
    _ensure_connected()
    cursor = get_db().schedules.find(
        {"user_id": str(user_id), "is_active": True}
    ).sort("start_time", ASCENDING)
    return [_serialize(d) for d in cursor]


def add_schedule(user_id: str, data: dict) -> str:
    _ensure_connected()
    res = get_db().schedules.insert_one({
        "user_id": str(user_id),
        "title": data["title"],
        "days": data["days"],
        "start_time": data["start_time"],
        "end_time": data.get("end_time", ""),
        "location": data.get("location", ""),
        "notes": data.get("notes", ""),
        "is_active": True,
        "created_at": _now_iso(),
    })
    return str(res.inserted_id)


def delete_schedule(schedule_id: str, user_id: str) -> None:
    _ensure_connected()
    try:
        oid = _oid(schedule_id)
    except ValueError:
        return
    get_db().schedules.update_one(
        {"_id": oid, "user_id": str(user_id)},
        {"$set": {"is_active": False}},
    )


# ---------------------------------------------------------------------------
# Diet helpers
# ---------------------------------------------------------------------------
def get_diet(user_id: str) -> list[dict]:
    _ensure_connected()
    cursor = get_db().diet_plans.find(
        {"user_id": str(user_id), "is_active": True}
    ).sort("time_of_day", ASCENDING)
    return [_serialize(d) for d in cursor]


def add_diet_entry(user_id: str, data: dict) -> str:
    _ensure_connected()
    res = get_db().diet_plans.insert_one({
        "user_id": str(user_id),
        "entry_type": data["entry_type"],
        "label": data["label"],
        "time_of_day": data.get("time_of_day"),
        "days": data.get("days", "daily"),
        "notes": data.get("notes", ""),
        "is_active": True,
        "created_at": _now_iso(),
    })
    return str(res.inserted_id)


def delete_diet_entry(entry_id: str, user_id: str) -> None:
    _ensure_connected()
    try:
        oid = _oid(entry_id)
    except ValueError:
        return
    get_db().diet_plans.update_one(
        {"_id": oid, "user_id": str(user_id)},
        {"$set": {"is_active": False}},
    )


# ---------------------------------------------------------------------------
# Task helpers
# ---------------------------------------------------------------------------
def get_tasks(user_id: str, date: Optional[str] = None) -> list[dict]:
    _ensure_connected()
    query: dict = {"user_id": str(user_id)}
    if date:
        query["date"] = date
    cursor = get_db().tasks.find(query, {"_id": 0}).sort([("date", ASCENDING), ("time", ASCENDING)])
    return list(cursor)


def sync_tasks(user_id: str, task_list: list[dict]) -> None:
    """Upsert all tasks from browser into MongoDB."""
    _ensure_connected()
    db = get_db()
    uid = str(user_id)
    for t in task_list:
        if not isinstance(t, dict) or not t.get("id") or not t.get("text"):
            continue
        db.tasks.update_one(
            {"user_id": uid, "id": str(t["id"])},
            {"$set": {
                "user_id": uid,
                "id": str(t["id"]),
                "text": str(t["text"])[:120],
                "date": str(t.get("date", "")),
                "time": str(t.get("time", "")),
                "priority": "high" if t.get("priority") == "high" else "normal",
                "done": bool(t.get("done")),
                "updated_at": _now_iso(),
            }},
            upsert=True,
        )


# ---------------------------------------------------------------------------
# Contacts helpers
# ---------------------------------------------------------------------------
def get_contacts(user_id: str) -> list[dict]:
    _ensure_connected()
    cursor = get_db().contacts.find({"user_id": str(user_id)}, {"_id": 0})
    return list(cursor)


def sync_contacts(user_id: str, contact_list: list[dict]) -> None:
    """Replace synced quick contacts for the user in MongoDB."""
    _ensure_connected()
    db = get_db()
    uid = str(user_id)
    db.contacts.delete_many({"user_id": uid})
    docs = []
    for c in (contact_list or [])[:10]:
        if not isinstance(c, dict) or not c.get("name") or not c.get("number"):
            continue
        docs.append({
            "user_id": uid,
            "id": str(c.get("id") or ObjectId()),
            "name": str(c["name"])[:24],
            "number": str(c["number"])[:20],
            "aliases": [str(a)[:24] for a in (c.get("aliases") or [])[:3]],
            "updated_at": _now_iso(),
        })
    if docs:
        db.contacts.insert_many(docs)


# ---------------------------------------------------------------------------
# Reminder helpers
# ---------------------------------------------------------------------------
def get_reminders(user_id: str, only_pending: bool = False) -> list[dict]:
    _ensure_connected()
    query: dict = {"user_id": str(user_id)}
    if only_pending:
        query["done"] = False
    cursor = get_db().reminders.find(query).sort("remind_at", ASCENDING)
    return [_serialize(d) for d in cursor]


def add_reminder(user_id: str, data: dict) -> str:
    _ensure_connected()
    res = get_db().reminders.insert_one({
        "user_id": str(user_id),
        "text": data["text"],
        "remind_at": data["remind_at"],
        "repeat": data.get("repeat", "once"),
        "days": data.get("days", ""),
        "done": False,
        "snoozed_until": None,
        "created_at": _now_iso(),
    })
    return str(res.inserted_id)


def mark_reminder_done(reminder_id: str, user_id: str) -> None:
    _ensure_connected()
    try:
        oid = _oid(reminder_id)
    except ValueError:
        return
    get_db().reminders.update_one(
        {"_id": oid, "user_id": str(user_id)},
        {"$set": {"done": True}},
    )


def delete_reminder(reminder_id: str, user_id: str) -> None:
    _ensure_connected()
    try:
        oid = _oid(reminder_id)
    except ValueError:
        return
    get_db().reminders.delete_one({"_id": oid, "user_id": str(user_id)})


def get_all_pending_reminders() -> list[dict]:
    """Used by background reminder daemon to find reminders due right now."""
    try:
        _ensure_connected()
    except DatabaseUnavailableError:
        return []
    db = get_db()
    rows = list(db.reminders.find({"done": False}).sort("remind_at", ASCENDING))
    if not rows:
        return []
    user_cache: dict[str, dict] = {}
    out = []
    for r in rows:
        item = _serialize(r)
        uid = item["user_id"]
        if uid not in user_cache:
            u = get_user_by_id(uid)
            p = get_profile(uid)
            user_cache[uid] = {
                "full_name": (p.get("call_name") or (u or {}).get("full_name") or "boss"),
            }
        item["full_name"] = user_cache[uid]["full_name"]
        out.append(item)
    return out


# ---------------------------------------------------------------------------
# Conversation Memory (prevents losing flow/context across turns)
# ---------------------------------------------------------------------------
def save_chat_turn(user_id: str, user_text: str, assistant_text: str) -> None:
    _ensure_connected()
    now = _now_iso()
    get_db().conversations.insert_many([
        {"user_id": str(user_id), "role": "user", "content": user_text, "created_at": now},
        {"user_id": str(user_id), "role": "assistant", "content": assistant_text, "created_at": now},
    ])


def get_recent_history(user_id: str, limit: int = 8) -> list[dict]:
    _ensure_connected()
    cursor = (
        get_db().conversations
        .find({"user_id": str(user_id)}, {"_id": 0, "role": 1, "content": 1})
        .sort("created_at", DESCENDING)
        .limit(limit)
    )
    rows = list(cursor)
    rows.reverse()
    return rows


# ---------------------------------------------------------------------------
# AI context builder  (called by main.py to inject real user data into prompt)
# ---------------------------------------------------------------------------
def _day_matches(days_str: str, short_day: str, full_day: str) -> bool:
    raw = (days_str or "").lower()
    if not raw or "daily" in raw or "every day" in raw:
        return True
    if "weekdays" in raw and short_day in ("Mon", "Tue", "Wed", "Thu", "Fri"):
        return True
    if "weekends" in raw and short_day in ("Sat", "Sun"):
        return True
    return short_day.lower() in raw or full_day.lower() in raw


def build_user_context(user_id: str) -> str:
    """Return a clean day-by-day Sunday-to-Sunday context block for the AI prompt."""
    try:
        user = get_user_by_id(user_id)
    except DatabaseUnavailableError:
        return ""
    if not user:
        return ""

    profile = get_profile(user_id)
    schedules = get_schedules(user_id)
    diet = get_diet(user_id)
    today_iso = datetime.now().strftime("%Y-%m-%d")
    today_tasks = get_tasks(user_id, today_iso)
    reminders = get_reminders(user_id, only_pending=True)
    contacts = get_contacts(user_id)

    lines = [f"User: {user['full_name']}"]
    if profile:
        if profile.get("call_name"):
            lines.append(f"Preferred name to call user: {profile['call_name']}")
        if profile.get("age"):
            lines.append(f"Age: {profile['age']}")
        if profile.get("profession"):
            lines.append(f"Profession: {profile['profession']}")
        if profile.get("occupation"):
            lines.append(f"Occupation/College/Work: {profile['occupation']}")
        if profile.get("interests"):
            lines.append(f"Interests: {profile['interests']}")
        if profile.get("daily_routine"):
            lines.append(f"Daily routine notes: {profile['daily_routine']}")

    # Explicit 1-week Sunday-to-Sunday timetable + day reminders
    lines.append("\n1-Week Timetable & Reminders (Sunday to Sunday):")
    any_week_items = False
    for short_d, full_d in WEEKDAYS:
        day_entries = []
        for s in schedules:
            if _day_matches(s.get("days", ""), short_d, full_d):
                t = s["start_time"] + (f"–{s['end_time']}" if s.get("end_time") else "")
                loc = f" at {s['location']}" if s.get("location") else ""
                note = f" ({s['notes']})" if s.get("notes") else ""
                day_entries.append(f"{t}: {s['title']}{loc}{note}")
        for r in reminders:
            rep = r.get("days") or r.get("repeat") or "once"
            if rep == "once" or _day_matches(rep, short_d, full_d):
                day_entries.append(f"{r['remind_at']}: [Reminder] {r['text']} ({r.get('repeat', 'once')})")
        if day_entries:
            any_week_items = True
            lines.append(f"  {full_d}: " + "; ".join(day_entries))
        else:
            lines.append(f"  {full_d}: nothing scheduled.")

    # Also list date-specific schedule entries (YYYY-MM-DD)
    dated = [s for s in schedules if len(s.get("days", "")) == 10 and s["days"][4:5] == "-"]
    if dated:
        lines.append("\nSpecific-date schedule items:")
        for s in dated:
            t = s["start_time"] + (f"–{s['end_time']}" if s.get("end_time") else "")
            loc = f" at {s['location']}" if s.get("location") else ""
            lines.append(f"  - {s['days']} {t}: {s['title']}{loc}")
    elif not any_week_items:
        lines.append("  (User has not added weekly timetable items yet.)")

    if diet:
        lines.append("\nDiet & lifestyle plan:")
        for d in diet:
            line = f"  - {d['label']}"
            if d.get("time_of_day"):
                line += f" at {d['time_of_day']}"
            if d.get("days") and d["days"] != "daily":
                line += f" ({d['days']})"
            lines.append(line)

    if today_tasks:
        lines.append(f"\nToday's tasks ({today_iso}):")
        for t in today_tasks:
            status = "done" if t["done"] else "pending"
            line = f"  - [{status}] {t['text']}"
            if t.get("time"):
                line += f" at {t['time']}"
            if t.get("priority") == "high":
                line += " [HIGH]"
            lines.append(line)

    if contacts:
        lines.append("\nSaved contact names (for quick reference only, phone stays on device): " + ", ".join(c["name"] for c in contacts))

    return "\n".join(lines)


if __name__ == "__main__":
    init_db()
