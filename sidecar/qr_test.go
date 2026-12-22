// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
package main

import (
	"strings"
	"testing"
)

// made by segno 1.6.6 (a QR library in Python): make_qr(text, error="l", mask=m, mode="byte"), each module a bit,
// row by row, 4 a hex digit. Versions 1, 2, 3 and 6 (two blocks), every mask for the Move's own address.
var qrGolden = []struct {
	text string
	mask int
	n    int
	hex  string
}{
	{"http://192.168.1.169:8090/r", 0, 25, "fe21bfc122906ea44bb74805dba49aec119d07faaafe012a00ef8e6212e91856caaeff9cdf22727b588753a6ff9b6ebbdaea967ffc004147ffaaea705eb19baa6f85d33e52eb0f3305a99afef6f18"},
	{"http://192.168.1.169:8090/r", 1, 25, "fef4bfc148106e910bb742a5dba9caec173507faaafe018000e6db79b843b2c39ffbb5367587272e0a2df90faace3a117040c32af9006bc57f9fab3054113ba73fd5d194faea5a67050330fea3a48"},
	{"http://192.168.1.169:8090/r", 2, 25, "fe423fc16c906e9cabb75b85dba2a2ec157d07faaafe001200fbedd570672098f24d673f5111fc43beafb02a1c155731e209ae9cfa004f473fb22bf04d31abac5fe5d7dddeea810b059179fe957f8"},
	{"http://192.168.1.169:8090/r", 3, 25, "fec23fc101106ea7cbb75b85dbaf12ec121107faaafe00a400f2804ef06720b5c4961c12e7c1fc43bb096b4579a38d31e2091a47ff8079c47f922bf046511ba28f8dd7dddeebecbd054a14fe957f8"},
	{"http://192.168.1.169:8090/r", 4, 25, "fe853fc14f106eb28bb75c95dba6d2ec174507faaafe006300ce2a97c884aebbfc7596b84d66e0327d2188c82cf6d82993cedf5bfe006cc53f9c2b105a31dba82fa5d1e53ee8628505e0befed2638"},
	{"http://192.168.1.169:8090/r", 5, 25, "fe74bfc10c106e9cabb757f5dbaaa2ec137507faaafe009000c76d8c6c16e798f24d65377197272e0e2db80a1c1557402515ae9cfa006fc53fbfab3055112ba45fe5d0c1aee8810b051371fea3a48"},
	{"http://192.168.1.169:8090/r", 6, 25, "fef4bfc10f106e958bb747f5dba382ec12f107faaafe019c00da4920ec16e791d6df24b169f7272e0d2188cb38871f4025158a0efb0077c4bf9fab3045d12bae1fc5d4c1aee8c82f0572f7fea3a48"},
	{"http://192.168.1.169:8090/r", 7, 25, "fe21bfc170d06ea0cbb74805dbaed2ec150d07faaafe016300d31c3b12e91844838a7b0e9602727b5ace77366dd24abbdaeadf5bfe0048477faaea704a31dba34f95d73e52e99d7b058d08fef6f18"},
	{"http://192.168.1.169:8090", 0, 25, "fe21bfc122906ea44bb74905dba49aec11dd07faaafe012a00ef8e6202ed1844ceaeecaddf2cf3fb5ba393a6aa3b6ea8eaea9b2ffc007947ffa2ea705eb18bae6f85d03e52eb8f3305699afe96f18"},
	{"http://192.168.1.169:8090", 5, 25, "fe74bfc10c106e9cabb756f5dbaaa2ec133507faaafe009000c76d8c7c12e78af64d76067199a6ae0d09780a49b557531515a3ccfa0057c53fb7ab3055113ba05fe5d3c1aee8010b05d371fec3a48"},
	{"hi", 0, 21, "fe5bfc13906eb6bb74a5dba2aec10507faafe01b00eff622ca13d4c23faac4a238aa006aaffa5cf05fbbbab72dd211aea22305c46fecab8"},
	{"hi", 5, 21, "fe0bfc11506e8ebb7555dbacaec12907faafe00000c710c525ec1afadc007e476dff004417fbd2d05044ba54a5d0fa2e9777057e8fea930"},
	{"http://10.100.200.250:8090/r?x=1234567", 0, 29, "fe21dbfc121e906ea48ebb749315dba499aec11da907faaaafe012fa00ef8a66222ee11a7fae88afbad8faab6b2635fab833b62c92b6790a08eab2c8631aace01968e692968b1edda96925f800793c5ffa11eb70563b1bbae96fddd2e1aeeea6b33b059edaafef34ad8"},
	{"http://10.100.200.250:8090/r?x=1234567", 5, 29, "fe748bfc10f5106e9c6cbb756ce5dbaaa12ec1331107faaaafe0095400c769e8c5c11ee5b1966b201062110e3e73609016895ecf1c8e86b5f7158a2bed24060bb7fdb3c7c321a4360ae71dfb8046c463fb9feb905d9511ba3c3f8dd00a006e9e50b50561255fe90c4e0"},
	{"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", 0, 41, "fe5d55553fc135aaaa906ea3aaaaabb743d55555dba1ed5552ec13aeaaa907faaaaaaafe01aaaaaa00efcc5555624a8b5555535db4aaaaa2ef14eaaaab2db4bd5557456cdd5555350deeaaaa2e6019aaaab24b55555574120555555377c32aaaa2f2362aaaab207915555741a489555537e888aaaa2f40eaaaaab247a45555747ed755555377a2aaaaa2f002eaaaab226bbd55574306dd5555367aeeaaaa2ec819aaaab293755555fc00755555477fa32aaaeaf05a2aaa912baf1b554fc5d088555876eb8aaaa96f05eaaaa9e2fec45555a58"},
	{"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", 5, 41, "fe0800003fc11b1041106e9b49248bb75c2aaaa5dbafd5b6daec1145041107faaaaaaafe0010410400c72fdb6d8c3474aaaaac938c49249a15bf44104088e1e8000213c636fbefddee609249a19be655554d73b6db6d97f8abefbefde2967ffff7a89d84104083f72db6d97e4b76aaaacb0b069249a0ea5041040812f10000211479efbefdf99a49249a0fbd155554d1e585b6d97dac36fbefdf2fbbffff7b62a3410408ab96db6dff804aaaaac4bfbbc924ea10518410718ba24e001f95d263fbe29ee804924ae1051555561dfea7db6d460"},
}

