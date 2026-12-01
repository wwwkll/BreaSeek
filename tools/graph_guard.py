"""Graphviz overlap audit: dot -Tplain gives exact node boxes and edge-label
anchors; label extents are measured with the same font metrics as the render.
Repairs escalate spacing -> edge wrap -> edge font -> node wrap."""
import json
import math

from matplotlib.backends.backend_agg import RendererAgg
from matplotlib.font_manager import FontProperties

from chart_style import wrap_label
import nature_style as S

TOL = 2.0
DPI = 160


def _tint(hex_color, factor=.84):
    r, g, b = (int(hex_color[i:i + 2], 16) for i in (1, 3, 5))
    mix = lambda c: int(c + (255 - c) * factor)
    return f'#{mix(r):02X}{mix(g):02X}{mix(b):02X}'


def _mindmap_lines(data, fonts, node_cols, edge_cols, edge_fs, nodesep, ranksep):
    """XMind-style mind map, each top-level branch in its own color, curved
    arrowless edges pinned to east/west ports so they leave horizontally and
    bend into the child like XMind's classic branch curves.

    direction='LR' (default): XMind logic-chart layout — root at the left,
    every branch expanding right, the map growing as long as needed.
    direction='radial': root centered with branches split by subtree size and
    radiating left and right; left edges are reversed (child->parent) so both
    sides mirror around the root at the middle rank."""
    nodes = data['nodes']
    ids = [n['id'] for n in nodes]
    if len(set(ids)) != len(ids):
        raise ValueError('node ids must be unique')
    quote = lambda s: json.dumps(str(s), ensure_ascii=False)
    lookup = {n: f'n{i}' for i, n in enumerate(ids)}
    parent, children = {}, {}
    for e in data['edges']:
        if e['from'] not in lookup or e['to'] not in lookup:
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

    def subtree(nid):
        return 1 + sum(subtree(c) for c in children.get(nid, []))

    # Split the root's children into two halves balanced by subtree size —
    # only in the radial layout; the right-expanding layout keeps the order.
    radial = data.get('direction', 'LR') == 'radial'
    kids = children.get(root, [])
    if not kids:
        raise ValueError('mindmap needs at least one branch under the root')
    total, acc, split_at = sum(subtree(k) for k in kids), 0, 0
    if radial:
        for i, k in enumerate(kids):
            acc += subtree(k)
            split_at = i + 1
            if acc * 2 >= total:
                break
    side, branch_color = {}, {}

    def assign(nid, s, color):
        side[nid] = s
        branch_color[nid] = color
        for c in children.get(nid, []):
            assign(c, s, color)

    for i, k in enumerate(kids):
        assign(k, 'L' if radial and i < split_at else 'R', S.ACADEMIC[i % len(S.ACADEMIC)])

    font = fonts.font + ' Bold'
    lines = ['digraph G {',
             f'graph [rankdir=LR,splines=true,bgcolor="white",dpi={DPI},nodesep={nodesep},ranksep={ranksep}];',
             f'node [shape=box,style="rounded,filled",fontname={quote(font)},fontsize={fonts.body},'
             f'fillcolor={quote(S.GREY["fill"])},color={quote(S.GREY["line"])},fontcolor={quote(S.GREY["text"])},penwidth=.9,margin=".18,.1"];',
             f'edge [dir=none,fontname={quote(fonts.font)},fontsize={edge_fs},color={quote(S.GREY["line"])},fontcolor={quote(S.GREY["text"])},penwidth=1.3];']
    for n in nodes:
        nid = n['id']
        if nid == root:
            # Dark rounded block with white text, like the XMind central topic.
            attrs = (f'fillcolor={quote(S.ACADEMIC[3])},fontcolor=white,'
                     f'fontsize={fonts.body + 2},penwidth=1.2')
        else:
            color = branch_color[nid]
            attrs = f'fillcolor={quote(_tint(color))},color={quote(color)}'
        lines.append(f'{lookup[nid]} [label={quote(wrap_label(n["label"], node_cols))},{attrs}];')
    edge_texts = []
    for e in data['edges']:
        text = wrap_label(e.get('label', ''), edge_cols)
        edge_texts.append(text)
        label_attr = f'label=<{_html_label(text)}>, ' if text.strip() else ''
        # Left-side edges are reversed so both sides radiate from the root.
        # Ports pin both ends to the east/west borders so the spline leaves
        # horizontally and bends into the child like an XMind branch curve.
        src, dst = (e['to'], e['from']) if side.get(e['to']) == 'L' else (e['from'], e['to'])
        color = branch_color.get(e['to'], S.GREY['line'])
        lines.append(f'{lookup[src]} -> {lookup[dst]} [{label_attr}color={quote(color)},'
                     f'tailport=e,headport=w,'
                     f'style={"dashed" if e.get("dashed") else "solid"}];')
    lines.append('}')
    return '\n'.join(lines), edge_texts


