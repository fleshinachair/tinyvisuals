// Copyright (c) 2026 Mathew Taylor — Licensed under GPL-3.0-only
package main

// A QR code of a short text (an address), for the Move's screen: byte mode, error correction L (the screen is
// sharp and close), versions 1 to 6 (up to 134 bytes). As ISO/IEC 18004 lays it out; the mask is the one the
// standard's penalty rules like best. tests: qr_test.go (against segno, module for module).

import "errors"

// for error correction L, versions 1-6: error words per block, blocks, data words per block
var qrL = [7][3]int{{}, {7, 1, 19}, {10, 1, 34}, {15, 1, 55}, {20, 1, 80}, {26, 1, 108}, {18, 2, 68}}

// where the alignment patterns are (version 1 has none)
var qrAlign = [7][]int{{}, {}, {6, 18}, {6, 22}, {6, 26}, {6, 30}, {6, 34}}

type qrCode struct {
	n    int
	dark [][]bool
	fn   [][]bool // a function pattern (not data)
}

// qrEncode makes the code for text: a square of modules, true dark. Mask -1: the best; 0-7 that one (tests).
func qrEncode(text string, mask int) ([][]bool, error) {
	ver, words, err := qrWords([]byte(text))
	if err != nil {
		return nil, err
	}
	return qrMatrix(ver, words, mask), nil
}

// qrWords: the smallest version that holds data, and its data words (byte mode, the end, pad words)
func qrWords(data []byte) (int, []byte, error) {
	ver := 0
	for v := 1; v <= 6; v++ {
		if len(data) <= qrL[v][1]*qrL[v][2]-2 { // 4 bits of mode, 8 of count, and the end
			ver = v
			break
		}
	}
	if ver == 0 {
		return 0, nil, errors.New("qr: too long")
	}
	blocks, dw := qrL[ver][1], qrL[ver][2]

	// the bits: byte mode, the count, the bytes, the end, then pad words
	var bits []bool
	put := func(v, n int) {
		for i := n - 1; i >= 0; i-- {
			bits = append(bits, v>>i&1 == 1)
		}
	}
	put(4, 4)
	put(len(data), 8)
	for _, b := range data {
		put(int(b), 8)
	}
	cap := blocks * dw * 8
	put(0, min(4, cap-len(bits)))
	for len(bits)%8 != 0 {
		bits = append(bits, false)
	}
	for pad := 0; len(bits) < cap; pad ^= 1 {
		put([]int{0xEC, 0x11}[pad], 8)
	}
	words := make([]byte, len(bits)/8)
	for i, b := range bits {
		if b {
			words[i/8] |= 1 << (7 - i%8)
		}
	}
	return ver, words, nil
}

// qrMatrix: the code of a version's data words: their error words, interleaved, placed, masked
func qrMatrix(ver int, words []byte, mask int) [][]bool {
	ecw, blocks, dw := qrL[ver][0], qrL[ver][1], qrL[ver][2]
	// each block's error words, then the words interleaved
	gen := rsGen(ecw)
	var dataB, ecB [][]byte
	for b := 0; b < blocks; b++ {
		d := words[b*dw : (b+1)*dw]
		dataB = append(dataB, d)
		ecB = append(ecB, rsRem(d, gen))
	}
	var all []byte
	for i := 0; i < dw; i++ {
		for b := range dataB {
			all = append(all, dataB[b][i])
		}
	}
	for i := 0; i < ecw; i++ {
		for b := range ecB {
			all = append(all, ecB[b][i])
		}
	}

	q := newQR(ver)
	q.place(all)
	best, bestP := 0, -1
	for m := 0; m < 8; m++ {
		if mask >= 0 && m != mask {
			continue
		}
		q.applyMask(m)
		q.format(m)
		if p := q.penalty(); bestP < 0 || p < bestP {
			best, bestP = m, p
		}
		q.applyMask(m) // (it undoes itself)
	}
	q.applyMask(best)
	q.format(best)
	return q.dark
}

