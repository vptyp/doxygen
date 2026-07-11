#!/usr/bin/env python3
"""Opt-in health check for a local Ollama OpenAI-compatible endpoint."""

from __future__ import annotations

import json
import os
import unittest
import urllib.request


DEFAULT_ENDPOINT = "http://127.0.0.1:11434/v1"
DEFAULT_MODEL = "glm-5.2:cloud"


@unittest.skipUnless(os.environ.get("AI_SEARCH_OLLAMA_INTEGRATION") == "1", "set AI_SEARCH_OLLAMA_INTEGRATION=1 to contact local Ollama")
class LocalOllamaTest(unittest.TestCase):
    def test_models_endpoint_is_openai_compatible(self):
        endpoint = os.environ.get("AI_SEARCH_OLLAMA_ENDPOINT", DEFAULT_ENDPOINT).rstrip("/")
        with urllib.request.urlopen(endpoint + "/models", timeout=5) as response:
            payload = json.load(response)
        self.assertEqual(payload["object"], "list")
        self.assertTrue(payload["data"])
        self.assertTrue(all("id" in model for model in payload["data"]))

    def test_chat_completions_accepts_the_default_model(self):
        endpoint = os.environ.get("AI_SEARCH_OLLAMA_ENDPOINT", DEFAULT_ENDPOINT).rstrip("/")
        request = urllib.request.Request(
            endpoint + "/chat/completions",
            data=json.dumps({
                "model": os.environ.get("AI_SEARCH_OLLAMA_MODEL", DEFAULT_MODEL),
                "messages": [{"role": "user", "content": "Reply with exactly PONG."}],
                "stream": False,
                "max_tokens": 8,
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(request, timeout=60) as response:
            payload = json.load(response)
        self.assertTrue(payload["choices"])
        self.assertEqual(payload["choices"][0]["message"]["role"], "assistant")


if __name__ == "__main__":
    unittest.main()
