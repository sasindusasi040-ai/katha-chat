"""Katha Chat - Real-time WhatsApp-style messaging & WebRTC calling server."""
from __future__ import annotations

import asyncio
import json
import mimetypes
import os
import re
import time
import uuid
from pathlib import Path
from typing import Any, Optional

from aiohttp import WSMsgType, web

from db import Database, init_db, normalize_phone, now_ms

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = BASE_DIR / "public"
UPLOAD_DIR = Path(os.environ.get("KATHA_UPLOAD_DIR", str(BASE_DIR / "uploads"))).resolve()
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

COOKIE_NAME = "katha_token"
MAX_UPLOAD_BYTES = 12 * 1024 * 1024  # 12 MB
SAFE_MEDIA_RE = re.compile(r"^[a-f0-9]{32}\.(jpg|jpeg|png|webp|gif|webm|ogg|mp4|m4a|mp3|wav)$")

ALLOWED_IMAGE_TYPES = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
}
ALLOWED_AUDIO_TYPES = {
    "audio/webm": "webm",
    "video/webm": "webm",  # MediaRecorder in some browsers labels opus audio as video/webm
    "audio/ogg": "ogg",
    "audio/mp4": "m4a",
    "audio/x-m4a": "m4a",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
}


def _sniff_image_ext(data: bytes) -> Optional[str]:
    if len(data) < 12:
        return None
    if data[:3] == b"\xff\xd8\xff":
        return "jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def _sniff_audio_ok(data: bytes, ext: str) -> bool:
    if len(data) < 12:
        return False
    if ext == "webm":
        return data[:4] == b"\x1a\x45\xdf\xa3"
    if ext == "ogg":
        return data[:4] == b"OggS"
    if ext in ("mp4", "m4a"):
        return data[4:8] == b"ftyp"
    if ext == "wav":
        return data[:4] == b"RIFF" and data[8:12] == b"WAVE"
    if ext == "mp3":
        return data[:3] == b"ID3" or (data[0] == 0xFF and (data[1] & 0xE0) == 0xE0)
    return False


def _is_https(request: web.Request) -> bool:
    proto = request.headers.get("X-Forwarded-Proto", "").split(",")[0].strip().lower()
    return request.secure or proto == "https"


