"""A job's progress is one bar: stages fill their own band and it never goes back."""

from monocle_sidecar.progress import Progress, call_finish


def _recorder():
    notes = []
    return notes, lambda kind, payload: notes.append(payload)


def test_a_band_maps_its_own_ratio_onto_its_share_of_the_job():
    notes, notify = _recorder()
    progress = Progress(notify)
    infer = progress.band("infer", 0.2, 0.6)
    infer(0.0, "start")
    infer(0.5, "half")
    infer(1.0, "done")
    assert [round(n["ratio"], 3) for n in notes] == [0.2, 0.4, 0.6]
    assert notes[1] == {"stage": "infer", "ratio": notes[1]["ratio"], "message": "half"}


def test_the_ratio_never_goes_back_and_never_passes_one():
    notes, notify = _recorder()
    progress = Progress(notify)
    progress.at("fuse", 0.7)
    progress.at("fallback", 0.3)
    progress.band("write", 0.9, 1.0)(5.0)
    assert [n["ratio"] for n in notes] == [0.7, 0.7, 1.0]
    assert progress.ratio == 1.0


def test_finish_gets_the_reporter_only_when_it_takes_one():
    seen = []

    class Reports:
        def finish(self, progress=None):
            progress(0.5, "halfway")
            return "mesh"

    class Silent:
        def finish(self):
            return "mesh"

    assert call_finish(Reports().finish, lambda r, m: seen.append((r, m))) == "mesh"
    assert call_finish(Silent().finish, lambda r, m: seen.append((r, m))) == "mesh"
    assert seen == [(0.5, "halfway")]


def test_finish_gets_the_cancel_check_only_when_it_takes_one():
    def stop() -> bool:
        return True

    class Cancellable:
        def finish(self, progress=None, should_cancel=None):
            return "stopped" if should_cancel and should_cancel() else "mesh"

    class Reports:
        def finish(self, progress=None):
            return "mesh"

    assert call_finish(Cancellable().finish, lambda r, m: None, stop) == "stopped"
    assert call_finish(Cancellable().finish, lambda r, m: None) == "mesh"
    assert call_finish(Reports().finish, lambda r, m: None, stop) == "mesh"
