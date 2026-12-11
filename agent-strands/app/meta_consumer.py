"""SQS Meta consumer for the AWS profile.

Lambda event-source target for the webhook queue the CMS publishes to.
Mirrors the CMS worker semantics (cms/src/channels/metaQueue.ts
``processMetaEvent``) exactly, but talks to Payload over its REST API as a
Payload admin user instead of the local API:

- dedupe via webhook-events (already-processed -> skip)
- echo (human reply in Page inbox) -> record outbound, force handoff
- duplicate messageId in the conversation -> skip + mark processed
- conversation in handoff -> record inbound, never reply
- channel disabled in Store settings or CHAT_ENABLED=false -> record
  inbound only, never auto-reply
- otherwise run the Strands agent, send via Meta Graph, record outbound

The reply itself comes from the in-process Strands runner (same agent the
web edge invokes); customer identity is not used for Meta senders
(anonymous channel users look up only their own messages by sender id,
which the agent tools never expose without a verified token).
"""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

import httpx

from app.agent import select_runner
from app.config import Settings
from app.tools import ToolContext

logger = logging.getLogger(__name__)

HTTP_TIMEOUT_SECONDS = 15.0
DEFAULT_HANDOFF_MESSAGE = "I’m connecting you to a human from our team."
TROUBLE_MESSAGE = "I’m having trouble right now. Let me connect you to a human from our team."


def _now_iso() -> str:
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def channel_settings(settings_doc: dict[str, Any], channel: str, chat_enabled: bool) -> dict[str, Any]:
    chatbot = settings_doc.get("chatbot") if isinstance(settings_doc.get("chatbot"), dict) else {}
    enabled = chat_enabled and (
        chatbot.get("messengerEnabled") is not False
        if channel == "messenger"
        else chatbot.get("instagramEnabled") is not False
    )
    return {
        "enabled": enabled,
        "handoff_message": str(chatbot.get("handoffMessage") or DEFAULT_HANDOFF_MESSAGE),
    }


def history_from(conversation: dict[str, Any] | None) -> list[dict[str, str]]:
    turns: list[dict[str, str]] = []
    for message in (conversation or {}).get("messages") or []:
        if not isinstance(message, dict) or not message.get("text"):
            continue
        turns.append(
            {
                "role": "assistant" if message.get("direction") == "outbound" else "user",
                "content": str(message["text"]),
            }
        )
    return turns[-10:]