def _extract_token(request: web.Request) -> str:
    auth = request.headers.get("Authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    cookie_tok = request.cookies.get(COOKIE_NAME, "").strip()
    if cookie_tok:
        return cookie_tok
    return request.query.get("token", "").strip()


@web.middleware
async def security_headers_middleware(request: web.Request, handler):
    try:
        resp = await handler(request)
    except web.HTTPException as ex:
        resp = ex
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    resp.headers.setdefault("Content-Security-Policy", "frame-ancestors 'self' https://huggingface.co https://*.hf.space")
    return resp


class KathaHub:
    """Tracks live WebSocket connections, presence, and active WebRTC call signaling."""

    def __init__(self, db: Database):
        self.db = db
        self.sockets: dict[int, set[web.WebSocketResponse]] = {}
        self.active_calls: dict[str, dict[str, Any]] = {}

    def online_ids(self) -> set[int]:
        return {uid for uid, ws_set in self.sockets.items() if ws_set}

    def is_online(self, user_id: int) -> bool:
        return bool(self.sockets.get(user_id))

    def user_active_call_id(self, user_id: int) -> Optional[str]:
        for cid, call in self.active_calls.items():
            if call["caller_id"] == user_id or call["callee_id"] == user_id:
                return cid
        return None

    async def send_user(self, user_id: int, payload: dict[str, Any]) -> None:
        ws_set = self.sockets.get(user_id)
        if not ws_set:
            return
        text = json.dumps(payload, ensure_ascii=False)
        stale = []
        for ws in list(ws_set):
            try:
                await ws.send_str(text)
            except Exception:
                stale.append(ws)
        for ws in stale:
            ws_set.discard(ws)

    async def send_users(self, user_ids: list[int] | set[int], payload: dict[str, Any], exclude: Optional[int] = None) -> None:
        tasks = [
            self.send_user(uid, payload)
            for uid in set(user_ids)
            if uid != exclude and self.is_online(uid)
        ]
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    async def send_conversation_update(self, conversation_id: int) -> None:
        members = self.db.get_member_ids(conversation_id)
        online = self.online_ids()
        for uid in members:
            if uid in online:
                detail = self.db.get_conversation_detail(conversation_id, uid, online)
                if detail:
                    await self.send_user(uid, {"type": "conversation:updated", "conversation": detail})

    async def broadcast_message(self, message: dict[str, Any], exclude_sender_id: Optional[int] = None) -> None:
        cid = int(message["conversation_id"])
        members = self.db.get_member_ids(cid)
        online = self.online_ids()
        for uid in members:
            if uid not in online:
                continue
            if exclude_sender_id is not None and uid == exclude_sender_id:
                continue
            # Tailor status for viewer (sender sees computed status)
            msg_copy = dict(message)
            if msg_copy["sender_id"] != uid:
                msg_copy["status"] = "read"
            await self.send_user(uid, {"type": "msg:new", "message": msg_copy})

    async def broadcast_message_updated(self, message_id: int, conversation_id: int) -> None:
        members = self.db.get_member_ids(conversation_id)
        online = self.online_ids()
        for uid in members:
            if uid in online:
                tailored = self.db.get_message_by_id(message_id, uid)
                if tailored:
                    await self.send_user(uid, {"type": "msg:updated", "message": tailored})

    async def finalize_call(
        self,
        call_id: str,
        status: str,
        duration_sec: int = 0,
        notify_peer_event: Optional[str] = None,
        actor_id: Optional[int] = None,
    ) -> None:
        call = self.active_calls.pop(call_id, None)
        if not call:
            return
        caller_id = int(call["caller_id"])
        callee_id = int(call["callee_id"])
        conv_id = call.get("conversation_id")
        call_type = call["call_type"]

        # Calculate server-side fallback duration when answered
        if status == "completed" and call.get("answered_at"):
            srv_dur = max(0, int((now_ms() - call["answered_at"]) / 1000))
            if duration_sec <= 0 or abs(duration_sec - srv_dur) > 10:
                duration_sec = srv_dur
        elif status != "completed":
            duration_sec = 0

        if not conv_id:
            conv_id, _ = self.db.get_or_create_direct(caller_id, callee_id)

        self.db.create_call_log(conv_id, caller_id, callee_id, call_type, status, duration_sec)
        msg = self.db.create_message(
            conv_id,
            caller_id,
            "call",
            "",
            media_meta={
                "call_type": call_type,
                "status": status,
                "duration_sec": duration_sec,
                "caller_id": caller_id,
                "callee_id": callee_id,
            },
            online_recipient_ids=self.online_ids(),
        )
        await self.broadcast_message(msg)
        await self.send_conversation_update(conv_id)

        if notify_peer_event:
            targets = [uid for uid in (caller_id, callee_id) if uid != actor_id]
            await self.send_users(
                targets,
                {"type": notify_peer_event, "call_id": call_id, "status": status, "duration_sec": duration_sec},
            )


def _get_hub(request: web.Request) -> KathaHub:
    return request.app["hub"]


def _get_db(request: web.Request) -> Database:
    return request.app["db"]


def _require_user(request: web.Request) -> dict[str, Any]:
    token = _extract_token(request)
    user = _get_db(request).get_user_by_token(token)
    if not user:
        raise web.HTTPUnauthorized(
            text=json.dumps({"error": "Authentication required"}),
            content_type="application/json",
        )
    return user


async def _read_json(request: web.Request) -> dict[str, Any]:
    try:
        data = await request.json()
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _set_auth_cookie(resp: web.Response, request: web.Request, token: str) -> None:
    resp.set_cookie(
        COOKIE_NAME,
        token,
        max_age=60 * 60 * 24 * 30,  # 30 days
        httponly=True,
        samesite="Lax",
        secure=_is_https(request),
        path="/",
    )


def _build_invite_payload(request: web.Request, normalized_phone: str) -> dict[str, str]:
    origin = f"{'https' if _is_https(request) else request.scheme}://{request.host}"
    invite_text = f"Hey! Join me on Katha (කතා) so we can chat & call free: {origin}"
    return {
        "normalized_phone": normalized_phone,
        "invite_url": origin,
        "invite_text": invite_text,
        "tel_url": f"tel:{normalized_phone}",
    }


# ==================== REST API ROUTES ====================

async def api_health(request: web.Request) -> web.Response:
    hub = _get_hub(request)
    return web.json_response({"ok": True, "online_users": len(hub.online_ids()), "ts": now_ms()})


async def api_register(request: web.Request) -> web.Response:
    db = _get_db(request)
    data = await _read_json(request)
    default_country = str(data.get("default_country", "+94"))
    phone = normalize_phone(str(data.get("phone", "")), default_country)
    name = str(data.get("name", "")).strip()
    password = str(data.get("password", ""))

    if not phone:
        return web.json_response({"error": "Invalid phone number"}, status=400)
    if len(name) < 1 or len(name) > 60:
        return web.json_response({"error": "Please enter your name"}, status=400)
    if len(password) < 4:
        return web.json_response({"error": "Password / PIN must be at least 4 characters"}, status=400)
    if db.get_user_by_phone(phone):
        return web.json_response({"error": "This phone number is already registered"}, status=409)

    user = db.create_user(phone, name, password)
    token = db.create_session(user["id"])
    user["online"] = True
    resp = web.json_response({"user": user, "token": token}, status=201)
    _set_auth_cookie(resp, request, token)
    return resp


async def api_login(request: web.Request) -> web.Response:
    db = _get_db(request)
    data = await _read_json(request)
    default_country = str(data.get("default_country", "+94"))
    phone = normalize_phone(str(data.get("phone", "")), default_country)
    password = str(data.get("password", ""))
    if not phone or not password:
        return web.json_response({"error": "Phone number and password are required"}, status=400)

    user = db.authenticate_user(phone, password)
    if not user:
        return web.json_response({"error": "Wrong phone number or password"}, status=401)
    token = db.create_session(user["id"])
    user["online"] = _get_hub(request).is_online(user["id"])
    resp = web.json_response({"user": user, "token": token})
    _set_auth_cookie(resp, request, token)
    return resp


async def api_logout(request: web.Request) -> web.Response:
    token = _extract_token(request)
    _get_db(request).delete_session(token)
    resp = web.json_response({"ok": True})
    resp.del_cookie(COOKIE_NAME, path="/")
    return resp


async def api_me(request: web.Request) -> web.Response:
    user = _require_user(request)
    user["online"] = _get_hub(request).is_online(user["id"])
    return web.json_response({"user": user})


async def api_update_me(request: web.Request) -> web.Response:
    user = _require_user(request)
    db = _get_db(request)
    hub = _get_hub(request)
    data = await _read_json(request)
    avatar_url = data.get("avatar_url")
    if avatar_url is not None:
        avatar_url = str(avatar_url).strip()
        if avatar_url and not avatar_url.startswith("/api/media/"):
            return web.json_response({"error": "Invalid avatar URL"}, status=400)
    updated = db.update_user_profile(
        user["id"],
        name=str(data["name"]) if "name" in data else None,
        about=str(data["about"]) if "about" in data else None,
        avatar_url=avatar_url,
        online_ids=hub.online_ids(),
    )
    contacts = db.get_contact_ids(user["id"])
    await hub.send_users(contacts, {"type": "user:updated", "user": updated})
    # Also update conversation headers for contacts
    for conv in db.list_conversations(user["id"], hub.online_ids()):
        await hub.send_conversation_update(conv["id"])
    return web.json_response({"user": updated})


async def api_lookup_user(request: web.Request) -> web.Response:
    _require_user(request)
    raw_phone = request.query.get("phone", "")
    default_country = request.query.get("default_country", "+94")
    phone = normalize_phone(raw_phone, default_country)
    if not phone:
        return web.json_response({"error": "Enter a valid phone number (e.g. 077 123 4567 or +44...)"}, status=400)
    db = _get_db(request)
    hub = _get_hub(request)
    found = db.get_user_by_phone(phone, hub.online_ids())
    if found:
        return web.json_response({"found": True, "user": found, "normalized_phone": phone})
    return web.json_response({"found": False, **_build_invite_payload(request, phone)})


async def api_list_conversations(request: web.Request) -> web.Response:
    user = _require_user(request)
    db = _get_db(request)
    hub = _get_hub(request)
    convs = db.list_conversations(user["id"], hub.online_ids())
    return web.json_response({"conversations": convs})


async def api_create_direct(request: web.Request) -> web.Response:
    user = _require_user(request)
    db = _get_db(request)
    hub = _get_hub(request)
    data = await _read_json(request)

    target = None
    if "user_id" in data:
        try:
            target = db.get_user_by_id(int(data["user_id"]), hub.online_ids())
        except Exception:
            target = None
    elif "phone" in data:
        phone = normalize_phone(str(data.get("phone", "")), str(data.get("default_country", "+94")))
        if not phone:
            return web.json_response({"error": "Invalid phone number"}, status=400)
        target = db.get_user_by_phone(phone, hub.online_ids())
        if not target:
            return web.json_response(
                {"error": "not_registered", **_build_invite_payload(request, phone)},
                status=404,
            )
    if not target:
        return web.json_response({"error": "User not found"}, status=404)

    cid, created = db.get_or_create_direct(user["id"], target["id"])
    detail = db.get_conversation_detail(cid, user["id"], hub.online_ids())
    if created:
        await hub.send_conversation_update(cid)
    return web.json_response({"conversation": detail, "created": created}, status=201 if created else 200)


async def api_create_group(request: web.Request) -> web.Response:
    user = _require_user(request)
    db = _get_db(request)
    hub = _get_hub(request)
    data = await _read_json(request)
    title = str(data.get("title", "")).strip()
    description = str(data.get("description", "")).strip()
    default_country = str(data.get("default_country", "+94"))
    member_phones = data.get("member_phones", [])
    if not title:
        return web.json_response({"error": "Group name is required"}, status=400)
    if not isinstance(member_phones, list):
        member_phones = []

    member_ids: list[int] = []
    missing_phones: list[str] = []
    for raw in member_phones[:50]:
        p = normalize_phone(str(raw), default_country)
        if not p:
            continue
        found = db.get_user_by_phone(p)
        if found:
            member_ids.append(found["id"])
        else:
            missing_phones.append(p)

    cid = db.create_group(user["id"], title, description, member_ids)
    sys_msg = db.create_message(
        cid,
        None,
        "system",
        f'{user["name"]} created group "{title}"',
    )
    await hub.broadcast_message(sys_msg)
    await hub.send_conversation_update(cid)
    detail = db.get_conversation_detail(cid, user["id"], hub.online_ids())
    return web.json_response({"conversation": detail, "missing_phones": missing_phones}, status=201)


async def api_update_group(request: web.Request) -> web.Response:
    user = _require_user(request)
    db = _get_db(request)
    hub = _get_hub(request)
    cid = int(request.match_info["id"])
    if db.get_member_role(cid, user["id"]) != "admin":
        return web.json_response({"error": "Only group admins can edit this group"}, status=403)
    data = await _read_json(request)
    avatar_url = data.get("avatar_url")
    if avatar_url is not None:
        avatar_url = str(avatar_url).strip()
        if avatar_url and not avatar_url.startswith("/api/media/"):
            return web.json_response({"error": "Invalid avatar URL"}, status=400)
    db.update_group(
        cid,
        title=str(data["title"]) if "title" in data else None,
        description=str(data["description"]) if "description" in data else None,
        avatar_url=avatar_url,
    )
    await hub.send_conversation_update(cid)
    detail = db.get_conversation_detail(cid, user["id"], hub.online_ids())
    return web.json_response({"conversation": detail})


async def api_add_group_member(request: web.Request) -> web.Response:
    user = _require_user(request)
    db = _get_db(request)
    hub = _get_hub(request)
    cid = int(request.match_info["id"])
    if db.get_member_role(cid, user["id"]) != "admin":
        return web.json_response({"error": "Only group admins can add members"}, status=403)
    data = await _read_json(request)
    phone = normalize_phone(str(data.get("phone", "")), str(data.get("default_country", "+94")))
    if not phone:
        return web.json_response({"error": "Invalid phone number"}, status=400)
    target = db.get_user_by_phone(phone)
    if not target:
        return web.json_response({"error": "not_registered", **_build_invite_payload(request, phone)}, status=404)
    added = db.add_member(cid, target["id"])
    if added:
        sys_msg = db.create_message(cid, None, "system", f'{user["name"]} added {target["name"]}')
        await hub.broadcast_message(sys_msg)
    await hub.send_conversation_update(cid)
    return web.json_response({"conversation": db.get_conversation_detail(cid, user["id"], hub.online_ids()), "added": added})


async def api_remove_group_member(request: web.Request) -> web.Response:
    user = _require_user(request)
    db = _get_db(request)
    hub = _get_hub(request)
    cid = int(request.match_info["id"])
    target_uid = int(request.match_info["uid"])
    role = db.get_member_role(cid, user["id"])
    if not role:
        return web.json_response({"error": "Not a member"}, status=403)
    if target_uid != user["id"] and role != "admin":
        return web.json_response({"error": "Only admins can remove members"}, status=403)
    target = db.get_user_by_id(target_uid)
    db.remove_member(cid, target_uid)
    if target:
        label = f'{target["name"]} left the group' if target_uid == user["id"] else f'{user["name"]} removed {target["name"]}'
        sys_msg = db.create_message(cid, None, "system", label)
        await hub.broadcast_message(sys_msg)
    await hub.send_user(target_uid, {"type": "conversation:removed", "conversation_id": cid})
    await hub.send_conversation_update(cid)
    return web.json_response({"ok": True})


async def api_get_messages(request: web.Request) -> web.Response:
    user = _require_user(request)
    db = _get_db(request)
    cid = int(request.match_info["id"])
    if not db.is_member(cid, user["id"]):
        return web.json_response({"error": "Forbidden"}, status=403)
    before = request.query.get("before")
    before_id = int(before) if (before and before.isdigit()) else None
    limit = int(request.query.get("limit", "60")) if request.query.get("limit", "").isdigit() else 60
    messages = db.get_messages(cid, user["id"], before_id=before_id, limit=limit)
    return web.json_response({"messages": messages, "has_more": len(messages) == max(1, min(150, limit))})


async def api_send_message(request: web.Request) -> web.Response:
    user = _require_user(request)
    db = _get_db(request)
    hub = _get_hub(request)
    cid = int(request.match_info["id"])
    if not db.is_member(cid, user["id"]):
        return web.json_response({"error": "Forbidden"}, status=403)
    data = await _read_json(request)
    msg_type = str(data.get("msg_type", "text"))
    if msg_type not in ("text", "image", "voice"):
        return web.json_response({"error": "Invalid message type"}, status=400)
    body = str(data.get("body", "")).strip()
    media_url = str(data.get("media_url", "")).strip()
    if msg_type == "text" and not body:
        return web.json_response({"error": "Message cannot be empty"}, status=400)
    if msg_type in ("image", "voice") and not media_url.startswith("/api/media/"):
        return web.json_response({"error": "Invalid media URL"}, status=400)
    media_meta = data.get("media_meta") if isinstance(data.get("media_meta"), dict) else {}
    reply_to_id = data.get("reply_to_id")
    reply_to_id = int(reply_to_id) if isinstance(reply_to_id, (int, str)) and str(reply_to_id).isdigit() else None

    msg = db.create_message(
        cid,
        user["id"],
        msg_type,
        body,
        media_url=media_url,
        media_meta=media_meta,
        reply_to_id=reply_to_id,
        online_recipient_ids=hub.online_ids(),
    )
    await hub.broadcast_message(msg)
    await hub.send_conversation_update(cid)
    return web.json_response({"message": msg}, status=201)


async def api_mark_read(request: web.Request) -> web.Response:
    user = _require_user(request)
    db = _get_db(request)
    hub = _get_hub(request)
    cid = int(request.match_info["id"])
    if not db.is_member(cid, user["id"]):
        return web.json_response({"error": "Forbidden"}, status=403)
    updated = db.mark_conversation_read(cid, user["id"])
    if updated:
        members = db.get_member_ids(cid)
        for mid in members:
            if mid != user["id"] and hub.is_online(mid):
                await hub.send_user(
                    mid,
                    {
                        "type": "receipt:update",
                        "conversation_id": cid,
                        "statuses": db.message_status_map(cid, mid),
                    },
                )
    return web.json_response({"ok": True, "updated": len(updated)})


async def api_edit_message(request: web.Request) -> web.Response:
    user = _require_user(request)
    db = _get_db(request)
    hub = _get_hub(request)
    mid = int(request.match_info["id"])
    data = await _read_json(request)
    new_body = str(data.get("body", "")).strip()
    if not new_body:
        return web.json_response({"error": "Message cannot be empty"}, status=400)
    updated = db.edit_message(mid, user["id"], new_body)
    if not updated:
        return web.json_response({"error": "Cannot edit this message"}, status=403)
    await hub.broadcast_message_updated(mid, updated["conversation_id"])
    await hub.send_conversation_update(updated["conversation_id"])
    return web.json_response({"message": updated})


async def api_delete_message(request: web.Request) -> web.Response:
    user = _require_user(request)
    db = _get_db(request)
    hub = _get_hub(request)
    mid = int(request.match_info["id"])
    deleted = db.delete_message(mid, user["id"])
    if not deleted:
        return web.json_response({"error": "Cannot delete this message"}, status=403)
    await hub.broadcast_message_updated(mid, deleted["conversation_id"])
    await hub.send_conversation_update(deleted["conversation_id"])
    return web.json_response({"message": deleted})


async def api_react_message(request: web.Request) -> web.Response:
    user = _require_user(request)
    db = _get_db(request)
    hub = _get_hub(request)
    mid = int(request.match_info["id"])
    data = await _read_json(request)
    emoji = str(data.get("emoji", "")).strip()
    updated = db.toggle_reaction(mid, user["id"], emoji)
    if not updated:
        return web.json_response({"error": "Cannot react to this message"}, status=403)
    await hub.broadcast_message_updated(mid, updated["conversation_id"])
    return web.json_response({"message": updated})


async def api_upload(request: web.Request) -> web.Response:
    _require_user(request)
    reader = await request.multipart()
    field = await reader.next()
    while field is not None and field.name != "file":
        field = await reader.next()
    if field is None:
        return web.json_response({"error": "No file provided"}, status=400)

    raw_ct = (field.headers.get("Content-Type", "") or "").split(";")[0].strip().lower()
    filename_hint = (field.filename or "").lower()

    buf = bytearray()
    while True:
        chunk = await field.read_chunk(64 * 1024)
        if not chunk:
            break
        buf.extend(chunk)
        if len(buf) > MAX_UPLOAD_BYTES:
            return web.json_response({"error": "File too large (max 12 MB)"}, status=413)
    data = bytes(buf)
    if not data:
        return web.json_response({"error": "Empty file"}, status=400)

    kind = ""
    ext = ""
    out_mime = raw_ct

    sniffed_img = _sniff_image_ext(data)
    if sniffed_img and (raw_ct in ALLOWED_IMAGE_TYPES or raw_ct == "application/octet-stream" or not raw_ct):
        kind = "image"
        ext = sniffed_img
        out_mime = {"jpg": "image/jpeg", "png": "image/png", "gif": "image/gif", "webp": "image/webp"}[ext]
    elif raw_ct in ALLOWED_AUDIO_TYPES:
        ext = ALLOWED_AUDIO_TYPES[raw_ct]
        if not _sniff_audio_ok(data, ext):
            # Fallback check across audio container signatures
            for candidate_ext in ("webm", "ogg", "m4a", "mp3", "wav"):
                if _sniff_audio_ok(data, candidate_ext):
                    ext = candidate_ext
                    break
            else:
                return web.json_response({"error": "Unsupported or invalid audio file"}, status=400)
        kind = "voice"
        out_mime = {
            "webm": "audio/webm",
            "ogg": "audio/ogg",
            "m4a": "audio/mp4",
            "mp3": "audio/mpeg",
            "wav": "audio/wav",
        }[ext]
    elif filename_hint.endswith((".webm", ".ogg", ".m4a", ".mp3", ".wav")):
        cand = filename_hint.rsplit(".", 1)[-1]
        if _sniff_audio_ok(data, cand):
            kind = "voice"
            ext = cand
            out_mime = {
                "webm": "audio/webm",
                "ogg": "audio/ogg",
                "m4a": "audio/mp4",
                "mp3": "audio/mpeg",
                "wav": "audio/wav",
            }[ext]
        else:
            return web.json_response({"error": "Unsupported file type"}, status=400)
    else:
        return web.json_response({"error": "Only images (JPG/PNG/WEBP/GIF) and voice audio are allowed"}, status=400)

    stored_name = f"{uuid.uuid4().hex}.{ext}"
    dest = (UPLOAD_DIR / stored_name).resolve()
    if UPLOAD_DIR not in dest.parents:
        return web.json_response({"error": "Invalid destination"}, status=400)
    dest.write_bytes(data)

    return web.json_response(
        {"url": f"/api/media/{stored_name}", "kind": kind, "mime": out_mime, "size": len(data)},
        status=201,
    )


async def api_serve_media(request: web.Request) -> web.Response:
    _require_user(request)
    name = request.match_info["filename"]
    if not SAFE_MEDIA_RE.match(name):
        raise web.HTTPNotFound()
    path = (UPLOAD_DIR / name).resolve()
    if UPLOAD_DIR not in path.parents or not path.is_file():
        raise web.HTTPNotFound()

    ext = name.rsplit(".", 1)[-1]
    mime = {
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "png": "image/png",
        "webp": "image/webp",
        "gif": "image/gif",
        "webm": "audio/webm",
        "ogg": "audio/ogg",
        "mp4": "audio/mp4",
        "m4a": "audio/mp4",
        "mp3": "audio/mpeg",
        "wav": "audio/wav",
    }.get(ext, mimetypes.guess_type(name)[0] or "application/octet-stream")

    size = path.stat().st_size
    range_hdr = request.headers.get("Range")
    if range_hdr and range_hdr.startswith("bytes="):
        m = re.match(r"bytes=(\d*)-(\d*)", range_hdr)
        if m:
            start_s, end_s = m.groups()
            start = int(start_s) if start_s else 0
            end = int(end_s) if end_s else size - 1
            end = min(end, size - 1)
            if 0 <= start <= end:
                length = end - start + 1
                with path.open("rb") as f:
                    f.seek(start)
                    chunk = f.read(length)
                return web.Response(
                    status=206,
                    body=chunk,
                    headers={
                        "Content-Type": mime,
                        "Content-Range": f"bytes {start}-{end}/{size}",
                        "Accept-Ranges": "bytes",
                        "Content-Length": str(length),
                        "Cache-Control": "private, max-age=86400",
                    },
                )

    return web.Response(
        body=path.read_bytes(),
        headers={
            "Content-Type": mime,
            "Accept-Ranges": "bytes",
            "Content-Length": str(size),
            "Cache-Control": "private, max-age=86400",
        },
    )


async def api_list_calls(request: web.Request) -> web.Response:
    user = _require_user(request)
    calls = _get_db(request).list_call_logs(user["id"], _get_hub(request).online_ids())
    return web.json_response({"calls": calls})


async def api_ice_servers(request: web.Request) -> web.Response:
    _require_user(request)
    servers: list[dict[str, Any]] = [
        {"urls": ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"]},
        {"urls": ["stun:global.stun.twilio.com:3478"]},
    ]
    turn_url = os.environ.get("TURN_URL", "").strip()
    if turn_url:
        entry: dict[str, Any] = {"urls": [u.strip() for u in turn_url.split(",") if u.strip()]}
        if os.environ.get("TURN_USERNAME"):
            entry["username"] = os.environ["TURN_USERNAME"]
        if os.environ.get("TURN_CREDENTIAL"):
            entry["credential"] = os.environ["TURN_CREDENTIAL"]
        servers.append(entry)
    return web.json_response({"iceServers": servers})


# ==================== WEBSOCKET HANDLER ====================

async def ws_handler(request: web.Request) -> web.WebSocketResponse:
    db = _get_db(request)
    hub = _get_hub(request)
    token = _extract_token(request)
    user = db.get_user_by_token(token)
    if not user:
        raise web.HTTPUnauthorized(text="Unauthorized")

    uid = int(user["id"])
    ws = web.WebSocketResponse(heartbeat=25.0, max_msg_size=4 * 1024 * 1024)
    await ws.prepare(request)

    was_online = hub.is_online(uid)
    hub.sockets.setdefault(uid, set()).add(ws)

    # Mark pending incoming messages as delivered
    delivered_pairs = db.mark_undelivered_for_user(uid)
    for conv_id, sender_id in delivered_pairs:
        if hub.is_online(sender_id):
            await hub.send_user(
                sender_id,
                {
                    "type": "receipt:update",
                    "conversation_id": conv_id,
                    "statuses": db.message_status_map(conv_id, sender_id),
                },
            )

    if not was_online:
        contacts = db.get_contact_ids(uid)
        await hub.send_users(contacts, {"type": "presence", "user_id": uid, "online": True, "last_seen": now_ms()})

    await ws.send_str(json.dumps({"type": "ready", "user_id": uid, "ts": now_ms()}))

    try:
        async for raw_msg in ws:
            if raw_msg.type != WSMsgType.TEXT:
                continue
            try:
                data = json.loads(raw_msg.data)
                if not isinstance(data, dict):
                    continue
            except Exception:
                continue

            evt = data.get("type", "")

            if evt == "ping":
                await ws.send_str(json.dumps({"type": "pong", "ts": now_ms()}))

            elif evt == "typing":
                cid = int(data.get("conversation_id") or 0)
                if cid and db.is_member(cid, uid):
                    members = db.get_member_ids(cid)
                    await hub.send_users(
                        members,
                        {
                            "type": "typing",
                            "conversation_id": cid,
                            "user_id": uid,
                            "name": user["name"],
                            "is_typing": bool(data.get("is_typing")),
                        },
                        exclude=uid,
                    )

            elif evt == "msg:send":
                cid = int(data.get("conversation_id") or 0)
                client_id = str(data.get("client_id", ""))
                if not cid or not db.is_member(cid, uid):
                    await ws.send_str(json.dumps({"type": "error", "client_id": client_id, "error": "Forbidden"}))
                    continue
                msg_type = str(data.get("msg_type", "text"))
                if msg_type not in ("text", "image", "voice"):
                    continue
                body = str(data.get("body", "")).strip()
                media_url = str(data.get("media_url", "")).strip()
                if msg_type == "text" and not body:
                    continue
                if msg_type in ("image", "voice") and not media_url.startswith("/api/media/"):
                    continue
                media_meta = data.get("media_meta") if isinstance(data.get("media_meta"), dict) else {}
                reply_to = data.get("reply_to_id")
                reply_to_id = int(reply_to) if isinstance(reply_to, (int, str)) and str(reply_to).isdigit() else None
                msg = db.create_message(
                    cid,
                    uid,
                    msg_type,
                    body,
                    media_url=media_url,
                    media_meta=media_meta,
                    reply_to_id=reply_to_id,
                    online_recipient_ids=hub.online_ids(),
                )
                msg_ack = dict(msg)
                msg_ack["client_id"] = client_id
                await hub.send_user(uid, {"type": "msg:new", "message": msg_ack})
                await hub.broadcast_message(msg, exclude_sender_id=uid)
                await hub.send_conversation_update(cid)

            elif evt == "msg:read":
                cid = int(data.get("conversation_id") or 0)
                if cid and db.is_member(cid, uid):
                    updated = db.mark_conversation_read(cid, uid)
                    if updated:
                        for mid in db.get_member_ids(cid):
                            if mid != uid and hub.is_online(mid):
                                await hub.send_user(
                                    mid,
                                    {
                                        "type": "receipt:update",
                                        "conversation_id": cid,
                                        "statuses": db.message_status_map(cid, mid),
                                    },
                                )

            # ---- WebRTC Call Signaling ----

            elif evt == "call:offer":
                call_id = str(data.get("call_id") or uuid.uuid4().hex)
                to_uid = int(data.get("to_user_id") or 0)
                call_type = "video" if data.get("call_type") == "video" else "audio"
                sdp = data.get("sdp")
                conv_id = data.get("conversation_id")
                conv_id = int(conv_id) if isinstance(conv_id, (int, str)) and str(conv_id).isdigit() else None
                if not to_uid or to_uid == uid or not sdp:
                    continue
                target = db.get_user_by_id(to_uid)
                if not target:
                    continue
                if not conv_id or not db.is_member(conv_id, uid) or not db.is_member(conv_id, to_uid):
                    conv_id, _ = db.get_or_create_direct(uid, to_uid)

                if not hub.is_online(to_uid):
                    # Log missed call immediately so friend sees it when opening Katha
                    db.create_call_log(conv_id, uid, to_uid, call_type, "missed", 0)
                    msg = db.create_message(
                        conv_id,
                        uid,
                        "call",
                        "",
                        media_meta={"call_type": call_type, "status": "missed", "duration_sec": 0, "caller_id": uid, "callee_id": to_uid},
                        online_recipient_ids=hub.online_ids(),
                    )
                    await hub.broadcast_message(msg)
                    await hub.send_conversation_update(conv_id)
                    await hub.send_user(uid, {"type": "call:unavailable", "call_id": call_id, "reason": "offline"})
                    continue

                if hub.user_active_call_id(to_uid):
                    db.create_call_log(conv_id, uid, to_uid, call_type, "busy", 0)
                    msg = db.create_message(
                        conv_id,
                        uid,
                        "call",
                        "",
                        media_meta={"call_type": call_type, "status": "busy", "duration_sec": 0, "caller_id": uid, "callee_id": to_uid},
                        online_recipient_ids=hub.online_ids(),
                    )
                    await hub.broadcast_message(msg)
                    await hub.send_conversation_update(conv_id)
                    await hub.send_user(uid, {"type": "call:busy", "call_id": call_id})
                    continue

                hub.active_calls[call_id] = {
                    "caller_id": uid,
                    "callee_id": to_uid,
                    "conversation_id": conv_id,
                    "call_type": call_type,
                    "state": "ringing",
                    "started_at": now_ms(),
                    "answered_at": None,
                }
                caller_profile = db.get_user_by_id(uid, hub.online_ids())
                await hub.send_user(
                    to_uid,
                    {
                        "type": "call:incoming",
                        "call_id": call_id,
                        "conversation_id": conv_id,
                        "call_type": call_type,
                        "from_user": caller_profile,
                        "sdp": sdp,
                    },
                )

            elif evt == "call:ringing":
                call_id = str(data.get("call_id", ""))
                call = hub.active_calls.get(call_id)
                if call and call["callee_id"] == uid:
                    await hub.send_user(call["caller_id"], {"type": "call:ringing", "call_id": call_id})

            elif evt == "call:answer":
                call_id = str(data.get("call_id", ""))
                sdp = data.get("sdp")
                call = hub.active_calls.get(call_id)
                if call and call["callee_id"] == uid and sdp:
                    call["state"] = "active"
                    call["answered_at"] = now_ms()
                    await hub.send_user(call["caller_id"], {"type": "call:answered", "call_id": call_id, "sdp": sdp})
                    # Stop ringing on any other tabs/devices belonging to callee
                    await hub.send_user(uid, {"type": "call:handled_elsewhere", "call_id": call_id})

            elif evt == "call:ice":
                call_id = str(data.get("call_id", ""))
                candidate = data.get("candidate")
                call = hub.active_calls.get(call_id)
                if call and candidate and uid in (call["caller_id"], call["callee_id"]):
                    peer_id = call["callee_id"] if uid == call["caller_id"] else call["caller_id"]
                    await hub.send_user(peer_id, {"type": "call:ice", "call_id": call_id, "candidate": candidate})

            elif evt == "call:decline":
                call_id = str(data.get("call_id", ""))
                call = hub.active_calls.get(call_id)
                if call and call["callee_id"] == uid:
                    await hub.finalize_call(call_id, "declined", 0, "call:declined", actor_id=uid)

            elif evt == "call:cancel":
                call_id = str(data.get("call_id", ""))
                call = hub.active_calls.get(call_id)
                if call and call["caller_id"] == uid:
                    await hub.finalize_call(call_id, "missed", 0, "call:ended", actor_id=uid)

            elif evt == "call:end":
                call_id = str(data.get("call_id", ""))
                duration_sec = int(data.get("duration_sec") or 0) if str(data.get("duration_sec", "")).isdigit() else 0
                call = hub.active_calls.get(call_id)
                if call and uid in (call["caller_id"], call["callee_id"]):
                    final_status = "completed" if call["state"] == "active" else "missed"
                    await hub.finalize_call(call_id, final_status, duration_sec, "call:ended", actor_id=uid)

    finally:
        ws_set = hub.sockets.get(uid)
        if ws_set:
            ws_set.discard(ws)
            if not ws_set:
                hub.sockets.pop(uid, None)
                ts = db.touch_last_seen(uid)
                contacts = db.get_contact_ids(uid)
                await hub.send_users(contacts, {"type": "presence", "user_id": uid, "online": False, "last_seen": ts})
                # Gracefully end any active/ringing call involving this user
                active_cid = hub.user_active_call_id(uid)
                if active_cid:
                    call = hub.active_calls.get(active_cid)
                    st = "completed" if (call and call["state"] == "active") else "missed"
                    await hub.finalize_call(active_cid, st, 0, "call:ended", actor_id=uid)

    return ws


async def serve_index(request: web.Request) -> web.Response:
    return web.FileResponse(PUBLIC_DIR / "index.html")


async def serve_sw(request: web.Request) -> web.Response:
    resp = web.FileResponse(PUBLIC_DIR / "sw.js")
    resp.headers["Service-Worker-Allowed"] = "/"
    resp.headers["Cache-Control"] = "no-cache"
    return resp


def create_app() -> web.Application:
    conn = init_db()
    db = Database(conn)
    hub = KathaHub(db)

    app = web.Application(middlewares=[security_headers_middleware], client_max_size=MAX_UPLOAD_BYTES + 1024 * 1024)
    app["db"] = db
    app["hub"] = hub

    app.router.add_get("/api/health", api_health)
    app.router.add_post("/api/auth/register", api_register)
    app.router.add_post("/api/auth/login", api_login)
    app.router.add_post("/api/auth/logout", api_logout)
    app.router.add_get("/api/auth/me", api_me)
    app.router.add_patch("/api/auth/me", api_update_me)
    app.router.add_get("/api/users/lookup", api_lookup_user)

    app.router.add_get("/api/conversations", api_list_conversations)
    app.router.add_post("/api/conversations/direct", api_create_direct)
    app.router.add_post("/api/conversations/group", api_create_group)
    app.router.add_patch("/api/conversations/{id:\\d+}", api_update_group)
    app.router.add_post("/api/conversations/{id:\\d+}/members", api_add_group_member)
    app.router.add_delete("/api/conversations/{id:\\d+}/members/{uid:\\d+}", api_remove_group_member)

    app.router.add_get("/api/conversations/{id:\\d+}/messages", api_get_messages)
    app.router.add_post("/api/conversations/{id:\\d+}/messages", api_send_message)
    app.router.add_post("/api/conversations/{id:\\d+}/read", api_mark_read)
    app.router.add_patch("/api/messages/{id:\\d+}", api_edit_message)
    app.router.add_delete("/api/messages/{id:\\d+}", api_delete_message)
    app.router.add_post("/api/messages/{id:\\d+}/react", api_react_message)

    app.router.add_post("/api/upload", api_upload)
    app.router.add_get("/api/media/{filename}", api_serve_media)
    app.router.add_get("/api/calls", api_list_calls)
    app.router.add_get("/api/ice", api_ice_servers)

    app.router.add_get("/ws", ws_handler)
    app.router.add_get("/", serve_index)
    app.router.add_get("/sw.js", serve_sw)
    app.router.add_static("/", str(PUBLIC_DIR), show_index=False)

    return app


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8080"))
    host = os.environ.get("HOST", "0.0.0.0")
    print(f"Katha Chat server starting on http://localhost:{port}")
    web.run_app(create_app(), host=host, port=port, print=None)
