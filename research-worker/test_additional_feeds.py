import unittest
from worker import sports,economy,official_alerts,Registry,iso
class FeedTests(unittest.TestCase):
    def test_sports(self):
        ts,msg=sports({"currentDate":"2026-12-13","games":[{"id":1,"gameState":"FINAL"}]})
        self.assertIsNone(ts)
        self.assertIn("1 games",msg)
        with self.assertRaises(ValueError):sports({"currentDate":"2026-12-13","games":[{}]})
    def test_economy(self):
        d={"status":"REQUEST_SUCCEEDED","Results":{"series":[{"seriesID":"CUUR0000SA0","data":[{"year":"2026","period":"M11","value":"320.1"}]}]}}
        ts,msg=economy(d)
        self.assertIsNone(ts)
        self.assertIn("2026-11",msg)
        d["Results"]["series"][0]["data"].append({"year":"2026","period":"M12","value":"-"})
        self.assertIn("2026-11",economy(d)[1])
        d["status"]="FAILED"
        with self.assertRaises(ValueError):economy(d)
    def test_alerts(self):
        ts,msg=official_alerts({"features":[]})
        self.assertIsNone(ts)
        self.assertIn("0 records",msg)
        with self.assertRaises(ValueError):official_alerts({"features":[{"properties":{}}]})
    def test_no_freshness_invented(self):
        r=Registry()
        r.update([{"name":"economic_bls","ok":True,"last_source_ts":None,"stale_after_sec":100,"summary":"test","last_error":None}])
        snap=r.snapshot()
        self.assertEqual(snap["agents"][4]["status"],"ACTIVE")
        self.assertEqual(snap["feeds"][0]["state"],"DEGRADED")
        n=snap["agents"][4]["decisions_count"]
        r.update([])
        self.assertEqual(r.snapshot()["agents"][4]["decisions_count"],n)
if __name__=="__main__":unittest.main()