def build_dot(kind, data, fonts, node_cols, edge_cols, edge_fs, nodesep, ranksep):
    if kind == 'mindmap':
        return _mindmap_lines(data, fonts, node_cols, edge_cols, edge_fs, nodesep, ranksep)
    nodes = data['nodes']
    ids = [n['id'] for n in nodes]
    if len(set(ids)) != len(ids):
        raise ValueError('node ids must be unique')
    quote = lambda s: json.dumps(str(s), ensure_ascii=False)
    lookup = {n: f'n{i}' for i, n in enumerate(ids)}
    font = fonts.font + ' Bold'
    direction = data.get('direction', 'TB' if kind in ('architecture', 'tree') else 'LR')
    lines = ['digraph G {', f'graph [rankdir={direction},bgcolor="white",dpi={DPI},nodesep={nodesep},ranksep={ranksep}];',
             f'node [shape=box,style="rounded,filled",fontname={quote(font)},fontsize={fonts.body},'
             f'fillcolor={quote(S.GREY["fill"])},color={quote(S.ACADEMIC[3])},fontcolor={quote(S.GREY["text"])},penwidth=.8,margin=".16,.09"];',
             f'edge [fontname={quote(fonts.font)},fontsize={edge_fs},color={quote(S.GREY["line"])},fontcolor={quote(S.GREY["text"])},penwidth=.8,arrowsize=.7];']
    groups = {}
    for n in nodes:
        shape = {'decision': 'diamond', 'start': 'ellipse', 'end': 'doublecircle' if kind == 'state_machine' else 'box'}.get(n.get('kind'), 'box')
        if kind == 'state_machine' and n.get('kind') not in ('start', 'end'):
            shape = 'ellipse'
        declaration = f'{lookup[n["id"]]} [label={quote(wrap_label(n["label"], node_cols))},shape={shape}];'
        if n.get('group'):
            groups.setdefault(n['group'], []).append(declaration)
        else:
            lines.append(declaration)
    for i, (group, declarations) in enumerate(groups.items()):
        lines.append(f'subgraph cluster_{i} {{ label={quote(wrap_label(group, node_cols))}; fontname={quote(font)}; fontsize={fonts.body}; color={quote(S.GREY["line"])}; ' + ' '.join(declarations) + '}')
    edge_texts = []
    for e in data['edges']:
        if e['from'] not in lookup or e['to'] not in lookup:
            raise ValueError('edge endpoints must name existing nodes')
        text = wrap_label(e.get('label', ''), edge_cols)
        edge_texts.append(text)
        # White-backed HTML label so the edge line cannot strike through text.
        label_attr = f'label=<{_html_label(text)}>, ' if text.strip() else ''
        lines.append(f'{lookup[e["from"]]} -> {lookup[e["to"]]} [{label_attr}style={"dashed" if e.get("dashed") else "solid"}];')
    lines.append('}')
    return '\n'.join(lines), edge_texts


def _html_label(text):
    esc = text.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
    return ('<TABLE BORDER="0" BGCOLOR="white" CELLPADDING="1"><TR><TD>'
            + esc.replace('\n', '<BR/>') + '</TD></TR></TABLE>')


def _audit(plain, edge_texts, fonts, edge_fs):
    nodes, edge_pos = {}, []
    for line in plain.decode('utf-8', 'replace').splitlines():
        parts = line.split()
        if not parts:
            continue
        if parts[0] == 'node':
            x, y, w, h = (float(v) for v in parts[2:6])
            nodes[parts[1]] = ((x - w / 2) * DPI, (y - h / 2) * DPI, (x + w / 2) * DPI, (y + h / 2) * DPI)
        elif parts[0] == 'edge':
            n = int(parts[3])
            rest = parts[4 + 2 * n:]
            # plain format: [label xl yl] style color — label text is bare,
            # so detect it by the trailing 4-field shape, not a keyword.
            # Unlabelled edges have no label field; keep None to stay aligned.
            edge_pos.append((float(rest[-4]) * DPI, float(rest[-3]) * DPI) if len(rest) >= 5 else None)
    renderer = RendererAgg(10, 10, DPI)
    prop = FontProperties(family=fonts.font, size=edge_fs)
    boxes = [('node', name, bb) for name, bb in nodes.items()]
    for pos, text in zip(edge_pos, edge_texts):
        if pos is None or not text.strip():
            continue
        xl, yl = pos
        # get_text_width_height_descent is single-line; stack wrapped lines.
        w = 0
        h = 0
        for line in text.split('\n'):
            lw, lh, _ = renderer.get_text_width_height_descent(line or ' ', prop, False)
            w = max(w, lw)
            h += lh
        boxes.append(('edge', text, (xl - w / 2, yl - h / 2, xl + w / 2, yl + h / 2)))
    overlaps = []
    for i in range(len(boxes)):
        ra, ta, ba = boxes[i]
        for j in range(i + 1, len(boxes)):
            rb, tb, bb = boxes[j]
            dx = min(ba[2], bb[2]) - max(ba[0], bb[0])
            dy = min(ba[3], bb[3]) - max(ba[1], bb[1])
            if dx > TOL and dy > TOL:
                overlaps.append({'a_role': ra, 'b_role': rb,
                                 'a': ta.replace('\n', ' ')[:40], 'b': tb.replace('\n', ' ')[:40],
                                 'overlap_px': [round(dx, 1), round(dy, 1)]})
    return overlaps


def enforce_graph(kind, data, fonts, runner, max_rounds=5):
    params = dict(node_cols=fonts.columns, edge_cols=fonts.columns - 4,
                  edge_fs=fonts.tick, nodesep=.3, ranksep=.3)
    actions = []
    residual = []
    for round_index in range(max_rounds):
        src, edge_texts = build_dot(kind, data, fonts, **params)
        residual = _audit(runner(src, 'plain'), edge_texts, fonts, params['edge_fs'])
        if not residual:
            break
        if round_index == 0:
            params['nodesep'] = params['ranksep'] = .6
            actions.append('graph spacing increased (nodesep/ranksep .3 -> .6)')
        elif round_index == 1:
            params['edge_cols'] = 8
            actions.append('edge labels wrapped tighter (8 half-width columns)')
        elif round_index == 2:
            params['edge_fs'] = fonts.note
            actions.append('edge label font reduced')
        elif round_index == 3:
            params['node_cols'] = 12
            actions.append('node labels wrapped tighter (12 half-width columns)')
        else:
            break
    src, _ = build_dot(kind, data, fonts, **params)
    png = runner(src, 'png')
    return png, {'rounds': round_index + 1, 'actions': actions, 'residual': residual}