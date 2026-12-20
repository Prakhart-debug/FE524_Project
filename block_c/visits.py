"""Page-open tracking for the production Vercel deployment."""

import os
from datetime import datetime, timezone
from hmac import compare_digest
from ipaddress import ip_address
from pathlib import Path
from urllib.parse import unquote
from zoneinfo import ZoneInfo

import psycopg
from flask import Blueprint, current_app, render_template, request


visits = Blueprint("visits", __name__)
NEW_YORK = ZoneInfo("America/New_York")
PAGE_SIZE = 50


def database_url():
    if os.environ.get("VERCEL_ENV") == "production" and os.environ.get("VISITS_ADMIN_PASSWORD"):
        return os.environ.get("VISITS_DATABASE_URL")
    return None


def location_header(name, limit):
    return unquote(request.headers.get(name, "")).strip()[:limit] or None


def ensure_schema(db):
    table_exists = (
        "SELECT EXISTS (SELECT FROM pg_catalog.pg_tables "
        "WHERE schemaname = current_schema() AND tablename = 'demo_visits')"
    )
    if db.execute(table_exists).fetchone()[0]:
        return False

    # Serialize initial setup across concurrent Vercel instances.
    db.execute("SELECT pg_advisory_xact_lock(524, 1)")
    if db.execute(table_exists).fetchone()[0]:
        return False

    db.execute(Path(__file__).with_name("visits.sql").read_text(encoding="utf-8"))
    return True


@visits.after_app_request
def log_page_open(response):
    if request.method != "GET" or request.path not in ("/", "/index.html"):
        return response
    if response.status_code not in (200, 304) or response.mimetype != "text/html":
        return response

    url = database_url()
    if not url:
        return response

    response.headers["Cache-Control"] = "private, no-cache"
    purpose = request.headers.get("Sec-Purpose") or request.headers.get("Purpose", "")
    if "prefetch" in purpose.lower():
        return response

    try:
        ip = ip_address(request.headers.get("X-Vercel-Forwarded-For", "").strip())
    except ValueError:
        return response

    opened_at = datetime.now(timezone.utc)
    city = location_header("X-Vercel-IP-City", 120)
    region = location_header("X-Vercel-IP-Country-Region", 8)
    country = location_header("X-Vercel-IP-Country", 2)

    try:
        with psycopg.connect(url, connect_timeout=2) as db:
            created_schema = ensure_schema(db)
            db.execute(
                "DELETE FROM demo_visits WHERE opened_at < now() - interval '30 days'"
            )
            db.execute(
                "INSERT INTO demo_visits (opened_at, ip, city, region, country) "
                "VALUES (%s, %s, %s, %s, %s)",
                (opened_at, ip, city, region, country),
            )
        if created_schema:
            print("Initialized visit storage and recorded the first visit.", flush=True)
    except (OSError, psycopg.Error):
        current_app.logger.warning("Unable to record a site visit.")
    return response


@visits.get("/admin/visits")
def dashboard():
    url = database_url()
    if not url:
        return "Visit tracking is disabled.", 404

    auth = request.authorization
    password = os.environ["VISITS_ADMIN_PASSWORD"].encode()
    if not (
        auth and auth.type == "basic" and auth.username == "admin"
        and compare_digest((auth.password or "").encode(), password)
    ):
        return "Sign in to see visits.", 401, {
            "WWW-Authenticate": 'Basic realm="Visit dashboard", charset="UTF-8"'
        }

    page = request.args.get("page", 1, type=int)
    if page < 1 or page > 1_000_000:
        return "Page out of range.", 404

    try:
        with psycopg.connect(url, connect_timeout=2) as db:
            rows = db.execute(
                "SELECT opened_at, host(ip), city, region, country FROM demo_visits "
                "WHERE opened_at >= now() - interval '30 days' "
                "ORDER BY opened_at DESC, id DESC LIMIT %s OFFSET %s",
                (PAGE_SIZE + 1, (page - 1) * PAGE_SIZE),
            ).fetchall()
    except psycopg.Error:
        current_app.logger.warning("Unable to read site visits.")
        return "Visit history is temporarily unavailable.", 503

    return render_template(
        "visits.html", rows=rows[:PAGE_SIZE], page=page,
        has_next=len(rows) > PAGE_SIZE, timezone=NEW_YORK,
    )


@visits.after_request
def protect_dashboard(response):
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["X-Robots-Tag"] = "noindex, nofollow"
    return response
