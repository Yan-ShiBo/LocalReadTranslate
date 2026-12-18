import asyncio
import json
import subprocess
import sys
import threading
import types
import unittest
import warnings
from unittest.mock import Mock, patch

import numpy as np

warnings.filterwarnings(
    "ignore",
    message="Using `httpx` with `starlette.testclient` is deprecated",
)
from fastapi.testclient import TestClient

import server


class FormulaWrapperRegressionTests(unittest.TestCase):
    def test_protect_restore_preserves_nested_wrappers_and_square_brackets(self):
        examples = [
            (r"[[MATH: \(\Sigma[x]\)]]", r"$\Sigma[x]$"),
            (r"[[MATH: A[[i]]+B[j]]]", r"$A[[i]]+B[j]$"),
            (r"[[MATH: [0,1)]]", r"$[0,1)$"),
            (r"[[MATH: \text{a]]b}+x]]", r"$\text{a]]b}+x$"),
            (r"[[MATH: \verb|a]]b|+x]]", r"$\verb|a]]b|+x$"),
            ("[[MATH: x % ignored ]]\n+y]]", "$x % ignored ]]\n+y$"),
        ]
        for source, expected in examples:
            with self.subTest(source=source):
                original = f"Before {source}, then \\(y\\)."
                protected, formulas = server._protect_formulas(original)
                self.assertEqual(protected, "Before __MATH_0__, then __MATH_1__.")
                self.assertEqual(len(formulas), 2)
                self.assertEqual(server._restore_formulas_for_display(protected, formulas),
                                 f"Before {expected}, then $y$.")
                self.assertEqual(server._normalize_translated_math_wrappers(source), expected)

    def test_unwrap_preserves_math_parentheses_and_separate_formulas(self):
        for source in [r"(x+y)", r"\left(x+y\right)", r"\(x\), \(y\)", r"$x$ $y$"]:
            with self.subTest(source=source):
                self.assertEqual(server._unwrap_formula_for_translation(source), source)

    def test_translation_preserves_formula_spaces_and_comment_terminators(self):
        examples = [
            (r"\(\text{two  words ( spaced )}+\verb| a   b |\)",
             r"$\text{two  words ( spaced )}+\verb| a   b |$"),
            ("\\(x % final comment\n\\)", "$x % final comment\n$"),
            ("[[MATH: \\(x % final comment\n\\)]]", "$x % final comment\n$"),
        ]
        for source, expected in examples:
            with self.subTest(source=source):
                result = server._format_formula_for_translation(source)
                self.assertEqual(result, expected)
                protected, formulas = server._protect_formulas(result)
                self.assertEqual(protected, "__MATH_0__")
                self.assertEqual(server._restore_formulas_for_display(protected, formulas), expected)


class FakePipeline:
    def __init__(self, segments=None, error=None):
        self.segments = segments or [np.array([0.0, 0.25, -0.25, 0.0], dtype=np.float32)]
        self.error = error
        self.calls = []

    def __call__(self, text, voice, speed):
        self.calls.append((text, voice, speed))
        if self.error:
            raise self.error
        for segment in self.segments:
            yield None, None, segment


class FakeUrlopenResponse:
    def __init__(self, payload):
        self.payload = payload

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def read(self):
        return json.dumps(self.payload).encode("utf-8")


