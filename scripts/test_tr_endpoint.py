import urllib.request, json, ssl
req=urllib.request.Request("https://translate.80-253-246-50.sslip.io/api/translate", data=open(r'build\nllb1.json','rb').read(), headers={"Content-Type":"application/json","X-LD-Translate-Key":"5985e035afb5be4d9d6be01b77f246ff20710e1be75d340e"}, method="POST")
try:
 with urllib.request.urlopen(req,timeout=60) as r: print(r.status, r.read().decode())
except Exception as e: print(type(e).__name__, e)
