"""
Friday - Background Reminder Daemon

Runs 24/7 independently of the website or browser.
Monitors friday.db for due reminders and speaks them directly into
your connected Bluetooth earbuds / system audio.

Usage:
  python reminder_daemon.py
Or runs automatically within main.py startup lifespan.
"""

import asyncio
import os
from datetime import datetime
from zoneinfo import ZoneInfo
from dotenv import load_dotenv
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

import database as db

TIMEZONE = os.getenv("TIMEZONE", "Asia/Kolkata").strip()


def _tz():
    try:
        return ZoneInfo(TIMEZONE)
    except Exception:
        return None


def speak_native(text: str) -> bool:
    """Speaks text directly to the system's default audio output (e.g. Bluetooth earbuds)."""
    # 1. Native Windows SAPI COM object
    try:
        import win32com.client
        speaker = win32com.client.Dispatch("SAPI.SpVoice")
        speaker.Speak(text)
        return True
    except Exception:
        pass

    # 2. PowerShell System.Speech fallback
    try:
        import subprocess
        clean_text = text.replace("'", "").replace('"', "")
        cmd = f"powershell -WindowStyle Hidden -Command \"Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak('{clean_text}')\""
        subprocess.run(cmd, shell=True, timeout=12)
        return True
    except Exception:
        pass

    print(f"[DAEMON VOICE OUTPUT] {text}")
    return False


_triggered_in_minute = set()


def check_and_trigger_reminders():
    now = datetime.now(_tz())
    now_hm = now.strftime("%H:%M")
    now_ymd = now.strftime("%Y-%m-%d")
    now_short_day = now.strftime("%a").lower()  # sun, mon, tue, wed, thu, fri, sat

    reminders = db.get_all_pending_reminders()
    if not reminders:
        return

    for r in reminders:
        target = r["remind_at"].strip()
        is_due = (target == now_hm) or (target.endswith(now_hm) and (now_ymd in target or len(target) <= 5))

        # Check day-of-week filter if specified
        days_spec = (r.get("days") or "").lower()
        repeat = (r.get("repeat") or "once").lower()
        day_ok = True
        if days_spec:
            if "weekdays" in days_spec:
                day_ok = now_short_day in ("mon", "tue", "wed", "thu", "fri")
            elif "weekends" in days_spec:
                day_ok = now_short_day in ("sat", "sun")
            elif "daily" not in days_spec:
                day_ok = now_short_day in days_spec
        elif repeat == "weekdays":
            day_ok = now_short_day in ("mon", "tue", "wed", "thu", "fri")
        elif repeat == "weekends":
            day_ok = now_short_day in ("sat", "sun")

        trigger_key = f"{r['id']}_{now_ymd}_{now_hm}"
        if is_due and day_ok and trigger_key not in _triggered_in_minute:
            _triggered_in_minute.add(trigger_key)
            name = r.get("full_name") or "boss"
            spoken_text = f"Hey {name}. Reminder: {r['text']}."
            print(f"[REMINDER ALERT] [{now_hm}] {spoken_text}")
            speak_native(spoken_text)

            if repeat == "once":
                db.mark_reminder_done(r["id"], r["user_id"])


async def daemon_loop():
    print(f"[reminder-daemon] Background reminder daemon active (Timezone: {TIMEZONE})")
    while True:
        try:
            check_and_trigger_reminders()
        except Exception as exc:
            print(f"[reminder-daemon] Warning: {exc}")
        await asyncio.sleep(20)


if __name__ == "__main__":
    db.init_db()
    asyncio.run(daemon_loop())