class MetaConsumer:
    def __init__(
        self,
        settings: Settings,
        runner: Any | None = None,
        client_factory: Callable[..., httpx.Client] = httpx.Client,
    ) -> None:
        self.settings = settings
        self.runner = runner
        self.client_factory = client_factory
        self._token: str | None = None

    # -- Payload REST ------------------------------------------------------
    def _request(
        self,
        method: str,
        path: str,
        *,
        json_body: dict[str, Any] | None = None,
        params: dict[str, str] | None = None,
        authorize: bool = True,
    ) -> dict[str, Any]:
        headers = {"Content-Type": "application/json"}
        if authorize:
            headers["Authorization"] = f"JWT {self._ensure_token()}"
        with self.client_factory(timeout=HTTP_TIMEOUT_SECONDS) as client:
            response = client.request(
                method,
                f"{self.settings.cms_url.rstrip('/')}{path}",
                headers=headers,
                json=json_body,
                params=params,
            )
        if response.status_code >= 400:
            raise RuntimeError(f"Payload {method} {path} failed ({response.status_code})")
        body = response.json()
        return body if isinstance(body, dict) else {}

    def _ensure_token(self) -> str:
        if self._token:
            return self._token
        body = self._request(
            "POST",
            "/api/users/login",
            json_body={
                "email": self.settings.payload_admin_email,
                "password": self.settings.payload_admin_password,
            },
            authorize=False,
        )
        token = body.get("token") or body.get("accessToken")
        if not token:
            raise RuntimeError("Payload login returned no token")
        self._token = str(token)
        return self._token

    def _find_one(self, collection: str, where: dict[str, str]) -> dict[str, Any] | None:
        params = {f"where[{key}][equals]": value for key, value in where.items()}
        params["limit"] = "1"
        body = self._request("GET", f"/api/{collection}", params=params)
        docs = body.get("docs") or []
        return docs[0] if docs and isinstance(docs[0], dict) else None

    def _create(self, collection: str, data: dict[str, Any]) -> dict[str, Any]:
        body = self._request("POST", f"/api/{collection}", json_body=data)
        doc = body.get("doc") if isinstance(body.get("doc"), dict) else body
        return doc if isinstance(doc, dict) else {}

    def _update(self, collection: str, doc_id: Any, data: dict[str, Any]) -> None:
        self._request("PATCH", f"/api/{collection}/{doc_id}", json_body=data)

    def _mark_processed(self, event_doc: dict[str, Any]) -> None:
        if event_doc.get("id") is not None:
            self._update("webhook-events", event_doc["id"], {"processedAt": _now_iso()})

    def _save_conversation(
        self,
        conversation: dict[str, Any] | None,
        channel: str,
        customer_id: str,
        messages: list[dict[str, Any]],
        status: str,
        handoff_reason: str | None = None,
    ) -> None:
        data: dict[str, Any] = {
            "channel": channel,
            "externalUserId": customer_id,
            "displayName": customer_id,
            "status": status,
            "messages": messages,
            "lastMessageAt": _now_iso(),
        }
        if handoff_reason:
            data["handoffReason"] = handoff_reason
        if conversation and conversation.get("id") is not None:
            self._update("conversations", conversation["id"], data)
        else:
            self._create("conversations", data)

    # -- Meta send ----------------------------------------------------------
    def _send(self, recipient_id: str, text: str, page_id: str | None) -> str | None:
        if not self.settings.meta_page_access_token:
            logger.info("[meta mock] -> %s: %s", recipient_id, text)
            return None
        base = self.settings.meta_graph_base.rstrip("/")
        url = f"{base}/{self.settings.meta_graph_version}/{page_id or 'me'}/messages"
        with self.client_factory(timeout=HTTP_TIMEOUT_SECONDS) as client:
            response = client.post(
                url,
                headers={
                    "Authorization": f"Bearer {self.settings.meta_page_access_token}",
                    "Content-Type": "application/json",
                },
                json={
                    "recipient": {"id": recipient_id},
                    "messaging_type": "RESPONSE",
                    "message": {"text": text},
                },
            )
        if response.status_code >= 400:
            raise RuntimeError(f"Meta send failed ({response.status_code})")
        return response.json().get("message_id")

    def _agent_reply(
        self,
        text: str,
        customer_id: str,
        channel: str,
        history: list[dict[str, str]],
    ) -> tuple[str, bool]:
        ctx = ToolContext(
            settings=self.settings,
            channel=channel,
            user_id=customer_id,
            customer_id=None,
        )
        try:
            result = select_runner(self.settings, self.runner).run(ctx, history, text)
        except Exception:
            logger.exception("meta agent reply failed")
            return TROUBLE_MESSAGE, True
        return result.answer or "Let me connect you to a human.", result.handoff

    # -- Core (mirrors processMetaEvent) ------------------------------------
    def process_event(self, event: dict[str, Any]) -> dict[str, Any]:
        if (
            event.get("provider") != "meta"
            or not event.get("messageId")
            or not event.get("text")
            or not event.get("channel")
            or not isinstance(event.get("isEcho"), bool)
            or not event.get("senderId")
        ):
            return {"processed": False, "skipped": "invalid"}

        event_doc = self._find_one("webhook-events", {"eventId": str(event["messageId"])})
        if event_doc is None:
            event_doc = self._create(
                "webhook-events",
                {"provider": "meta", "eventId": event["messageId"], "payload": event},
            )
        if event_doc.get("processedAt"):
            return {"processed": False, "skipped": "already processed"}

        channel = str(event["channel"])
        customer_id = event.get("recipientId") if event["isEcho"] else event.get("senderId")
        if not customer_id:
            return {"processed": False, "skipped": "missing customer id"}
        customer_id = str(customer_id)

        conversation = self._find_one(
            "conversations", {"channel": channel, "externalUserId": customer_id}
        )
        messages: list[dict[str, Any]] = []
        for item in (conversation or {}).get("messages") or []:
            if isinstance(item, dict):
                messages.append({k: v for k, v in item.items() if k != "id"})
        at = str(event.get("receivedAt") or _now_iso())
        message_id = str(event["messageId"])
        already = any(m.get("messageId") == message_id for m in messages)

        if event["isEcho"]:
            if already:
                self._mark_processed(event_doc)
                return {"processed": False, "skipped": "duplicate message"}
            messages.append(
                {
                    "direction": "outbound",
                    "text": str(event["text"]),
                    "at": at,
                    "messageId": message_id,
                    "actor": "human",
                }
            )
            self._save_conversation(conversation, channel, customer_id, messages, "handoff", "human_reply")
            self._mark_processed(event_doc)
            return {"processed": True, "handoff": True}

        if already:
            self._mark_processed(event_doc)
            return {"processed": False, "skipped": "duplicate message"}

        messages.append(
            {
                "direction": "inbound",
                "text": str(event["text"]),
                "at": at,
                "messageId": message_id,
                "actor": "customer",
            }
        )
        if (conversation or {}).get("status") == "handoff":
            self._save_conversation(conversation, channel, customer_id, messages, "handoff")
            self._mark_processed(event_doc)
            return {"processed": True, "handoff": True}

        settings_doc = self._request("GET", "/api/globals/settings")
        config = channel_settings(settings_doc, channel, self.settings.chat_enabled)
        if not config["enabled"]:
            self._save_conversation(conversation, channel, customer_id, messages, "open")
            self._mark_processed(event_doc)
            return {"processed": True, "skipped": "channel disabled"}

        answer, handoff = self._agent_reply(
            str(event["text"]), customer_id, channel, history_from(conversation)
        )
        outbound_text = config["handoff_message"] if handoff else answer
        sent_id = self._send(customer_id, outbound_text, event.get("pageId"))
        messages.append(
            {
                "direction": "outbound",
                "text": outbound_text,
                "at": _now_iso(),
                "messageId": sent_id,
                "actor": "agent",
            }
        )
        self._save_conversation(
            conversation,
            channel,
            customer_id,
            messages,
            "handoff" if handoff else "open",
            "agent_low_confidence" if handoff else None,
        )
        self._mark_processed(event_doc)
        return {"processed": True, "handoff": handoff}

    def process_records(self, records: list[dict[str, Any]]) -> dict[str, Any]:
        """SQS event-source entry point with partial-batch reporting."""
        failures: list[dict[str, str]] = []
        for record in records:
            message_id = str(record.get("messageId") or "")
            try:
                event = json.loads(record.get("body") or "")
            except (TypeError, ValueError):
                logger.error("[meta consumer] invalid queue message body")
                continue  # poison message: drop like the TS worker deletes it
            if not isinstance(event, dict):
                logger.error("[meta consumer] invalid queue message shape")
                continue
            try:
                outcome = self.process_event(event)
                logger.info("[meta consumer] %s -> %s", event.get("messageId"), outcome)
            except Exception:
                logger.exception("[meta consumer] processing failed")
                failures.append({"itemIdentifier": message_id})
        return {"batchItemFailures": failures}
