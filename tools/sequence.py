"""Deterministic sequence layout; positions are never supplied by the model.

Wrap widths and row spacing follow the actual canvas so long participant names
and message labels cannot overflow their box or the neighbouring row.
Optional layout hints (from `revise_chart`) scale row spacing / wrap width; the
model still never supplies coordinates.
"""
from matplotlib.patches import Rectangle, FancyArrowPatch
from nature_style import ACADEMIC, GREY
from chart_style import typography, wrap_label, GROUP_FILLS


def sequence(ax, data, lang='zh', layout=None, fonts=None):
    fonts = fonts or typography(lang)
    layout = layout or {}
    spacing = float(layout.get('spacing') or 1.0)
    wrap = layout.get('wrap')
    people, messages = data['participants'], data['messages']
    if len(set(people)) != len(people) or len(people) < 2 or len(people) > 8:
        raise ValueError('sequence needs 2–8 unique participants')
    indices = {name: i for i, name in enumerate(people)}
    n = len(messages)
    fig = ax.get_figure()
    x_pt = fig.get_figwidth() * 72 * 0.86 / (len(people) + 0.4)
    y_pt = fig.get_figheight() * 72 * 0.8 / (n + 2.5)
    name_cols = max(4, int(wrap)) if wrap else max(4, int(x_pt * 0.78 / (fonts.body / 2)))
    wrapped_names = [wrap_label(name, name_cols) for name in people]
    name_lines = max(w.count('\n') + 1 for w in wrapped_names)
    box_h = max(.65, name_lines * fonts.body * 1.3 / y_pt)

    spans, wrapped_msgs = [], []
    for message in messages:
        if message['from'] not in indices or message['to'] not in indices:
            raise ValueError('message endpoint must name a participant')
        a, b = indices[message['from']], indices[message['to']]
        span = abs(a - b) if a != b else 0.9
        cols = max(6, int(wrap)) if wrap else max(6, int(x_pt * span * 0.95 / (fonts.tick / 2)))
        wrapped_msgs.append(wrap_label(message['label'], cols))
        spans.append(span)
    msg_lines = max((w.count('\n') + 1 for w in wrapped_msgs), default=1)
    row_h = max(1.0, msg_lines * fonts.tick * 1.35 / y_pt) * spacing

    groups = []
    if 'groups' in data and data['groups'] is not None:
        if len(data['groups']) > 6:
            raise ValueError('sequence supports at most 6 participant groups')
        for group in data['groups']:
            members = group.get('participants')
            if not isinstance(members, list) or not members:
                raise ValueError('each sequence group needs a participants list')
            for name in members:
                if name not in indices:
                    raise ValueError('group participant must name a participant')
            columns = sorted(indices[name] for name in members)
            groups.append((group.get('label', ''), columns[0], columns[-1]))
    header_h = max(.7, fonts.body * 1.35 / y_pt) if groups else 0.0
    top = -box_h - (header_h + .45 if groups else .35)

    ax.set_xlim(-0.6, len(people) - 0.2)
    ax.set_ylim(n * row_h + 1.5, top)
    ax.axis('off')
    for order, (label, first, last) in enumerate(groups):
        ax.add_patch(Rectangle((first - .45, -box_h - header_h - .15), (last - first) + .9, header_h,
                               facecolor=GROUP_FILLS[order % len(GROUP_FILLS)],
                               edgecolor=GREY['line'], lw=.7))
        ax.text((first + last) / 2, -box_h - header_h / 2 - .15,
                wrap_label(label, max(6, int(x_pt * (last - first + 1) / (fonts.body / 2)))),
                ha='center', va='center', fontsize=fonts.body)
    for i, name in enumerate(people):
        ax.add_patch(Rectangle((i - .4, -box_h), .8, box_h,
                              facecolor=GREY['fill'], edgecolor=ACADEMIC[3], lw=.8))
        ax.text(i, -box_h / 2, wrapped_names[i], ha='center', va='center', fontsize=fonts.body)
        ax.plot([i, i], [0, n * row_h + 1], '--', color=GREY['line'], lw=.7)
    for block in data.get('blocks', []):
        start, end = block['start'], block['end']
        if not 0 <= start <= end < n:
            raise ValueError('block indices must be inside messages')
        ax.add_patch(Rectangle((-.5, (start + .35) * row_h), len(people), (end - start + 1) * row_h,
                               fill=False, edgecolor=GREY['line'], lw=.7))
        ax.text(-.45, (start + .38) * row_h, wrap_label(block['label'], max(10, int(x_pt * len(people) / (fonts.tick / 2)))),
                va='bottom', fontsize=fonts.tick,
                bbox=dict(facecolor='white', edgecolor='none', pad=1))
    for row, message in enumerate(messages):
        a, b = indices[message['from']], indices[message['to']]
        y = (row + .8) * row_h
        style = '--' if message.get('dashed') else '-'
        label = wrapped_msgs[row]
        if a == b:
            ax.plot([a, a + .4, a + .4], [y, y, y + .3 * row_h], style,
                    color=ACADEMIC[3], lw=.8)
            ax.add_patch(FancyArrowPatch((a + .4, y + .3 * row_h), (a, y + .3 * row_h),
                                        arrowstyle='-|>', mutation_scale=9,
                                        color=ACADEMIC[3], lw=.8, linestyle=style))
            ax.text(a + .05, y - .09 * row_h, label, fontsize=fonts.tick,
                    va='bottom', ha='left')
        else:
            ax.add_patch(FancyArrowPatch((a, y), (b, y), arrowstyle='-|>',
                                        mutation_scale=9, color=ACADEMIC[3],
                                        lw=.8, linestyle=style))
            ax.text((a + b) / 2, y - .09 * row_h, label, fontsize=fonts.tick,
                    ha='center', va='bottom')
