import hashlib
import hmac
import os
import re
from typing import Optional
from fastapi import FastAPI, Header, HTTPException, Request
from pydantic import BaseModel

app = FastAPI(title="TravelBit CRM Lead Engine (FastAPI)")

WEBHOOK_SECRET = os.getenv("TB_WEBHOOK_SECRET", "tb_cd2ab8e710add99034ccc935a3b61b7c14063cd6")
CRM_URL = os.getenv("TB_CRM_URL", "https://dreamy-hotpink-goat-97.hostingersite.com")

JUNK_SENDER = re.compile(r"(no[-_]?reply|donotreply|mailer-daemon|newsletter|notifications?|alerts?|billing|invoice|receipts?|marketing@|promo@|automated)", re.I)
JUNK_BODY = re.compile(r"(unsubscribe|view in browser|manage preferences|opt[- ]out|verification code|one[- ]time password|\botp\b)", re.I)
TRAVEL_INTENT = re.compile(
    r"\b(tour|package|packages|yatra|char\s*dham|chardham|kedarnath|badrinath|gangotri|yamunotri|kashmir|manali|shimla|ladakh|uttarakhand|nainital|mussoorie|corbett|auli|rishikesh|haridwar|goa|kerala|rajasthan|andaman|bali|dubai|thailand|singapore|maldives|europe|nepal|bhutan|honeymoon|family\s*trip|holiday|vacation|itinerary|hotel|resort|cab|taxi|helicopter|darshan|quote|quotation|price|budget|pax|adults|nights|days|booking|travel\s*date)\b",
    re.I,
)


class VerifyPayload(BaseModel):
    channel: str
    senderName: Optional[str] = None
    email: Optional[str] = None
    phone: Optional[str] = None
    subject: Optional[str] = None
    text: Optional[str] = None


def check_secret(secret_header: Optional[str]):
    if WEBHOOK_SECRET and secret_header != WEBHOOK_SECRET:
        raise HTTPException(status_code=401, detail="Invalid webhook secret")


@app.post("/verify-lead")
async def verify_lead(
    payload: VerifyPayload,
    x_tb_webhook_secret: Optional[str] = Header(default=None),
):
    check_secret(x_tb_webhook_secret)
    email = (payload.email or "").strip()
    combined = f"{payload.subject or ''}\n{payload.text or ''}".strip()

    if email and JUNK_SENDER.search(email):
        return {"valid": False, "reason": "Automated/newsletter sender"}
    if JUNK_BODY.search(combined) and not TRAVEL_INTENT.search(combined):
        return {"valid": False, "reason": "Marketing/OTP email without travel intent"}
    if payload.channel == "EMAIL" and not TRAVEL_INTENT.search(combined):
        return {"valid": False, "reason": "No travel/tour enquiry keywords"}
    if re.match(r"^\[(ig_reel|sticker|like|share|attachment)\]", payload.text or "", re.I) and not TRAVEL_INTENT.search(combined):
        return {"valid": False, "reason": "Non-lead reel/sticker share"}
    if TRAVEL_INTENT.search(combined) or (payload.channel != "EMAIL" and len(payload.text or "") >= 12):
        return {"valid": True, "reason": "Verified travel lead"}
    return {"valid": False, "reason": "Insufficient lead intent"}


@app.post("/on-new-lead")
async def on_new_lead(
    request: Request,
    x_tb_signature: Optional[str] = Header(default=None),
):
    raw = await request.body()
    if WEBHOOK_SECRET and x_tb_signature:
        expected = "sha256=" + hmac.new(WEBHOOK_SECRET.encode(), raw, hashlib.sha256).hexdigest()
        if not hmac.compare_digest(expected, x_tb_signature):
            raise HTTPException(status_code=401, detail="Invalid signature")
    data = await request.json()
    return {"ok": True, "received": data.get("enquiry", {}).get("code")}
