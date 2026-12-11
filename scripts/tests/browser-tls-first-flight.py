#!/usr/bin/env python3
"""Portable TLS parser tests; no Internet or iOS runtime needed.
The record writer is modeled here; Objective-C integration needs device testing.
Requires Python 3, cc and openssl on the test machine.
"""
import ctypes
import pathlib
import random
import ssl
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
with tempfile.TemporaryDirectory() as tmp:
    p = pathlib.Path(tmp)
    (p / "wrapper.c").write_text('#include "browser_tls_first_flight.h"\nint parse(const uint8_t *p,size_t n,size_t *r,size_t *s){return td_tls_first_flight(p,n,r,s);}\n')
    subprocess.run(["cc", "-std=c11", "-Wall", "-Wextra", "-Werror", "-shared", "-fPIC", "-I", str(ROOT / "src-tauri/src"), str(p / "wrapper.c"), "-o", str(p / "parser.so")], check=True)
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=test.example", "-addext", "subjectAltName=DNS:test.example", "-keyout", str(p / "key.pem"), "-out", str(p / "cert.pem")], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    lib = ctypes.CDLL(str(p / "parser.so"))
    lib.parse.argtypes = [ctypes.c_char_p, ctypes.c_size_t, ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(ctypes.c_size_t)]
    lib.parse.restype = ctypes.c_int

    def parse(b):
        r, s = ctypes.c_size_t(), ctypes.c_size_t()
        v = lib.parse(b, len(b), ctypes.byref(r), ctypes.byref(s))
        return v, r.value, s.value

    def transform(b):
        v, r, s = parse(b)
        assert v == 2
        a, c = b[5:s], b[s:r]
        return b[:3] + len(a).to_bytes(2, "big") + a + b[:3] + len(c).to_bytes(2, "big") + c + b[r:]

    for version in [ssl.TLSVersion.TLSv1_2, ssl.TLSVersion.TLSv1_3]:
        clientctx = ssl.create_default_context(cafile=str(p / "cert.pem"))
        serverctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        serverctx.load_cert_chain(str(p / "cert.pem"), str(p / "key.pem"))
        for ctx in [clientctx, serverctx]:
            ctx.minimum_version = ctx.maximum_version = version
        ci, co, si, so = [ssl.MemoryBIO() for _ in range(4)]
        c = clientctx.wrap_bio(ci, co, server_hostname="test.example")
        s = serverctx.wrap_bio(si, so, server_side=True)
        try:
            c.do_handshake()
        except ssl.SSLWantReadError:
            pass
        first = co.read()
        v, r, split = parse(first)
        assert v == 2 and first.index(b"test.example") < split < first.index(b"test.example") + 12
        for n in range(r):
            assert parse(first[:n])[0] == 0
        trailing = bytes.fromhex("1703030003") + b"abc"
        assert transform(first + trailing).endswith(trailing)
        si.write(transform(first))
        done = [False, False]
        for _ in range(20):
            for i, (obj, out, target) in enumerate([(s, so, ci), (c, co, si)]):
                try:
                    obj.do_handshake()
                    done[i] = True
                except ssl.SSLWantReadError:
                    pass
                if out.pending:
                    target.write(out.read())
            if all(done):
                break
        assert all(done)
        c.write(b"GET / HTTP/1.0\r\n\r\n")
        si.write(co.read())
        assert s.read() == b"GET / HTTP/1.0\r\n\r\n"
        print(version.name, "certificate-verified handshake and encrypted application data PASS")

    assert parse(b"GET /")[0] == 1
    assert parse(bytes.fromhex("160303ffff"))[0] == 1
    rng = random.Random(9)
    for _ in range(10000):
        b = rng.randbytes(rng.randrange(0, 300))
        assert parse(b)[0] in (0, 1, 2)
    print("10000 malformed/random inputs PASS")
