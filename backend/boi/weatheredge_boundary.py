"""Fail-closed research boundary; no provider credentials or licensed data."""
import re

_PREFIX = re.compile(r"^KX(HIGH|LOW|RAIN|SNOW|WEATHER|TEMP|HURRICANE|HEAT|FREEZE)", re.I)

def is_uncertified_weather(value: object) -> bool:
    if not isinstance(value, dict):
        return False
    return (
        any(isinstance(value.get(k), str) and _PREFIX.match(value[k]) is not None
            for k in ("ticker", "series_ticker"))
        or any(isinstance(value.get(k), str) and re.search(pattern, value[k], re.I) is not None
               for k, pattern in (("model", "weather|meteorolog"), ("category", "weather|climate")))
    )
