from datetime import UTC, datetime, timedelta
from boi.health import FeedHealth, FeedState

def test_old_source_is_stale_even_after_recent_receipt():
    feed = FeedHealth("fixture", "fixture", 60)
    feed.mark_ok(source_ts=datetime.now(UTC)-timedelta(seconds=120))
    assert feed.state == FeedState.STALE
    assert not feed.is_fresh

def test_missing_or_future_source_is_not_fresh():
    feed = FeedHealth("fixture", "fixture", 60)
    feed.mark_ok(source_ts=datetime.now(UTC))
    assert feed.is_fresh
    feed.mark_ok()
    assert feed.state == FeedState.DEGRADED
    assert not feed.is_fresh
    feed.mark_ok(source_ts=datetime.now(UTC)+timedelta(minutes=1))
    assert not feed.is_fresh

def test_valid_source_is_fresh():
    feed=FeedHealth("fixture","fixture",60)
    feed.mark_ok(source_ts=datetime.now(UTC)-timedelta(seconds=2))
    assert feed.state == FeedState.CONNECTED
    assert feed.is_fresh
