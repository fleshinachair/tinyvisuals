/* Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only */
/*
 * plugin.c as the shim runs it, with a made-up host: what it listens to, the mix or the line input, and that neither
 * is changed. (It brings the Schwung headers with it, so nothing here includes them.)
 */
#include <math.h>

#include "../src/dsp/plugin.c"

static int bad;
#define CHECK(c, ...) do { if (!(c)) { bad++; printf("FAIL %d: ", __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)
enum { N = 128 };
static _Alignas(8) uint8_t mail[4096];

/* half a second: a loud bass in one of the two and silence in the other; the bass's level then */
static float hear(audio_fx_api_v2_t *fx, void *me, int in_loud)
{
    int16_t mix[2 * N], was[2 * N];
    int16_t *in = (int16_t *)(void *)(mail + 2048);
    for (int k = 0; k < 172; k++) {
        for (int i = 0; i < 2 * N; i++) {
            const int16_t x = (int16_t)(20000 * sin(6.2832 * 60 * (k * N + i / 2) / 44100.0));
            mix[i] = in_loud ? 0 : x;
            in[i] = in_loud ? x : 0;
        }
        memcpy(was, mix, sizeof(mix));
        fx->process_block(me, mix, N);
        CHECK(!memcmp(was, mix, sizeof(mix)), "the mix goes out as it came");
    }
    return ((inst_t *)me)->an.level[0];
}

int main(void)
{
    host_api_v1_t host;
    memset(&host, 0, sizeof(host));
    host.sample_rate = 44100;
    host.frames_per_block = N;
    host.mapped_memory = mail;
    host.audio_in_offset = 2048;
    audio_fx_api_v2_t *fx = move_audio_fx_init_v2(&host);
    inst_t *me = fx->create_instance("", "");
    CHECK(me && me->lk, "made");
    if (!me) return 1;
    float a = hear(fx, me, 0), b = hear(fx, me, 1);
    CHECK(a > 0.9f && b < 0.1f, "the mix: %.2f, and not the input: %.2f", a, b);
    const uint64_t n = me->an.frames;
    lk_feed(me->lk, "{\"cmd\":\"listen\",\"val\":\"1\"}");
    b = hear(fx, me, 1), a = hear(fx, me, 0);
    CHECK(b > 0.9f && a < 0.1f, "the input: %.2f, and not the mix: %.2f", b, a);
    CHECK(me->an.frames == n + 2 * 172 * N, "one clock through it all");
    host.mapped_memory = NULL;                               /* a host that has no input to give: the mix */
    a = hear(fx, me, 0);
    CHECK(a > 0.9f, "no input: the mix, %.2f", a);
    host.mapped_memory = mail;
    host.frames_per_block = N / 2;
    CHECK(!jack(N) && jack(N / 2), "never past the end of it");
    fx->destroy_instance(me);
    if (!bad) printf("plugin: ok\n");
    return bad ? 1 : 0;
}