func newQR(ver int) *qrCode {
	n := 17 + 4*ver
	q := &qrCode{n: n, dark: make([][]bool, n), fn: make([][]bool, n)}
	for i := range q.dark {
		q.dark[i] = make([]bool, n)
		q.fn[i] = make([]bool, n)
	}
	set := func(x, y int, d bool) { q.dark[y][x], q.fn[y][x] = d, true }
	for i := 0; i < n; i++ { // timing
		set(6, i, i%2 == 0)
		set(i, 6, i%2 == 0)
	}
	for _, c := range [][2]int{{3, 3}, {n - 4, 3}, {3, n - 4}} { // finders, with their light borders
		for dy := -4; dy <= 4; dy++ {
			for dx := -4; dx <= 4; dx++ {
				x, y := c[0]+dx, c[1]+dy
				if x >= 0 && x < n && y >= 0 && y < n {
					d := max(abs(dx), abs(dy))
					set(x, y, d != 2 && d != 4)
				}
			}
		}
	}
	al := qrAlign[ver]
	for i := range al {
		for j := range al {
			last := len(al) - 1
			if i == 0 && j == 0 || i == 0 && j == last || i == last && j == 0 {
				continue
			}
			for dy := -2; dy <= 2; dy++ {
				for dx := -2; dx <= 2; dx++ {
					set(al[i]+dx, al[j]+dy, max(abs(dx), abs(dy)) != 1)
				}
			}
		}
	}
	q.format(0) // reserves the format areas (and the dark module)
	return q
}

func abs(x int) int {
	if x < 0 {
		return -x
	}
	return x
}

// format writes the format bits: error correction L, the mask
func (q *qrCode) format(mask int) {
	data := 1<<3 | mask // L is 01
	rem := data
	for i := 0; i < 10; i++ {
		rem = rem<<1 ^ (rem>>9)*0x537
	}
	bits := (data<<10 | rem) ^ 0x5412
	bit := func(i int) bool { return bits>>i&1 == 1 }
	set := func(x, y int, d bool) { q.dark[y][x], q.fn[y][x] = d, true }
	n := q.n
	for i := 0; i <= 5; i++ {
		set(8, i, bit(i))
	}
	set(8, 7, bit(6))
	set(8, 8, bit(7))
	set(7, 8, bit(8))
	for i := 9; i < 15; i++ {
		set(14-i, 8, bit(i))
	}
	for i := 0; i < 8; i++ {
		set(n-1-i, 8, bit(i))
	}
	for i := 8; i < 15; i++ {
		set(8, n-15+i, bit(i))
	}
	set(8, n-8, true)
}

// place lays the words in, up and down two columns at a time from the bottom right
func (q *qrCode) place(words []byte) {
	n, i := q.n, 0
	for right := n - 1; right >= 1; right -= 2 {
		if right == 6 {
			right = 5
		}
		for vert := 0; vert < n; vert++ {
			for j := 0; j < 2; j++ {
				x := right - j
				y := vert
				if (right+1)&2 == 0 {
					y = n - 1 - vert
				}
				if !q.fn[y][x] && i < len(words)*8 {
					q.dark[y][x] = words[i>>3]>>(7-i&7)&1 == 1
					i++
				}
			}
		}
	}
}

func (q *qrCode) applyMask(m int) {
	for y := 0; y < q.n; y++ {
		for x := 0; x < q.n; x++ {
			var inv bool
			switch m {
			case 0:
				inv = (x+y)%2 == 0
			case 1:
				inv = y%2 == 0
			case 2:
				inv = x%3 == 0
			case 3:
				inv = (x+y)%3 == 0
			case 4:
				inv = (x/3+y/2)%2 == 0
			case 5:
				inv = x*y%2+x*y%3 == 0
			case 6:
				inv = (x*y%2+x*y%3)%2 == 0
			case 7:
				inv = ((x+y)%2+x*y%3)%2 == 0
			}
			if inv && !q.fn[y][x] {
				q.dark[y][x] = !q.dark[y][x]
			}
		}
	}
}

