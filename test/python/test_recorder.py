"""Recorder unit tests (no subprocess)."""

from __future__ import annotations

import gc
import os
import tempfile
import unittest
import weakref

from tracewave_tracer.filters import ProjectFilter
from tracewave_tracer.recorder import Recorder


class RecorderTest(unittest.TestCase):
    def test_keeps_every_seen_code_object_alive(self) -> None:
        # Regression: decisions are cached by id(code). A non-project code object that was freed
        # let a later project function reuse its id, and that function was never traced
        # (seen with py-basic: shop/pricing.py::tax). So the recorder must keep it alive.
        with tempfile.TemporaryDirectory() as root:
            recorder = Recorder(ProjectFilter(root))
            outside = compile("x = 1", os.path.join(os.path.dirname(root), "elsewhere.py"), "exec")
            self.assertFalse(recorder.enter(outside))
            ref = weakref.ref(outside)
            del outside
            gc.collect()
            self.assertIsNotNone(ref(), "the recorder let a non-project code object be freed")

    def test_project_code_is_recorded_on_its_thread_stack(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            recorder = Recorder(ProjectFilter(root))
            code = compile("pass", os.path.join(root, "app.py"), "exec")
            self.assertTrue(recorder.enter(code))
            self.assertEqual(list(recorder.stacks().values()), [[1]])
            self.assertTrue(recorder.leave(code))
            self.assertEqual(recorder.stacks(), {})


if __name__ == "__main__":
    unittest.main()
