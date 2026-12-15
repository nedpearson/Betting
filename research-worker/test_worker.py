import unittest,time
from worker import Registry,iso,classify,age_of,ROSTER
class Tests(unittest.TestCase):
    def test_source_age(self):
        now=time.time()
        self.assertEqual(classify(True,iso(now-100),60,now),"STALE")
        self.assertEqual(classify(True,None,60,now),"DEGRADED")
        self.assertEqual(classify(True,iso(now+1),60,now),"DEGRADED")
    def test_missing_workers_not_active(self):
        r=Registry().snapshot()
        self.assertEqual(len(r["agents"]),16)
        self.assertFalse(r["worker_verified"])
        self.assertFalse(any(a["status"]=="ACTIVE" for a in r["agents"]))
        self.assertIsNone(r["calibration"]["resolved_count"])
    def test_real_cycle_and_expiry(self):
        r=Registry()
        r.update([{"name":"crypto_coinbase","ok":True,"last_source_ts":iso(),"stale_after_sec":60,"summary":"fixture","last_error":None}])
        snap=r.snapshot()
        self.assertTrue(snap["worker_verified"])
        self.assertEqual(snap["agents"][3]["status"],"ACTIVE")
        r.last_cycle=time.time()-121
        self.assertEqual(r.snapshot()["agents"][3]["status"],"STALE")
if __name__=="__main__":unittest.main()
