"""XMind-style mind map drawn directly with matplotlib, without Graphviz.

Graphviz's dot engine pins every edge that leaves a node to a single port
point, so sibling branches overlap near their parent no matter how the
spacing is tuned. Here a tidy-tree layout gives every branch its own
vertical slot and each parent-child link is one cubic curve leaving the
parent at that child's own height, so edges cannot overlap by construction."""
import io
import struct

from matplotlib.backends.backend_agg import RendererAgg
from matplotlib.figure import Figure
from matplotlib.font_manager import FontProperties
from matplotlib.path import Path
import matplotlib.patches as mpatches

from chart_style import wrap_label
import nature_style as S

DPI = 160
MAX_PX = 3400  # keep clear of the ~4096 px preview limit of the host
ROOT_COLOR = S.ACADEMIC[3]


def _tint(hex_color, factor=.84):
    r, g, b = (int(hex_color[i:i + 2], 16) for i in (1, 3, 5))
    mix = lambda c: int(c + (255 - c) * factor)
    return f'#{mix(r):02X}{mix(g):02X}{mix(b):02X}'


def _tree(data):
    nodes = data['nodes']
    ids = [n['id'] for n in nodes]
    if len(set(ids)) != len(ids):
        raise ValueError('node ids must be unique')
    parent, children = {}, {}
    for e in data['edges']:
        if e['from'] not in ids or e['to'] not in ids:
            raise ValueError('edge endpoints must name existing nodes')
        if e['to'] in parent:
            raise ValueError('mindmap needs a tree: each node may have at most one parent')
        parent[e['to']] = e['from']
        children.setdefault(e['from'], []).append(e['to'])
    roots = [nid for nid in ids if nid not in parent]
    if len(roots) != 1:
        raise ValueError('mindmap needs exactly one root: one node with no incoming edge')
    root = roots[0]
    seen = set()

    def walk(nid):
        if nid in seen:
            raise ValueError('mindmap needs a tree: edges must not form a cycle')
        seen.add(nid)
        for c in children.get(nid, []):
            walk(c)

    walk(root)
    if len(seen) != len(ids):
        raise ValueError('mindmap needs one connected tree; nodes unreachable from the root are not allowed')
    kids = children.get(root, [])
    if not kids:
        raise ValueError('mindmap needs at least one branch under the root')
    return nodes, parent, children, root, kids