class AudioCoreTests(unittest.TestCase):
    def test_lifespan_validates_ffmpeg_before_loading_model(self):
        from audio_encoding import AudioEncodingError

        async def exercise():
            async with server.lifespan(server.app):
                pass

        with patch.object(
            server,
            "validate_ffmpeg",
            create=True,
            side_effect=AudioEncodingError("FFmpeg is unavailable"),
        ) as validate, patch.object(
            server,
            "_load_tts_model",
            create=True,
        ) as load_model:
            with self.assertRaises(AudioEncodingError):
                asyncio.run(exercise())

        validate.assert_called_once_with()
        load_model.assert_not_called()

    def test_server_module_can_import_without_torch(self):
        script = """
import builtins
real_import = builtins.__import__
def guarded_import(name, *args, **kwargs):
    if name == "torch":
        raise ImportError("blocked for unit test")
    return real_import(name, *args, **kwargs)
builtins.__import__ = guarded_import
import server
assert server.torch is None
"""
        result = subprocess.run(
            [sys.executable, "-E", "-c", script],
            cwd=server.os.path.dirname(server.__file__),
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_remote_translation_does_not_eagerly_load_local_tts_gpu(self):
        pipeline_constructions = []

        class FakeCuda:
            @staticmethod
            def is_available():
                return True

            @staticmethod
            def get_device_name(_index):
                return "Fake GPU"

            @staticmethod
            def get_device_properties(_index):
                return types.SimpleNamespace(total_memory=8 * 1024**3)

            @staticmethod
            def empty_cache():
                return None

        class FakeTorch:
            cuda = FakeCuda()

        class CountingQwenModel:
            @classmethod
            def from_pretrained(cls, *args, **kwargs):
                pipeline_constructions.append((args, kwargs))
                return cls()

        fake_qwen_tts = types.SimpleNamespace(Qwen3TTSModel=CountingQwenModel)

        async def exercise():
            with patch.object(server, "validate_ffmpeg"), patch.object(
                server, "torch", FakeTorch()
            ), patch.object(server, "WARMUP_ENABLED", False), patch.dict(
                sys.modules, {"qwen_tts": fake_qwen_tts}
            ), patch.object(
                server,
                "_call_ollama_translate_raw",
                return_value="远程翻译结果",
            ):
                async with server.lifespan(server.app):
                    response = await server.translate_endpoint(
                        server.TranslateRequest(
                            text="Remote translation only",
                            model="remote:lab-server:qwen3:14b",
                        )
                    )
                    self.assertEqual(response.translated_text, "远程翻译结果")
                    self.assertIsNone(server.pipeline)

        asyncio.run(exercise())
        self.assertEqual(pipeline_constructions, [])

    def test_remote_translation_stays_available_without_local_tts_dependencies(self):
        async def exercise():
            with patch.object(server, "validate_ffmpeg") as validate, patch.object(
                server, "torch", None
            ), patch.object(server, "pipeline", None), patch.dict(
                sys.modules, {"qwen_tts": None}
            ), patch.object(
                server,
                "_call_ollama_translate_raw",
                return_value="远程翻译结果",
            ):
                async with server.lifespan(server.app):
                    response = await server.translate_endpoint(
                        server.TranslateRequest(
                            text="Remote translation only",
                            model="remote:lab-server:qwen3:14b",
                        )
                    )

            validate.assert_called_once_with()
            self.assertEqual(response.translated_text, "远程翻译结果")

        asyncio.run(exercise())

    def test_combines_segments_with_silence(self):
        combined = server._combine_audio_segments(
            [
                np.array([1.0, 2.0], dtype=np.float32),
                np.array([3.0], dtype=np.float32),
            ],
            sample_rate=1000,
            silence_ms=100,
            fade_ms=0,
        )

        self.assertEqual(len(combined), 103)
        np.testing.assert_array_equal(combined[:2], [1.0, 2.0])
        np.testing.assert_array_equal(combined[2:102], np.zeros(100))
        self.assertEqual(combined[-1], 3.0)

    def test_fade_does_not_mutate_input(self):
        original = np.ones(100, dtype=np.float32)
        faded = server._apply_fade(original, sample_rate=1000, fade_ms=10)

        self.assertTrue(np.all(original == 1.0))
        self.assertEqual(faded[0], 0.0)
        self.assertEqual(faded[-1], 0.0)

    def test_empty_segments_fail(self):
        with self.assertRaisesRegex(RuntimeError, "模型未生成任何音频"):
            server._combine_audio_segments([])


    def test_translation_cleanup_removes_qwen_thinking(self):
        cleaned = server._clean_translation_response(
            "<think>reasoning</think>\n你好，世界"
        )

        self.assertEqual(cleaned, "你好，世界")

    def test_translation_cleanup_removes_orphan_closing_think(self):
        raw = "Okay, let me tackle this.\n</think>\n\n划词朗读"
        self.assertEqual(server._clean_translation_response(raw), "划词朗读")


    def test_ollama_thinking_mode_disabled_for_qwen3_generation(self):
        payload = {}

        server._apply_ollama_thinking_mode(payload, "qwen3:14b")

        self.assertIs(payload["think"], False)

    def test_ollama_thinking_mode_disabled_for_other_reasoning_models(self):
        payload = {}

        server._apply_ollama_thinking_mode(payload, "deepseek-r1:8b")

        self.assertIs(payload["think"], False)

    def test_ollama_thinking_mode_disabled_for_non_reasoning_models(self):
        payload = {}

        server._apply_ollama_thinking_mode(payload, "translategemma:4b")

        self.assertIs(payload["think"], False)

    def test_ollama_thinking_mode_unchanged_for_embedding_models(self):
        payload = {}

        server._apply_ollama_thinking_mode(payload, "qwen3-embedding:4b")

        self.assertNotIn("think", payload)

    def test_translation_payload_logging_cannot_break_unicode_page_context(self):
        def fake_urlopen(request, timeout):
            return FakeUrlopenResponse({"response": "流式模式"})

        encoding_error = UnicodeEncodeError(
            "gbk",
            "🎙️",
            0,
            1,
            "illegal multibyte sequence",
        )
        with patch.object(
            server,
            "print",
            create=True,
            side_effect=encoding_error,
        ), patch.object(
            server,
            "_open_ollama_request",
            side_effect=fake_urlopen,
        ):
            result = server._call_ollama_translate_raw(
                "Stream mode",
                "qwen3:14b",
                "Simplified Chinese",
                "🎙️ Kokoro TTS test page [SELECTED_TEXT]",
            )

        self.assertEqual(result, "流式模式")


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.print_patcher = patch("builtins.print")
        self.print_patcher.start()
        self.original_pipeline = server.pipeline
        self.original_inference_lock = server.inference_lock
        self.original_actual_device = server.actual_device
        self.original_pinned_ollama_models = set(server.PINNED_OLLAMA_MODELS)
        server.PINNED_OLLAMA_MODELS.clear()
        server.pipeline = FakePipeline()
        server.inference_lock = asyncio.Lock()
        server.actual_device = "cpu"
        self.client = TestClient(server.app)

    def tearDown(self):
        server.pipeline = self.original_pipeline
        server.inference_lock = self.original_inference_lock
        server.actual_device = self.original_actual_device
        server.PINNED_OLLAMA_MODELS.clear()
        server.PINNED_OLLAMA_MODELS.update(self.original_pinned_ollama_models)
        self.print_patcher.stop()

    def test_tts_returns_wav_and_uses_requested_settings(self):
        response = self.client.post(
            "/tts",
            json={"text": "你好 world", "voice": "Vivian", "speed": 1.0},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "audio/wav")
        self.assertTrue(response.content.startswith(b"RIFF"))
        self.assertEqual(
            server.pipeline.calls,
            [("你好 world", "Vivian", 1.0)],
        )

    def test_first_tts_request_loads_model_on_demand(self):
        server.pipeline = None
        server.actual_device = None

        def fake_load_model():
            server.pipeline = FakePipeline()
            server.actual_device = "cpu"

        with patch.object(
            server,
            "_load_tts_model",
            create=True,
            side_effect=fake_load_model,
        ) as load_model:
            response = self.client.post("/tts", json={"text": "Load once"})

        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.content.startswith(b"RIFF"))
        load_model.assert_called_once_with()

    def test_concurrent_first_tts_requests_load_model_once(self):
        server.pipeline = None
        server.actual_device = None
        original_ensure_loaded = getattr(server, "_ensure_tts_model_loaded", None)
        callers_ready = threading.Barrier(2)

        def synchronized_ensure_loaded():
            callers_ready.wait(timeout=2)
            return original_ensure_loaded()

        def fake_load_model():
            server.pipeline = FakePipeline()
            server.actual_device = "cpu"

        async def exercise():
            with patch.object(
                server,
                "_ensure_tts_model_loaded",
                create=True,
                side_effect=synchronized_ensure_loaded,
            ), patch.object(
                server,
                "_load_tts_model",
                create=True,
                side_effect=fake_load_model,
            ) as load_model:
                responses = await asyncio.gather(
                    server.tts_endpoint(server.TTSRequest(text="First request")),
                    server.tts_endpoint(server.TTSRequest(text="Second request")),
                )
            return responses, load_model.call_count

        responses, load_count = asyncio.run(exercise())

        self.assertTrue(all(response.body.startswith(b"RIFF") for response in responses))
        self.assertEqual(load_count, 1)

    def test_ogg_query_returns_opus(self):
        response = self.client.post(
            "/tts?format=ogg",
            json={"text": "Hello world", "voice": "Vivian", "speed": 1.0},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "audio/ogg")
        self.assertTrue(response.content.startswith(b"OggS"))
        self.assertIn(b"OpusHead", response.content[:256])
        self.assertEqual(
            server.pipeline.calls,
            [("Hello world", "Vivian", 1.0)],
        )

    def test_accept_ogg_returns_opus(self):
        response = self.client.post(
            "/tts",
            headers={"Accept": "audio/ogg"},
            json={"text": "Hello world"},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "audio/ogg")
        self.assertTrue(response.content.startswith(b"OggS"))

    def test_query_format_overrides_accept_header(self):
        response = self.client.post(
            "/tts?format=wav",
            headers={"Accept": "audio/ogg"},
            json={"text": "Hello world"},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["content-type"], "audio/wav")
        self.assertTrue(response.content.startswith(b"RIFF"))

    def test_unsupported_audio_format_returns_406(self):
        cases = [
            ("/tts?format=mp3", {}),
            ("/tts", {"Accept": "audio/mpeg"}),
        ]

        for path, headers in cases:
            with self.subTest(path=path, headers=headers):
                response = self.client.post(
                    path,
                    headers=headers,
                    json={"text": "Hello world"},
                )

                self.assertEqual(response.status_code, 406)
        self.assertEqual(server.pipeline.calls, [])

    def test_boundary_text_reaches_pipeline_unchanged(self):
        cases = [
            "...?!",
            "I have 42 cats",
            "Visit https://example.com/docs",
            "Hello 世界 42",
        ]

        for text in cases:
            with self.subTest(text=text):
                response = self.client.post("/tts", json={"text": text})

                self.assertEqual(response.status_code, 200)
                self.assertEqual(server.pipeline.calls[-1][0], text)

    def test_ogg_encoding_errors_are_not_exposed(self):
        from audio_encoding import AudioEncodingError

        with patch.object(
            server,
            "encode_ogg_opus",
            create=True,
            side_effect=AudioEncodingError(r"C:\secret\ffmpeg.exe"),
        ):
            response = self.client.post(
                "/tts?format=ogg",
                json={"text": "Hello world"},
            )

        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json()["detail"], "语音生成失败")
        self.assertNotIn("secret", response.text)

    def test_invalid_requests_do_not_reach_pipeline(self):
        cases = [
            {"text": "Hello", "voice": "not-a-voice"},
            {"text": "Hello", "speed": 0},
            {"text": "Hello", "speed": "NaN"},
            {"text": "Hello", "unexpected": True},
            {"text": "x" * 10001},
        ]

        for payload in cases:
            with self.subTest(payload=list(payload)):
                response = self.client.post("/tts", json=payload)
                self.assertEqual(response.status_code, 422)

        self.assertEqual(server.pipeline.calls, [])

    def test_english_voice_uses_unified_pipeline(self):
        response = self.client.post(
            "/tts",
            json={"text": "Schedule", "voice": "Ryan", "speed": 0.8},
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            server.pipeline.calls,
            [("Schedule", "Ryan", 0.8)],
        )

    def test_legacy_kokoro_voices_map_to_qwen_speakers(self):
        cases = [
            ("af_bella", "Vivian"),
            ("am_adam", "Ryan"),
            ("bf_emma", "Serena"),
        ]
        for legacy_voice, expected_speaker in cases:
            with self.subTest(legacy_voice=legacy_voice):
                response = self.client.post(
                    "/tts",
                    json={"text": "Hello", "voice": legacy_voice, "speed": 1.0},
                )
                self.assertEqual(response.status_code, 200)
        self.assertEqual(
            server.pipeline.calls,
            [
                ("Hello", "Vivian", 1.0),
                ("Hello", "Ryan", 1.0),
                ("Hello", "Serena", 1.0),
            ],
        )

    def test_blank_text_is_rejected(self):
        response = self.client.post("/tts", json={"text": "   "})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(server.pipeline.calls, [])

    def test_internal_error_is_not_exposed(self):
        server.pipeline = FakePipeline(error=RuntimeError("secret path"))
        response = self.client.post("/tts", json={"text": "Hello"})

        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json()["detail"], "语音生成失败")
        self.assertNotIn("secret path", response.text)

    def test_translate_uses_local_ollama_settings(self):
        with patch.object(
            server,
            "_call_ollama_translate_raw",
            create=True,
            return_value="你好，世界",
        ) as call:
            response = self.client.post(
                "/translate",
                json={
                    "text": "Hello, world",
                    "model": "translategemma:4b",
                    "target_language": "Simplified Chinese",
                },
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["translated_text"], "你好，世界")
        self.assertEqual(payload["model"], "translategemma:4b")
        self.assertEqual(payload["target_language"], "Simplified Chinese")
        call.assert_called_once_with(
            "Hello, world",
            "translategemma:4b",
            "Simplified Chinese",
            None,
        )

    def test_translate_retries_when_chinese_target_stays_english(self):
        with patch.object(
            server,
            "_call_ollama_translate_raw",
            create=True,
            side_effect=["Categorical-SAC", "分类-SAC"],
        ) as call:
            response = self.client.post(
                "/translate",
                json={
                    "text": "Categorical-SAC",
                    "context": (
                        "Categorical-SAC 负责生成候选结构，残差奖励模型与 "
                        "PAC 线性规划用于候选评价和筛选。"
                    ),
                    "model": "qwen3:14b",
                    "target_language": "Simplified Chinese",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["translated_text"], "分类-SAC")
        self.assertEqual(call.call_count, 2)
        first_call, retry_call = call.call_args_list
        self.assertEqual(first_call.args[0], "Categorical-SAC")
        self.assertEqual(first_call.args[1], "qwen3:14b")
        self.assertEqual(first_call.args[2], "Simplified Chinese")
        self.assertIn("[SELECTED_TEXT]", first_call.args[3])
        self.assertEqual(retry_call.args[0], "Categorical-SAC")
        self.assertEqual(retry_call.args[1], "qwen3:14b")
        self.assertIn("Simplified Chinese", retry_call.args[2])
        self.assertNotEqual(retry_call.args[2], first_call.args[2])
        self.assertEqual(retry_call.args[3], first_call.args[3])

    def test_translate_fails_when_chinese_retry_stays_english(self):
        with patch.object(
            server,
            "_call_ollama_translate_raw",
            create=True,
            side_effect=["Categorical-SAC", "Categorical-SAC"],
        ) as call:
            response = self.client.post(
                "/translate",
                json={
                    "text": "Categorical-SAC",
                    "model": "qwen3:14b",
                    "target_language": "Simplified Chinese",
                },
            )

        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()["detail"], "Translation source failed")
        self.assertEqual(call.call_count, 2)

    def test_translate_rejects_blank_text(self):
        response = self.client.post("/translate", json={"text": "   "})

        self.assertEqual(response.status_code, 400)

    def test_translate_normalizes_selection_linebreaks(self):
        with patch.object(
            server,
            "_call_ollama_translate_raw",
            create=True,
            return_value="公式说明",
        ) as call:
            response = self.client.post(
                "/translate",
                json={
                    "text": "B\n0\n(x)\n->\nD\nw\n\n中文说明",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["model"], "qwen3.5:9b")
        call.assert_called_once_with(
            "B 0 (x) -> D w\n\n中文说明",
            "qwen3.5:9b",
            "Simplified Chinese",
            None,
        )

    def test_translate_uses_context_for_disambiguation_with_large_model(self):
        with patch.object(
            server,
            "_call_ollama_translate_raw",
            create=True,
            return_value="屏障证书是安全的。",
        ) as call:
            response = self.client.post(
                "/translate",
                json={
                    "text": "It is safe.",
                    "context": "The paragraph discusses control theory and barrier certificates. It is safe.",
                    "model": "qwen3:14b",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["translated_text"], "屏障证书是安全的。")
        call.assert_called_once_with(
            "It is safe.",
            "qwen3:14b",
            "Simplified Chinese",
            "The paragraph discusses control theory and barrier certificates. [SELECTED_TEXT]",
        )

    def test_translate_ignores_context_for_4b_model(self):
        with patch.object(
            server,
            "_call_ollama_translate_raw",
            create=True,
            return_value="它是安全的。",
        ) as call:
            response = self.client.post(
                "/translate",
                json={
                    "text": "It is safe.",
                    "context": "The paragraph discusses control theory and barrier certificates. It is safe.",
                    "model": "translategemma:4b",
                },
            )

        self.assertEqual(response.status_code, 200)
        call.assert_called_once_with(
            "It is safe.",
            "translategemma:4b",
            "Simplified Chinese",
            None,
        )

    def test_model_context_limits_scale_by_model_size(self):
        self.assertEqual(
            server._model_context_limit("translategemma:4b", "translation"),
            0,
        )
        self.assertEqual(
            server._model_context_limit("translategemma:4b", "read_translation"),
            0,
        )
        self.assertLess(
            server._model_context_limit("translategemma:4b", "translation"),
            server._model_context_limit("glm4:9b", "translation"),
        )
        self.assertLess(
            server._model_context_limit("glm4:9b", "translation"),
            server._model_context_limit("qwen3:14b", "translation"),
        )
        self.assertLess(
            server._model_context_limit("translategemma:4b", "formula"),
            server._model_context_limit("qwen3:14b", "formula"),
        )

    def test_small_model_translation_context_is_disabled(self):
        selected = "It is safe."
        context = (
            "far before " * 200
            + "The paragraph discusses neural barrier certificates. "
            + selected
            + " The next sentence explains fitting loss and barrier loss. "
            + "far after " * 200
        )

        small = server._normalize_translation_context(
            context,
            selected,
            "translategemma:4b",
            "translation",
        )

        self.assertIsNone(small)

    def test_large_model_context_keeps_selection_marker(self):
        selected = "It is safe."
        context = (
            "far before " * 200
            + "The paragraph discusses neural barrier certificates. "
            + selected
            + " The next sentence explains fitting loss and barrier loss. "
            + "far after " * 200
        )

        large = server._normalize_translation_context(
            context,
            selected,
            "qwen3:14b",
            "translation",
        )

        self.assertIsNotNone(large)
        self.assertIn("[SELECTED_TEXT]", large)
        self.assertLessEqual(len(large), server._model_context_limit("qwen3:14b", "translation"))
        self.assertIn("barrier certificates", large)

    def test_translate_prompt_marks_context_as_reference_only(self):
        captured = {}

        def fake_urlopen(request, timeout):
            captured["payload"] = json.loads(request.data.decode("utf-8"))
            return FakeUrlopenResponse({"response": "只翻译选中内容"})

        with patch.object(server, "_open_ollama_request", side_effect=fake_urlopen):
            result = server._call_ollama_translate_raw(
                "selected sentence",
                "qwen3:14b",
                "Simplified Chinese",
                "reference before [SELECTED_TEXT] reference after",
            )

        self.assertEqual(result, "只翻译选中内容")
        self.assertIs(captured["payload"]["think"], False)
        prompt = captured["payload"]["prompt"]
        system = captured["payload"]["system"]
        self.assertIn("<REFERENCE_CONTEXT_DO_NOT_TRANSLATE>", prompt)
        self.assertIn("<SELECTED_TEXT_TRANSLATE_ONLY>", prompt)
        self.assertIn("reference before [SELECTED_TEXT] reference after", prompt)
        self.assertIn("selected sentence", prompt)
        self.assertLess(prompt.index("</REFERENCE_CONTEXT_DO_NOT_TRANSLATE>"), prompt.index("<SELECTED_TEXT_TRANSLATE_ONLY>"))
        self.assertIn("Translate ONLY the content inside <SELECTED_TEXT_TRANSLATE_ONLY>", system)
        self.assertIn("Never translate or summarize anything inside <REFERENCE_CONTEXT_DO_NOT_TRANSLATE>", system)

    def test_pinned_model_generation_requests_keep_alive(self):
        captured = {}
        server.PINNED_OLLAMA_MODELS.add("qwen3:14b")

        def fake_urlopen(request, timeout):
            captured["payload"] = json.loads(request.data.decode("utf-8"))
            return FakeUrlopenResponse({"response": "只翻译选中内容"})

        with patch.object(server, "_open_ollama_request", side_effect=fake_urlopen):
            result = server._call_ollama_translate_raw(
                "selected sentence",
                "qwen3:14b",
                "Simplified Chinese",
                None,
            )

        self.assertEqual(result, "只翻译选中内容")
        self.assertIs(captured["payload"]["think"], False)
        self.assertEqual(captured["payload"]["keep_alive"], server.OLLAMA_KEEP_ALIVE_PIN_VALUE)

    def test_remote_qwen3_30b_translate_disables_thinking(self):
        captured = {}
        original_sources = server.OLLAMA_SOURCES.copy()
        server.OLLAMA_SOURCES["lab-server"] = server.OllamaSource("lab-server", "Lab Server", "http://fake")

        def fake_urlopen(request, timeout):
            captured["payload"] = json.loads(request.data.decode("utf-8"))
            return FakeUrlopenResponse({"response": "划词朗读"})

        try:
            with patch.object(server, "_open_ollama_request", side_effect=fake_urlopen):
                result = server._call_ollama_translate_raw(
                    "Selection read-aloud",
                    "remote:lab-server:qwen3:30b",
                    "Simplified Chinese",
                    None,
                )

            self.assertEqual(result, "划词朗读")
            self.assertIs(captured["payload"]["think"], False)
            self.assertEqual(captured["payload"]["model"], "qwen3:30b")
        finally:
            server.OLLAMA_SOURCES.clear()
            server.OLLAMA_SOURCES.update(original_sources)



    def test_translate_hides_ollama_errors(self):
        with patch.object(
            server,
            "_call_ollama_translate_raw",
            create=True,
            side_effect=RuntimeError("secret model path"),
        ):
            response = self.client.post(
                "/translate",
                json={"text": "Hello"},
            )

        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()["detail"], "Translation source failed")
        self.assertNotIn("secret model path", response.text)

    def test_translate_restores_formula_for_frontend_rendering_without_description(self):
        with patch.object(
            server,
            "_call_ollama_translate_raw",
            create=True,
            return_value="该阶段使用 __MATH_0__。",
        ) as translate_call:
            response = self.client.post(
                "/translate",
                json={
                    "text": "This stage uses [[MATH: D_w \\rightarrow \\hat{B}(x)]].",
                    "model": "translategemma:4b",
                    "target_language": "Simplified Chinese",
                },
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertIn(r"$D_w \rightarrow \hat{B}(x)$", payload["translated_text"])
        self.assertNotIn("估计函数", payload["translated_text"])
        self.assertNotIn("__MATH_0__", payload["translated_text"])
        translate_call.assert_called_once_with(
            "This stage uses __MATH_0__.",
            "translategemma:4b",
            "Simplified Chinese",
            None,
        )

    def test_translate_english_preserves_formula_for_frontend_rendering(self):
        with patch.object(
            server,
            "_call_ollama_translate_raw",
            create=True,
            return_value="This stage uses __MATH_0__.",
        ) as translate_call, patch.object(
            server,
            "_call_ollama_formula_verbalization",
            create=True,
        ) as verbalize_call:
            response = self.client.post(
                "/translate",
                json={
                    "text": "This stage uses [[MATH: D_w \\rightarrow \\hat{B}(x)]].",
                    "target_language": "English",
                },
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertIn(r"$D_w \rightarrow \hat{B}(x)$", payload["translated_text"])
        self.assertNotIn("D sub w maps to B hat of x", payload["translated_text"])
        self.assertNotIn("下标", payload["translated_text"])
        translate_call.assert_called_once_with(
            "This stage uses __MATH_0__.",
            "qwen3.5:9b",
            "English",
            None,
        )
        verbalize_call.assert_not_called()

    def test_translate_dataset_formula_keeps_renderer_formula(self):
        with patch.object(
            server,
            "_call_ollama_translate_raw",
            create=True,
            return_value="公式为 __MATH_0__。",
        ):
            response = self.client.post(
                "/translate",
                json={
                    "text": r"[[MATH: B_\theta(x)\rightarrow D_w=\{(x_i,B_\theta(x_i),w_i)\}]]",
                    "target_language": "Simplified Chinese",
                },
            )

        self.assertEqual(response.status_code, 200)
        translated = response.json()["translated_text"]
        self.assertIn(r"$B_\theta(x)\rightarrow D_w=\{(x_i,B_\theta(x_i),w_i)\}$", translated)
        self.assertNotIn("下标", translated)
        self.assertNotIn("映射到", translated)

    def test_translate_normalizes_model_returned_math_wrappers(self):
        with patch.object(
            server,
            "_call_ollama_translate_raw",
            create=True,
            return_value="所得采样集合分别记为 [[MATH: D_I]]、[[MATH: D_U]] 和 [[MATH: D_D]]。",
        ):
            response = self.client.post(
                "/translate",
                json={
                    "text": r"The resulting sampled sets are denoted by [[MATH: D_I]], [[MATH: D_U]], and [[MATH: D_D]], respectively.",
                    "target_language": "Simplified Chinese",
                },
            )

        self.assertEqual(response.status_code, 200)
        translated = response.json()["translated_text"]
        self.assertIn(r"$D_I$", translated)
        self.assertIn(r"$D_U$", translated)
        self.assertIn(r"$D_D$", translated)
        self.assertNotIn("[[MATH:", translated)

    def test_translate_normalizes_unexpected_math_wrappers_without_input_formulas(self):
        with patch.object(
            server,
            "_call_ollama_translate_raw",
            create=True,
            return_value="记为 [[MATH: D_I]]。",
        ):
            response = self.client.post(
                "/translate",
                json={
                    "text": "The sampled set is denoted by D I.",
                    "target_language": "Simplified Chinese",
                },
            )

        self.assertEqual(response.status_code, 200)
        translated = response.json()["translated_text"]
        self.assertIn(r"$D_I$", translated)
        self.assertNotIn("[[MATH:", translated)

    def test_formula_description_handles_unbraced_hat(self):
        self.assertEqual(
            server._display_formula_for_translation(r"\hat B(x)"),
            "B̂(x)",
        )
        self.assertEqual(
            server._rule_describe_formula_zh(r"\hat B(x)"),
            "B的估计函数在x处的值",
        )

    def test_math_glossary_exposes_direct_and_contextual_readings(self):
        self.assertGreaterEqual(len(server.MATH_GLOSSARY["symbols"]), 50)
        self.assertEqual(
            server._glossary_candidate("right_arrow", "literal", "zh"),
            "右箭头",
        )
        self.assertEqual(
            server._glossary_candidate("hat", "unit_vector", "zh"),
            "单位向量",
        )
        prompt = server._math_glossary_prompt("zh")
        self.assertIn("映射到", prompt)
        self.assertIn("推导", prompt)
        self.assertIn("偏导数", prompt)

    def test_formula_description_chooses_arrow_semantics(self):
        self.assertIn(
            "趋向于",
            server._rule_describe_formula_zh(r"x \to 0"),
        )
        self.assertEqual(
            server._rule_describe_formula_zh(r"f: X \to Y"),
            "f是从X到Y的函数",
        )
        self.assertEqual(
            server._rule_describe_formula_zh(r"D_w \to \hat{B}(x)"),
            "由D的下标w得到B的估计函数在x处的值",
        )

    def test_read_prepare_uses_translategemma_by_default(self):
        with patch.object(
            server,
            "_call_ollama_read_prepare",
            create=True,
            return_value="This stage uses B zero of x mapped to D w.",
        ) as call:
            response = self.client.post(
                "/read/prepare",
                json={
                    "text": "这一阶段是：\n\nB\n0\n(x)\n->\nD\nw",
                },
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["model"], "qwen3.5:9b")
        self.assertEqual(
            payload["prepared_text"],
            "This stage uses B zero of x mapped to D w.",
        )
        call.assert_called_once_with(
            "这一阶段是：\n\nB 0 (x) -> D w",
            "qwen3.5:9b",
            "",
        )

    def test_read_prepare_hides_ollama_errors(self):
        with patch.object(
            server,
            "_call_ollama_read_prepare",
            create=True,
            side_effect=RuntimeError("secret read prompt"),
        ):
            response = self.client.post(
                "/read/prepare",
                json={"text": "中文 and $x^2$"},
            )

        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()["detail"], "Read preparation source failed")
        self.assertNotIn("secret read prompt", response.text)

    def test_read_prepare_final_cleanup_removes_remaining_chinese(self):
        cleaned = server._remove_remaining_cjk_for_tts(
            "其中 B sub zero of x is a neural barrier candidate."
        )

        self.assertEqual(
            cleaned,
            "where B sub zero of x is a neural barrier candidate.",
        )

    def test_read_prepare_splits_english_chinese_and_formula(self):
        with patch.object(
            server,
            "_call_ollama_translate_raw",
        ) as translate_call, patch.object(
            server,
            "_call_ollama_formula_verbalization",
            return_value=["B theta of x"],
        ) as formula_call:
            response = self.client.post(
                "/read/prepare",
                json={
                    "text": r"This sentence stays English. 其中 [[MATH: B_\theta(x)]] 是候选函数。",
                    "context": r"The paragraph discusses neural barrier certificates. 其中 [[MATH: B_\theta(x)]] 是候选函数。",
                },
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json()["prepared_text"],
            "This sentence stays English. 其中 B theta of x 是候选函数。",
        )
        translate_call.assert_not_called()
        formula_call.assert_called_once_with(
            [r"[[MATH: B_\theta(x)]]"],
            "qwen3.5:9b",
            r"The paragraph discusses neural barrier certificates. 其中 [[MATH: B_\theta(x)]] 是候选函数。",
        )

    def test_read_prepare_keeps_english_without_model_translation(self):
        with patch.object(server, "_call_ollama_translate_raw") as translate_call, patch.object(
            server,
            "_call_ollama_formula_verbalization",
        ) as formula_call:
            prepared = server._call_ollama_read_prepare(
                "Plain English sentence for reading.",
                "translategemma:4b",
            )

        self.assertEqual(prepared, "Plain English sentence for reading.")
        translate_call.assert_not_called()
        formula_call.assert_not_called()

    def test_read_prepare_falls_back_to_local_formula_rules_when_ollama_fails(self):
        with patch.object(
            server,
            "_call_ollama_formula_verbalization",
            side_effect=RuntimeError("Cannot connect to Ollama"),
        ) as formula_call:
            prepared = server._call_ollama_read_prepare(
                r"Compute $x^2$ and $\begin{matrix}a&b\\c&d\end{matrix}$.",
                "qwen3:30b",
            )

        formula_call.assert_called_once()
        self.assertEqual(prepared, "Compute x squared and formula omitted.")

    def test_formula_verbalize_uses_local_ollama(self):
        with patch.object(
            server,
            "_call_ollama_formula_verbalization",
            create=True,
            return_value=["x squared plus y squared equals z squared"],
        ) as call:
            response = self.client.post(
                "/formula/verbalize",
                json={
                    "formulas": ["x^2 + y^2 = z^2"],
                    "context": "Pythagorean theorem",
                    "model": "translategemma:4b",
                },
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(
            payload["verbalizations"],
            ["x squared plus y squared equals z squared"],
        )
        self.assertEqual(payload["model"], "translategemma:4b")
        call.assert_called_once_with(
            ["x^2 + y^2 = z^2"],
            "translategemma:4b",
            None,
        )

    def test_formula_verbalize_hides_ollama_errors(self):
        with patch.object(
            server,
            "_call_ollama_formula_verbalization",
            create=True,
            side_effect=RuntimeError("secret formula prompt"),
        ):
            response = self.client.post(
                "/formula/verbalize",
                json={"formulas": ["\\begin{matrix}a&b\\end{matrix}"]},
            )

        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()["detail"], "Local formula verbalization failed")
        self.assertNotIn("secret formula prompt", response.text)

    def test_small_model_formula_verbalization_prefers_conservative_rules(self):
        with patch.object(server, "_open_ollama_request") as urlopen:
            result = server._call_ollama_formula_verbalization(
                [r"D_I", r"B_\theta(x)", r"\hat{B}(x)", r"D_w \to \hat{B}(x)"],
                "translategemma:4b",
                "This context says arrow means data construction, but the 4B path should be conservative.",
            )

        self.assertEqual(
            result,
            [
                "D sub I",
                "B sub theta of x",
                "B hat of x",
                "D sub w to B hat of x",
            ],
        )
        urlopen.assert_not_called()

    def test_formula_verbalization_drops_context_for_small_model_remote_fallback(self):
        captured = {}

        def fake_urlopen(request, timeout):
            captured["payload"] = json.loads(request.data.decode("utf-8"))
            return FakeUrlopenResponse({"response": '["a two row cases expression"]'})

        long_context = "near formula context " * 200
        with patch.object(server, "_open_ollama_request", side_effect=fake_urlopen):
            result = server._call_ollama_formula_verbalization(
                [r"\begin{cases} x & x > 0 \\ -x & x < 0 \end{cases}"],
                "translategemma:4b",
                long_context,
            )

        self.assertEqual(result, ["a two row cases expression"])
        prompt = json.loads(captured["payload"]["prompt"])
        self.assertEqual(prompt["context"], "")

    def test_formula_verbalization_parser_accepts_json_array(self):
        parsed = server._parse_formula_verbalizations(
            '["x squared", "alpha over beta"]',
            2,
        )

        self.assertEqual(parsed, ["x squared", "alpha over beta"])

    def test_translate_request_validation(self):
        cases = [
            {"text": "Hello", "model": "bad model"},
            {"text": "Hello", "target_language": ""},
            {"text": "x" * 12001},
            {"text": "Hello", "unexpected": True},
        ]

        for payload in cases:
            with self.subTest(payload=list(payload)):
                response = self.client.post("/translate", json=payload)
                self.assertEqual(response.status_code, 422)

    def test_remote_model_reference_resolves_source_and_model(self):
        original_sources = server.OLLAMA_SOURCES
        server.OLLAMA_SOURCES = {
            "local": server.OllamaSource(
                id="local",
                name="Local Ollama",
                base_url="http://127.0.0.1:11434",
                remote=False,
            ),
            "lab-server": server.OllamaSource(
                id="lab-server",
                name="Lab Server",
                base_url="http://127.0.0.1:49152",
                remote=True,
            ),
        }
        try:
            resolved = server._resolve_ollama_model_ref(
                "remote:lab-server:qwen3:14b"
            )
        finally:
            server.OLLAMA_SOURCES = original_sources

        self.assertEqual(resolved.value, "remote:lab-server:qwen3:14b")
        self.assertEqual(resolved.model, "qwen3:14b")
        self.assertEqual(resolved.source.id, "lab-server")
        self.assertEqual(resolved.source.base_url, "http://127.0.0.1:49152")

    def test_plain_model_reference_uses_local_source(self):
        resolved = server._resolve_ollama_model_ref("translategemma:4b")

        self.assertEqual(resolved.value, "translategemma:4b")
        self.assertEqual(resolved.model, "translategemma:4b")
        self.assertEqual(resolved.source.id, "local")

    def test_model_options_include_remote_source_labels(self):
        original_sources = server.OLLAMA_SOURCES
        server.OLLAMA_SOURCES = {
            "local": server.OllamaSource(
                "local",
                "Local Ollama",
                "http://127.0.0.1:11434",
                False,
            ),
            "lab-server": server.OllamaSource(
                "lab-server",
                "Lab Server",
                "http://127.0.0.1:49152",
                True,
            ),
        }

        def fake_ollama_json(path, timeout=5.0, base_url=None):
            if path == "/api/tags" and base_url == "http://127.0.0.1:49152":
                return {"models": [{"name": "qwen3:14b"}]}
            if path == "/api/tags":
                return {"models": [{"name": "translategemma:4b"}]}
            raise AssertionError((path, base_url))

        try:
            with patch.object(
                server,
                "_call_ollama_json",
                create=True,
                side_effect=fake_ollama_json,
            ):
                options = server._collect_ollama_model_options()
        finally:
            server.OLLAMA_SOURCES = original_sources

        self.assertEqual(
            options,
            [
                {
                    "value": "translategemma:4b",
                    "label": "Local Ollama / translategemma:4b",
                    "source": "local",
                    "source_name": "Local Ollama",
                    "model": "translategemma:4b",
                },
                {
                    "value": "remote:lab-server:qwen3:14b",
                    "label": "Lab Server / qwen3:14b",
                    "source": "lab-server",
                    "source_name": "Lab Server",
                    "model": "qwen3:14b",
                },
            ],
        )

    def test_remote_translate_routes_generate_to_remote_base_url(self):
        original_sources = server.OLLAMA_SOURCES
        server.OLLAMA_SOURCES = {
            "local": server.OllamaSource(
                "local",
                "Local Ollama",
                "http://127.0.0.1:11434",
                False,
            ),
            "lab-server": server.OllamaSource(
                "lab-server",
                "Lab Server",
                "http://127.0.0.1:49152",
                True,
            ),
        }
        captured = {}

        def fake_urlopen(request, timeout):
            captured["url"] = request.full_url
            captured["payload"] = json.loads(request.data.decode("utf-8"))
            return FakeUrlopenResponse({"response": "remote result"})

        try:
            with patch.object(server, "_open_ollama_request", side_effect=fake_urlopen):
                result = server._call_ollama_translate_raw(
                    "Hello",
                    "remote:lab-server:qwen3:14b",
                    "Simplified Chinese",
                    None,
                )
        finally:
            server.OLLAMA_SOURCES = original_sources

        self.assertEqual(result, "remote result")
        self.assertEqual(captured["url"], "http://127.0.0.1:49152/api/generate")
        self.assertEqual(captured["payload"]["model"], "qwen3:14b")

    def test_ollama_requests_bypass_environment_http_proxies(self):
        response = FakeUrlopenResponse({"models": []})
        opener = Mock()
        opener.open.return_value = response

        with patch.object(
            server.urllib_request,
            "build_opener",
            return_value=opener,
        ) as build_opener, patch.object(
            server.urllib_request,
            "urlopen",
            side_effect=AssertionError("proxy-aware urlopen must not be used"),
        ):
            payload = server._call_ollama_json(
                "/api/tags",
                base_url="http://10.12.96.203:11434",
            )

        self.assertEqual(payload, {"models": []})
        handler = build_opener.call_args.args[0]
        self.assertIsInstance(handler, server.urllib_request.ProxyHandler)
        self.assertEqual(handler.proxies, {})
        opener.open.assert_called_once()

    def test_remote_pinned_model_generation_requests_keep_alive(self):
        original_sources = server.OLLAMA_SOURCES
        server.OLLAMA_SOURCES = {
            "local": server.OllamaSource(
                "local",
                "Local Ollama",
                "http://127.0.0.1:11434",
                False,
            ),
            "lab-server": server.OllamaSource(
                "lab-server",
                "Lab Server",
                "http://127.0.0.1:49152",
                True,
            ),
        }
        server.PINNED_OLLAMA_MODELS.add("remote:lab-server:qwen3:14b")
        captured = {}

        def fake_urlopen(request, timeout):
            captured["payload"] = json.loads(request.data.decode("utf-8"))
            return FakeUrlopenResponse({"response": "remote result"})

        try:
            with patch.object(server, "_open_ollama_request", side_effect=fake_urlopen):
                server._call_ollama_translate_raw(
                    "Hello",
                    "remote:lab-server:qwen3:14b",
                    "Simplified Chinese",
                )
        finally:
            server.OLLAMA_SOURCES = original_sources

        self.assertEqual(
            captured["payload"]["keep_alive"],
            server.OLLAMA_KEEP_ALIVE_PIN_VALUE,
        )

    def test_explicit_unload_keep_alive_is_not_overridden_by_pin(self):
        captured = {}
        server.PINNED_OLLAMA_MODELS.add("qwen3:14b")

        def fake_urlopen(request, timeout):
            captured["payload"] = json.loads(request.data.decode("utf-8"))
            return FakeUrlopenResponse({"done_reason": "unload"})

        with patch.object(server, "_open_ollama_request", side_effect=fake_urlopen):
            server._call_ollama_model_keep_alive("qwen3:14b", 0)

        self.assertEqual(captured["payload"]["keep_alive"], 0)

    def test_translate_health_reports_model_state(self):
        def fake_ollama_json(path):
            if path == "/api/tags":
                return {"models": [{"name": "qwen3:14b"}, {"name": "qwen3.5:9b"}]}
            if path == "/api/ps":
                return {"models": [{"name": "qwen3.5:9b"}]}
            raise AssertionError(path)

        with patch.object(
            server,
            "_call_ollama_json",
            create=True,
            side_effect=fake_ollama_json,
        ):
            response = self.client.get("/translate/health")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "running")
        self.assertEqual(payload["model"], "qwen3.5:9b")
        self.assertTrue(payload["ollama_reachable"])
        self.assertTrue(payload["model_available"])
        self.assertTrue(payload["model_running"])
        self.assertFalse(payload["model_pinned"])

    def test_translate_health_reports_remote_source_metadata(self):
        original_sources = server.OLLAMA_SOURCES
        server.OLLAMA_SOURCES = {
            "local": server.OllamaSource(
                "local",
                "Local Ollama",
                "http://127.0.0.1:11434",
                False,
            ),
            "lab-server": server.OllamaSource(
                "lab-server",
                "Lab Server",
                "http://127.0.0.1:49152",
                True,
            ),
        }

        def fake_ollama_json(path, timeout=5.0, base_url=None):
            if base_url == "http://127.0.0.1:49152" and path == "/api/tags":
                return {"models": [{"name": "qwen3:14b"}]}
            if base_url == "http://127.0.0.1:49152" and path == "/api/ps":
                return {"models": [{"name": "qwen3:14b"}]}
            if path == "/api/tags":
                return {"models": [{"name": "translategemma:4b"}]}
            if path == "/api/ps":
                return {"models": []}
            raise AssertionError((path, base_url))

        try:
            with patch.object(
                server,
                "_call_ollama_json",
                create=True,
                side_effect=fake_ollama_json,
            ):
                response = self.client.get(
                    "/translate/health?model=remote:lab-server:qwen3:14b"
                )
        finally:
            server.OLLAMA_SOURCES = original_sources

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["source"], "lab-server")
        self.assertEqual(payload["source_name"], "Lab Server")
        self.assertEqual(payload["model"], "remote:lab-server:qwen3:14b")
        self.assertTrue(payload["model_running"])
        self.assertIn(
            {
                "value": "remote:lab-server:qwen3:14b",
                "label": "Lab Server / qwen3:14b",
                "source": "lab-server",
                "source_name": "Lab Server",
                "model": "qwen3:14b",
            },
            payload["available_model_options"],
        )

    def test_translate_health_reports_each_source_and_filters_non_generation_models(self):
        original_sources = server.OLLAMA_SOURCES
        server.OLLAMA_SOURCES = {
            "local": server.OllamaSource(
                "local",
                "Local Ollama",
                "http://127.0.0.1:11434",
                False,
            ),
            "lab-server": server.OllamaSource(
                "lab-server",
                "Lab Server",
                "http://127.0.0.1:49152",
                True,
            ),
        }
        server.PINNED_OLLAMA_MODELS.add("remote:lab-server:qwen3:30b")

        def fake_ollama_json(path, timeout=5.0, base_url=None):
            if base_url is None:
                raise RuntimeError("local endpoint secret")
            if base_url == "http://127.0.0.1:49152" and path == "/api/tags":
                return {
                    "models": [
                        {"name": "qwen3:30b", "capabilities": ["completion"]},
                        {
                            "name": "qwen3-embedding:8b",
                            "capabilities": ["embedding"],
                        },
                        {"name": "bge-reranker-v2", "capabilities": ["embedding"]},
                        {
                            "name": "special-embedding-name",
                            "capabilities": ["completion"],
                        },
                    ]
                }
            if base_url == "http://127.0.0.1:49152" and path == "/api/ps":
                return {"models": [{"name": "qwen3:30b"}]}
            raise AssertionError((path, base_url))

        try:
            with patch.object(
                server,
                "_call_ollama_json",
                create=True,
                side_effect=fake_ollama_json,
            ):
                response = self.client.get("/translate/health")
        finally:
            server.OLLAMA_SOURCES = original_sources

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "error")
        self.assertFalse(payload["ollama_reachable"])
        self.assertEqual(payload["available_models"], [])

        sources = {source["id"]: source for source in payload["sources"]}
        self.assertEqual(set(sources), {"local", "lab-server"})
        self.assertEqual(
            set(sources["local"]),
            {"id", "name", "kind", "configured", "reachable", "error_code", "models"},
        )
        self.assertEqual(sources["local"]["kind"], "local")
        self.assertTrue(sources["local"]["configured"])
        self.assertFalse(sources["local"]["reachable"])
        self.assertEqual(sources["local"]["error_code"], "unreachable")
        self.assertEqual(sources["local"]["models"], [])

        remote = sources["lab-server"]
        self.assertEqual(remote["kind"], "remote")
        self.assertTrue(remote["reachable"])
        remote_models = {model["name"]: model for model in remote["models"]}
        self.assertTrue(remote_models["qwen3:30b"]["running"])
        self.assertTrue(remote_models["qwen3:30b"]["pinned"])
        self.assertTrue(remote_models["qwen3:30b"]["usable_for_translation"])
        self.assertFalse(
            remote_models["qwen3-embedding:8b"]["usable_for_translation"]
        )
        self.assertFalse(
            remote_models["bge-reranker-v2"]["usable_for_translation"]
        )
        self.assertTrue(
            remote_models["special-embedding-name"]["usable_for_translation"]
        )
        self.assertEqual(
            [option["value"] for option in payload["available_model_options"]],
            [
                "remote:lab-server:qwen3:30b",
                "remote:lab-server:special-embedding-name",
            ],
        )
        self.assertNotIn("49152", response.text)
        self.assertNotIn("local endpoint secret", response.text)

    def test_translate_health_keeps_local_compatibility_models_for_remote_selection(self):
        original_sources = server.OLLAMA_SOURCES
        server.OLLAMA_SOURCES = {
            "local": server.OllamaSource(
                "local",
                "Local Ollama",
                "http://127.0.0.1:11434",
                False,
            ),
            "lab-server": server.OllamaSource(
                "lab-server",
                "Lab Server",
                "http://127.0.0.1:49152",
                True,
            ),
        }

        def fake_ollama_json(path, timeout=5.0, base_url=None):
            if base_url is None and path == "/api/tags":
                return {
                    "models": [
                        {"name": "translategemma:4b"},
                        {"name": "qwen3-embedding:4b"},
                    ]
                }
            if base_url is None and path == "/api/ps":
                return {"models": []}
            if base_url == "http://127.0.0.1:49152" and path == "/api/tags":
                return {"models": [{"name": "qwen3:14b"}]}
            if base_url == "http://127.0.0.1:49152" and path == "/api/ps":
                return {"models": [{"name": "qwen3:14b"}]}
            raise AssertionError((path, base_url))

        try:
            with patch.object(
                server,
                "_call_ollama_json",
                create=True,
                side_effect=fake_ollama_json,
            ):
                response = self.client.get(
                    "/translate/health?model=remote:lab-server:qwen3:14b"
                )
        finally:
            server.OLLAMA_SOURCES = original_sources

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["available_models"], ["translategemma:4b"])
        self.assertEqual(payload["running_models"], ["qwen3:14b"])
        self.assertTrue(payload["ollama_reachable"])
        self.assertEqual(payload["source"], "lab-server")

    def test_translate_health_reports_pinned_model(self):
        server.PINNED_OLLAMA_MODELS.add("qwen3.5:9b")

        def fake_ollama_json(path):
            if path == "/api/tags":
                return {"models": [{"name": "qwen3.5:9b"}]}
            if path == "/api/ps":
                return {"models": [{"name": "qwen3.5:9b"}]}
            raise AssertionError(path)

        with patch.object(
            server,
            "_call_ollama_json",
            create=True,
            side_effect=fake_ollama_json,
        ):
            response = self.client.get("/translate/health")

        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["model_pinned"])

    def test_translate_model_keepalive_pins_model(self):
        def fake_ollama_json(path):
            if path == "/api/ps":
                return {"models": [{"name": "qwen3:14b"}]}
            raise AssertionError(path)

        with patch.object(
            server,
            "_call_ollama_model_keep_alive",
            create=True,
            return_value={"done_reason": "load"},
        ) as keepalive, patch.object(
            server,
            "_call_ollama_json",
            create=True,
            side_effect=fake_ollama_json,
        ):
            response = self.client.post(
                "/translate/model/keepalive",
                json={"model": "qwen3:14b"},
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "pinned")
        self.assertEqual(payload["model"], "qwen3:14b")
        self.assertEqual(payload["keep_alive"], server.OLLAMA_KEEP_ALIVE_PIN_VALUE)
        self.assertTrue(payload["model_running"])
        self.assertTrue(payload["model_pinned"])
        self.assertIn("qwen3:14b", server.PINNED_OLLAMA_MODELS)
        keepalive.assert_called_once_with("qwen3:14b", server.OLLAMA_KEEP_ALIVE_PIN_VALUE)

    def test_translate_model_keepalive_uses_source_neutral_failure(self):
        with patch.object(
            server,
            "_call_ollama_model_keep_alive",
            create=True,
            side_effect=RuntimeError("remote connection detail"),
        ):
            response = self.client.post(
                "/translate/model/keepalive",
                json={"model": "qwen3:14b"},
            )

        self.assertEqual(response.status_code, 502)
        self.assertEqual(
            response.json()["detail"],
            "Translation model keep-alive failed",
        )
        self.assertNotIn("remote connection detail", response.text)

    def test_translate_model_keepalive_checks_remote_running_state(self):
        original_sources = server.OLLAMA_SOURCES
        server.OLLAMA_SOURCES = {
            "local": server.OllamaSource(
                "local",
                "Local Ollama",
                "http://127.0.0.1:11434",
                False,
            ),
            "lab-server": server.OllamaSource(
                "lab-server",
                "Lab Server",
                "http://127.0.0.1:49152",
                True,
            ),
        }

        def fake_ollama_json(path, timeout=5.0, base_url=None):
            if path == "/api/ps" and base_url == "http://127.0.0.1:49152":
                return {"models": [{"name": "qwen3:14b"}]}
            if path == "/api/ps":
                return {"models": []}
            raise AssertionError((path, base_url))

        try:
            with patch.object(
                server,
                "_call_ollama_model_keep_alive",
                create=True,
                return_value={"done_reason": "load"},
            ) as keepalive, patch.object(
                server,
                "_call_ollama_json",
                create=True,
                side_effect=fake_ollama_json,
            ):
                response = self.client.post(
                    "/translate/model/keepalive",
                    json={"model": "remote:lab-server:qwen3:14b"},
                )
        finally:
            server.OLLAMA_SOURCES = original_sources

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["model"], "remote:lab-server:qwen3:14b")
        self.assertTrue(payload["model_running"])
        self.assertTrue(payload["model_pinned"])
        self.assertIn("remote:lab-server:qwen3:14b", server.PINNED_OLLAMA_MODELS)
        keepalive.assert_called_once_with(
            "remote:lab-server:qwen3:14b",
            server.OLLAMA_KEEP_ALIVE_PIN_VALUE,
        )

    def test_translate_model_unload_unpins_model(self):
        server.PINNED_OLLAMA_MODELS.add("qwen3:14b")
        ps_calls = 0

        def fake_unload(model, keep_alive):
            self.assertNotIn(model, server.PINNED_OLLAMA_MODELS)
            return {"done_reason": "unload"}

        def fake_ollama_json(path):
            nonlocal ps_calls
            if path == "/api/ps":
                ps_calls += 1
                return {
                    "models": [{"name": "qwen3:14b"}]
                    if ps_calls == 1
                    else []
                }
            raise AssertionError(path)

        with patch.object(
            server,
            "_call_ollama_model_keep_alive",
            create=True,
            side_effect=fake_unload,
        ) as unload, patch.object(
            server,
            "_call_ollama_json",
            create=True,
            side_effect=fake_ollama_json,
        ):
            response = self.client.post(
                "/translate/model/unload",
                json={"model": "qwen3:14b"},
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "unloaded")
        self.assertEqual(payload["model"], "qwen3:14b")
        self.assertEqual(payload["keep_alive"], 0)
        self.assertFalse(payload["model_running"])
        self.assertFalse(payload["model_pinned"])
        self.assertNotIn("qwen3:14b", server.PINNED_OLLAMA_MODELS)
        unload.assert_called_once_with("qwen3:14b", 0)

    def test_translate_model_unload_reports_when_model_is_still_running(self):
        server.PINNED_OLLAMA_MODELS.add("qwen3:14b")

        with patch.object(
            server,
            "_call_ollama_model_keep_alive",
            create=True,
            return_value={"done_reason": "unload"},
        ), patch.object(
            server,
            "_ollama_model_is_running",
            create=True,
            return_value=True,
        ), patch.object(
            server,
            "_wait_for_ollama_model_state",
            create=True,
            return_value=True,
        ):
            response = self.client.post(
                "/translate/model/unload",
                json={"model": "qwen3:14b"},
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "still_running")
        self.assertTrue(payload["model_running"])
        self.assertFalse(payload["model_pinned"])

    def test_translate_model_unload_clears_stale_pin_without_loading_model(self):
        server.PINNED_OLLAMA_MODELS.add("qwen3:14b")

        with patch.object(
            server,
            "_ollama_model_is_running",
            create=True,
            return_value=False,
        ), patch.object(
            server,
            "_call_ollama_model_keep_alive",
            create=True,
        ) as unload:
            response = self.client.post(
                "/translate/model/unload",
                json={"model": "qwen3:14b"},
            )

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "unloaded")
        self.assertFalse(payload["model_running"])
        self.assertFalse(payload["model_pinned"])
        self.assertNotIn("qwen3:14b", server.PINNED_OLLAMA_MODELS)
        unload.assert_not_called()

    def test_translate_model_unload_restores_pin_when_request_fails(self):
        server.PINNED_OLLAMA_MODELS.add("qwen3:14b")

        with patch.object(
            server,
            "_ollama_model_is_running",
            create=True,
            return_value=True,
        ), patch.object(
            server,
            "_call_ollama_model_keep_alive",
            create=True,
            side_effect=RuntimeError("remote failure"),
        ):
            response = self.client.post(
                "/translate/model/unload",
                json={"model": "qwen3:14b"},
            )

        self.assertEqual(response.status_code, 502)
        self.assertEqual(
            response.json()["detail"],
            "Translation model unload failed",
        )
        self.assertIn("qwen3:14b", server.PINNED_OLLAMA_MODELS)

    def test_translate_health_handles_ollama_offline(self):
        with patch.object(
            server,
            "_call_ollama_json",
            create=True,
            side_effect=RuntimeError("secret connection details"),
        ):
            response = self.client.get("/translate/health")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "error")
        self.assertFalse(payload["ollama_reachable"])
        self.assertFalse(payload["model_available"])
        self.assertFalse(payload["model_running"])
        self.assertNotIn("secret connection details", response.text)

    def test_health_identifies_service(self):
        response = self.client.get("/health")
        payload = response.json()

        self.assertEqual(payload["service"], "kokoro-tts")
        self.assertTrue(payload["ready"])
        self.assertTrue(payload["api_ready"])
        self.assertTrue(payload["tts_model_loaded"])
        self.assertEqual(payload["default_translate_model"], server.OLLAMA_TRANSLATE_MODEL)
        self.assertEqual(payload["default_read_model"], server.OLLAMA_READ_MODEL)
        self.assertEqual(payload["default_formula_model"], server.OLLAMA_FORMULA_MODEL)

    def test_health_reports_api_ready_before_tts_model_load(self):
        server.pipeline = None
        server.actual_device = None

        response = self.client.get("/health")
        payload = response.json()

        self.assertEqual(response.status_code, 200)
        self.assertTrue(payload["ready"])
        self.assertTrue(payload["api_ready"])
        self.assertFalse(payload["tts_model_loaded"])
        self.assertIsNone(payload["device"])

    def test_openapi_declares_wav_response(self):
        content = server.app.openapi()["paths"]["/tts"]["post"]["responses"]["200"][
            "content"
        ]
        self.assertIn("audio/wav", content)
        self.assertIn("audio/ogg", content)
        self.assertNotIn("application/json", content)

    def test_test_page_exposes_streaming_mode(self):
        response = self.client.get("/")

        self.assertEqual(response.status_code, 200)
        self.assertIn('id="streamMode"', response.text)
        self.assertIn("/tts/stream", response.text)
        self.assertIn("MediaSource", response.text)

    def test_cors_does_not_allow_arbitrary_websites(self):
        response = self.client.get(
            "/health",
            headers={"Origin": "https://example.com"},
        )
        self.assertNotIn("access-control-allow-origin", response.headers)

    def test_busy_server_rejects_second_request(self):
        async def exercise():
            await server.inference_lock.acquire()
            try:
                request = server.TTSRequest(text="Hello")
                with self.assertRaises(Exception) as raised:
                    await server.tts_endpoint(request)
                self.assertEqual(raised.exception.status_code, 429)
            finally:
                server.inference_lock.release()

        asyncio.run(exercise())


if __name__ == "__main__":
    unittest.main()