func qrBits(m [][]bool) string {
	var b strings.Builder
	v, k := 0, 0
	for _, row := range m {
		for _, d := range row {
			v <<= 1
			if d {
				v |= 1
			}
			if k++; k == 4 {
				b.WriteByte("0123456789abcdef"[v])
				v, k = 0, 0
			}
		}
	}
	if k > 0 {
		b.WriteByte("0123456789abcdef"[v<<(4-k)])
	}
	return b.String()
}

// segno's padding: it pads to a whole byte with 8 - length%8 zero bits, so when the bits already end on a byte
// (always, in byte mode: 4 + 8 + 8n + 4) it puts a zero byte before the pad words. Decoders stop at the end
// mark, so both read the same; ours is the standard's. The rest (error words, interleaving, placing, masks,
// format) is compared as it is.
func segnoWords(t *testing.T, text string) (int, []byte) {
	ver, words, err := qrWords([]byte(text))
	if err != nil {
		t.Fatal(err)
	}
	n := 2 + len(text) // mode and count, the bytes, the end: whole bytes
	if n < len(words) {
		w := append(append(append([]byte{}, words[:n]...), 0), words[n:len(words)-1]...)
		words = w
	}
	return ver, words
}

func TestQRMatchesSegno(t *testing.T) {
	for _, g := range qrGolden {
		ver, words := segnoWords(t, g.text)
		m := qrMatrix(ver, words, g.mask)
		if len(m) != g.n {
			t.Fatalf("%q: %d modules, want %d", g.text, len(m), g.n)
		}
		if got := qrBits(m); got != g.hex {
			t.Errorf("%q mask %d differs from segno:\n got %s\nwant %s", g.text, g.mask, got, g.hex)
		}
	}
}

func TestQRHex(t *testing.T) {
	h := qrHex("http://192.168.1.169:8090/r")
	if !strings.HasPrefix(h, "25:") || len(h) != 3+(25*25+3)/4 {
		t.Fatalf("version 2, 25 modules a side, 4 a digit: %d %q", len(h), h)
	}
	if qrHex(strings.Repeat("x", 200)) != "" {
		t.Error("too long: none")
	}
}

// the Move asks for a code with "qr": it comes in the info, between the video playing and the names, and only
// while asked for (the TV page never gets one); the phone page's none while the phone page is off
func TestQRInInfo(t *testing.T) {
	s := padServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ip, s.port = "192.168.1.169", 8090
	field := func() string { return strings.Split(s.infoBody(), "|")[13] }
	if field() != "" {
		t.Fatalf("none until asked: %q", field())
	}
	s.control("qr 1", s.now(), s.now())
	if field() != qrHex("http://192.168.1.169:8090/r") {
		t.Errorf("qr 1: the phone page: %q", field())
	}
	s.control("qr 2", s.now(), s.now())
	if field() != qrHex("http://192.168.1.169:8090/") {
		t.Errorf("qr 2: the picture: %q", field())
	}
	s.control("remote 0", s.now(), s.now())
	s.control("qr 1", s.now(), s.now())
	if field() != "" {
		t.Errorf("the phone page off: no code for it: %q", field())
	}
	s.control("remote 1", s.now(), s.now())
	s.control("qr 0", s.now(), s.now())
	if field() != "" {
		t.Errorf("qr 0: none: %q", field())
	}
	if v := string(s.viewState()); strings.Contains(v, "25:") {
		t.Errorf("not in the pages' state")
	}
}
