"""Pixel-art arena backdrops (11 px cells = the sprites' pixel size), dark and low-contrast.

Rules (house style + research):
  * flat 2-4 tones per backdrop, no gradients/glow/vignette;
  * every tone stays between the page bg (#16171b) and the obstacle fill (#2c2f36), so fighters,
    HP circles and stone obstacles keep their figure-ground contrast;
  * no hue near a team colour (red / amber / blue / green): stone greys, cold slate, dark timber;
  * left-right symmetric composition (mirror axis = arena centre).
Outputs 972x1250 PNGs (the arena interior) into ./backgrounds/.
"""
import random
from PIL import Image

CELL = 11
GW, GH = 89, 114            # 979 x 1254 px, cropped to 972 x 1250
AW, AH = 972, 1250


def hexc(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


class Grid:
    def __init__(self, base):
        self.c = [[hexc(base)] * GW for _ in range(GH)]

    def put(self, x, y, col):
        if 0 <= x < GW and 0 <= y < GH:
            self.c[y][x] = hexc(col) if isinstance(col, str) else col

    def rect(self, x0, y0, w, h, col):
        for y in range(y0, y0 + h):
            for x in range(x0, x0 + w):
                self.put(x, y, col)

    def mirror_put(self, x, y, col):
        self.put(x, y, col)
        self.put(GW - 1 - x, y, col)

    def image(self):
        im = Image.new('RGB', (GW, GH))
        im.putdata([p for row in self.c for p in row])
        im = im.resize((GW * CELL, GH * CELL), Image.NEAREST)
        ox = (GW * CELL - AW) // 2
        oy = (GH * CELL - AH) // 2
        return im.crop((ox, oy, ox + AW, oy + AH))


def symmetrize(g):
    """Copy the left half onto the right half (exact mirror about the arena centre)."""
    for y in range(GH):
        for x in range(GW // 2):
            g.c[y][GW - 1 - x] = g.c[y][x]


# ---------------------------------------------------------------- castle hall (center_block / open)
def castle_hall():
    rnd = random.Random(11)
    MORTAR, BASE, ALT, HI = '#1b1c21', '#222429', '#202227', '#26282e'
    g = Grid(BASE)
    bw, bh = 8, 4
    for row in range(GH // bh + 1):
        y0 = row * bh
        off = (bw // 2) if row % 2 else 0
        for x in range(GW):
            g.put(x, y0, MORTAR)
        for bx in range(-off, GW, bw):
            g.rect(bx, y0 + 1, 1, bh - 1, MORTAR)
            tone = ALT if rnd.random() < 0.35 else BASE
            g.rect(bx + 1, y0 + 1, bw - 1, bh - 1, tone)
            for x in range(bx + 1, bx + bw):           # top-left light: one highlight row
                g.put(x, y0 + 1, HI)
    symmetrize(g)
    # two tall arched windows, upper third, mirrored
    NIGHT, NIGHT2, FRAME, SILL = '#131419', '#16181e', '#2a2c32', '#1a1b20'
    for cx in (21,):
        w, top, bottom = 11, 12, 44
        x0 = cx - w // 2
        # frame (one cell wider), arch = stepped semicircle
        for y in range(top - 1, bottom + 2):
            for x in range(x0 - 1, x0 + w + 1):
                dy = y - (top + w // 2)
                dx = x - cx
                if dy < 0 and dx * dx + dy * dy > (w // 2 + 1) ** 2:
                    continue
                g.mirror_put(x, y, FRAME)
        for y in range(top, bottom + 1):
            for x in range(x0, x0 + w):
                dy = y - (top + w // 2)
                dx = x - cx
                if dy < 0 and dx * dx + dy * dy > (w // 2) ** 2:
                    continue
                g.mirror_put(x, y, NIGHT if (x + y) % 7 else NIGHT2)
        for y in range(top + 2, bottom + 1):            # mullion
            g.mirror_put(cx, y, FRAME)
        for x in range(x0, x0 + w):                     # transom
            g.mirror_put(x, top + w // 2 + 8, FRAME)
        for x in range(x0 - 2, x0 + w + 2):             # sill
            g.mirror_put(x, bottom + 2, FRAME)
            g.mirror_put(x, bottom + 3, SILL)
    return g


# ---------------------------------------------------------------- dungeon (spike_pit)
def dungeon():
    rnd = random.Random(23)
    MORTAR, BASE, ALT, HI, CRACK = '#19191a', '#232220', '#21201e', '#29272a', '#1a1919'
    g = Grid(MORTAR)
    y = 0
    while y < GH:
        h = rnd.choice((4, 5, 5, 6))
        x = -rnd.randint(0, 6)
        while x < GW // 2 + 6:
            w = rnd.randint(6, 11)
            tone = ALT if rnd.random() < 0.4 else BASE
            g.rect(x + 1, y + 1, w - 1, h - 1, tone)
            for xx in range(x + 1, x + w):
                g.put(xx, y + 1, HI)
            g.put(x + 1, y + 2, HI)
            if rnd.random() < 0.18:                     # a short stepped crack
                cx, cy = x + rnd.randint(2, w - 2), y + 2
                for k in range(rnd.randint(2, 3)):
                    g.put(cx + k, cy + k, CRACK)
            x += w
        y += h
    symmetrize(g)
    # barred grate high in the centre
    VOID, BAR, BARD = '#111113', '#2b2a2b', '#202021'
    gx0, gw, gy0, gh = GW // 2 - 7, 15, 8, 9
    g.rect(gx0 - 1, gy0 - 1, gw + 2, gh + 2, BARD)
    g.rect(gx0, gy0, gw, gh, VOID)
    for x in range(gx0 + 1, gx0 + gw, 3):
        g.rect(x, gy0, 1, gh, BAR)
    g.rect(gx0, gy0 + gh // 2, gw, 1, BAR)
    # hanging chains with shackles, mirrored
    LINK, LINKD = '#2a2928', '#1d1c1c'
    for cx, length in ((13, 22), (24, 14)):
        for k in range(length):
            if k % 2 == 0:
                g.mirror_put(cx, 1 + k, LINK)
            else:
                g.mirror_put(cx - 1, 1 + k, LINKD)
                g.mirror_put(cx + 1, 1 + k, LINKD)
        yb = 1 + length
        for x in range(cx - 2, cx + 3):
            g.mirror_put(x, yb, LINK)
        g.mirror_put(cx - 2, yb + 1, LINK)
        g.mirror_put(cx + 2, yb + 1, LINK)
    return g


# ---------------------------------------------------------------- ice cave (ice_rink)
def ice_cave():
    rnd = random.Random(5)
    BANDS = ['#1c2326', '#1f272a', '#212a2e', '#1e2629']
    g = Grid(BANDS[0])
    # wavy strata: boundaries every ~14 cells, stepped by a seeded wave per column (left half, mirrored)
    phase = [rnd.random() * 6.28 for _ in range(8)]
    import math
    for x in range(GW // 2 + 1):
        for y in range(GH):
            b = 0
            for i in range(1, 8):
                edge = i * 14 + round(2.2 * math.sin(x * 0.19 + phase[i]) + 1.2 * math.sin(x * 0.07 + phase[i] * 2))
                if y >= edge:
                    b = i
            g.c[y][x] = hexc(BANDS[b % len(BANDS)])
    symmetrize(g)
    # icicles from the ceiling (left half, mirrored); top-left light edge
    ICE, ICEL, ICED = '#273236', '#2d3a3f', '#202a2d'
    g.rect(0, 0, GW, 2, ICE)                            # frozen ceiling lip
    x = 1
    while x < GW // 2 - 1:
        w = rnd.choice((3, 5, 5, 7))
        L = {3: rnd.randint(4, 8), 5: rnd.randint(7, 16), 7: rnd.randint(14, 24)}[w]
        for yy in range(L):
            half = max(0, round((w // 2) * (1 - yy / L)))
            for xx in range(x + w // 2 - half, x + w // 2 + half + 1):
                g.mirror_put(xx, yy, ICE)
            g.mirror_put(x + w // 2 - half, yy, ICEL)
            g.mirror_put(x + w // 2 + half, yy, ICED)
        x += w + rnd.randint(2, 6)
    return g


# ---------------------------------------------------------------- timber hall (pendulum)
def timber_hall():
    rnd = random.Random(41)
    GAP, P1, P2, KNOT, NAIL = '#171513', '#221e1b', '#201c19', '#1b1816', '#2b2724'
    g = Grid(P1)
    pw = 5
    for px in range(0, GW // 2 + pw, pw):
        tone = P1 if (px // pw) % 2 else P2
        g.rect(px, 0, pw, GH, tone)
        g.rect(px, 0, 1, GH, GAP)
        # board joints at seeded heights + nails
        jy = rnd.randint(30, GH - 20)                   # one board joint per plank
        g.rect(px + 1, jy, pw - 1, 1, GAP)
        if rnd.random() < 0.35:
            ky = rnd.randint(10, GH - 10)
            g.rect(px + 2, ky, 2, 1, KNOT)
    symmetrize(g)
    # roof beam + king post truss (symmetric): the log hangs from this beam
    BEAM, BEAMH, BEAMD = '#2a2420', '#2f2924', '#1a1715'
    g.rect(0, 0, GW, 5, BEAM)
    g.rect(0, 0, GW, 1, BEAMH)
    g.rect(0, 5, GW, 1, BEAMD)
    # diagonal braces from the side walls up to the beam, 3 cells thick, stepped
    for k in range(26):
        for t in range(3):
            x, y = 1 + k, 31 - k + t
            g.mirror_put(x, y, BEAM)
        g.mirror_put(1 + k, 31 - k, BEAMH)
        g.mirror_put(1 + k, 34 - k, BEAMD)
    # a lower tie beam, mid height, short stubs at the walls (posts)
    for x in range(0, 3):
        g.rect(x, 5, 1, GH - 5, BEAM)
    g.rect(GW - 3, 5, 3, GH - 5, BEAM)
    g.rect(2, 5, 1, GH - 5, BEAMD)
    g.rect(GW - 3, 5, 1, GH - 5, BEAMD)
    return g


if __name__ == '__main__':
    import os
    os.makedirs('backgrounds', exist_ok=True)
    for name, fn in [('castle_hall', castle_hall), ('dungeon', dungeon), ('ice_cave', ice_cave), ('timber_hall', timber_hall)]:
        im = fn().image()
        im.save(f'backgrounds/{name}.png')
        print(name, im.size)
