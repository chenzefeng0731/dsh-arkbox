#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""纯标准库 QR Code 生成器（ISO/IEC 18004，字节模式，M 级纠错，版本 1–10）。

用于未安装可选依赖 qrcode/Pillow 的环境（尤其是 Windows 纯净 Python）：
本地直接生成可扫码的 PNG 与终端 ASCII，不访问任何第三方二维码渲染服务。
"""

import math
import struct
import zlib

# (ec_codewords_per_block, [(block_count, total_codewords, data_codewords), ...])
_RS_M = {
    1: (10, [(1, 26, 16)]),
    2: (16, [(1, 44, 28)]),
    3: (26, [(1, 70, 44)]),
    4: (18, [(2, 50, 32)]),
    5: (24, [(2, 67, 43)]),
    6: (16, [(4, 43, 27)]),
    7: (18, [(4, 49, 31)]),
    8: (22, [(2, 60, 38), (2, 61, 39)]),
    9: (22, [(3, 58, 36), (2, 59, 37)]),
    10: (26, [(4, 69, 43), (1, 70, 44)]),
}

_ALIGN_POS = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
    6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
}

# GF(256) 查表（本原多项式 x^8 + x^4 + x^3 + x^2 + 1 = 0x11D）
_EXP = [0] * 512
_LOG = [0] * 256
_x = 1
for _i in range(255):
    _EXP[_i] = _x
    _LOG[_x] = _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11D
for _i in range(255, 512):
    _EXP[_i] = _EXP[_i - 255]


def _gf_mul(a, b):
    if a == 0 or b == 0:
        return 0
    return _EXP[_LOG[a] + _LOG[b]]


def _rs_generator(degree):
    poly = [1]
    for i in range(degree):
        nxt = [0] * (len(poly) + 1)
        for j, coef in enumerate(poly):
            nxt[j] ^= coef                       # 乘以 x（升一次幂）
            nxt[j + 1] ^= _gf_mul(coef, _EXP[i])  # 乘以 α^i
        poly = nxt
    return poly  # 首项系数为 1，长度为 degree + 1


def _rs_encode(data, degree):
    gen = _rs_generator(degree)
    rem = [0] * degree
    for byte in data:
        factor = byte ^ rem[0]
        rem = rem[1:] + [0]
        if factor:
            for j in range(degree):
                rem[j] ^= _gf_mul(gen[j + 1], factor)
    return rem


class _Bits:
    def __init__(self):
        self.bits = []

    def put(self, value, length):
        for i in range(length - 1, -1, -1):
            self.bits.append((value >> i) & 1)


def _encode_codewords(payload, version):
    ec_len, groups = _RS_M[version]
    capacity = sum(cnt * d for cnt, _t, d in groups)
    count_bits = 8 if version <= 9 else 16
    if 4 + count_bits + len(payload) * 8 > capacity * 8:
        raise ValueError("payload too long")

    buf = _Bits()
    buf.put(0b0100, 4)               # Byte mode
    buf.put(len(payload), count_bits)
    for b in payload:
        buf.put(b, 8)
    terminator = min(4, capacity * 8 - len(buf.bits))
    buf.put(0, terminator)
    if len(buf.bits) % 8:
        buf.put(0, 8 - len(buf.bits) % 8)
    pads = (0xEC, 0x11)
    idx = 0
    while len(buf.bits) < capacity * 8:
        buf.put(pads[idx % 2], 8)
        idx += 1

    data = [sum(buf.bits[i + k] << (7 - k) for k in range(8))
            for i in range(0, len(buf.bits), 8)]
    blocks = []
    offset = 0
    for count, _total, dcount in groups:
        for _ in range(count):
            chunk = data[offset:offset + dcount]
            offset += dcount
            blocks.append((chunk, _rs_encode(chunk, ec_len)))

    out = []
    max_d = max(d for _c, _t, d in groups)
    for i in range(max_d):
        for chunk, _ec in blocks:
            if i < len(chunk):
                out.append(chunk[i])
    for i in range(ec_len):
        for _chunk, ec in blocks:
            out.append(ec[i])
    return out


def _bch_format(version_ecc, mask):
    # M 级纠错格式指示为 00；生成多项式 G(x) = x^10+x^8+x^5+x^4+x^2+x+1 (0x537)
    data = (version_ecc << 3) | mask
    rem = data << 10
    for i in range(14, 9, -1):
        if (rem >> i) & 1:
            rem ^= 0x537 << (i - 10)
    return ((data << 10) | rem) ^ 0x5412


def _bch_version(version):
    # 版本信息 BCH(18,6)，生成多项式 0x1F25
    rem = version << 12
    for i in range(17, 11, -1):
        if (rem >> i) & 1:
            rem ^= 0x1F25 << (i - 12)
    return (version << 12) | rem


def _mask_bit(mask, r, c):
    if mask == 0:
        return (r + c) % 2 == 0
    if mask == 1:
        return r % 2 == 0
    if mask == 2:
        return c % 3 == 0
    if mask == 3:
        return (r + c) % 3 == 0
    if mask == 4:
        return (r // 2 + c // 3) % 2 == 0
    if mask == 5:
        return (r * c) % 2 + (r * c) % 3 == 0
    if mask == 6:
        return ((r * c) % 2 + (r * c) % 3) % 2 == 0
    return ((r + c) % 2 + (r * c) % 3) % 2 == 0


def _build_base(version):
    size = version * 4 + 17
    grid = [[None] * size for _ in range(size)]
    func = [[False] * size for _ in range(size)]

    def mark(r, c, val):
        grid[r][c] = val
        func[r][c] = True

    def finder(r0, c0):
        for dr in range(-1, 8):
            for dc in range(-1, 8):
                r, c = r0 + dr, c0 + dc
                if 0 <= r < size and 0 <= c < size:
                    dark = (0 <= dr <= 6 and dc in (0, 6)) or \
                           (0 <= dc <= 6 and dr in (0, 6)) or \
                           (2 <= dr <= 4 and 2 <= dc <= 4)
                    mark(r, c, dark)

    finder(0, 0)
    finder(0, size - 7)
    finder(size - 7, 0)

    for i in range(8, size - 8):
        if grid[6][i] is None:
            mark(6, i, i % 2 == 0)
        if grid[i][6] is None:
            mark(i, 6, i % 2 == 0)

    pos = _ALIGN_POS[version]
    for r in pos:
        for c in pos:
            if (r, c) in ((6, 6), (6, size - 7), (size - 7, 6)):
                continue
            for dr in range(-2, 3):
                for dc in range(-2, 3):
                    mark(r + dr, c + dc, max(abs(dr), abs(dc)) != 1)

    mark(size - 8, 8, True)  # 固定暗模块
    # 预占格式信息位（稍后按掩码覆写，同样不参与数据掩码）
    for i in range(9):
        if i != 6:
            mark(8, i, False)
            mark(i, 8, False)
            mark(8, size - 1 - i, False)
            mark(size - 1 - i, 8, False)

    if version >= 7:
        vbits = _bch_version(version)
        for i in range(18):
            bit = ((vbits >> i) & 1) == 1
            r, c = i // 3, size - 11 + i % 3
            mark(r, c, bit)
            mark(c, r, bit)
    return grid, func


def _place_data(grid, codewords):
    size = len(grid)
    bits = [(b >> i) & 1 for b in codewords for i in range(7, -1, -1)]
    idx = 0
    upward = True
    c = size - 1
    while c > 0:
        if c == 6:
            c -= 1
        rows = range(size - 1, -1, -1) if upward else range(size)
        for r in rows:
            for dc in (0, -1):
                col = c + dc
                if grid[r][col] is None:
                    grid[r][col] = bool(bits[idx]) if idx < len(bits) else False
                    idx += 1
        upward = not upward
        c -= 2


def _write_format(grid, mask):
    size = len(grid)
    fmt = _bch_format(0b00, mask)  # M 级纠错
    bits = [((fmt >> i) & 1) == 1 for i in range(14, -1, -1)]
    # 左上角：环绕行 8 / 列 8
    coords_a = [(8, 0), (8, 1), (8, 2), (8, 3), (8, 4), (8, 5), (8, 7), (8, 8),
                (7, 8), (5, 8), (4, 8), (3, 8), (2, 8), (1, 8), (0, 8)]
    # 右上角 + 左下角
    coords_b = [(size - 1, 8), (size - 2, 8), (size - 3, 8), (size - 4, 8),
                (size - 5, 8), (size - 6, 8), (size - 7, 8),
                (8, size - 8), (8, size - 7), (8, size - 6), (8, size - 5),
                (8, size - 4), (8, size - 3), (8, size - 2), (8, size - 1)]
    for (r, c), bit in zip(coords_a, bits):
        grid[r][c] = bit
    for (r, c), bit in zip(coords_b, bits):
        grid[r][c] = bit
    grid[size - 8][8] = True


def _penalty(grid):
    size = len(grid)
    score = 0
    # N1: 同行/同列连续同色 ≥5
    for line in list(grid) + [[grid[r][c] for r in range(size)] for c in range(size)]:
        run = 1
        for i in range(1, size):
            if line[i] == line[i - 1]:
                run += 1
            else:
                if run >= 5:
                    score += 3 + (run - 5)
                run = 1
        if run >= 5:
            score += 3 + (run - 5)
    # N2: 2×2 同色块
    for r in range(size - 1):
        for c in range(size - 1):
            v = grid[r][c]
            if grid[r][c + 1] == v and grid[r + 1][c] == v and grid[r + 1][c + 1] == v:
                score += 3
    # N3: 类定位图案 1011101 且前或后有 4 个白模块
    pat = [True, False, True, True, True, False, True, False, False, False, False]
    pat_rev = pat[::-1]
    for line in list(grid) + [[grid[r][c] for r in range(size)] for c in range(size)]:
        for i in range(size - 10):
            window = line[i:i + 11]
            if window == pat or window == pat_rev:
                score += 40
    # N4: 黑白比例偏离 50%
    dark = sum(sum(1 for v in row if v) for row in grid)
    pct = dark * 100 // (size * size)
    score += (abs(pct - 50) // 5) * 10
    return score


def _data_capacity(version):
    return sum(cnt * d for cnt, _t, d in _RS_M[version][1])


def encode_matrix(text):
    """把字符串编码为二维布尔矩阵（不含留白边，True = 深色模块）。"""
    payload = text.encode("utf-8") if isinstance(text, str) else bytes(text)
    version = next((v for v in _RS_M
                    if 4 + (8 if v <= 9 else 16) + len(payload) * 8 <= _data_capacity(v) * 8),
                   None)
    if version is None:
        raise ValueError(f"内容过长（{len(payload)} 字节），超出 QR v10-M 容量")
    codewords = _encode_codewords(payload, version)

    best = None
    best_score = None
    base_grid, func = _build_base(version)
    base_data = [row[:] for row in base_grid]
    _place_data(base_data, codewords)
    size = len(base_data)
    for mask in range(8):
        grid = [row[:] for row in base_data]
        for r in range(size):
            for c in range(size):
                if not func[r][c] and _mask_bit(mask, r, c):
                    grid[r][c] = not grid[r][c]
        _write_format(grid, mask)
        s = _penalty(grid)
        if best_score is None or s < best_score:
            best, best_score = grid, s
    return best


def render_png_bytes(text, scale=8, border=4):
    """生成带 4 模块静区的灰度 PNG 字节串。"""
    grid = encode_matrix(text)
    n = len(grid)
    dim = (n + border * 2) * scale
    white, black = b"\xff\xff\xff", b"\x00\x00\x00"
    raw = bytearray()
    pad_row = (white * dim)
    for _ in range(border * scale):
        raw.append(0)
        raw.extend(pad_row)
    for row in grid:
        line = bytearray()
        line.extend(white * (border * scale))
        for cell in row:
            line.extend((black if cell else white) * scale)
        line.extend(white * (border * scale))
        packed = b"\x00" + bytes(line)
        for _ in range(scale):
            raw.extend(packed)
    for _ in range(border * scale):
        raw.append(0)
        raw.extend(pad_row)

    def chunk(tag, data):
        return (struct.pack(">I", len(data)) + tag + data
                + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))

    ihdr = struct.pack(">IIBBBBB", dim, dim, 8, 2, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b""))


def save_qr_png(text, out_path, scale=8, border=4):
    import os
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(render_png_bytes(text, scale=scale, border=border))
    return out_path


def print_ascii(text, invert=True):
    """终端双行半块字符输出（无需 qrcode 库也能在对话里直接扫码）。"""
    grid = encode_matrix(text)
    border = 2
    n = len(grid) + border * 2
    rows = [[False] * n for _ in range(border)]
    for r in grid:
        rows.append([False] * border + list(r) + [False] * border)
    rows.append([False] * n)
    if len(rows) % 2:
        rows.append([False] * n)
    lines = []
    for r in range(0, len(rows), 2):
        chars = []
        for c in range(n):
            top, bot = rows[r][c], rows[r + 1][c]
            if invert:
                top, bot = not top, not bot
            if top and bot:
                chars.append("█")
            elif top:
                chars.append("▀")
            elif bot:
                chars.append("▄")
            else:
                chars.append(" ")
        lines.append("".join(chars))
    return "\n".join(lines)


if __name__ == "__main__":
    import sys
    content = sys.argv[1] if len(sys.argv) > 1 else "hypergryph://scan_login?scanId=0123456789abcdef0123456789abcdef"
    out = sys.argv[2] if len(sys.argv) > 2 else "ark_qr_test.png"
    save_qr_png(content, out)
    print(f"saved: {out} ({len(encode_matrix(content))}x{len(encode_matrix(content))})")
