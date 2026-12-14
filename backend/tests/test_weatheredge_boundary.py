"""Research boundary tests; no live exchange or provider requests."""
from boi.weatheredge_boundary import is_uncertified_weather

def test_weather_recommendations_are_classified():
    for payload in (
        {"ticker": "KXHIGHCHI-26DEC14-B40.5"},
        {"series_ticker": "kxlowmia"},
        {"model": "weather_ensemble_kde_v1"},
        {"category": "Climate and Weather"},
    ):
        assert is_uncertified_weather(payload)

def test_nonweather_recommendation_is_not_reclassified():
    assert not is_uncertified_weather({"ticker": "KXBTC-26DEC14", "model": "crypto_diffusion_v1"})
    assert not is_uncertified_weather(None)
