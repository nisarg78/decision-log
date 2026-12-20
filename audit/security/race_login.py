# Fires N concurrent wrong-passphrase logins from one (spoofed, local-only) IP and counts outcomes.
import sys, json, urllib.request, concurrent.futures, collections
B = sys.argv[1]; ip = sys.argv[2]; n = int(sys.argv[3])
def one(i):
    req = urllib.request.Request(B + "/api/auth/login", data=json.dumps({"passphrase": f"guess-{i}"}).encode(),
        headers={"Origin": B, "CF-Connecting-IP": ip, "Content-Type": "application/json"}, method="POST")
    try:
        return urllib.request.urlopen(req, timeout=60).status
    except urllib.error.HTTPError as e:
        return e.code
with concurrent.futures.ThreadPoolExecutor(n) as ex:
    print(dict(collections.Counter(ex.map(one, range(n)))))