def _geometry(data, fonts, cols, vgap_k, pady_k):
    """Lay the tree out and draw it. Coordinates are points, y grows
    downward from the top margin; returns PNG bytes."""
    nodes, parent, children, root, root_kids = _tree(data)
    body = fonts.body
    vgap = body * vgap_k
    padx = body * .85
    pady = body * pady_k
    radial = data.get('direction', 'LR') == 'radial'

    depth = {root: 0}

    def set_depth(nid):
        for c in children.get(nid, []):
            depth[c] = depth[nid] + 1
            set_depth(c)

    set_depth(root)

    # --- box sizes --------------------------------------------------------
    measurer = RendererAgg(10, 10, 100)
    node_w, node_h, node_fs = {}, {}, {}
    for n in nodes:
        nid = n['id']
        fs = body + 3 if nid == root else body
        lines = wrap_label(n['label'], cols).split('\n')
        w = lh = 0
        for line in lines:
            lw, lh_l, _ = measurer.get_text_width_height_descent(line or ' ', _font(fonts.font, fs), False)
            w, lh = max(w, lw), max(lh, lh_l)
        extra = body * 1.5 if nid == root else body * .5
        node_w[nid] = w + 2 * padx + extra
        node_h[nid] = len(lines) * lh * 1.14 + 2 * pady + (body * .5 if nid == root else 0)
        node_fs[nid] = fs

    # --- vertical packing: every top-level branch owns its vertical slot --
    def branch_slot(nid):
        kids = children.get(nid, [])
        if not kids:
            return node_h[nid]
        total = sum(branch_slot(c) for c in kids) + (len(kids) - 1) * vgap
        return max(node_h[nid], total)

    slots = {nid: branch_slot(nid) for nid in depth}
    root_slot = sum(slots[k] for k in root_kids) + (len(root_kids) - 1) * vgap

    # Radial: split the root's children into halves balanced by slot height;
    # the right-expanding layout keeps them all on one side.
    sides = {}
    split_at = 0
    if radial:
        acc = 0
        for i, k in enumerate(root_kids):
            acc += slots[k]
            split_at = i + 1
            if acc * 2 >= root_slot:
                break

    def assign(nid, s):
        sides[nid] = s
        for c in children.get(nid, []):
            assign(c, s)

    for i, k in enumerate(root_kids):
        assign(k, 'L' if i < split_at else 'R')

    yc = {}

    def place(nid, top):
        kids = children.get(nid, [])
        if kids:
            total = sum(slots[c] for c in kids) + (len(kids) - 1) * vgap
            y = top + (slots[nid] - total) / 2
            centers = []
            for c in kids:
                place(c, y)
                centers.append(yc[c])
                y += slots[c] + vgap
            yc[nid] = (centers[0] + centers[-1]) / 2
        else:
            yc[nid] = top + slots[nid] / 2

    place(root, 0)

    # --- horizontal columns -----------------------------------------------
    colw = {}
    for nid, d in depth.items():
        colw[d] = max(colw.get(d, 0), node_w[nid])
    x_left = {0: 0}
    for d in sorted(colw):
        if d:
            gap = body * (3.2 if d == 1 else 2.3)
            x_left[d] = x_left[d - 1] + colw[d - 1] + gap
    xc = {nid: x_left[d] + node_w[nid] / 2 for nid, d in depth.items()}

    if radial:
        # The left half is laid out like the right one, then mirrored around
        # the root centre so both sides radiate symmetrically.
        root_cx = xc[root]
        for nid, s in sides.items():
            if s == 'L':
                xc[nid] = 2 * root_cx - xc[nid]

    margin = body * 1.2
    left = min(xc[nid] - node_w[nid] / 2 for nid in xc)
    for nid in xc:
        xc[nid] += margin - left
    width = max(xc[nid] + node_w[nid] / 2 for nid in xc) + margin
    height = root_slot + 2 * margin

    # --- colours: one per top-level branch, inherited by the subtree -------
    branch_color = {}
    for i, k in enumerate(root_kids):
        def paint(nid, c):
            branch_color[nid] = c
            for cc in children.get(nid, []):
                paint(cc, c)

        paint(k, S.ACADEMIC[i % len(S.ACADEMIC)])

    # --- draw ---------------------------------------------------------------
    fig = Figure(figsize=(width / 72, height / 72), dpi=DPI)
    fig.patch.set_facecolor('white')
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, width)
    ax.set_ylim(height, 0)
    ax.axis('off')

    def l_edge(nid):
        return xc[nid] - node_w[nid] / 2

    def r_edge(nid):
        return xc[nid] + node_w[nid] / 2

    def curve(x0, y0, x1, y1):
        mx = (x0 + x1) / 2
        return Path([(x0, y0), (mx, y0), (mx, y1), (x1, y1)],
                    [Path.MOVETO, Path.CURVE4, Path.CURVE4, Path.CURVE4])

    for e in data['edges']:
        child, pid = e['to'], e['from']
        color = branch_color.get(child, S.GREY['line'])
        if sides.get(child, 'R') == 'R':
            x0, x1 = r_edge(pid), l_edge(child)
        else:
            x0, x1 = l_edge(pid), r_edge(child)
        y0, y1 = yc[pid], yc[child]
        lw = body / 7 if depth[pid] == 0 else body / 10.5
        ls = (0, (4, 2.6)) if e.get('dashed') else 'solid'
        ax.add_patch(mpatches.PathPatch(curve(x0, y0, x1, y1), fill=False,
                                        edgecolor=color, linewidth=lw,
                                        capstyle='round', linestyle=ls, zorder=1))
        text = (e.get('label') or '').strip()
        if text:
            mx, my = (x0 + x1) / 2, (y0 + y1) / 2 - body * .3
            ax.text(mx, my, wrap_label(text, max(10, cols - 4)), ha='center', va='bottom',
                    fontsize=fonts.note, color=S.GREY['text'], family=fonts.font,
                    fontweight='bold', zorder=3)

    for n in nodes:
        nid = n['id']
        d = depth[nid]
        color = branch_color.get(nid, ROOT_COLOR)
        x, y, w, h = l_edge(nid), yc[nid] - node_h[nid] / 2, node_w[nid], node_h[nid]
        r = min(h / 2, body * .55)
        if nid == root:
            fill, border, txt = ROOT_COLOR, ROOT_COLOR, 'white'
        elif d == 1:
            fill, border, txt = color, color, 'white'
        else:
            fill, border, txt = _tint(color), color, S.GREY['text']
        ax.add_patch(mpatches.FancyBboxPatch(
            (x, y), w, h, boxstyle=f'round,pad=0,rounding_size={r}',
            mutation_aspect=1, facecolor=fill,
            edgecolor=border, linewidth=0 if d <= 1 else 1.0, zorder=2))
        ax.text(x + w / 2, y + h / 2, wrap_label(n['label'], cols), ha='center', va='center',
                fontsize=node_fs[nid], color=txt, family=fonts.font, fontweight='bold',
                linespacing=1.14, zorder=3)

    buf = io.BytesIO()
    fig.savefig(buf, format='png', dpi=DPI, facecolor='white')
    return buf.getvalue()


def _font(family, size):
    return FontProperties(family=family, size=size, weight='bold')


def render_png(data, fonts):
    """Render; if the canvas would exceed the preview limit, tighten packing
    and wrap labels wider over a few deterministic rounds until it fits."""
    png = None
    for cols, vgap_k, pady_k in ((fonts.columns, 1.0, .42),
                                 (fonts.columns, .7, .34),
                                 (fonts.columns + 6, .55, .3),
                                 (fonts.columns + 12, .45, .26)):
        png = _geometry(data, fonts, cols, vgap_k, pady_k)
        # PNG IHDR: width at bytes 16:20, height at 20:24 (big-endian).
        if struct.unpack('>I', png[20:24])[0] <= MAX_PX:
            break
    return png
