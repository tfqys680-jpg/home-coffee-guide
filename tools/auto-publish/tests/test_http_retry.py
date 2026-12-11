#!/usr/bin/env python3
"""pipeline.http_post の再試行テスト（ネットワークには出ない）。

ChatGPT・Claude のAPIは、まれに 520・504 などの一時的なエラーを返す。
一度のエラーで自動公開が止まらないよう、一時的なエラーだけ待って再試行することを確かめる。
実行: python3 tools/auto-publish/tests/test_http_retry.py
"""
import io
import json
import sys
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import pipeline  # noqa: E402

URL = "https://api.example.com/v1/messages"


class FakeResponse(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def ok(payload=None):
    return FakeResponse(json.dumps(payload or {"ok": True}).encode())


def http_error(code, body="error code: %d"):
    return urllib.error.HTTPError(URL, code, "err", {}, io.BytesIO((body % code if "%d" in body else body).encode()))


class HttpRetryTest(unittest.TestCase):
    def run_post(self, side_effects):
        with mock.patch.object(pipeline.urllib.request, "urlopen", side_effect=side_effects) as urlopen, \
                mock.patch.object(pipeline.time, "sleep") as sleep:
            try:
                return pipeline.http_post(URL, {}, {}), urlopen, sleep
            except pipeline.PipelineError as ex:
                return ex, urlopen, sleep

    def test_retries_transient_5xx_then_succeeds(self):
        result, urlopen, sleep = self.run_post([http_error(520), http_error(504), ok({"answer": 1})])
        self.assertEqual(result, {"answer": 1})
        self.assertEqual(urlopen.call_count, 3)
        self.assertEqual(sleep.call_count, 2)

    def test_retries_rate_limit_and_overloaded(self):
        result, urlopen, _ = self.run_post([http_error(429), http_error(529), ok()])
        self.assertEqual(result, {"ok": True})
        self.assertEqual(urlopen.call_count, 3)

    def test_retries_network_errors(self):
        result, urlopen, _ = self.run_post([urllib.error.URLError("reset"), TimeoutError("timed out"), ok()])
        self.assertEqual(result, {"ok": True})
        self.assertEqual(urlopen.call_count, 3)

    def test_gives_up_after_max_attempts_and_names_host(self):
        errors = [http_error(520) for _ in range(pipeline.HTTP_MAX_ATTEMPTS)]
        result, urlopen, _ = self.run_post(errors)
        self.assertIsInstance(result, pipeline.PipelineError)
        self.assertEqual(urlopen.call_count, pipeline.HTTP_MAX_ATTEMPTS)
        self.assertIn("520", str(result))
        self.assertIn("api.example.com", str(result))

    def test_does_not_retry_client_errors(self):
        result, urlopen, sleep = self.run_post([http_error(400, '{"error": "bad request"}'), ok()])
        self.assertIsInstance(result, pipeline.PipelineError)
        self.assertIn("400", str(result))
        self.assertEqual(urlopen.call_count, 1)
        sleep.assert_not_called()


if __name__ == "__main__":
    unittest.main()
