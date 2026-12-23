# Copyright (c) 2026 Mathew Taylor - Licensed under GPL-3.0-only
# The Move's sound for the recorder. record.mjs runs this on the Move over ssh, from memory: nothing is written there.
# It reads Schwung's ring of the full mix (/dev/shm/schwung-audio-live) and keeps the last few minutes in memory. The
# Move's Wi-Fi can't be trusted to carry the sound live (260 KB/s: with it the picture's own data came seconds late), so
# only its count goes out as it plays ("t <frames so far> <peak>"), and the sound itself when asked: "<from> <frames>" on
# stdin gives blocks of "s <from> <frames>" and the samples (s16 stereo).
import mmap, os, struct, sys, threading, time

KEEP = 44100 * 150                       # frames kept: the longest recording, and some
RING = 16384
f = open("/dev/shm/schwung-audio-live", "rb")
m = mmap.mmap(f.fileno(), 32 + RING * 4, prot=mmap.PROT_READ)
if m[:6] != b"AUDLV1" or struct.unpack_from("<II", m, 8) != (1, 44100):
    sys.exit("not a sound ring this knows")
kept = bytearray(KEEP * 4)
out, turn = sys.stdout.buffer, threading.Lock()
wrote = lambda: struct.unpack_from("<Q", m, 16)[0]


def say(b):
    with turn:
        out.write(b)
        out.flush()


def listen():
    at, told, peak = wrote(), 0, 0
    while True:
        time.sleep(0.02)
        w = wrote()
        if w < at or w - at > RING - 2048:   # the count began again, or this was held up: what was missed is silence
            lost = min(w - at, KEEP) if w > at else 0
            for i in range(at, at + lost, 4096):
                put(i, bytes(4 * min(4096, at + lost - i)))
            at = w
            continue
        while at < w:
            a = at % RING
            n = min(w - at, RING - a)
            b = m[32 + a * 4:32 + (a + n) * 4]
            put(at, b)
            peak = max(peak, max(memoryview(b).cast("h")[::15]))
            at += n
        told += 1
        if told % 5 == 0:
            say(b"t %d %d\n" % (wrote(), peak))
            peak = 0


def put(at, b):
    a = at % KEEP
    n = min(len(b) // 4, KEEP - a)
    kept[a * 4:(a + n) * 4] = b[:n * 4]
    if n * 4 < len(b):
        kept[:len(b) - n * 4] = b[n * 4:]


def run():
    try:
        listen()
    finally:
        os._exit(1)


threading.Thread(target=run, daemon=True).start()
for line in sys.stdin:
    at, n = map(int, line.split())
    while n > 0:
        a = at % KEEP
        k = min(n, 8192, KEEP - a)
        say(b"s %d %d\n" % (at, k) + bytes(kept[a * 4:(a + k) * 4]))
        at += k
        n -= k
os._exit(0)
