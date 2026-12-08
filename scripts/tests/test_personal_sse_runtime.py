import unittest
from scripts.personal_sse_test_runtime import event_environment


class PersonalSseRuntimeTests(unittest.TestCase):
    def config(self, **overrides):
        return {"E2E_DJANGO_PORT": "18000", "E2E_FRONTEND_PORT": "15173", "E2E_SSE_PORT": "18001",
                "NOTIFICATION_EVENTS_REDIS_URL": "redis://127.0.0.1:16379/0",
                "NOTIFICATION_EVENTS_NAMESPACE": "personal-sse-gate:" + "a" * 32, **overrides}

    def test_explicit_private_transport_and_ordinary_fallback(self):
        self.assertEqual(event_environment({}), {})
        self.assertEqual(event_environment(self.config())["NOTIFICATION_EVENTS_ENABLED"], "True")

    def test_working_ports_remote_broker_and_shared_namespace_are_rejected(self):
        for override in ({"E2E_SSE_PORT": "8001"}, {"E2E_SSE_PORT": "18000"},
                         {"NOTIFICATION_EVENTS_REDIS_URL": "redis://127.0.0.1:6379/0"},
                         {"NOTIFICATION_EVENTS_REDIS_URL": "redis://remote.example:16379/0"},
                         {"NOTIFICATION_EVENTS_NAMESPACE": "platforma:notifications:v1"}):
            with self.subTest(override=override), self.assertRaises(RuntimeError):
                event_environment(self.config(**override))
