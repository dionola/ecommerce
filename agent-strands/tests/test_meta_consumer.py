import json

import httpx
from app.agent import AgentResult
from app.config import Settings
from app.meta_consumer import MetaConsumer


def _settings(**overrides):
    values = {
        "cms_url": "https://cms.example.com",
        "client_url": "https://shop.example.com",
        "payload_admin_email": "owner@example.com",
        "payload_admin_password": "pw",
        "meta_page_access_token": "page-token",
        "agent_service_token": "tok",
        "agent_identity_secret": "sekret",
    }
    values.update(overrides)
    return Settings(**values)


class FakeRunner:
    def __init__(self, result=None):
        self.result = result or AgentResult(answer="Hi there", handoff=False)
        self.calls = 0

    def run(self, ctx, history, message):
        self.calls += 1
        return self.result


def _event(**overrides):
    event = {
        "provider": "meta",
        "channel": "messenger",
        "pageId": "page-1",
        "senderId": "customer-1",
        "recipientId": "page-1",
        "messageId": "msg-1",
        "text": "hello",
        "isEcho": False,
        "receivedAt": "2026-12-12T10:00:00.000Z",
    }
    event.update(overrides)
    return event


class FakePayloadRest:
    """Stateful fake of the Payload REST surface the consumer uses."""

    def __init__(self, settings_doc=None, fail_send=False):
        self.events = {}
        self.conversations = {}
        self.settings = settings_doc or {"chatbot": {"handoffMessage": "A human will help you."}}
        self.sent = []
        self.fail_send = fail_send
        self.next_id = 1

    def handler(self, request):
        path = request.url.path
        if path == "/api/users/login":
            return httpx.Response(200, json={"token": "jwt-1"})
        if path.startswith(("/api/webhook-events", "/api/conversations")):
            return self._collection(request, path)
        if path == "/api/globals/settings":
            return httpx.Response(200, json=self.settings)
        if path.endswith("/messages"):
            if self.fail_send:
                return httpx.Response(500, json={"error": "boom"})
            body = json.loads(request.content)
            self.sent.append((request.headers.get("authorization"), body))
            return httpx.Response(200, json={"message_id": "bot-1"})
        return httpx.Response(404, json={"error": f"unhandled {path}"})

    def _collection(self, request, path):
        parts = path.strip("/").split("/")
        collection = parts[1]
        store = self.events if collection == "webhook-events" else self.conversations
        if request.method == "GET":
            docs = list(store.values())
            for key, value in request.url.params.items():
                if key.startswith("where[") and key.endswith("][equals]"):
                    field = key[len("where[") : -len("][equals]")]
                    docs = [d for d in docs if str(d.get(field)) == value]
            return httpx.Response(200, json={"docs": docs})
        if request.method == "POST":
            doc = {"id": self.next_id, **json.loads(request.content)}
            self.next_id += 1
            store[doc["id"]] = doc
            return httpx.Response(201, json=doc)
        if request.method == "PATCH":
            doc_id = int(parts[2])
            doc = {**store[doc_id], **json.loads(request.content), "id": doc_id}
            store[doc_id] = doc
            return httpx.Response(200, json=doc)
        return httpx.Response(405, json={})


def _consumer(fake, runner=None, **settings_overrides):
    return MetaConsumer(
        _settings(**settings_overrides),
        runner=runner or FakeRunner(),
        client_factory=lambda timeout=None: httpx.Client(
            transport=httpx.MockTransport(fake.handler), timeout=timeout
        ),
    )


def test_inbound_message_replies_and_records():
    fake = FakePayloadRest()
    consumer = _consumer(fake)
    result = consumer.process_event(_event())
    assert result == {"processed": True, "handoff": False}
    assert fake.sent[0][1]["message"]["text"] == "Hi there"
    conversation = next(iter(fake.conversations.values()))
    assert conversation["status"] == "open"
    assert [m["direction"] for m in conversation["messages"]] == ["inbound", "outbound"]
    event_doc = next(iter(fake.events.values()))
    assert event_doc["processedAt"]


def test_echo_is_human_takeover_without_agent():
    fake = FakePayloadRest()
    runner = FakeRunner()
    consumer = _consumer(fake, runner=runner)
    result = consumer.process_event(_event(isEcho=True, senderId="page-1", recipientId="customer-1"))
    assert result == {"processed": True, "handoff": True}
    assert runner.calls == 0
    assert fake.sent == []
    conversation = next(iter(fake.conversations.values()))
    assert conversation["messages"][0]["actor"] == "human"


def test_disabled_channel_records_only():
    fake = FakePayloadRest(settings_doc={"chatbot": {"messengerEnabled": False}})
    runner = FakeRunner()
    consumer = _consumer(fake, runner=runner)
    result = consumer.process_event(_event())
    assert result == {"processed": True, "skipped": "channel disabled"}
    assert runner.calls == 0
    assert fake.sent == []


def test_already_processed_event_skipped():
    fake = FakePayloadRest()
    fake.events[1] = {"id": 1, "eventId": "msg-1", "processedAt": "2026-12-12T10:01:00Z"}
    consumer = _consumer(fake)
    result = consumer.process_event(_event())
    assert result == {"processed": False, "skipped": "already processed"}


def test_process_records_partial_batch_and_poison_drop():
    fake = FakePayloadRest(fail_send=True)
    consumer = _consumer(fake)
    records = [
        {"messageId": "bad-json", "body": "not-json"},
        {"messageId": "will-fail", "body": json.dumps(_event())},
    ]
    outcome = consumer.process_records(records)
    assert outcome == {"batchItemFailures": [{"itemIdentifier": "will-fail"}]}