// penalty: the standard's four rules (runs, 2x2 blocks, finder-like runs, dark balance)
func (q *qrCode) penalty() int {
	n, p := q.n, 0
	at := func(x, y int, col bool) bool {
		if col {
			return q.dark[x][y]
		}
		return q.dark[y][x]
	}
	finder := []bool{true, false, true, true, true, false, true}
	for _, col := range []bool{false, true} {
		for y := 0; y < n; y++ {
			run := 1
			for x := 1; x <= n; x++ {
				if x < n && at(x, y, col) == at(x-1, y, col) {
					run++
					continue
				}
				if run >= 5 {
					p += 3 + run - 5
				}
				run = 1
			}
			for x := 0; x+7 <= n; x++ { // 1011101 with four light before or after
				ok := true
				for k, f := range finder {
					if at(x+k, y, col) != f {
						ok = false
						break
					}
				}
				if !ok {
					continue
				}
				light := func(a, b int) bool {
					for k := a; k < b; k++ {
						if k >= 0 && k < n && at(k, y, col) {
							return false
						}
					}
					return true
				}
				if light(x-4, x) || light(x+7, x+11) {
					p += 40
				}
			}
		}
	}
	dark := 0
	for y := 0; y < n; y++ {
		for x := 0; x < n; x++ {
			if q.dark[y][x] {
				dark++
			}
			if x+1 < n && y+1 < n && q.dark[y][x] == q.dark[y][x+1] && q.dark[y][x] == q.dark[y+1][x] && q.dark[y][x] == q.dark[y+1][x+1] {
				p += 3
			}
		}
	}
	k := abs(dark*20-n*n*10)/(n*n) // each 5% away from half
	return p + k*10
}

// Reed-Solomon over GF(256), the QR polynomial 0x11D
func gfMul(a, b byte) byte {
	var r byte
	for i := 7; i >= 0; i-- {
		hi := r&0x80 != 0
		r <<= 1
		if hi {
			r ^= 0x1D
		}
		if b>>i&1 == 1 {
			r ^= a
		}
	}
	return r
}

func rsGen(deg int) []byte {
	g := make([]byte, deg)
	g[deg-1] = 1
	root := byte(1)
	for i := 0; i < deg; i++ {
		for j := 0; j < deg; j++ {
			g[j] = gfMul(g[j], root)
			if j+1 < deg {
				g[j] ^= g[j+1]
			}
		}
		root = gfMul(root, 2)
	}
	return g
}

func rsRem(data, gen []byte) []byte {
	r := make([]byte, len(gen))
	for _, b := range data {
		f := b ^ r[0]
		copy(r, r[1:])
		r[len(r)-1] = 0
		for i := range r {
			r[i] ^= gfMul(gen[i], f)
		}
	}
	return r
}

// qrHex: the code as the Move's info string carries it: its size, ":", then the modules row by row, 4 a hex digit
func qrHex(text string) string {
	m, err := qrEncode(text, -1)
	if err != nil {
		return ""
	}
	n := len(m)
	out := make([]byte, 0, 4+n*n/4+1)
	out = append(out, []byte(itoa(n)+":")...)
	v, k := 0, 0
	for y := 0; y < n; y++ {
		for x := 0; x < n; x++ {
			v <<= 1
			if m[y][x] {
				v |= 1
			}
			if k++; k == 4 {
				out = append(out, "0123456789abcdef"[v])
				v, k = 0, 0
			}
		}
	}
	if k > 0 {
		out = append(out, "0123456789abcdef"[v<<(4-k)])
	}
	return string(out)
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	s := ""
	for ; n > 0; n /= 10 {
		s = string(rune('0'+n%10)) + s
	}
	return s
}
